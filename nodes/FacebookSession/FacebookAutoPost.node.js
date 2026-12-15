'use strict';
const crypto = require('crypto');
const { NodeOperationError } = require('n8n-workflow');
const { loadSessionFor } = require('./session');
const { createGroupPost, fetchPageGroups } = require('./fbCompose');
const { parseKeywords } = require('./fbDiscover');
const { accountOptions, listAdminPages, resolveAllPages, noPagesMessage } = require('./fbLists');
const { formatPostNotice } = require('./fbNotice');
const { TELEGRAM_CREDENTIAL, telegramState, sendTelegramParts } = require('./fbTelegram');
const { readQuota, addUsage } = require('./fbDailyCap');
const activity = require('./fbActivity'); // nhật ký hoạt động chung: báo cáo ngày đọc từ đây
const TG_TOGGLE = 'Gửi Tin Telegram (Mẫu Chung)'; // tên ô bật/tắt, dùng trong thông báo "chưa cấu hình"
const { readCursor, writeCursor, sortIds, pickRotation, orderTwoLevel, advanceTwoLevel } = require('./fbRotation');
const { FROM_INPUT, ALL_ACCOUNTS, accountUsable, ACTOR_ERROR_RE, actorErrorHint, parseAccountPriority, parseAccountList, personalAccountIds } = require('./fbAccounts');
const { isNoAccess, recordOutcome, labelPageName, resolveAccess, keyOf: accessKey } = require('./fbPageAccess');
const { parseImageUrls, normalizeMaxImages, pickImages, FB_MAX_IMAGES, tooManyMessage } = require('./fbMedia');
const nodeStore = require('./nodeStore');
const housekeeping = require('./fbHousekeeping');
const { NS, planTargets, claimGroups, recordResults, logRun, updateProgress, readProgress, describeFbError, errorRank, pickMainError, classifyPostError, blockActor, getActorBlock } = require('./fbAutoPost');
const actorStats = require('./fbActorStats'); // số nhóm mỗi người đang ở: cho báo cáo ngày

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const clamp = (v, lo, hi, dflt) => {
	const n = Number(v);
	return Number.isFinite(n) ? Math.min(hi, Math.max(lo, n)) : dflt;
};
const POSTED = new Set(['posted', 'pending_approval', 'unknown']);

