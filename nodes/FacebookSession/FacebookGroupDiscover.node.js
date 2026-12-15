'use strict';
const { NodeOperationError } = require('n8n-workflow');
const { loadSessionFor, listAccounts } = require('./session');
const { fetchManagedPages, buildPageCookie, personalCookie } = require('./fbCompose');
const { resolveAllPages, noPagesMessage } = require('./fbLists');
const {
	parseKeywords,
	matchesKeywords,
	collectSuggestions,
	runJoins,
	fetchFreshTokens,
	withTimeout,
} = require('./fbDiscover');
const { readCursor, writeCursor, sortIds, pickRotation, orderTwoLevel, advanceTwoLevel } = require('./fbRotation');
const { FROM_INPUT, ALL_ACCOUNTS, accountUsable, ACTOR_ERROR_RE, actorErrorHint, personalErrorHint, personalAccountIds, parseAccountPriority, parseAccountList } = require('./fbAccounts');
const { isNoAccess, recordOutcome, labelPageName } = require('./fbPageAccess');
const { formatJoinNotice, summarizeJoin } = require('./fbNotice');
const { TELEGRAM_CREDENTIAL, telegramState, sendTelegramParts, workflowMeta } = require('./fbTelegram');
const { readQuota, addUsage } = require('./fbDailyCap');
const activity = require('./fbActivity'); // nhật ký hoạt động chung: báo cáo ngày đọc từ đây
const { restrictionSignal, blockJoin, getJoinBlock } = require('./fbJoinGuard'); // tạm dừng cả người thực hiện khi Facebook báo lỗi giới hạn liên tiếp
const SEARCH_MOD = require('./fbSearch'); // nguồn nhóm = kết quả tìm kiếm theo từ khóa (dùng cho node Tham Gia Nhóm Theo Từ Khóa)
const TG_TOGGLE = 'Gửi Tin Telegram (Mẫu Chung)'; // tên ô bật/tắt, dùng trong thông báo "chưa cấu hình"

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const { makeGuard } = require('./fbJoinGuard');
const housekeeping = require('./fbHousekeeping');

function vnTime(iso) {
	const d = new Date(new Date(iso).getTime() + 7 * 3600 * 1000);
	const p = (n) => String(n).padStart(2, '0');
	return p(d.getUTCHours()) + ':' + p(d.getUTCMinutes()) + ' ' + p(d.getUTCDate()) + '/' + p(d.getUTCMonth() + 1);
}

const clamp = (v, lo, hi, dflt) => {
	const n = Number(v);
	if (!Number.isFinite(n)) return dflt;
	return Math.min(hi, Math.max(lo, n));
};

// Hai thao tác MỚI (cùng là "lấy gợi ý rồi tham gia", khác nhau ở QUYỀN thực hiện) và ba thao tác cũ (giữ nguyên để workflow đang chạy không hỏng; đều là quyền Page)
const PERSONAL_OP = 'joinSuggestedPersonal';
const PAGE_OP = 'joinSuggestedPage';
const JOIN_OPS = ['join', 'suggestAndJoin', PAGE_OP, PERSONAL_OP];
const SUGGEST_OPS = ['suggest', 'suggestAndJoin', PAGE_OP, PERSONAL_OP];
const PAGE_SUGGEST_OPS = ['suggest', 'suggestAndJoin', PAGE_OP]; // các thao tác có phần chọn Page