class FacebookAutoPost {
	constructor() {
		this.description = {
			displayName: 'Facebook - Đăng Bài Nhóm Tự Động',
			name: 'facebookAutoPost',
			icon: 'file:facebook.svg',
			group: ['transform'],
			version: 1,
			description: 'Chọn Page theo vòng xoay (một Page, nhiều Page, hoặc TẤT CẢ Page của mọi tài khoản; hoặc nick cá nhân), tự chọn nhóm (mỗi nhóm một bài một lần, có thời gian nghỉ) rồi đăng bài',
			defaults: { name: 'Facebook - Đăng Bài Nhóm Tự Động' },
			inputs: ['main'],
			outputs: ['main'],
			// Telegram dùng credential "Telegram API" có sẵn của n8n (chọn trong node), không nhập token vào workflow. Thứ tự ô: [Gửi Telegram] -> [Credential] -> [Chat ID]
			credentials: [TELEGRAM_CREDENTIAL],
			properties: [
				{ displayName: 'Tài Khoản', name: 'account', type: 'options', typeOptions: { loadOptionsMethod: 'getAccounts', loadOptionsDependsOn: ['postAs', 'pageSource'] }, default: '', description: 'Quyền Page: chọn tài khoản quản lý Page; "Tất cả tài khoản" khi Nguồn Page = Tất Cả Page; "Theo từng Page" khi Nguồn Page = Nhiều Page Từ Item Đầu Vào. Quyền cá nhân: chọn nick sẽ đăng.' },
				{
					displayName: 'Ngoại Trừ Các Tài Khoản',
					name: 'excludeAccounts',
					type: 'multiOptions',
					typeOptions: { loadOptionsMethod: 'getExcludableAccounts' },
					default: [],
					displayOptions: { show: { account: [ALL_ACCOUNTS] } },
					description: 'Chỉ dùng khi chọn "Tất cả tài khoản": các tài khoản được chọn ở đây sẽ KHÔNG được dùng (không đăng, không lấy Page, không gọi Facebook bằng phiên của họ). Để trống = dùng mọi tài khoản. Tài khoản bị loại không tính vào tổng số tài khoản/Page của bài nên không làm bài chậm hoàn tất. Loại trừ thắng cả "Thứ Tự Ưu Tiên Tài Khoản"',
				},
				{
					displayName: 'Đăng Bằng Quyền',
					name: 'postAs',
					type: 'options',
					default: 'page',
					options: [
						{ name: 'Page (Nhiều Page Xoay Vòng Hoặc Một Page Cố Định)', value: 'page' },
						{ name: 'Nick Cá Nhân (Chính Tài Khoản Đang Chọn Ở Trên)', value: 'personal' },
					],
					description: 'Quyền Page: bài hiện dưới tên Page. Quyền cá nhân: bài hiện dưới tên nick cá nhân của Tài Khoản đã chọn và đăng vào các nhóm mà NICK ĐÓ đã tham gia. Lưu ý: nick cá nhân bị Facebook hạn chế sẽ ảnh hưởng cả các Page đang được quản lý bằng nick này, nên nên đăng ít nhóm hơn.',
				},
				{
					displayName: 'Nguồn Page',
					name: 'pageSource',
					type: 'options',
					default: 'fromInput',
					displayOptions: { show: { postAs: ['page'] } },
					options: [
						{ name: 'Tất Cả Page (Tự Loại Page Chỉ Có Meta Business Suite)', value: 'all', description: 'Node tự lấy Page của tài khoản đã chọn (hoặc của mọi tài khoản), lọc theo tên Page, bỏ Page chỉ có quyền Meta Business Suite rồi xoay vòng. Không cần node Danh Sách Fanpage Admin' },
						{ name: 'Nhiều Page Từ Item Đầu Vào (Nối Sau Node Danh Sách Fanpage Admin)', value: 'fromInput' },
						{ name: 'Một Page Cố Định (Chọn Ở Ô Bên Dưới)', value: 'fixed' },
					],
				},
				{
					displayName: 'Từ Khóa Tên Page',
					name: 'pageKeywords',
					type: 'string',
					typeOptions: { rows: 2 },
					default: '',
					placeholder: 'golf',
					displayOptions: { show: { postAs: ['page'], pageSource: ['all'] } },
					description: 'Chỉ dùng Page có tên chứa một trong các từ khóa này (mỗi dòng một từ khóa). Để trống = mọi Page. (Khác với "Từ Khóa Lọc Tên Nhóm" bên dưới)',
				},
				{
					displayName: 'Từ Khóa Loại Trừ Tên Page',
					name: 'pageExcludeKeywords',
					type: 'string',
					typeOptions: { rows: 2 },
					default: '',
					placeholder: 't-off',
					displayOptions: { show: { postAs: ['page'], pageSource: ['all'] } },
					description: 'Page có tên chứa từ khóa nào ở đây sẽ bị loại',
				},
				{
					displayName: 'Loại Page Chỉ Có Quyền Meta Business Suite',
					name: 'checkAccess',
					type: 'boolean',
					default: true,
					displayOptions: { show: { postAs: ['page'], pageSource: ['all'] } },
					description: 'Một tài khoản có thể THẤY Page nhưng chỉ có quyền "tác vụ" qua Meta Business Suite, không đăng được như Page. Bật: kiểm tra từng Page (kết quả nhớ 7 ngày), bỏ Page đó và chọn tài khoản khác có quyền. Học thêm từ lỗi thật khi đăng.',
				},
				{
					displayName: 'Kiểm Tra Lại Toàn Bộ (Bỏ Qua Kết Quả Đã Nhớ)',
					name: 'forceAccess',
					type: 'boolean',
					default: false,
					displayOptions: { show: { postAs: ['page'], pageSource: ['all'], checkAccess: [true] } },
					description: 'Bật khi vừa nâng quyền của tài khoản trên Facebook (ví dụ lên "Truy cập Facebook") để kiểm tra lại ngay',
				},
				{
					displayName: 'Thứ Tự Ưu Tiên Tài Khoản (UID)',
					name: 'accountPriority',
					type: 'string',
					typeOptions: { rows: 2 },
					default: '',
					placeholder: '100004721498505',
					displayOptions: { show: { postAs: ['page'], pageSource: ['all'], account: [ALL_ACCOUNTS] } },
					description: 'Khi một Page do NHIỀU tài khoản cùng quản lý, Page chạy bằng tài khoản đứng trước (mỗi dòng một UID). Tài khoản không ghi xếp sau theo thứ tự UID. Để trống = theo thứ tự UID.',
				},
				{
					displayName: 'Bỏ Qua Tài Khoản Đã Chết',
					name: 'skipDeadAccounts',
					type: 'boolean',
					default: true,
					displayOptions: { show: { postAs: ['page'], pageSource: ['all'], account: [ALL_ACCOUNTS] } },
					description: 'Bỏ qua tài khoản mà Giữ Phiên đã đánh dấu hết hạn / checkpoint / sai tài khoản',
				},
				{
					displayName: 'Page Đăng Bài',
					name: 'pageActorId',
					type: 'options',
					typeOptions: { loadOptionsMethod: 'getManagedPages', loadOptionsDependsOn: ['account'] },
					default: '',
					displayOptions: { show: { postAs: ['page'], pageSource: ['fixed'] } },
				},
				{ displayName: 'ID Page (Từ Item Đầu Vào)', name: 'inputPageId', type: 'string', default: '={{ $json.id }}', displayOptions: { show: { postAs: ['page'], pageSource: ['fromInput'] } } },
				{ displayName: 'Tên Page (Từ Item Đầu Vào)', name: 'inputPageName', type: 'string', default: '={{ $json.name }}', displayOptions: { show: { postAs: ['page'], pageSource: ['fromInput'] } } },
				{ displayName: 'ID Tài Khoản (Từ Item Đầu Vào)', name: 'inputAccountId', type: 'string', default: '={{ $json.account_uid }}', displayOptions: { show: { postAs: ['page'], pageSource: ['fromInput'], account: [FROM_INPUT] } }, description: 'UID tài khoản cá nhân quản lý Page đó (trường account_uid do Danh Sách Fanpage Admin tạo ra)' },
				{
					displayName: 'Xoay Vòng Giữa Các Lần Chạy',
					name: 'rotate',
					type: 'boolean',
					default: true,
					displayOptions: { show: { postAs: ['page'], pageSource: ['fromInput', 'all'] } },
					description: 'Bật: mỗi lần chạy bắt đầu từ Page kế tiếp sau Page đã chạy lần trước (theo ID tăng dần, hết vòng quay lại đầu). Chạy thử không làm con trỏ nhúc nhích.',
				},
				{
					displayName: 'Số Page Đăng Mỗi Lần Chạy',
					name: 'pagesPerRun',
					type: 'number',
					typeOptions: { minValue: 1, maxValue: 3 },
					default: 1,
					displayOptions: { show: { postAs: ['page'], pageSource: ['fromInput', 'all'] } },
				},
				{
					displayName: 'Thử Tối Đa Bao Nhiêu Page',
					name: 'maxPagesTried',
					type: 'number',
					typeOptions: { minValue: 1, maxValue: 10 },
					default: 3,
					displayOptions: { show: { postAs: ['page'], pageSource: ['fromInput', 'all'] } },
					description: 'Page nào không có nhóm hợp lệ để đăng (đã đăng bài này, đang nghỉ, không khớp từ khóa) thì thử Page kế tiếp, tối đa số này',
				},
				{
					displayName: 'Số Tài Khoản Đăng Mỗi Lần Chạy',
					name: 'accountsPerRun',
					type: 'number',
					typeOptions: { minValue: 1, maxValue: 5 },
					default: 1,
					displayOptions: { show: { postAs: ['personal'], account: [ALL_ACCOUNTS] } },
					description: 'Mỗi lần chạy chỉ đăng bằng số tài khoản cá nhân này (xoay vòng theo thứ tự UID). Tài khoản nào không có nhóm hợp lệ thì chuyển sang tài khoản kế. Nick cá nhân dễ bị Facebook hạn chế hơn Page nên nên để 1',
				},
				{
					displayName: 'Tên Vòng Xoay',
					name: 'rotationKey',
					type: 'string',
					default: 'wf-dang-bai',
					displayOptions: { show: { postAs: ['personal'], account: [ALL_ACCOUNTS] } },
					description: 'Đặt tên riêng cho từng workflow để vòng xoay tài khoản của workflow này không lẫn với workflow khác',
				},
				{
					displayName: 'Tạm Dừng Tài Khoản Bị Facebook Giới Hạn (Giờ)',
					name: 'restrictPauseHours',
					type: 'number',
					typeOptions: { minValue: 0, maxValue: 720 },
					default: 48,
					displayOptions: { show: { postAs: ['personal'], account: [ALL_ACCOUNTS] } },
					description: 'Khi Facebook báo tài khoản bị giới hạn quyền đăng vì lý do bảo mật (thường kéo dài vài ngày), tài khoản đó được tạm dừng số giờ này, KHÔNG thử lại để tránh làm hạn chế kéo dài hơn; các tài khoản khác vẫn chạy. 0 = không tạm dừng',
				},
				{
					displayName: 'Bỏ Qua Việc Tạm Dừng Tài Khoản (Thử Lại Ngay)',
					name: 'forceAccess',
					type: 'boolean',
					default: false,
					displayOptions: { show: { postAs: ['personal'], account: [ALL_ACCOUNTS] } },
					description: 'Bật để thử lại ngay các tài khoản đang bị tạm dừng',
				},
				{
					displayName: 'Tạm Dừng Page Bị Facebook Giới Hạn (Giờ)',
					name: 'restrictPauseHours',
					type: 'number',
					typeOptions: { minValue: 0, maxValue: 720 },
					default: 48,
					displayOptions: { show: { postAs: ['page'], pageSource: ['fromInput', 'all'] } },
					description: 'Khi Facebook báo tài khoản/Page bị giới hạn quyền đăng vì lý do bảo mật (thường kéo dài vài ngày), Page đó được tạm dừng số giờ này, KHÔNG thử lại để tránh làm hạn chế kéo dài hơn. 0 = không tạm dừng. Bật "Kiểm Tra Lại Toàn Bộ" để bỏ qua việc tạm dừng',
				},
				{
					displayName: 'Tên Vòng Xoay',
					name: 'rotationKey',
					type: 'string',
					default: 'wf-dang-bai',
					displayOptions: { show: { postAs: ['page'], pageSource: ['fromInput', 'all'], rotate: [true] } },
					description: 'Mỗi workflow nên dùng một tên riêng để không dùng chung con trỏ với workflow khác',
				},
				{ displayName: 'Nội Dung Bài Viết', name: 'text', type: 'string', typeOptions: { rows: 6 }, default: '' },
				{
					displayName: 'Danh Sách Ảnh (URL)',
					name: 'imageUrls',
					type: 'string',
					typeOptions: { rows: 3 },
					default: '',
					description: 'Mỗi dòng một link (hoặc nhận danh sách từ node phía trước). Facebook nhận tối đa 10 ảnh mỗi bài: danh sách dài hơn thì dùng ô "Số Ảnh Tối Đa Mỗi Bài" bên dưới. Nếu có ảnh upload lỗi thì KHÔNG đăng (tránh đăng bài mất ảnh).',
				},
				{
					displayName: 'Số Ảnh Tối Đa Mỗi Bài (0 = Tất Cả)',
					name: 'maxImages',
					type: 'number',
					typeOptions: { minValue: 0, maxValue: 10 },
					default: 0,
					description: 'Danh sách ảnh dài hơn số này thì chỉ lấy đúng số này (tối đa 10). 0 = dùng tất cả ảnh trong danh sách. Mỗi Page được chọn bộ ảnh riêng.',
				},
				{
					displayName: 'Chọn Ngẫu Nhiên Ảnh',
					name: 'randomImages',
					type: 'boolean',
					default: false,
					displayOptions: { hide: { maxImages: [0] } },
					description: 'Bật: lấy ngẫu nhiên trong danh sách (mỗi Page một bộ ảnh khác nhau). Tắt: lấy từ đầu danh sách. Chỉ có tác dụng khi danh sách dài hơn số ảnh tối đa.',
				},
				{
					displayName: 'Mã Bài (Để Chống Đăng Trùng)',
					name: 'postKey',
					type: 'string',
					default: '',
					description: 'Mã nhận diện bài, ví dụ ID bài trong Mongo. Cùng mã thì một Page không đăng lại vào cùng một nhóm. Để trống = tự tạo từ nội dung và ảnh.',
				},
				{
					displayName: 'Từ Khóa Lọc Tên Nhóm',
					name: 'groupKeywords',
					type: 'string',
					typeOptions: { rows: 2 },
					default: '',
					placeholder: 'golf\ngậy',
					description: 'Chỉ đăng vào nhóm có tên khớp. Mỗi dòng một từ khóa, không phân biệt hoa/thường và dấu. Để trống = mọi nhóm Page đã tham gia.',
				},
				{ displayName: 'Từ Khóa Loại Trừ', name: 'groupExclude', type: 'string', typeOptions: { rows: 2 }, default: '', description: 'Tên nhóm chứa từ khóa này sẽ không được đăng' },
				{
					displayName: 'Số Nhóm Tối Đa Mỗi Lần Đăng',
					name: 'maxGroups',
					type: 'number',
					typeOptions: { minValue: 1, maxValue: 10 },
					default: 10,
					description: '1 nhóm chính + tối đa 9 nhóm phụ (giới hạn của Facebook)',
				},
				// ---- Giới hạn theo NGÀY (cửa sổ trượt 24 giờ), dùng chung mọi workflow đăng bài nhóm; để 0 = không giới hạn ----
				{
					displayName: 'Tối Đa Mỗi Ngày Cho Mỗi Page / Tài Khoản (Nhóm)',
					name: 'maxPerDayActor',
					type: 'number',
					typeOptions: { minValue: 0, maxValue: 1000 },
					default: 0,
					description: 'Số nhóm tối đa MỖI PAGE (quyền Page) hoặc MỖI TÀI KHOẢN (quyền cá nhân) được đăng bài vào trong 24 giờ gần nhất (mỗi bài cross-post tính theo số nhóm nó vào). Đủ số thì người đó được bỏ qua ở các lượt sau cho tới khi hạn mức hồi lại (tính trượt). Khi hạn mức còn ít hơn "Số Nhóm Tối Đa Mỗi Lần Đăng" thì lượt đó chỉ đăng vào phần còn lại. 0 = không giới hạn (mặc định). Chạy thử không tính',
				},
				{
					displayName: 'Tối Đa Mỗi Ngày Cho Mỗi Tài Khoản Đăng Nhập (Nhóm, Chung Mọi Workflow)',
					name: 'maxPerDayAccount',
					type: 'number',
					typeOptions: { minValue: 0, maxValue: 5000 },
					default: 0,
					description: 'Tổng số nhóm tối đa trong 24 giờ gần nhất cho MỖI TÀI KHOẢN ĐĂNG NHẬP, cộng dồn mọi Page do tài khoản đó quản lý VÀ cả chính tài khoản đó, ở mọi workflow đăng bài nhóm (vì cùng một cookie thực hiện). Nên đặt chặt hơn tổng các Page cộng lại. 0 = không giới hạn (mặc định)',
				},
				{
					displayName: 'Thời Gian Nghỉ Giữa Hai Bài Cùng Nhóm (Ngày)',
					name: 'cooldownDays',
					type: 'number',
					typeOptions: { minValue: 0, maxValue: 60 },
					default: 3,
					description: 'Một Page vừa đăng bất kỳ bài nào vào một nhóm thì chưa đăng tiếp vào nhóm đó trong số ngày này (nhiều nhóm cấm đăng dồn dập). 0 = không nghỉ.',
				},
				{
					displayName: 'Nghỉ Nhóm Khi Page/Nick Khác Vừa Đăng (Ngày)',
					name: 'groupCooldownDays',
					type: 'number',
					typeOptions: { minValue: 0, maxValue: 30 },
					default: 1,
					description: 'Nhóm vừa nhận một bài (bài nào cũng tính) từ Page/nick KHÁC thì bỏ qua nhóm đó trong số ngày này và ưu tiên nhóm chưa ai đăng, để một nhóm không bị dồn bài từ nhiều nơi (dễ bị Facebook hạn chế). Khác ô trên (chỉ tính cùng một Page). 0 = tắt.',
				},
				{
					displayName: 'Chạy Thử (Không Đăng Thật)',
					name: 'dryRun',
					type: 'boolean',
					default: true,
					description: 'Bật: chỉ cho biết sẽ đăng vào những nhóm nào, không đăng và không ghi gì. Tắt đi khi đã kiểm tra.',
				},
				{ displayName: 'Chờ Tối Thiểu Giữa Hai Page (Giây)', name: 'delayMin', type: 'number', default: 30, displayOptions: { show: { postAs: ['page'], pageSource: ['fromInput', 'all'] } } },
				{ displayName: 'Chờ Tối Đa Giữa Hai Page (Giây)', name: 'delayMax', type: 'number', default: 90, displayOptions: { show: { postAs: ['page'], pageSource: ['fromInput', 'all'] } } },
				{
					displayName: 'Tối Đa Số Ngày Một Bài Được Đăng',
					name: 'maxActiveDays',
					type: 'number',
					typeOptions: { minValue: 0, maxValue: 60 },
					default: 3,
					description: 'Bài được coi là HOÀN TẤT (workflow chuyển sang bài kế tiếp) khi mọi Page đã hết nhóm để đăng bài đó, hoặc sau số ngày này kể từ lượt đăng đầu tiên. 0 = không giới hạn. Tránh một bài chiếm hàng đợi mãi.',
				},
				{ displayName: 'Ngân Sách Thời Gian (Giây)', name: 'timeBudget', type: 'number', typeOptions: { minValue: 30, maxValue: 3600 }, default: 240, description: 'Hết ngân sách thì không bắt đầu Page mới (task n8n thường giới hạn ~300 giây)' },
				{ displayName: 'Kèm Thông Tin Debug', name: 'debug', type: 'boolean', default: false },
				{
					displayName: 'ID Bài (Mongo) Hiển Thị',
					name: 'postLabel',
					type: 'string',
					default: '',
					placeholder: "={{ $('Chuẩn bị nội dung và ảnh').first().json.label }}",
					description: 'Tên/ID bài trong hệ thống của bạn (ví dụ post_id trong Mongo), in ở dòng "ID bài (mongo)" của tin Telegram. Để trống thì dùng mã bài (ô Mã Bài / _id) để dòng này luôn có',
				},
				{
					displayName: 'Số Link Video Kèm Trong Bài',
					name: 'videoCount',
					type: 'number',
					typeOptions: { minValue: 0, maxValue: 20 },
					default: 0,
					description: 'Bài video: node hiện chỉ tải ẢNH lên, link video nằm trong nội dung. Điền số link video để tin Telegram ghi đúng loại bài ("kèm link video", "7 ảnh + link video"). 0 = tự đếm các link ngay sau dòng "🎬 Xem video:" trong nội dung (nếu có)',
				},
				// ---- Thông báo Telegram theo mẫu chung (cùng khuôn với tin đăng nhập): node tự gửi, KHÔNG cần node Telegram phía sau ----
				{
					displayName: 'Gửi Tin Telegram (Mẫu Chung)',
					name: 'sendTelegram',
					type: 'boolean',
					default: true, // mặc định BẬT (như node Đăng nhập): nếu nút bị mất khỏi workflow thì kết quả ghi rõ "chưa cấu hình" chứ không im lặng
					description: 'Bật: node tự gửi tin báo kết quả đăng bài qua Telegram theo mẫu chung với tin đăng nhập (tiêu đề + nhãn in đậm; tên workflow, ID bài và tên từng nhóm là hyperlink). Cần chọn credential "Telegram API" ở ô Credential phía trên VÀ nhập Chat ID bên dưới, hai thứ đi cùng nhau (thiếu một trong hai thì không gửi và kết quả ghi rõ lý do). Tắt: không gửi gì, ẩn cả credential lẫn Chat ID. Gửi lỗi không làm hỏng việc đăng bài',
				},
				{
					displayName: 'Telegram Chat ID',
					name: 'telegramChatId',
					type: 'string',
					default: '',
					placeholder: '5115455792',
					displayOptions: { show: { sendTelegram: [true] } },
					description: 'ID cuộc trò chuyện nhận thông báo. Đi cùng credential "Telegram API" ở phần Credential phía trên',
				},
				{
					displayName: 'Xuất Thêm Mục Tin (Notice) Ở Kết Quả',
					name: 'buildNotice',
					type: 'boolean',
					default: true,
					description: 'Bật (mặc định): ngoài việc tự gửi Telegram, kết quả của node còn có thêm các mục notice = true / text (tin đã dựng sẵn, dạng HTML) ở cuối để nối sang kênh khác (Zalo, email...). Các mục kết quả khác giữ nguyên nên workflow cũ không bị ảnh hưởng. Tắt nếu không cần',
				},
			],
		};

		this.methods = {
			loadOptions: {
				async getExcludableAccounts() {
					return personalAccountIds().map((u) => { const s = loadSessionFor(u) || {}; return { name: (s.name || '(không tên)') + ' _ ' + u, value: u }; });
				},
				async getAccounts() {
					let postAs = 'page';
					try { postAs = this.getCurrentNodeParameter('postAs') || 'page'; } catch (e) { /* bỏ qua */ }
					if (postAs !== 'personal') return accountOptions({ fromInput: true, all: true });
					// quyền cá nhân: chọn một nick, hoặc xoay vòng giữa mọi tài khoản cá nhân đã lưu
					const items = accountOptions({});
					const n = personalAccountIds().length;
					if (n && items.length && items[0].value !== '') items.unshift({ name: '⭐ Tất cả tài khoản cá nhân đã lưu (' + n + ')', value: ALL_ACCOUNTS, description: 'Xoay vòng giữa các tài khoản cá nhân, tự bỏ tài khoản đã chết hoặc đang bị Facebook giới hạn đăng' });
					return items;
				},
				async getManagedPages() {
					const uid = String(this.getCurrentNodeParameter('account') || '').trim();
					const s = uid && loadSessionFor(uid);
					if (!s) return [{ name: '(Chọn Tài Khoản trước)', value: '' }];
					try {
						const pages = await listAdminPages(s.cookie, s.userAgent);
						return pages.length ? pages.map((p) => ({ name: labelPageName(p.name, isNoAccess(uid, p.id)), value: p.id })) : [{ name: '(Không tìm thấy Page nào)', value: '' }];
					} catch (e) {
						return [{ name: '(Lỗi load Page: ' + e.message.slice(0, 60) + ')', value: '' }];
					}
				},
			},
		};
	}