class FacebookGroupDiscover {
	constructor() {
		this.description = {
			displayName: 'Facebook - Tham Gia Nhóm Theo Gợi Ý',
			name: 'facebookGroupDiscover',
			icon: 'file:facebook.svg',
			group: ['transform'],
			version: 1,
			description: 'Lấy nhóm Facebook được gợi ý, lọc theo từ khóa tên nhóm và tham gia: bằng quyền TÀI KHOẢN CÁ NHÂN (một hoặc tất cả tài khoản) hoặc bằng quyền PAGE (một Page, nhiều Page, hoặc tất cả Page)',
			defaults: { name: 'Facebook - Tham Gia Nhóm Theo Gợi Ý' },
			inputs: ['main'],
			outputs: ['main'],
			// Telegram dùng credential "Telegram API" có sẵn của n8n (chọn trong node). Thứ tự ô: [Gửi Telegram] -> [Credential] -> [Chat ID]
			credentials: [TELEGRAM_CREDENTIAL],
			properties: [
				{
					displayName: 'Thao Tác',
					name: 'operation',
					type: 'options',
					default: 'suggest',
					options: [
						{ name: 'Tham Gia Nhóm Theo Gợi Ý — Quyền Tài Khoản Cá Nhân', value: PERSONAL_OP, description: 'Lấy nhóm gợi ý của tài khoản cá nhân, lọc theo từ khóa rồi tham gia bằng chính tài khoản đó. Chọn "Tất cả tài khoản cá nhân" để xoay vòng giữa các tài khoản' },
						{ name: 'Tham Gia Nhóm Theo Gợi Ý — Quyền Page', value: PAGE_OP, description: 'Lấy nhóm gợi ý của Page, lọc theo từ khóa rồi tham gia bằng quyền Page. Nguồn Page = "Tất Cả Page" sẽ xoay vòng và tự loại Page chỉ có quyền Meta Business Suite' },
						{ name: 'Lấy Nhóm Gợi Ý (Chỉ Xem, Không Tham Gia)', value: 'suggest', description: 'Chỉ lấy danh sách nhóm gợi ý của Page (có lọc từ khóa), chưa tham gia' },
						{ name: 'Tham Gia Nhóm Theo Danh Sách (Cũ)', value: 'join', description: 'Tham gia các nhóm theo Group ID bằng quyền Page (thường nối sau node Lấy Nhóm Gợi Ý)' },
						{ name: 'Lấy Gợi Ý Rồi Tham Gia — Quyền Page (Cũ)', value: 'suggestAndJoin', description: 'Thao tác cũ, giữ để workflow đang chạy không hỏng. Nên dùng "Tham Gia Nhóm Theo Gợi Ý — Quyền Page"' },
					],
				},
				{
					displayName: 'Tài Khoản',
					name: 'account',
					type: 'options',
					typeOptions: { loadOptionsMethod: 'getAccounts', loadOptionsDependsOn: ['operation', 'pageSource'] },
					default: '',
					description: 'Phiên Facebook đã lưu. Quyền cá nhân: chọn một tài khoản hoặc "Tất cả tài khoản cá nhân" (xoay vòng). Quyền Page: chọn tài khoản quản lý Page; "Tất cả tài khoản" khi Nguồn Page = Tất Cả Page; "Theo từng Page" khi Nguồn Page = Nhiều Page Từ Item Đầu Vào',
				},
				{
					displayName: 'Ngoại Trừ Các Tài Khoản',
					name: 'excludeAccounts',
					type: 'multiOptions',
					typeOptions: { loadOptionsMethod: 'getExcludableAccounts' },
					default: [],
					displayOptions: { show: { account: [ALL_ACCOUNTS] } },
					description: 'Chỉ dùng khi chọn "Tất cả tài khoản": các tài khoản được chọn ở đây sẽ KHÔNG được dùng (không tham gia nhóm, không lấy Page, không gọi Facebook bằng phiên của họ). Để trống = dùng mọi tài khoản (như trước). Loại trừ thắng cả "Thứ Tự Ưu Tiên Tài Khoản"',
				},
				{
					displayName: 'Page Thực Hiện',
					name: 'pageActorId',
					type: 'options',
					typeOptions: { loadOptionsMethod: 'getManagedPages', loadOptionsDependsOn: ['account'] },
					default: '',
					displayOptions: { hide: { operation: [PERSONAL_OP], pageSource: ['fromInput', 'all'] } },
					description: 'Page sẽ tham gia nhóm. Danh sách gợi ý phụ thuộc vào Page này. Page chỉ có quyền Meta Business Suite được ghi nhãn " - Meta Business Suite" (không dùng được)',
				},
				{
					displayName: 'Nguồn Page',
					name: 'pageSource',
					type: 'options',
					default: 'fixed',
					displayOptions: { show: { operation: PAGE_SUGGEST_OPS } },
					options: [
						{ name: 'Một Page Cố Định (Chọn Ở Ô "Page Thực Hiện")', value: 'fixed' },
						{ name: 'Tất Cả Page (Tự Loại Page Chỉ Có Meta Business Suite)', value: 'all', description: 'Node tự lấy danh sách Page của tài khoản đã chọn (hoặc của mọi tài khoản), lọc theo tên Page, bỏ Page chỉ có quyền Meta Business Suite rồi xoay vòng. Không cần node Danh Sách Fanpage Admin' },
						{ name: 'Nhiều Page Từ Item Đầu Vào (Nối Sau Node Danh Sách Fanpage Admin)', value: 'fromInput' },
					],
				},
				{
					displayName: 'Từ Khóa Tên Page',
					name: 'pageKeywords',
					type: 'string',
					typeOptions: { rows: 2 },
					default: '',
					placeholder: 'golf',
					displayOptions: { show: { operation: PAGE_SUGGEST_OPS, pageSource: ['all'] } },
					description: 'Chỉ lấy Page có tên chứa một trong các từ khóa này (mỗi dòng một từ khóa). Để trống = mọi Page. (Khác với "Từ Khóa Lọc" bên dưới là lọc TÊN NHÓM)',
				},
				{
					displayName: 'Từ Khóa Loại Trừ Tên Page',
					name: 'pageExcludeKeywords',
					type: 'string',
					typeOptions: { rows: 2 },
					default: '',
					placeholder: 't-off',
					displayOptions: { show: { operation: PAGE_SUGGEST_OPS, pageSource: ['all'] } },
					description: 'Page có tên chứa từ khóa nào ở đây sẽ bị loại',
				},
				{
					displayName: 'Loại Page Chỉ Có Quyền Meta Business Suite',
					name: 'checkAccess',
					type: 'boolean',
					default: true,
					displayOptions: { show: { operation: PAGE_SUGGEST_OPS, pageSource: ['all'] } },
					description: 'Một tài khoản có thể THẤY Page nhưng chỉ có quyền "tác vụ" qua Meta Business Suite, không hành động như Page được (tham gia nhóm sẽ lỗi). Bật: kiểm tra từng Page (kết quả nhớ 7 ngày), bỏ Page đó và chọn tài khoản khác có quyền. Học thêm từ lỗi thật khi chạy.',
				},
				{
					displayName: 'Kiểm Tra Lại Toàn Bộ (Bỏ Qua Kết Quả Đã Nhớ)',
					name: 'forceAccess',
					type: 'boolean',
					default: false,
					displayOptions: { show: { operation: PAGE_SUGGEST_OPS, pageSource: ['all'], checkAccess: [true] } },
					description: 'Bật khi vừa nâng quyền của tài khoản trên Facebook (ví dụ lên "Truy cập Facebook") để kiểm tra lại ngay',
				},
				{
					displayName: 'Thứ Tự Ưu Tiên Tài Khoản (UID)',
					name: 'accountPriority',
					type: 'string',
					typeOptions: { rows: 2 },
					default: '',
					placeholder: '100004721498505',
					displayOptions: { show: { operation: PAGE_SUGGEST_OPS, pageSource: ['all'], account: [ALL_ACCOUNTS] } },
					description: 'Khi một Page do NHIỀU tài khoản cùng quản lý, Page chạy bằng tài khoản đứng trước (mỗi dòng một UID). Tài khoản không ghi xếp sau theo thứ tự UID. Để trống = theo thứ tự UID.',
				},
				{
					displayName: 'Bỏ Qua Tài Khoản Đã Chết',
					name: 'skipDeadAccounts',
					type: 'boolean',
					default: true,
					displayOptions: { show: { operation: PAGE_SUGGEST_OPS, pageSource: ['all'], account: [ALL_ACCOUNTS] } },
					description: 'Bỏ qua tài khoản mà Giữ Phiên đã đánh dấu hết hạn / checkpoint / sai tài khoản',
				},
				{
					displayName: 'ID Page (Từ Item Đầu Vào)',
					name: 'inputPageId',
					type: 'string',
					default: '={{ $json.id }}',
					displayOptions: { show: { operation: PAGE_SUGGEST_OPS, pageSource: ['fromInput'] } },
				},
				{
					displayName: 'Tên Page (Từ Item Đầu Vào)',
					name: 'inputPageName',
					type: 'string',
					default: '={{ $json.name }}',
					displayOptions: { show: { operation: PAGE_SUGGEST_OPS, pageSource: ['fromInput'] } },
				},
				{
					displayName: 'ID Tài Khoản (Từ Item Đầu Vào)',
					name: 'inputAccountId',
					type: 'string',
					default: '={{ $json.account_uid }}',
					displayOptions: { show: { operation: PAGE_SUGGEST_OPS, pageSource: ['fromInput'], account: [FROM_INPUT] } },
					description: 'UID tài khoản cá nhân quản lý Page đó (trường account_uid do Danh Sách Fanpage Admin tạo ra)',
				},
				{
					displayName: 'Xoay Vòng Giữa Các Lần Chạy',
					name: 'rotate',
					type: 'boolean',
					default: true,
					displayOptions: { show: { operation: PAGE_SUGGEST_OPS, pageSource: ['fromInput', 'all'] } },
					description: 'Bật: mỗi lần chạy chỉ dùng vài Page kế tiếp (nhớ Page đã chạy lần trước, theo ID Page tăng dần, hết vòng thì quay lại đầu). Tắt: chạy lần lượt tất cả Page trong cùng một lần. Chạy thử (Dry Run) không làm con trỏ nhúc nhích.',
				},
				{
					displayName: 'Số Page Mỗi Lần Chạy',
					name: 'pagesPerRun',
					type: 'number',
					typeOptions: { minValue: 1, maxValue: 25 },
					default: 1,
					displayOptions: { show: { operation: PAGE_SUGGEST_OPS, pageSource: ['fromInput', 'all'], rotate: [true] } },
				},
				{
					displayName: 'Tên Vòng Xoay',
					name: 'rotationKey',
					type: 'string',
					default: 'default',
					displayOptions: { show: { operation: PAGE_SUGGEST_OPS, pageSource: ['fromInput', 'all'], rotate: [true] } },
					description: 'Mỗi workflow nên dùng một tên riêng để không dùng chung con trỏ với workflow khác',
				},
				{
					displayName: 'Số Tài Khoản Mỗi Lần Chạy',
					name: 'accountsPerRun',
					type: 'number',
					typeOptions: { minValue: 1, maxValue: 25 },
					default: 1,
					displayOptions: { show: { operation: [PERSONAL_OP], account: [ALL_ACCOUNTS] } },
					description: 'Mỗi lần chạy chỉ dùng vài tài khoản kế tiếp (nhớ tài khoản đã chạy lần trước, hết vòng thì quay lại đầu; tài khoản đã chết được bỏ qua). Đặt bằng số tài khoản để chạy tất cả trong một lần. Chạy thử (Dry Run) không làm con trỏ nhúc nhích.',
				},
				{
					displayName: 'Tên Vòng Xoay',
					name: 'rotationKey',
					type: 'string',
					default: 'default',
					displayOptions: { show: { operation: [PERSONAL_OP], account: [ALL_ACCOUNTS] } },
					description: 'Mỗi workflow nên dùng một tên riêng để không dùng chung con trỏ với workflow khác',
				},
				{
					displayName: 'Số Nhóm Gợi Ý Tối Đa Cần Quét',
					name: 'maxScan',
					type: 'number',
					typeOptions: { minValue: 1, maxValue: 300 },
					default: 30,
					displayOptions: { show: { operation: SUGGEST_OPS } },
				},
				{
					displayName: 'Group ID',
					name: 'groupId',
					type: 'string',
					default: '={{ $json.id }}',
					displayOptions: { show: { operation: ['join'] } },
					description: 'Mặc định lấy từ trường id của item đầu vào (output của node Lấy Nhóm Gợi Ý)',
				},
				{
					displayName: 'Tên Nhóm (Dùng Để Lọc Từ Khóa)',
					name: 'groupName',
					type: 'string',
					default: '={{ $json.name }}',
					displayOptions: { show: { operation: ['join'] } },
					description: 'Để trống nếu không cần lọc từ khóa',
				},
				{
					displayName: 'Từ Khóa Lọc (Filtering Keyword)',
					name: 'keywords',
					type: 'string',
					typeOptions: { rows: 3 },
					default: '',
					placeholder: 'golf\ngậy\nmua bán',
					description: 'Mỗi dòng một từ khóa (hoặc cách nhau bằng dấu phẩy). Không phân biệt hoa/thường và dấu tiếng Việt. Để trống = không lọc.',
				},
				{
					displayName: 'Điều Kiện Khớp Từ Khóa',
					name: 'keywordMode',
					type: 'options',
					default: 'any',
					options: [
						{ name: 'Khớp Ít Nhất 1 Từ Khóa', value: 'any' },
						{ name: 'Khớp Tất Cả Từ Khóa', value: 'all' },
					],
				},
				{
					displayName: 'Từ Khóa Loại Trừ',
					name: 'excludeKeywords',
					type: 'string',
					typeOptions: { rows: 2 },
					default: '',
					placeholder: 'bất động sản\ntuyển dụng',
					description: 'Tên nhóm chứa bất kỳ từ khóa nào ở đây sẽ bị loại',
				},
				{
					displayName: 'Chạy Thử (Không Tham Gia Thật)',
					name: 'dryRun',
					type: 'boolean',
					default: true,
					displayOptions: { show: { operation: JOIN_OPS } },
					description: 'Bật: chỉ liệt kê nhóm sẽ tham gia, không gửi yêu cầu. Tắt đi khi đã kiểm tra danh sách.',
				},
				{
					displayName: 'Bỏ Qua Nhóm Cần Duyệt / Có Câu Hỏi',
					name: 'skipNeedsApproval',
					type: 'boolean',
					default: true,
					displayOptions: { show: { operation: JOIN_OPS } },
					description: 'Bỏ qua nhóm phải gửi yêu cầu hoặc có câu hỏi thành viên (join_type GroupJoinGroupAction, CAN_REQUEST, has_membership_questions). Mutation tham gia hiện mới được kiểm chứng với nhóm vào thẳng.',
				},
				{
					displayName: 'Số Nhóm Tối Đa Mỗi Lần Chạy',
					name: 'maxJoin',
					type: 'number',
					typeOptions: { minValue: 1, maxValue: 30 },
					default: 5,
					displayOptions: { show: { operation: JOIN_OPS } },
					description: 'Tham gia quá nhiều nhóm trong thời gian ngắn dễ bị Facebook hạn chế. Nên để vài nhóm mỗi lượt.',
				},
				{
					displayName: 'Tạm Dừng Khi Facebook Báo Lỗi Liên Tiếp (Giờ)',
					name: 'joinPauseHours',
					type: 'number',
					typeOptions: { minValue: 0, maxValue: 168 },
					default: 12,
					displayOptions: { show: { operation: [PAGE_OP, PERSONAL_OP] } },
					description: 'Một tài khoản/Page gặp từ 2 lỗi kiểu "server error field_exception" / "bị hạn chế" liên tiếp (dấu hiệu Facebook đang giới hạn tham gia nhóm) thì tạm dừng người đó số giờ này, không thử lại dồn dập. Tái phạm sau khi hết hạn thì gấp đôi (tối đa x4). Lỗi mạng không tính. 0 = không tạm dừng.',
				},
				{
					displayName: 'Chờ Ngẫu Nhiên Giữa Các Lần Tham Gia',
					name: 'randomDelay',
					type: 'boolean',
					default: true,
					displayOptions: { show: { operation: JOIN_OPS } },
					description: 'Tắt: tham gia liên tục không nghỉ, dễ bị Facebook nghi ngờ',
				},
				{
					displayName: 'Chờ Tối Thiểu (Giây)',
					name: 'delayMin',
					type: 'number',
					typeOptions: { minValue: 0, maxValue: 600 },
					default: 20,
					displayOptions: { show: { operation: JOIN_OPS, randomDelay: [true] } },
				},
				{
					displayName: 'Chờ Tối Đa (Giây)',
					name: 'delayMax',
					type: 'number',
					typeOptions: { minValue: 0, maxValue: 600 },
					default: 60,
					displayOptions: { show: { operation: JOIN_OPS, randomDelay: [true] } },
				},
				{
					displayName: 'Ngân Sách Thời Gian (Giây)',
					name: 'timeBudget',
					type: 'number',
					typeOptions: { minValue: 30, maxValue: 3600 },
					default: 240,
					displayOptions: { show: { operation: JOIN_OPS } },
					description: 'Tổng thời gian tối đa cho các lần chờ. Hết ngân sách thì dừng sớm để n8n không ngắt giữa chừng (task n8n thường giới hạn ~300 giây).',
				},
				// ---- Giới hạn theo NGÀY (cửa sổ trượt 24 giờ), dùng chung mọi workflow tham gia nhóm; để 0 = không giới hạn ----
				{
					displayName: 'Tối Đa Mỗi Ngày Cho Mỗi Page / Tài Khoản (Nhóm)',
					name: 'maxPerDayActor',
					type: 'number',
					typeOptions: { minValue: 0, maxValue: 1000 },
					default: 0,
					displayOptions: { show: { operation: [PERSONAL_OP, PAGE_OP] } },
					description: 'Số nhóm tối đa MỖI PAGE (quyền Page) hoặc MỖI TÀI KHOẢN (quyền cá nhân) được gửi yêu cầu tham gia trong 24 giờ gần nhất. Đủ số thì người đó được bỏ qua ở các lượt sau cho tới khi hạn mức hồi lại (tính trượt theo từng yêu cầu). 0 = không giới hạn (mặc định). Chạy thử không tính. Mọi yêu cầu đã gửi đều tính, kể cả lỗi',
				},
				{
					displayName: 'Tối Đa Mỗi Ngày Cho Mỗi Tài Khoản Đăng Nhập (Nhóm, Chung Mọi Workflow)',
					name: 'maxPerDayAccount',
					type: 'number',
					typeOptions: { minValue: 0, maxValue: 5000 },
					default: 0,
					displayOptions: { show: { operation: [PERSONAL_OP, PAGE_OP] } },
					description: 'Tổng số nhóm tối đa trong 24 giờ gần nhất cho MỖI TÀI KHOẢN ĐĂNG NHẬP, cộng dồn mọi Page do tài khoản đó quản lý VÀ cả chính tài khoản đó, ở mọi workflow tham gia nhóm (vì cùng một cookie thực hiện). Nên đặt chặt hơn tổng các Page cộng lại. 0 = không giới hạn (mặc định)',
				},
				{
					displayName: 'Kèm Response Thô Để Debug',
					name: 'debug',
					type: 'boolean',
					default: false,
				},
				// ---- Thông báo Telegram theo mẫu chung (cùng khuôn với tin đăng nhập / đăng bài): node tự gửi, KHÔNG cần node Tóm tắt + Telegram phía sau ----
				{
					displayName: 'Gửi Tin Telegram (Mẫu Chung)',
					name: 'sendTelegram',
					type: 'boolean',
					default: true,
					displayOptions: { show: { operation: [PERSONAL_OP, PAGE_OP] } },
					description: 'Bật: node tự gửi tin báo kết quả tham gia nhóm qua Telegram theo mẫu chung (tiêu đề + nhãn in đậm; tên workflow và tên từng nhóm là hyperlink). Cần chọn credential "Telegram API" ở ô Credential phía trên VÀ nhập Chat ID bên dưới, hai thứ đi cùng nhau (thiếu một trong hai thì không gửi và kết quả ghi rõ lý do). Tắt: không gửi gì, ẩn cả credential lẫn Chat ID. Gửi lỗi không làm hỏng việc tham gia nhóm',
				},
				{
					displayName: 'Telegram Chat ID',
					name: 'telegramChatId',
					type: 'string',
					default: '',
					placeholder: '5115455792',
					displayOptions: { show: { operation: [PERSONAL_OP, PAGE_OP], sendTelegram: [true] } },
					description: 'ID cuộc trò chuyện nhận thông báo. Đi cùng credential "Telegram API" ở phần Credential phía trên',
				},
				{
					displayName: 'Chỉ Báo Khi Có Gì Đáng Chú Ý',
					name: 'quietWhenNothing',
					type: 'boolean',
					default: false,
					displayOptions: { show: { operation: [PERSONAL_OP, PAGE_OP], sendTelegram: [true] } },
					description: 'Bật: chỉ KHÔNG gửi Telegram khi lượt chạy hoàn toàn không có gì xảy ra: không nhóm nào được thử tham gia (đã vào, chờ duyệt, chưa vào được, lỗi), không có nhóm "sẽ tham gia" khi chạy thử và không có lỗi nào. Lượt chạy thử, lượt có lỗi, lượt có nhóm chờ duyệt LUÔN được báo. Nhóm bị bỏ qua theo cấu hình (cần duyệt, quá giới hạn, đã gửi trước đó) không tính là có gì xảy ra. Tắt (mặc định): lượt nào cũng báo',
				},
				{
					displayName: 'Xuất Thêm Mục Tin (Notice) Ở Kết Quả',
					name: 'buildNotice',
					type: 'boolean',
					default: true,
					displayOptions: { show: { operation: [PERSONAL_OP, PAGE_OP] } },
					description: 'Bật (mặc định): ngoài việc tự gửi Telegram, kết quả của node còn có thêm các mục notice = true / text (tin đã dựng sẵn, dạng HTML) ở cuối để nối sang kênh khác (Zalo, email...). Các mục kết quả khác giữ nguyên nên workflow cũ không bị ảnh hưởng. Tắt nếu không cần',
				},
			],
		};

		this.methods = {
			loadOptions: {
				async getExcludableAccounts() {
					return listAccounts().filter((x) => !x.pageActorId).sort((a, b) => String(a.uid).length - String(b.uid).length || (a.uid < b.uid ? -1 : 1)).map((x) => ({ name: (x.name || '(không tên)') + ' _ ' + x.uid, value: x.uid }));
				},
				async getAccounts() {
					let op = '';
					try { op = this.getCurrentNodeParameter('operation'); } catch (e) { /* bỏ qua */ }
					const list = listAccounts().sort((a, b) => String(b.savedAt).localeCompare(String(a.savedAt)));
					if (!list.length) return [{ name: '(Chưa có phiên — chạy node Đăng Nhập trước)', value: '' }];
					const personalOnly = op === PERSONAL_OP; // quyền cá nhân: chỉ nick cá nhân (không phải phiên của Page)
					const shown = personalOnly ? list.filter((s) => !s.pageActorId) : list;
					const items = shown.map((s) => ({
						name: (s.name || '(không tên)') + ' _ ' + s.uid + ' _ ' + vnTime(s.savedAt),
						value: s.uid,
					}));
					const n = list.filter((s) => !s.pageActorId).length;
					if (!n) return items;
					if (!personalOnly) items.unshift({ name: '⭐ Theo từng Page (lấy tài khoản từ item đầu vào)', value: FROM_INPUT, description: 'Dùng với Nguồn Page = Nhiều Page Từ Item Đầu Vào: mỗi Page chạy bằng đúng tài khoản của nó, xoay vòng giữa các tài khoản' });
					items.unshift({ name: '⭐ Tất cả tài khoản cá nhân đã lưu (' + n + ')', value: ALL_ACCOUNTS, description: personalOnly ? 'Xoay vòng giữa các tài khoản cá nhân, tự bỏ tài khoản đã chết' : 'Dùng với Nguồn Page = Tất Cả Page: gom Page của mọi tài khoản, tự loại Page chỉ có quyền Meta Business Suite' });
					return items;
				},

				async getManagedPages() {
					const uid = String(this.getCurrentNodeParameter('account') || '').trim();
					const s = uid && loadSessionFor(uid);
					if (!s) return [{ name: '(Chọn Tài Khoản trước)', value: '' }];
					try {
						const pages = await fetchManagedPages(s.cookie, s.userAgent);
						if (!pages.length) return [{ name: '(Không tìm thấy Page nào)', value: '' }];
						return pages.map((p) => ({ name: labelPageName(p.name, isNoAccess(uid, p.id)), value: p.id }));
					} catch (e) {
						return [{ name: '(Lỗi load Page: ' + e.message.slice(0, 60) + ')', value: '' }];
					}
				},
			},
		};
	}

	async execute() {
		return runDiscover.call(this, {});
	}
}

// Phần chạy dùng chung cho hai node: "Tham Gia Nhóm Theo Gợi Ý" (opts.source mặc định) và "Tham Gia Nhóm Theo Từ Khóa" (opts.source = 'search').
// Chỉ khác NGUỒN danh sách nhóm; lọc, tham gia, xoay vòng, hạn mức ngày, Telegram, nhật ký dùng chung nguyên bản.
async function runDiscover(opts = {}) {
		const SEARCH = opts.source === 'search';
		const joinPaused = []; // người thực hiện đang bị tạm dừng tham gia nhóm (lỗi giới hạn liên tiếp của Facebook)
		let searchKw = []; // từ khóa tìm kiếm của lượt này
		let searchPick = null;
		const items = this.getInputData();
		const op0 = String(this.getNodeParameter('operation', 0));
		const personal = op0 === PERSONAL_OP; // quyền TÀI KHOẢN CÁ NHÂN: người thực hiện là tài khoản, không có Page
		const op = op0 === PAGE_OP || personal ? 'suggestAndJoin' : op0; // hai thao tác mới đều là "lấy gợi ý rồi tham gia"; phần dưới dùng tên thao tác cũ
		const node = this.getNode();

		const uid = String(this.getNodeParameter('account', 0, '') || '').trim();
		const accountFromInput = uid === FROM_INPUT; // mỗi Page dùng phiên của tài khoản quản lý nó
		const allAccounts = uid === ALL_ACCOUNTS; // tất cả tài khoản (cá nhân: xoay vòng tài khoản; Page: gom Page của mọi tài khoản)
		const excludedUids = allAccounts ? parseAccountList(this.getNodeParameter('excludeAccounts', 0, [])) : []; // tài khoản NGOẠI TRỪ (chỉ có nghĩa khi chọn Tất cả)
		const needSession = !accountFromInput && !allAccounts;
		const s = needSession ? uid && loadSessionFor(uid) : null;
		if (needSession && !s) throw new NodeOperationError(node, 'Chưa có phiên cho tài khoản đã chọn. Chạy node Đăng Nhập trước.');

		const pageSrc = personal ? 'personal' : SUGGEST_OPS.includes(op) ? String(this.getNodeParameter('pageSource', 0, 'fixed')) : 'fixed';
		const fromInput = pageSrc === 'fromInput';
		const fromAll = pageSrc === 'all'; // node tự lấy danh sách Page (loại Page chỉ có Meta Business Suite)
		const multi = fromInput || fromAll || personal; // nhiều "người thực hiện" (Page hoặc tài khoản) trong một lượt; một người lỗi không làm hỏng cả lượt
		if (accountFromInput && !fromInput) throw new NodeOperationError(node, 'Tài Khoản "Theo từng Page" chỉ dùng được khi Nguồn Page là "Nhiều Page Từ Item Đầu Vào" và thao tác là lấy gợi ý / lấy gợi ý + tham gia.');
		if (allAccounts && !(fromAll || personal)) throw new NodeOperationError(node, 'Tài Khoản "Tất cả" chỉ dùng được ở thao tác "Quyền Tài Khoản Cá Nhân", hoặc "Quyền Page" với Nguồn Page là "Tất Cả Page".');
		if (personal && s && s.pageActorId) throw new NodeOperationError(node, 'Quyền tài khoản cá nhân cần chọn tài khoản CÁ NHÂN, nhưng "' + (s.name || uid) + '" là phiên của một Page.');
		const pageActorId = String(this.getNodeParameter('pageActorId', 0, '') || '').trim();
		if (!multi && !pageActorId) throw new NodeOperationError(node, 'Chưa chọn Page thực hiện.');

		const userAgent = s ? s.userAgent : null;
		const debug = !!this.getNodeParameter('debug', 0, false);
		// Tin Telegram theo mẫu chung: chỉ áp dụng cho hai thao tác tham gia mới; các thao tác cũ giữ nguyên hoàn toàn
		const notifyOp = op0 === PERSONAL_OP || op0 === PAGE_OP;
		const tgs = notifyOp ? await telegramState(this, 0, true, TG_TOGGLE) : { tg: null, state: 'tắt' };
		const buildNotice = notifyOp && !!this.getNodeParameter('buildNotice', 0, true);
		const wantNotice = buildNotice || !!tgs.tg;
		const noticeInfo = () => ({ joinPaused, source: SEARCH ? 'search' : 'suggest', searchKeywords: SEARCH ? searchKw : undefined, daily: dailyOn ? dailyInfo : undefined, personal, keywords: String(this.getNodeParameter('keywords', 0, '') || ''), maxJoin: joinOpts.maxJoin, workflow: workflowMeta(this), account: s ? { name: s.name, uid } : null });

		const t0 = Date.now();
		const log = (m) => console.log('[FB-Discover] +' + (Date.now() - t0) + 'ms ' + m);
		log('bắt đầu thao tác ' + op0 + (personal ? ' (quyền tài khoản cá nhân' + (allAccounts ? ', tất cả tài khoản' : ' ' + uid) + ')' : fromAll ? ' (tất cả Page' + (allAccounts ? ' của mọi tài khoản' : ' của ' + uid) + ')' : fromInput ? ' (nhiều Page từ item đầu vào)' : ' (page ' + pageActorId + ')'));

		// Token lấy theo từng Page (cookie có i_user của Page đó), nhớ lại trong cùng một lần chạy
		const tokenCache = new Map();
		const getTokens = async (pid, pcookie, ua = userAgent) => {
			if (!tokenCache.has(pid)) {
				const t = Date.now();
				log('lấy token cho Page ' + pid + '…');
				const tokens = await withTimeout(fetchFreshTokens('discover', pcookie, ua), 30000, 'Lấy token Facebook');
				tokenCache.set(pid, { tokens, ms: Date.now() - t });
				log('token xong sau ' + (Date.now() - t) + 'ms');
			}
			return tokenCache.get(pid);
		};

		const readFilter = (i) => ({
			include: parseKeywords(this.getNodeParameter('keywords', i, '')),
			exclude: parseKeywords(this.getNodeParameter('excludeKeywords', i, '')),
			mode: String(this.getNodeParameter('keywordMode', i, 'any')),
		});

		const dMin = clamp(this.getNodeParameter('delayMin', 0, 20), 0, 600, 20);
		const dMax = clamp(this.getNodeParameter('delayMax', 0, 60), 0, 600, 60);
		const joinOpts = {
			dryRun: !!this.getNodeParameter('dryRun', 0, true),
			skipNeedsApproval: !!this.getNodeParameter('skipNeedsApproval', 0, true),
			maxJoin: clamp(this.getNodeParameter('maxJoin', 0, 5), 1, 30, 5),
			randomDelay: !!this.getNodeParameter('randomDelay', 0, true),
			delayMin: Math.min(dMin, dMax),
			delayMax: Math.max(dMin, dMax),
			timeBudget: clamp(this.getNodeParameter('timeBudget', 0, 240), 30, 3600, 240),
		};

		// ---- Giới hạn theo NGÀY (24 giờ trượt): chỉ áp cho hai thao tác tham gia mới; 0 = tắt ----
		const capActor = notifyOp ? Math.floor(clamp(this.getNodeParameter('maxPerDayActor', 0, 0), 0, 1000, 0)) : 0;
		const capAccount = notifyOp ? Math.floor(clamp(this.getNodeParameter('maxPerDayAccount', 0, 0), 0, 5000, 0)) : 0;
		const dailyOn = capActor > 0 || capAccount > 0;
		const joinPauseHours = notifyOp ? Math.floor(clamp(this.getNodeParameter('joinPauseHours', 0, 12), 0, 168, 12)) : 0;
		const dailyInfo = { action: 'join', caps: { actor: capActor, account: capAccount }, capped: [], usage: [] };
		const accOfActor = (p) => p.account || (/^\d{5,}$/.test(String(uid)) ? String(uid) : '');
		const quotaOf = (p) => readQuota({ action: 'join', actorId: p.id, accountUid: accOfActor(p), capActor, capAccount });
		const whoOf = (p) => (p.personal ? p.account_name || p.name || p.account || p.id : p.name || p.id);
		const accNameOf = (p) => { const sx = accOfActor(p) ? loadSessionFor(accOfActor(p)) : null; return (sx && sx.name) || p.account_name || ''; };
		const cappedEntry = (p, q) => ({ who: whoOf(p), id: p.id, personal: !!p.personal, scope: q.limitedBy, used: q.limitedBy === 'account' ? q.usedAccount : q.usedActor, cap: q.limitedBy === 'account' ? capAccount : capActor, ...(q.limitedBy === 'account' ? { account_name: accNameOf(p), account_uid: accOfActor(p) } : {}) });
		const usageEntry = (p, q) => ({ who: whoOf(p), id: p.id, actor_used: q.usedActor, actor_cap: capActor, account_used: q.usedAccount, account_cap: capAccount, account_name: accNameOf(p), account_uid: accOfActor(p) });
		const ATTEMPTED = ['joined', 'pending', 'needs_answers', 'not_joined', 'submitted', 'unknown', 'error']; // đã gửi yêu cầu tới Facebook (kể cả lỗi): tính vào hạn mức

		const out = [];
		// Dọn dẹp dữ liệu cũ (tối đa 24 giờ một lần, chỉ khi tham gia thật); lỗi dọn dẹp không ảnh hưởng kết quả
		const tidy = () => { if (!joinOpts.dryRun) { try { housekeeping.maybeRun(); } catch (e) { /* bỏ qua */ } } };
		try {
			// ---------- Tham gia theo danh sách item đầu vào (nhóm), một Page cố định ----------
			if (op === 'join') {
				const pcookie = buildPageCookie(s.cookie, pageActorId);
				const entries = [];
				for (let i = 0; i < items.length; i++) {
					const id = String(this.getNodeParameter('groupId', i, '') || '').trim();
					const name = String(this.getNodeParameter('groupName', i, '') || '').trim();
					const src = (items[i] && items[i].json) || {};
					const e = { index: i, id, name, join_status: '' };
					if (typeof src.join_type === 'string') e.join_type = src.join_type;
					if (typeof src.viewer_join_state === 'string') e.viewer_join_state = src.viewer_join_state;
					if (typeof src.has_membership_questions === 'boolean') e.has_membership_questions = src.has_membership_questions;
					const f = readFilter(i);
					if (!/^\d{5,}$/.test(id)) e.join_status = 'skipped_no_id';
					else if (name && (f.include.length || f.exclude.length) && !matchesKeywords(name, f.include, f.exclude, f.mode)) e.join_status = 'filtered_out';
					entries.push(e);
				}
				const toJoin = entries.filter((e) => !e.join_status);
				if (toJoin.length) {
					const deps = { ctx: null, guard: makeGuard({ id: pageActorId, name: '' }) };
					if (!joinOpts.dryRun) deps.ctx = { tokens: (await getTokens(pageActorId, pcookie)).tokens, cookie: pcookie, userAgent, pageActorId };
					await runJoins(toJoin, joinOpts, deps);
				}
				for (const e of entries) {
					const { index, ...rest } = e;
					out.push({ json: { ...rest, page_id: pageActorId, dry_run: joinOpts.dryRun }, pairedItem: { item: index } });
				}
				tidy();
				return [out];
			}

			// ---------- Lấy gợi ý (+ tham gia), cho một hoặc nhiều Page ----------
			const maxScan = clamp(this.getNodeParameter('maxScan', 0, 30), 1, 300, 30);
			const f = readFilter(0);
			let searchCfg = null;
			if (SEARCH) {
				const list = SEARCH_MOD.parseSearchKeywords(this.getNodeParameter('searchKeywords', 0, ''));
				if (!list.length) throw new NodeOperationError(node, 'Chưa nhập từ khóa tìm kiếm: điền ít nhất một từ khóa (mỗi dòng một từ khóa) ở ô "Từ Khóa Tìm Kiếm".');
				const kwKey = String(this.getNodeParameter('rotationKey', 0, 'default') || 'default') + '#tu-khoa';
				searchPick = { ...SEARCH_MOD.pickSearchKeywords(list, clamp(this.getNodeParameter('keywordsPerRun', 0, 1), 1, 5, 1), kwKey), key: kwKey };
				searchKw = searchPick.chosen;
				const docId = String(this.getNodeParameter('searchDocId', 0, '') || '').trim();
				searchCfg = docId ? { docId, friendlyName: String(this.getNodeParameter('searchFriendlyName', 0, '') || '').trim(), variables: String(this.getNodeParameter('searchVariables', 0, '') || '') } : null;
				log('tìm theo từ khóa: ' + searchKw.map((k) => '"' + k + '"').join(', ') + (searchCfg ? ' (chế độ GraphQL tùy chỉnh)' : ' (đọc trang tìm kiếm)'));
			}

			let pages;
			let rotation = null;
			const list = []; // danh sách người thực hiện: Page (có thể kèm tài khoản) hoặc tài khoản cá nhân
			const accSkipped = []; // mục bị bỏ qua kèm lý do (hiện trong debug.rotation)
			const accErrors = []; // tài khoản lấy danh sách Page bị lỗi

			// ---------- Quyền TÀI KHOẢN CÁ NHÂN: người thực hiện là chính tài khoản ----------
			if (personal) {
				const ids = allAccounts ? personalAccountIds() : [uid];
				for (const a of ids) {
					if (allAccounts && excludedUids.includes(a)) { const sx = loadSessionFor(a) || {}; accSkipped.push({ account_uid: a, account_name: sx.name || '', kind: 'excluded', reason: 'ngoại trừ theo cấu hình' }); continue; }
					const st = allAccounts ? accountUsable(a) : { ok: true, session: s };
					if (!st.ok) { accSkipped.push({ account_uid: a, reason: st.reason }); continue; } // chưa có phiên / đã chết: bỏ tài khoản này, các tài khoản khác vẫn chạy
					const nm = (st.session && st.session.name) || '';
					list.push({ id: a, name: nm, account: a, account_name: nm, personal: true });
				}
				if (!list.length) throw new NodeOperationError(node, 'Không có tài khoản cá nhân nào dùng được' + (accSkipped.length ? ' (' + [...new Set(accSkipped.map((x) => x.account_uid + ': ' + x.reason))].join('; ') + ')' : ' (chưa lưu tài khoản nào)') + '. Hãy gửi lại phiên từ extension.');
			}

			// ---------- Quyền Page, Nguồn Page = "Tất Cả Page": tự lấy danh sách, loại Page chỉ có Meta Business Suite ----------
			else if (fromAll) {
				const r = await resolveAllPages({
					uid, session: s,
					include: String(this.getNodeParameter('pageKeywords', 0, '') || ''), exclude: String(this.getNodeParameter('pageExcludeKeywords', 0, '') || ''),
					checkAccess: !!this.getNodeParameter('checkAccess', 0, true), force: !!this.getNodeParameter('forceAccess', 0, false),
					skipDead: !!this.getNodeParameter('skipDeadAccounts', 0, true), priority: parseAccountPriority(this.getNodeParameter('accountPriority', 0, '')), excludeAccounts: excludedUids,
				});
				list.push(...r.list); accSkipped.push(...r.skipped); accErrors.push(...r.errors);
				if (!list.length) throw new NodeOperationError(node, noPagesMessage(accSkipped, accErrors));
			}

			// ---------- Quyền Page, Nguồn Page = nhiều Page từ item đầu vào ----------
			else if (fromInput) {
				const seen = new Set();
				for (let i = 0; i < items.length; i++) {
					const id = String(this.getNodeParameter('inputPageId', i, '') || '').trim();
					if (!/^\d{5,}$/.test(id) || seen.has(id)) continue;
					const entry = { id, name: String(this.getNodeParameter('inputPageName', i, '') || '').trim() };
					if (accountFromInput) {
						const acc = String(this.getNodeParameter('inputAccountId', i, '') || '').trim();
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
				if (!list.length && accSkipped.length) throw new NodeOperationError(node, 'Không có Page nào dùng được: ' + accSkipped.length + ' Page bị bỏ qua (' + [...new Set(accSkipped.map((x) => x.account_uid + ' ' + x.reason))].join('; ') + '). ' + (accSkipped.some((x) => /Meta Business Suite/.test(x.reason)) ? 'Page chỉ có quyền Meta Business Suite không dùng được cho thao tác quyền Page: hãy cấp "Truy cập Facebook" cho nick trên Page, hoặc dùng nick khác.' : 'Hãy gửi lại phiên từ extension.'));
				if (!list.length) {
					// Node phía trước (Danh Sách Fanpage Admin) có thể đã báo lỗi (vd. cookie hết hạn): chuyển nguyên thông báo đó đi
					const upstream = items.map((it) => it && it.json).find((j) => j && j.success === false && j.error);
					if (upstream) throw new NodeOperationError(node, 'Node phía trước báo lỗi: ' + upstream.error);
					throw new NodeOperationError(node, 'Không có item Page hợp lệ ở đầu vào (cần trường id là ID Page). Nối node "Danh Sách Fanpage Admin" vào trước node này.');
				}
			}

			// ---------- Giới hạn theo ngày: bỏ người đã đủ hạn mức NGAY TRƯỚC khi xoay vòng (nếu không con trỏ sẽ kẹt ở người đã đủ) ----------
			if (dailyOn && op === 'suggestAndJoin') {
				for (let i = list.length - 1; i >= 0; i--) { const q = quotaOf(list[i]); if (q.remaining <= 0) { dailyInfo.capped.unshift(cappedEntry(list[i], q)); list.splice(i, 1); } }
			}

			// ---------- Tạm dừng vì lỗi giới hạn: bỏ người đang bị dừng NGAY TRƯỚC khi xoay vòng (như hạn mức ngày) để con trỏ không kẹt ----------
			if (multi && op === 'suggestAndJoin' && joinPauseHours > 0) {
				for (let i = list.length - 1; i >= 0; i--) {
					const b = getJoinBlock(list[i].id);
					if (b) { joinPaused.unshift({ id: list[i].id, who: whoOf(list[i]), personal: !!list[i].personal, until: b.until, reason: b.reason || '' }); list.splice(i, 1); }
				}
			}

			// ---------- Xoay vòng (dùng chung): mỗi lần chạy chỉ dùng vài Page / tài khoản kế tiếp ----------
			if (multi) {
				const doRotate = personal ? allAccounts : !!this.getNodeParameter('rotate', 0, true);
				if (doRotate) {
					const key = String(this.getNodeParameter('rotationKey', 0, 'default') || '').trim() || 'default';
					const perRun = clamp(this.getNodeParameter(personal ? 'accountsPerRun' : 'pagesPerRun', 0, 1), 1, 25, 1);
					const cur = readCursor(key);
					const twoLevel = !personal && new Set(list.filter((p) => p.account).map((p) => p.account)).size >= 2; // từ 2 tài khoản trở lên: xoay tài khoản rồi mới tới Page
					let chosen;
					if (twoLevel) {
						chosen = orderTwoLevel(list.map((p) => ({ id: p.id, account: p.account })), cur).slice(0, perRun).map((x) => x.id);
					} else {
						chosen = pickRotation(sortIds(list.map((p) => p.id)), cur && cur.lastPageId, perRun);
					}
					pages = chosen.map((id) => list.find((p) => p.id === id));
					rotation = { key, mode: personal ? 'account' : twoLevel ? 'account_page' : 'page', actor: personal ? 'personal' : 'page', total_pages: list.length, last_page_before: cur ? cur.lastPageId : null, selected: chosen, advanced: false };
					if (personal) { rotation.total_accounts = list.length; rotation.accounts = list.length; }
					if (accSkipped.length) rotation.skipped_pages = accSkipped;
					if (accErrors.length) rotation.account_errors = accErrors;
					if (!personal && list.some((p) => p.account)) { rotation.accounts = new Set(list.map((p) => p.account)).size; if (twoLevel) rotation.last_account_before = cur ? cur.lastAccountId : null; }
				} else {
					pages = list;
				}
			} else {
				pages = [{ id: pageActorId, name: '' }];
			}

			const realJoin = op === 'suggestAndJoin' && !joinOpts.dryRun;
			const perPage = [];
			let lastAttempted = null;
			const attemptedPairs = [];
			let skippedForTime = 0;

			for (let pi = 0; pi < pages.length; pi++) {
				const page = pages[pi];
				let joinCap = joinOpts.maxJoin; // trần số nhóm của người này trong lượt: nhỏ hơn maxJoin nếu hạn mức ngày sắp cạn
				if (dailyOn && op === 'suggestAndJoin') {
					const q = quotaOf(page);
					if (q.remaining <= 0) { dailyInfo.capped.push(cappedEntry(page, q)); log('đủ hạn mức ngày: bỏ ' + whoOf(page)); continue; }
					joinCap = Math.min(joinOpts.maxJoin, q.remaining);
				}
				let remaining = joinOpts.timeBudget - (Date.now() - t0) / 1000;

				if (pi > 0) {
					// Giữa hai Page: chờ ngẫu nhiên (chỉ khi tham gia thật), và không bắt đầu Page mới khi sắp hết thời gian
					let d = 0;
					if (realJoin && joinOpts.randomDelay) d = joinOpts.delayMin + Math.random() * (joinOpts.delayMax - joinOpts.delayMin);
					if (remaining - d < 45) { skippedForTime = pages.length - pi; log('hết ngân sách thời gian — bỏ ' + skippedForTime + ' Page còn lại sang lần chạy sau'); break; }
					if (d > 0) { log('chờ ' + Math.round(d) + 's trước khi sang Page kế'); await sleep(d * 1000); remaining -= d; }
				}

				lastAttempted = page.id;
				attemptedPairs.push({ id: page.id, account: page.account });
				// Quyền cá nhân: người thực hiện là tài khoản (không có page_id); quyền Page: người thực hiện là Page
				const base = page.personal ? { actor_type: 'personal' } : { page_id: page.id };
				if (page.name && !page.personal) base.page_name = page.name;
				if (page.account) { base.account_uid = page.account; if (page.account_name) base.account_name = page.account_name; }
				if (!multi && op === 'suggestAndJoin' && joinPauseHours > 0) {
					const b = getJoinBlock(page.id);
					if (b) {
						joinPaused.push({ id: page.id, who: whoOf(page), personal: !!page.personal, until: b.until, reason: b.reason || '' });
						out.push({ json: { success: true, count: 0, ...base, paused: true, paused_until: b.until, note: 'Đang tạm dừng tham gia nhóm đến ' + b.until + ' (Facebook báo lỗi liên tiếp)' } });
						lastAttempted = null; attemptedPairs.pop();
						continue;
					}
				}
				const ps = page.account ? loadSessionFor(page.account) : s; // phiên của tài khoản quản lý Page này / chính tài khoản cá nhân
				const pcookie = ps ? (page.personal ? personalCookie(ps.cookie) : buildPageCookie(ps.cookie, page.id)) : '';
				try {
					if (!ps) throw new NodeOperationError(node, 'Tài khoản ' + page.account + ' không còn phiên.');
					const pua = ps.userAgent;
					const ti = await getTokens(page.id, pcookie, pua);
					const tScan = Date.now();
					const scan = SEARCH
						? await SEARCH_MOD.scanKeywords({ keywords: searchKw, maxScan, tokens: ti.tokens, cookie: pcookie, userAgent: pua, pageActorId: page.id, deadline: Date.now() + 60000, log, cfg: searchCfg })
						: await collectSuggestions({ tokens: ti.tokens, cookie: pcookie, userAgent: pua, pageActorId: page.id, maxScan, deadline: Date.now() + 60000, log });
					const timings = { tokens_ms: ti.ms, scan_ms: Date.now() - tScan, total_ms: Date.now() - t0 };
					log('quét xong Page ' + page.id + ': ' + scan.groups.length + ' nhóm, ' + scan.pages + ' trang, ' + timings.scan_ms + 'ms' + (scan.timedOut ? ' (HẾT 60s, dừng sớm)' : ''));
					if (scan.error) throw new NodeOperationError(node, (SEARCH ? 'Facebook báo lỗi khi tìm nhóm theo từ khóa ' + searchKw.map((k) => '"' + k + '"').join(', ') + ': ' : 'Facebook báo lỗi khi lấy nhóm gợi ý: ') + scan.error);

					perPage.push({ page_id: page.id, pages: scan.pages, page_info: scan.pageInfoSeen, timed_out: scan.timedOut, timings, raw: scan.firstRaw });

					const matched = scan.groups.filter((g) => matchesKeywords(g.name, f.include, f.exclude, f.mode));
					if (!matched.length) {
						out.push({
							json: {
								success: true,
								count: 0,
								...base,
								scanned: scan.groups.length,
								pages: scan.pages,
								http_status: scan.firstStatus,
								...(SEARCH ? { search_keywords: searchKw } : {}),
								note: scan.groups.length ? 'Không có nhóm nào khớp từ khóa lọc' : SEARCH ? 'Facebook không trả nhóm nào cho từ khóa tìm kiếm ' + searchKw.map((k) => '"' + k + '"').join(', ') + ' — xem raw_response_snippet (bản chẩn đoán); nếu trang tìm kiếm không nhúng sẵn dữ liệu thì dùng các ô nâng cao Doc ID / Variables' : 'Không đọc được nhóm nào từ response — gửi raw_response_snippet để chỉnh bộ đọc',
								timed_out: scan.timedOut || undefined,
								timings,
								raw_response_snippet: scan.groups.length && !debug ? undefined : scan.firstRaw,
							},
						});
						continue;
					}

					const entries = matched.map((g) => ({ ...g, matched: true, scanned: scan.groups.length, ...base }));
					if (op === 'suggestAndJoin') {
						const deps = { ctx: null, guard: makeGuard(page) };
						if (!joinOpts.dryRun) deps.ctx = { tokens: ti.tokens, cookie: pcookie, userAgent: pua, pageActorId: page.id };
						await runJoins(entries, { ...joinOpts, maxJoin: joinCap, timeBudget: Math.max(30, remaining) }, deps);
						if (!joinOpts.dryRun && joinPauseHours > 0) {
							const sig = restrictionSignal(entries);
							if (sig) {
								const nowMs = Date.now();
								const until = blockJoin(page.id, joinPauseHours, { reason: sig.reason }, nowMs);
								joinPaused.push({ id: page.id, who: whoOf(page), personal: !!page.personal, until, reason: sig.reason, hours: Math.round((Date.parse(until) - nowMs) / 3600000), now: true });
								log('tạm dừng tham gia nhóm ' + whoOf(page) + ' đến ' + until + ' (' + sig.count + ' lỗi giới hạn liên tiếp)');
							}
						}
						if (dailyOn) { // ghi hạn mức (chỉ khi tham gia THẬT) và lấy số đã dùng để báo
							if (!joinOpts.dryRun) addUsage({ action: 'join', actorId: page.id, accountUid: accOfActor(page), n: entries.filter((e) => ATTEMPTED.includes(e.join_status)).length });
							dailyInfo.usage.push(usageEntry(page, quotaOf(page)));
						}
						if (!joinOpts.dryRun && !page.personal) { // học từ kết quả thật: có hành động được như Page hay không (quyền cá nhân không liên quan)
							const accUid = page.account || uid;
							const acted = entries.some((e) => ['joined', 'pending', 'needs_answers', 'not_joined', 'submitted'].includes(e.join_status));
							const errs = entries.filter((e) => e.join_status === 'error');
							if (acted) recordOutcome(accUid, page.id, true);
							else if (errs.length && errs.every((e) => ACTOR_ERROR_RE.test(String(e.error || '')))) recordOutcome(accUid, page.id, false, errs[0].error);
						}
						for (const e of entries) {
							// Lỗi kiểu "không được hành động với tư cách Page": nói rõ nick nào để dễ kiểm tra quyền (chỉ thêm vào kết quả hiển thị, không đổi lịch sử)
							if (e.join_status === 'error' && e.error && ACTOR_ERROR_RE.test(String(e.error)) && !/không đủ quyền|đang bị Facebook hạn chế/.test(String(e.error))) e.error = String(e.error) + (page.personal ? personalErrorHint(page.account_name) : actorErrorHint(page.account_name));
							out.push({ json: { ...e, dry_run: joinOpts.dryRun } });
						}
					} else {
						for (const e of entries) out.push({ json: e });
					}
				} catch (err) {
					// Một Page lỗi không làm hỏng cả vòng: ghi lỗi và sang Page kế. Ở chế độ một Page thì báo lỗi như cũ.
					if (!multi) throw err;
					log('LỖI Page ' + page.id + ': ' + err.message);
					out.push({ json: { success: false, ...base, page_error: err.message } });
				}
			}

			// Từ khóa tìm kiếm: chỉ sang từ khóa kế khi lượt chạy là thật và có người thực hiện (chạy thử thì giữ nguyên)
			if (SEARCH && searchPick && lastAttempted && !joinOpts.dryRun) SEARCH_MOD.advanceSearchKeywords(searchPick.key, searchPick.next);
			// Chỉ dời con trỏ khi lần chạy là thật (Dry Run của thao tác tham gia thì không)
			if (rotation && lastAttempted && !(op === 'suggestAndJoin' && joinOpts.dryRun)) {
				if (rotation.mode === 'account_page') { advanceTwoLevel(rotation.key, attemptedPairs); rotation.last_account_after = attemptedPairs[attemptedPairs.length - 1].account; }
				else writeCursor(rotation.key, lastAttempted);
				rotation.advanced = true;
				rotation.last_page_after = lastAttempted;
			}

			if (debug) {
				const first = perPage[0] || {};
				out.push({
					json: {
						debug: true,
						pages: first.pages,
						page_info: first.page_info,
						timed_out: first.timed_out,
						timings: first.timings,
						pages_run: pages.map((p) => p.id),
						...(dailyOn ? { daily: dailyInfo } : {}),
						...(joinPaused.length ? { join_paused: joinPaused } : {}),
						...(SEARCH ? { search: { keywords: searchKw, mode: searchCfg ? 'graphql' : 'html', next_keyword_index: searchPick && searchPick.next } } : {}),
						pages_skipped_for_time: skippedForTime || undefined,
						rotation: rotation || undefined,
						raw_response_snippet: first.raw,
					},
				});
			}
			tidy();
			if (wantNotice) {
				const results = out.map((o) => o.json);
				const parts = formatJoinNotice({ ...noticeInfo(), results, rotation, skippedForTime, atMs: Date.now(), durationMs: Date.now() - t0 });
				if (buildNotice) parts.forEach((text, i) => out.push({ json: { notice: true, parse_mode: 'HTML', part: i + 1, parts: parts.length, text } }));
				if (tgs.tg) {
					const sm = summarizeJoin(results);
					const quiet = !!this.getNodeParameter('quietWhenNothing', 0, false) && !sm.active && !sm.failures; // chỉ im lặng khi KHÔNG có nhóm nào được thử / sẽ thử (kể cả chạy thử, kể cả lỗi) và không có lỗi
					out.push({ json: quiet ? { telegram: true, state: tgs.state, sent: 0, quiet: 'lượt này không có gì đáng chú ý nên không gửi (đang bật "Chỉ Báo Khi Có Gì Đáng Chú Ý")' } : { telegram: true, state: tgs.state, ...(await sendTelegramParts(tgs.tg, parts)) } }); // gửi lỗi KHÔNG làm hỏng việc tham gia nhóm; kết quả ghi rõ lý do
				}
			}
			if (notifyOp && tgs.state !== 'tắt' && !tgs.tg) out.push({ json: { telegram: true, sent: 0, state: tgs.state } }); // bật nhưng thiếu cấu hình: nói rõ vì sao không gửi
			if (notifyOp) activity.record(this, activity.fromJoin({ results: out.map((o) => o.json), op: op0, personal, dryRun: joinOpts.dryRun, daily: dailyOn ? dailyInfo : undefined, joinPaused, nodeLabel: SEARCH ? 'Tham gia nhóm theo từ khóa' : undefined }));
			return [out];
		} catch (error) {
			log('LỖI: ' + error.message);
			if (notifyOp) activity.record(this, activity.fromJoin({ results: out.map((o) => o.json), op: op0, personal, dryRun: joinOpts.dryRun, daily: dailyOn ? dailyInfo : undefined, fatal: error.message, joinPaused, nodeLabel: SEARCH ? 'Tham gia nhóm theo từ khóa' : undefined }));
			const keepGoing = this.continueOnFail();
			let errTg = null;
			if (notifyOp) { // lỗi toàn lượt: vẫn báo Telegram (kể cả khi node không đặt "tiếp tục khi lỗi")
				try {
					if (wantNotice) {
						const parts = formatJoinNotice({ ...noticeInfo(), results: [...out.map((o) => o.json), { success: false, error: error.message }], atMs: Date.now(), durationMs: Date.now() - t0 });
						if (buildNotice && keepGoing) parts.forEach((text, i) => out.push({ json: { notice: true, parse_mode: 'HTML', part: i + 1, parts: parts.length, text } }));
						if (tgs.tg) errTg = { telegram: true, state: tgs.state, ...(await sendTelegramParts(tgs.tg, parts)) };
					} else if (tgs.state !== 'tắt') errTg = { telegram: true, sent: 0, state: tgs.state };
					if (!errTg && tgs.state !== 'tắt' && !tgs.tg) errTg = { telegram: true, sent: 0, state: tgs.state };
				} catch (e) { /* không dựng/gửi được tin thì giữ nguyên mục lỗi */ }
			}
			if (keepGoing) {
				out.push({ json: { success: false, error: error.message } });
				if (errTg) out.push({ json: errTg });
				return [out];
			}
			if (error instanceof NodeOperationError) throw error;
			throw new NodeOperationError(node, error.message);
		}
}

module.exports = { FacebookGroupDiscover, runDiscover, PERSONAL_OP, PAGE_OP };