	async execute() {
		const items = this.getInputData();
		const node = this.getNode();
		const t0 = Date.now();
		const log = (m) => console.log('[FB-AutoPost] +' + (Date.now() - t0) + 'ms ' + m);
		const P = (name, dflt, i = 0) => this.getNodeParameter(name, i, dflt);
		// Workflow đang chạy: tên HIỆN TẠI (đổi tên workflow thì tin tự cập nhật) + link mở đúng lần chạy này
		const wfMeta = () => {
			try {
				const w = this.getWorkflow() || {};
				const base = String(this.getInstanceBaseUrl() || '').replace(/\/+$/, '');
				let exec = '';
				try { exec = String(this.getExecutionId() || ''); } catch (e) { /* bỏ qua */ }
				return { name: w.name || '', url: base && w.id ? base + '/workflow/' + w.id + (exec ? '/executions/' + exec : '') : '' };
			} catch (e) { return { name: '', url: '' }; }
		};

		try {
			const uid = String(P('account', '') || '').trim();
			const accountFromInput = uid === FROM_INPUT; // mỗi Page dùng phiên của tài khoản quản lý nó
			const allAccounts = uid === ALL_ACCOUNTS; // Nguồn Page = Tất Cả Page, gom Page của mọi tài khoản
			const excludedUids = allAccounts ? parseAccountList(P('excludeAccounts', [])) : []; // tài khoản NGOẠI TRỪ
			const needSession = !accountFromInput && !allAccounts;
			const s = needSession ? uid && loadSessionFor(uid) : null;
			if (needSession && !s) throw new NodeOperationError(node, 'Chưa có phiên cho tài khoản đã chọn. Chạy node Đăng Nhập trước.');

			const text = String(P('text', '') || '').trim();
			if (!text) throw new NodeOperationError(node, 'Nội dung bài viết đang trống.');
			// Ảnh: cả danh sách gốc (imagePool) để tính mã bài — KHÔNG đổi theo lần bốc ngẫu nhiên, nếu không mỗi lượt ra một mã bài khác và chống đăng trùng mất tác dụng.
			// Bộ ảnh thật sự đăng được chọn riêng cho từng Page (trong processPage).
			const imagePool = parseImageUrls(P('imageUrls', ''));
			const maxImages = normalizeMaxImages(P('maxImages', 0));
			const randomImages = !!P('randomImages', false);
			if (!maxImages && imagePool.length > FB_MAX_IMAGES) throw new NodeOperationError(node, tooManyMessage(imagePool.length));
			const postKey = String(P('postKey', '') || '').trim() || 'h:' + crypto.createHash('sha1').update(text + '|' + imagePool.join(',')).digest('hex').slice(0, 16);

			const include = parseKeywords(P('groupKeywords', ''));
			const exclude = parseKeywords(P('groupExclude', ''));
			const maxGroups = Math.floor(clamp(P('maxGroups', 10), 1, 10, 10));
			const cooldownMs = clamp(P('cooldownDays', 3), 0, 60, 3) * 86400000;
			const groupCooldownMs = clamp(P('groupCooldownDays', 1), 0, 30, 1) * 86400000;
			const dryRun = !!P('dryRun', true);
			const timeBudget = clamp(P('timeBudget', 240), 30, 3600, 240);
			const dMin = clamp(P('delayMin', 30), 0, 600, 30);
			const dMax = clamp(P('delayMax', 90), 0, 600, 90);
			const debug = !!P('debug', false);
			const buildNotice = !!P('buildNotice', true); // mặc định BẬT: thêm mục tin (notice) ở cuối kết quả để nối sang kênh khác (các mục kết quả khác không đổi)
			const tgs = await telegramState(this, 0, true, TG_TOGGLE); // Telegram tự gửi: nút bật + credential + Chat ID (mặc định BẬT như node Đăng nhập; chưa cấu hình thì kết quả ghi rõ lý do, không gửi)
			const wantNotice = buildNotice || !!tgs.tg;
			let postLabel = '';
			let videoCount = 0;
			if (wantNotice) {
				postLabel = String(P('postLabel', '') || '').trim() || postKey; // không điền thì dùng mã bài để dòng "ID bài (mongo)" luôn có
				videoCount = Math.max(0, Math.floor(Number(P('videoCount', 0)) || 0));
				if (!videoCount) { // tự đếm link video đính trong nội dung sau dòng "🎬 Xem video:" (do node Code "Chuẩn bị nội dung" thêm)
					const tail = text.split('🎬 Xem video:').slice(1).join('\n');
					videoCount = (tail.match(/https?:\/\/\S+/g) || []).length;
				}
			}
			const maxActiveDays = clamp(P('maxActiveDays', 3), 0, 60, 3);
			const pauseHours = clamp(P('restrictPauseHours', 48), 0, 720, 48);
			// ---- Giới hạn theo NGÀY (24 giờ trượt); 0 = tắt ----
			const capActor = Math.floor(clamp(P('maxPerDayActor', 0), 0, 1000, 0));
			const capAccount = Math.floor(clamp(P('maxPerDayAccount', 0), 0, 5000, 0));
			const dailyOn = capActor > 0 || capAccount > 0;
			const dailyInfo = { action: 'post', caps: { actor: capActor, account: capAccount }, capped: [], usage: [] };
			const cappedIds = []; // người đã đủ hạn mức (vẫn tính vào tổng số của bài để bài không hoàn tất sớm)
			const accOfActor = (p) => p.account || (/^\d{5,}$/.test(String(uid)) ? String(uid) : '');
			const quotaOf = (p) => readQuota({ action: 'post', actorId: p.id, accountUid: accOfActor(p), capActor, capAccount });
			const whoOf = (p) => (personal ? p.account_name || p.name || p.id : p.name || p.id);
			const accNameOf = (p) => { const sx = accOfActor(p) ? loadSessionFor(accOfActor(p)) : null; return (sx && sx.name) || p.account_name || ''; };
			const cappedEntry = (p, q) => ({ who: whoOf(p), id: p.id, personal, scope: q.limitedBy, used: q.limitedBy === 'account' ? q.usedAccount : q.usedActor, cap: q.limitedBy === 'account' ? capAccount : capActor, ...(q.limitedBy === 'account' ? { account_name: accNameOf(p), account_uid: accOfActor(p) } : {}) });
			const usageEntry = (p, q) => ({ who: whoOf(p), id: p.id, actor_used: q.usedActor, actor_cap: capActor, account_used: q.usedAccount, account_cap: capAccount, account_name: accNameOf(p), account_uid: accOfActor(p) });
			const dropCapped = (list) => { for (let i = list.length - 1; i >= 0; i--) { const q = quotaOf(list[i]); if (q.remaining <= 0) { dailyInfo.capped.unshift(cappedEntry(list[i], q)); cappedIds.push(list[i].id); list.splice(i, 1); } } };
			let allActorIds = [];
			const progressEvents = [];

			// ---- Đăng bằng quyền nào ----
			const personal = String(P('postAs', 'page')) === 'personal';
			if (accountFromInput && (personal || String(P('pageSource', 'fromInput')) !== 'fromInput')) throw new NodeOperationError(node, 'Tài Khoản "Theo từng Page" chỉ dùng được với quyền Page và Nguồn Page là "Nhiều Page Từ Item Đầu Vào".');

			if (allAccounts && !personal && String(P('pageSource', 'fromInput')) !== 'all') throw new NodeOperationError(node, 'Tài Khoản "Tất cả" chỉ dùng được với quyền cá nhân, hoặc quyền Page với Nguồn Page là "Tất Cả Page".');

			// ---- Danh sách Page (hoặc nick cá nhân) cần thử, theo thứ tự ----
			const fromInput = !personal && String(P('pageSource', 'fromInput')) === 'fromInput';
			const fromAll = !personal && String(P('pageSource', 'fromInput')) === 'all'; // node tự lấy Page, loại Page chỉ có Meta Business Suite
			let candidates;
			let rotation = null;
			let pagesPerRun = 1;
			const pausedIds = []; // Page đang tạm dừng (vẫn tính vào tổng số Page của bài để bài không hoàn tất sớm)
			if (fromInput || fromAll) {
				let list = [];
				const seen = new Set();
				let accSkipped = [];
				let accErrors = [];
				if (fromAll) {
					const r = await resolveAllPages({
						uid, session: s, include: String(P('pageKeywords', '') || ''), exclude: String(P('pageExcludeKeywords', '') || ''),
						checkAccess: !!P('checkAccess', true), force: !!P('forceAccess', false), skipDead: !!P('skipDeadAccounts', true), priority: parseAccountPriority(P('accountPriority', '')), excludeAccounts: excludedUids,
					});
					list = r.list; accSkipped = r.skipped; accErrors = r.errors;
					if (!list.length) throw new NodeOperationError(node, noPagesMessage(accSkipped, accErrors));
				}
				for (let i = 0; fromInput && i < items.length; i++) {
					const id = String(P('inputPageId', '', i) || '').trim();
					if (!/^\d{5,}$/.test(id) || seen.has(id)) continue;
					const entry = { id, name: String(P('inputPageName', '', i) || '').trim() };
					if (accountFromInput) {
						const acc = String(P('inputAccountId', '', i) || '').trim();
						const st = accountUsable(acc);
						if (!st.ok) { accSkipped.push({ page_id: id, account_uid: acc, reason: st.reason }); continue; } // tài khoản chưa có phiên / đã chết: bỏ Page này, các Page khác vẫn chạy
						entry.account = acc;
						entry.account_name = st.session.name || '';
					}
					// Page chỉ có quyền Meta Business Suite (không hành động như Page được): bỏ qua, không thử để khỏi lỗi
					const accKey = accountFromInput ? entry.account : uid;
					const itemAccess = items[i] && items[i].json && items[i].json.page_access;
					if (itemAccess === 'no_fb_access' || isNoAccess(accKey, id)) { accSkipped.push({ page_id: id, account_uid: accKey, reason: 'chỉ có quyền Meta Business Suite' }); continue; }
					seen.add(id);
					list.push(entry);
				}
				// Page đang bị Facebook giới hạn đăng: tạm dừng, không thử lại (thử dồn dập có thể làm tình trạng xấu hơn). "Kiểm Tra Lại Toàn Bộ" bỏ qua việc tạm dừng.
				if (list.length && !P('forceAccess', false)) {
					const kept = [];
					for (const p of list) {
						const b = getActorBlock(p.id);
						if (b) { pausedIds.push(p.id); accSkipped.push({ page_id: p.id, ...(p.name ? { page_name: p.name } : {}), ...(p.account ? { account_uid: p.account } : {}), kind: 'paused', until: b.until, reason: 'Facebook đang giới hạn đăng, tạm dừng đến ' + b.until }); }
						else kept.push(p);
					}
					list = kept;
				}
				if (!list.length && pausedIds.length) throw new NodeOperationError(node, 'Không có Page nào dùng được: ' + pausedIds.length + ' Page đang tạm dừng vì Facebook giới hạn quyền đăng (thường vài ngày). Muốn thử lại ngay: bật "Kiểm Tra Lại Toàn Bộ" hoặc đặt "Tạm Dừng Page Bị Facebook Giới Hạn" = 0.');
				if (fromInput && !list.length && accSkipped.length) throw new NodeOperationError(node, 'Không có Page nào dùng được: ' + accSkipped.length + ' Page bị bỏ qua (' + [...new Set(accSkipped.map((x) => x.account_uid + ' ' + x.reason))].join('; ') + '). ' + (accSkipped.some((x) => /Meta Business Suite/.test(x.reason)) ? 'Page chỉ có quyền Meta Business Suite không dùng được cho thao tác quyền Page: hãy cấp "Truy cập Facebook" cho nick trên Page, hoặc dùng nick khác.' : 'Hãy gửi lại phiên từ extension.'));
				if (fromInput && !list.length) {
					const up = items.map((it) => it && it.json).find((j) => j && j.success === false && j.error);
					if (up) throw new NodeOperationError(node, 'Node phía trước báo lỗi: ' + up.error);
					throw new NodeOperationError(node, 'Không có item Page hợp lệ ở đầu vào (cần trường id là ID Page). Nối node "Danh Sách Fanpage Admin" vào trước node này.');
				}
				if (dailyOn) dropCapped(list); // bỏ người đã đủ hạn mức NGAY TRƯỚC khi xoay vòng (nếu không con trỏ sẽ kẹt ở người đã đủ)
				pagesPerRun = Math.floor(clamp(P('pagesPerRun', 1), 1, 3, 1));
				const maxTried = Math.floor(clamp(P('maxPagesTried', 3), 1, 10, 3));
				const rotate = !!P('rotate', true);
				const key = String(P('rotationKey', 'wf-dang-bai') || '').trim() || 'wf-dang-bai';
				const cur = rotate ? readCursor(key) : null;
				const twoLevel = list.some((p) => p.account) && new Set(list.map((p) => p.account)).size >= 2; // từ 2 tài khoản trở lên: xoay tài khoản rồi mới tới Page
				const take = Math.min(maxTried, list.length);
				const ordered = twoLevel
					? orderTwoLevel(list.map((p) => ({ id: p.id, account: p.account })), cur).slice(0, take).map((x) => x.id)
					: pickRotation(sortIds(list.map((p) => p.id)), cur && cur.lastPageId, take);
				candidates = ordered.map((id) => list.find((p) => p.id === id));
				allActorIds = list.map((p) => p.id).concat(pausedIds, cappedIds);
				rotation = { key, mode: twoLevel ? 'account_page' : 'page', enabled: rotate, total_pages: list.length, last_page_before: cur ? cur.lastPageId : null, candidates: ordered, advanced: false };
				if (accSkipped.length) rotation.skipped_pages = accSkipped;
				if (accErrors.length) rotation.account_errors = accErrors;
				if (list.some((p) => p.account)) { rotation.accounts = new Set(list.map((p) => p.account)).size; if (twoLevel) rotation.last_account_before = cur ? cur.lastAccountId : null; }
			} else if (personal && allAccounts) {
				// Quyền cá nhân, TẤT CẢ tài khoản: xoay vòng giữa các tài khoản cá nhân (bỏ tài khoản chưa có phiên / đã chết / đang tạm dừng vì Facebook giới hạn)
				const list = [];
				const accSkipped = [];
				const ignorePause = !!P('forceAccess', false);
				for (const a of personalAccountIds()) {
					if (excludedUids.includes(a)) { const sx = loadSessionFor(a) || {}; accSkipped.push({ account_uid: a, account_name: sx.name || '', personal: true, kind: 'excluded', reason: 'ngoại trừ theo cấu hình' }); continue; }
					const st = accountUsable(a);
					if (!st.ok) { accSkipped.push({ account_uid: a, personal: true, reason: st.reason }); continue; }
					const cu = /(?:^|;\s*)c_user=(\d+)/.exec(String(st.session.cookie || ''));
					if (!cu) { accSkipped.push({ account_uid: a, personal: true, reason: 'không đọc được c_user trong cookie' }); continue; }
					const nm = st.session.name || '';
					const entry = { id: cu[1], name: 'Nick cá nhân' + (nm ? ' (' + nm + ')' : ''), account: a, account_name: nm };
					const b = ignorePause ? null : getActorBlock(entry.id);
					if (b) { pausedIds.push(entry.id); accSkipped.push({ page_id: entry.id, account_uid: a, account_name: nm, personal: true, kind: 'paused', until: b.until, reason: 'Facebook đang giới hạn đăng, tạm dừng đến ' + b.until }); continue; }
					list.push(entry);
				}
				if (!list.length) throw new NodeOperationError(node, 'Không có tài khoản cá nhân nào dùng được' + (accSkipped.length ? ' (' + [...new Set(accSkipped.map((x) => x.account_uid + ': ' + (x.kind === 'paused' ? 'tạm dừng vì Facebook giới hạn đăng' : x.kind === 'excluded' ? 'đã loại trừ' : x.reason)))].join('; ') + ')' : '') + '. Chạy node Đăng Nhập / Giữ Phiên trước' + (pausedIds.length ? ', hoặc bật "Bỏ Qua Việc Tạm Dừng Tài Khoản" để thử lại ngay' : '') + '.');
				if (dailyOn) dropCapped(list); // bỏ tài khoản đã đủ hạn mức trước khi xoay vòng
				pagesPerRun = Math.floor(clamp(P('accountsPerRun', 1), 1, 5, 1));
				const key = String(P('rotationKey', 'wf-dang-bai') || '').trim() || 'wf-dang-bai';
				const cur = readCursor(key);
				const ordered = pickRotation(sortIds(list.map((p) => p.id)), cur && cur.lastPageId, list.length); // thử lần lượt tới khi đủ số tài khoản đã đăng được
				candidates = ordered.map((id) => list.find((p) => p.id === id));
				allActorIds = list.map((p) => p.id).concat(pausedIds, cappedIds);
				rotation = { key, mode: 'account', actor: 'personal', enabled: true, total_pages: list.length, total_accounts: list.length, accounts: list.length, last_page_before: cur ? cur.lastPageId : null, candidates: ordered, advanced: false };
				if (accSkipped.length) rotation.skipped_pages = accSkipped;
			} else if (personal) {
				// Nick cá nhân = c_user trong cookie của Tài Khoản đã chọn (kể cả khi đó là phiên của một Page)
				const m = /(?:^|;\s*)c_user=(\d+)/.exec(String(s.cookie || ''));
				if (!m) throw new NodeOperationError(node, 'Không đọc được c_user trong cookie của tài khoản đã chọn, chưa thể đăng bằng quyền cá nhân.');
				candidates = [{ id: m[1], name: 'Nick cá nhân' + (!s.pageActorId && s.name ? ' (' + s.name + ')' : '') }];
			} else {
				const id = String(P('pageActorId', '') || '').trim();
				if (!id) throw new NodeOperationError(node, 'Chưa chọn Page đăng bài.');
				candidates = [{ id, name: '' }];
			}

			if (!allActorIds.length) allActorIds = candidates.map((c) => c.id);

			// ---- Xử lý một Page: lấy nhóm -> chọn nhóm -> (đăng) -> ghi lịch sử ----
			const processPage = async (page, maxForPage = maxGroups) => {
				const ps = page.account ? loadSessionFor(page.account) : s; // phiên của tài khoản quản lý Page này
				if (!ps) throw new NodeOperationError(node, 'Tài khoản ' + page.account + ' không còn phiên.');
				const imageUrls = pickImages(imagePool, { max: maxImages, random: randomImages }); // bộ ảnh của Page này
				const base = { page_id: page.id, ...(page.name ? { page_name: page.name } : {}), ...(page.account ? { account_uid: page.account, ...(page.account_name ? { account_name: page.account_name } : {}) } : {}), acting_as: personal ? 'personal' : 'page', post_key: postKey, dry_run: dryRun, image_count: imageUrls.length, ...(imagePool.length > imageUrls.length ? { image_pool: imagePool.length } : {}), ...(debug ? { images_used: imageUrls } : {}) };
				// Quyền cá nhân: danh sách nhóm của CHÍNH NICK (không i_user); quyền Page: nhóm của Page đó
				const joined = (await fetchPageGroups(ps.cookie, ps.userAgent, personal ? null : page.id)).map((g) => ({ id: g.id, name: g.name }));
				try { actorStats.record(page.id, { groups: joined.length, kind: personal ? 'personal' : 'page', account: page.account || uid }); } catch (e) { /* số liệu phụ cho báo cáo: không được làm hỏng việc đăng */ }
				const table = nodeStore.getNamespace(NS, {}); // kho không đọc được => lỗi, KHÔNG đăng (tránh đăng trùng)
				const plan = planTargets({ groups: joined, table, pageId: page.id, postKey, nowMs: Date.now(), cooldownMs, groupCooldownMs, include, exclude, max: maxForPage });
				const stats = { joined_groups_total: joined.length, eligible_total: plan.eligible_total, skipped: plan.skipped };

				if (!plan.targets.length) {
					if (!dryRun) progressEvents.push({ page_id: page.id, exhausted: true, posted_groups: 0 });
					return { ...base, success: true, status: 'no_eligible_groups', ...stats };
				}
				const mainPlan = plan.targets[0];
				const crossPlan = plan.targets.slice(1);
				if (dryRun) {
					return { ...base, success: true, status: 'dry_run', main_group: { id: mainPlan.id, name: mainPlan.name }, crosspost_groups: crossPlan.map((g) => ({ id: g.id, name: g.name })), groups_count: plan.targets.length, ...stats };
				}

				// Giữ chỗ nguyên tử ngay trước khi đăng: lượt chạy khác chạy trùng sẽ thấy và bỏ qua
				const accepted = claimGroups(page, plan.targets, postKey, cooldownMs, groupCooldownMs);
				if (!accepted.length) return { ...base, success: true, status: 'no_eligible_groups', ...stats, skipped: { ...plan.skipped, in_progress: plan.targets.length } };
				const mainG = accepted[0];
				const crossG = accepted.slice(1);

				let res;
				try {
					res = await createGroupPost({
						cookie: ps.cookie, userAgent: ps.userAgent, mainGroupId: mainG.id, pageActorId: page.id, text,
						crosspostGroupIds: crossG.map((g) => g.id), imageUrls, requireAllPhotos: imageUrls.length > 0, actAsPersonal: personal,
					});
				} catch (e) {
					res = { hasErrors: true, errors: [{ message: e.message }], postId: null, photoIds: [], photoErrors: [], raw: '' };
				}

				const errList = (res.errors || []).map(describeFbError).sort((a, b) => errorRank(b) - errorRank(a)).slice(0, 3).map((d) => ({ severity: d.severity, code: d.code, message: d.text.slice(0, 300) })); // lỗi nặng nhất đứng đầu, kèm lời giải thích của Facebook
				const pendingInRaw = /pending_posts/.test(res.raw || '');
				let outcome;
				if (res.hasErrors) {
					const mainErr = pickMainError(res.errors); // KHÔNG lấy dòng đầu: các WARNING "missing_required_variable_value" xuất hiện cả ở bài đăng thành công
					const cls = classifyPostError(mainErr, Date.now()); // restriction: Facebook giới hạn cả Page/nick; no_permission: không được đăng trong nhóm này; other
					outcome = { status: 'error', error: (mainErr && mainErr.text) || 'Facebook báo lỗi', restricted: cls.kind === 'restriction', errorKind: cls.kind, restrictUntilMs: cls.untilMs || null, fb_raw: mainErr ? mainErr.raw : '', fb_code: mainErr ? mainErr.code : '' };
				}
				else if (pendingInRaw) outcome = { status: 'pending_approval', postId: res.postId || undefined }; // chờ admin duyệt (có thể không kèm mã bài)
				else if (!res.postId) outcome = { status: 'unknown' }; // không thấy mã bài: coi như đã đăng để khỏi đăng trùng
				else outcome = { status: 'posted', postId: res.postId };

				// Chẩn đoán: khi Facebook không trả mã bài (unknown) hoặc báo lỗi, giữ lại cảnh báo + phần đầu phản hồi thô để biết lý do
				const diag = (res.errors || []).slice(0, 5).map((e) => ({
					severity: e.severity || '',
					message: String((e && (e.message || e.summary || e.description)) || '').slice(0, 300),
					...(e && e.code !== undefined ? { code: e.code } : {}),
				}));
				const result = {
					...base,
					success: outcome.status !== 'error',
					status: outcome.status,
					main_group: { id: mainG.id, name: mainG.name },
					crosspost_groups: crossG.map((g) => ({ id: g.id, name: g.name })),
					groups_count: accepted.length,
					post_id: outcome.postId || null,
					...(outcome.postId ? { post_url: 'https://www.facebook.com/groups/' + mainG.id + (outcome.status === 'pending_approval' ? '/pending_posts/' : '/permalink/') + outcome.postId + '/' } : {}), // bài chờ duyệt: trang "bài đang chờ duyệt" (permalink chưa xem được)
					photo_count: (res.photoIds || []).length,
					photo_errors: res.photoErrors || [],
					...stats,
				};
				if (!dryRun && !personal && outcome.status !== 'error') recordOutcome(page.account || uid, page.id, true); // đăng được => chắc chắn hành động được như Page
				let hint = '';
				if (outcome.status === 'error') {
					if (outcome.restricted) {
						// Facebook GIỚI HẠN quyền đăng (bảo mật): KHÔNG phải lỗi quyền Page, nên không ghi nhớ "không có quyền"; tạm dừng Page để khỏi thử lại dồn dập
						result.restricted = true;
						result.fb_reason = outcome.error;
						if (!dryRun && (!personal || allAccounts) && pauseHours > 0) { // Page, hoặc tài khoản cá nhân khi xoay vòng nhiều tài khoản (một nick duy nhất thì không tạm dừng, vì sẽ chặn hẳn việc đăng)
							// Facebook ghi rõ "đến <ngày giờ>" thì dừng đến đúng lúc đó (tối đa 14 ngày rồi thử lại một lần); không thì pauseHours giờ, tái phạm thì tăng gấp đôi
							const nowMs = Date.now();
							const untilMs = outcome.restrictUntilMs ? Math.min(outcome.restrictUntilMs + 30 * 60000, nowMs + 14 * 86400000) : undefined;
							result.pause_until = blockActor(page.id, pauseHours, { reason: outcome.error, code: outcome.fb_code, untilMs }, nowMs);
							result.pause_hours = Math.round((Date.parse(result.pause_until) - nowMs) / 3600000);
							hint = ' → Facebook đang giới hạn quyền đăng; tạm dừng ' + (personal ? 'tài khoản' : 'Page') + ' này ' + result.pause_hours + ' giờ';
						} else hint = ' → Facebook đang giới hạn quyền đăng';
					} else if (outcome.errorKind === 'no_permission') {
						// Facebook không cho đăng vào NHÓM CHÍNH này: nghỉ nhóm đó 30 ngày; các nhóm phụ chưa hề được thử nên không bị phạt, lượt sau chọn nhóm khác
						result.group_blocked = { id: mainG.id, name: mainG.name, days: 30 };
						hint = ' → nhóm "' + (mainG.name || mainG.id) + '" không cho đăng: bỏ qua nhóm này 30 ngày, các nhóm khác không bị ảnh hưởng';
					} else if (!dryRun && !personal && ACTOR_ERROR_RE.test(String(outcome.fb_raw || '') + ' ' + String(outcome.error || ''))) {
						// Lỗi giống lỗi quyền: XÁC NHẬN bằng cách đọc danh tính thật trước khi kết luận (cùng thông báo này còn là cảnh báo vô hại ở bài đăng thành công)
						let verdict = 'unknown';
						try {
							const acc = page.account || uid;
							const chk = await resolveAccess(new Map([[page.id, [{ uid: acc, session: ps }]]]), { force: true });
							const e = chk.result.get(accessKey(acc, page.id));
							verdict = e ? e.status : 'unknown';
						} catch (e) { verdict = 'unknown'; }
						result.access_check = verdict;
						if (verdict === 'no_fb_access') hint = actorErrorHint(page.account_name);
						else if (verdict === 'ok') hint = ' (đã kiểm tra lại: nick vẫn có quyền Page này, lỗi nhiều khả năng do nhóm hoặc nội dung bài chứ không phải do quyền)';
					}
				}
				if (outcome.error) result.error = outcome.error + hint; // gợi ý chỉ nằm trong kết quả hiển thị, lịch sử vẫn lưu lỗi gốc
				if (outcome.status === 'unknown' || outcome.status === 'error') {
					result.http_status = res.httpStatus;
					result.warnings = diag;
					result.raw_response_snippet = String(res.raw || '').slice(0, 1500);
				}
				// Không phải "đã đăng bình thường" (hoặc đang bật debug): kèm lỗi và phản hồi thô của Facebook để chẩn đoán
				if (outcome.status !== 'posted' || debug) { result.errors = errList; result.raw_response_snippet = String(res.raw || '').slice(0, 2000); }
				if (outcome.status !== 'error') progressEvents.push({ page_id: page.id, exhausted: plan.eligible_total - accepted.length <= 0, posted_groups: accepted.length });
				try {
					recordResults(page, accepted, postKey, outcome, mainG.id);
					logRun({ post_key: postKey, acting_as: personal ? 'personal' : 'page', page_id: page.id, page_name: page.name || '', status: outcome.status, main_group_id: mainG.id, main_group_name: mainG.name, crosspost_ids: crossG.map((g) => g.id), groups_count: accepted.length, post_id: outcome.postId || null, photo_count: result.photo_count, error: outcome.error || '', ...(result.warnings ? { warnings: result.warnings.map((w) => w.message).filter(Boolean).join(' | ').slice(0, 300) } : {}) });
				} catch (e) {
					result.store_warning = 'Đã xử lý nhưng không ghi được lịch sử: ' + e.message + ' — lượt sau có thể đăng trùng.';
				}
				return result;
			};

			// ---- Vòng lặp qua các Page ----
			const out = [];
			let posted = 0;
			let lastTried = null;
			const triedPairs = [];
			let skippedForTime = 0;
			for (let idx = 0; idx < candidates.length && posted < pagesPerRun; idx++) {
				const page = candidates[idx];
				let maxForPage = maxGroups; // trần số nhóm của người này trong lượt: nhỏ hơn maxGroups nếu hạn mức ngày sắp cạn
				if (dailyOn) {
					const q = quotaOf(page);
					if (q.remaining <= 0) { dailyInfo.capped.push(cappedEntry(page, q)); log('đủ hạn mức ngày: bỏ ' + whoOf(page)); continue; } // kiểm tra lại: hạn mức TÀI KHOẢN có thể vừa cạn ở Page trước
					maxForPage = Math.max(1, Math.min(maxGroups, q.remaining));
				}
				if (idx > 0 && timeBudget - (Date.now() - t0) / 1000 < 45) { skippedForTime = candidates.length - idx; log('hết ngân sách thời gian'); break; }
				lastTried = page.id;
				triedPairs.push({ id: page.id, account: page.account });
				let r;
				try {
					r = await processPage(page, maxForPage);
				} catch (e) {
					if (!fromInput && !fromAll) throw e;
					log('LỖI Page ' + page.id + ': ' + e.message);
					r = { success: false, page_id: page.id, ...(page.name ? { page_name: page.name } : {}), ...(page.account ? { account_uid: page.account, ...(page.account_name ? { account_name: page.account_name } : {}) } : {}), acting_as: personal ? 'personal' : 'page', post_key: postKey, status: 'page_error', page_error: String(e.message || e).slice(0, 400) };
				}
				if (dailyOn && (POSTED.has(r.status) || r.status === 'dry_run')) { // ghi hạn mức (chỉ khi đăng THẬT) và lấy số đã dùng để báo
					if (!dryRun && r.status !== 'dry_run') addUsage({ action: 'post', actorId: page.id, accountUid: accOfActor(page), n: r.groups_count });
					dailyInfo.usage.push(usageEntry(page, quotaOf(page)));
				}
				out.push({ json: r });
				log('Page ' + page.id + ' => ' + r.status);
				if (POSTED.has(r.status) || r.status === 'dry_run') {
					posted++;
					if (!dryRun && posted < pagesPerRun && idx < candidates.length - 1) {
						const d = dMin + Math.random() * Math.max(0, dMax - dMin);
						if (timeBudget - (Date.now() - t0) / 1000 - d < 45) break;
						await sleep(d * 1000);
					}
				}
			}

			if (rotation && rotation.enabled && lastTried && !dryRun) {
				if (rotation.mode === 'account_page') { advanceTwoLevel(rotation.key, triedPairs); rotation.last_account_after = triedPairs[triedPairs.length - 1].account; }
				else writeCursor(rotation.key, lastTried);
				rotation.advanced = true;
				rotation.last_page_after = lastTried;
			}
			// ---- Tiến độ bài trong hàng đợi: workflow dùng kết quả này để đánh dấu bài đã hoàn tất ----
			let queue;
			try {
				// Tiến độ tách riêng theo loại người đăng: nhóm Page và nhóm cá nhân có tổng/số đã hết nhóm riêng (lịch sử chống đăng trùng vẫn DÙNG CHUNG theo mã bài)
				const progressKey = personal ? postKey + '#ca-nhan' : postKey;
				queue = dryRun ? readProgress({ postKey: progressKey, actorIds: allActorIds, maxActiveDays }) : updateProgress({ postKey: progressKey, actorIds: allActorIds, events: progressEvents, maxActiveDays });
			} catch (e) {
				queue = { post_complete: false, complete_reason: '', queue_warning: 'Không ghi được tiến độ bài: ' + e.message };
			}
			out.push({ json: { queue: true, post_key: postKey, dry_run: dryRun, ...(personal ? { actor: 'personal' } : {}), ...queue } });
			if (debug) out.push({ json: { debug: true, ...(dailyOn ? { daily: dailyInfo } : {}), rotation: rotation || undefined, pages_skipped_for_time: skippedForTime || undefined, post_key: postKey, duration_ms: Date.now() - t0 } });
			// Dọn dẹp dữ liệu cũ (tối đa 24 giờ một lần, chỉ khi chạy thật); lỗi dọn dẹp không ảnh hưởng kết quả
			if (!dryRun) { try { housekeeping.maybeRun(); } catch (e) { /* bỏ qua */ } }
			// Tin theo mẫu chung: (1) tự gửi Telegram nếu bật, (2) xuất thêm mục { notice: true, text, parse_mode: 'HTML' } nếu bật
			if (wantNotice) {
				const results = out.map((o) => o.json);
				const parts = formatPostNotice({
					results, queue: results.find((r) => r.queue), rotation, daily: dailyOn ? dailyInfo : undefined, workflow: wfMeta(), postLabel, videoCount,
					account: s ? { name: s.name, uid } : null, atMs: Date.now(), durationMs: Date.now() - t0,
				});
				if (buildNotice) parts.forEach((text, i) => out.push({ json: { notice: true, parse_mode: 'HTML', part: i + 1, parts: parts.length, text } }));
				if (tgs.tg) out.push({ json: { telegram: true, state: tgs.state, ...(await sendTelegramParts(tgs.tg, parts)) } }); // gửi lỗi KHÔNG làm hỏng việc đăng bài; kết quả ghi rõ lý do
			}
			if (tgs.state !== 'tắt' && !tgs.tg) out.push({ json: { telegram: true, sent: 0, state: tgs.state } }); // bật nhưng thiếu cấu hình: nói rõ vì sao không gửi
			{ const rs = out.map((o) => o.json); activity.record(this, activity.fromPost({ results: rs, queue: rs.find((r) => r.queue), daily: dailyOn ? dailyInfo : undefined, rotation, dryRun, postLabel, personal })); }
			return [out];
		} catch (error) {
			log('LỖI: ' + error.message);
			try { activity.record(this, activity.fromPost({ results: [], fatal: error.message, personal: String(this.getNodeParameter('postAs', 0, 'page')) === 'personal', dryRun: !!this.getNodeParameter('dryRun', 0, true), postLabel: String(this.getNodeParameter('postLabel', 0, '') || '') })); } catch (e) { /* bỏ qua */ }
			const failItems = [{ json: { success: false, error: error.message } }];
			const keepGoing = this.continueOnFail();
			try { // lỗi toàn lượt: vẫn báo (Telegram tự gửi, kể cả khi node không đặt "tiếp tục khi lỗi"); mục tin chỉ xuất khi tiếp tục chạy
				const tgsF = await telegramState(this, 0, true, TG_TOGGLE);
				const buildF = !!this.getNodeParameter('buildNotice', 0, true);
				if (buildF || tgsF.tg) {
					const parts = formatPostNotice({
						results: [], failures: [error.message], workflow: wfMeta(), postLabel: String(this.getNodeParameter('postLabel', 0, '') || '').trim() || String(this.getNodeParameter('postKey', 0, '') || '').trim(),
						atMs: Date.now(), durationMs: Date.now() - t0,
					});
					if (buildF && keepGoing) parts.forEach((text, i) => failItems.push({ json: { notice: true, parse_mode: 'HTML', part: i + 1, parts: parts.length, text } }));
					if (tgsF.tg) { const st = await sendTelegramParts(tgsF.tg, parts); if (keepGoing) failItems.push({ json: { telegram: true, state: tgsF.state, ...st } }); }
				}
				if (tgsF.state !== 'tắt' && !tgsF.tg && keepGoing) failItems.push({ json: { telegram: true, sent: 0, state: tgsF.state } });
			} catch (e) { /* không dựng/gửi được tin thì giữ nguyên mục lỗi */ }
			if (keepGoing) return [failItems];
			if (error instanceof NodeOperationError) throw error;
			throw new NodeOperationError(node, error.message);
		}
	}
}

module.exports = { FacebookAutoPost };
