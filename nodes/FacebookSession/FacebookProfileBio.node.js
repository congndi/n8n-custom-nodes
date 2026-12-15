'use strict';
// Node "Facebook - Tiểu Sử (Thêm / Sửa)": thêm hoặc sửa TIỂU SỬ của tài khoản cá nhân hoặc Page.
//   Đọc tiểu sử hiện tại: chưa có -> THÊM, có rồi -> SỬA (đã đúng nội dung thì giữ nguyên, không gửi thừa).
//   Một hoặc tất cả tài khoản/Page (xoay vòng, mỗi lượt vài người), có chạy thử, giới hạn độ dài, mỗi người một nội dung, Telegram theo mẫu chung, nhật ký cho báo cáo ngày.
//   Phần LƯU dùng truy vấn GraphQL do người dùng dán một lần (Doc ID + Variables mẫu): xem hướng dẫn đi kèm.
const { NodeOperationError } = require('n8n-workflow');
const { loadSessionFor, listAccounts } = require('./session');
const { fetchFreshTokens, buildPageCookie, personalCookie, fetchManagedPages } = require('./fbCompose');
const { ALL_ACCOUNTS, personalAccountIds, accountUsable, parseAccountList } = require('./fbAccounts');
const { resolveAllPages, noPagesMessage, vnTime } = require('./fbLists');
const { readCursor, writeCursor, sortIds, pickRotation } = require('./fbRotation');
const { TELEGRAM_CREDENTIAL, telegramState, sendTelegramParts, workflowMeta } = require('./fbTelegram');
const { formatBioNotice, summarizeBio } = require('./fbNotice');
const activity = require('./fbActivity');
const bio = require('./fbBio');
const { FacebookGroupDiscover } = require('./FacebookGroupDiscover.node.js');

const PERSONAL_OP = 'bioPersonal';
const PAGE_OP = 'bioPage';
const OPS = [PERSONAL_OP, PAGE_OP];
const TG_TOGGLE = 'Gửi Tin Telegram (Mẫu Chung)';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const clamp = (v, lo, hi, d) => { const n = Number(v); return Number.isFinite(n) ? Math.min(hi, Math.max(lo, n)) : d; };
const clone = (x) => JSON.parse(JSON.stringify(x));
const baseDesc = new FacebookGroupDiscover().description;
const baseMethods = new FacebookGroupDiscover().methods.loadOptions;

// Ô Telegram dùng đúng khai báo của node tham gia nhóm (cùng nhãn, cùng thứ tự); chỉ đổi thao tác áp dụng
const tgProp = (name) => { const p = clone(baseDesc.properties.find((x) => x.name === name)); if (p.displayOptions && p.displayOptions.show) p.displayOptions.show.operation = OPS; return p; };

const DEF = bio.DEFAULT_SAVE;
const DEF_FB = bio.DEFAULT_FALLBACK;
const GUIDE = 'ĐÃ ĐIỀN SẴN theo yêu cầu thật đã bắt (cá nhân và Page dùng chung); chỉ cần bắt lại và dán đè khi Facebook đổi Doc ID. Cách lấy (chỉ cần chép 3 giá trị): mở trang cá nhân > Giới thiệu > Tiểu sử, bấm F12 > Network, lọc graphql, nhập một nội dung thử rồi Lưu, bấm vào yêu cầu có tên ProfileCometBioFieldSaveMutation (chuột phải > Copy > Copy as cURL cũng được). Lấy: doc_id (dòng cuối của dữ liệu), fb_api_req_friendly_name (hoặc dòng x-fb-friendly-name), và variables (chuỗi JSON đã giải mã). Trong variables, đổi nội dung thử thành {{bio}}, mã người thực hiện (actor_id) thành {{actorId}}, sectionToken thành {{sectionToken}} (node tự tính cho từng tài khoản), collectionToken thành {{collectionToken}} (mã riêng của từng trang: node tự tìm, không thấy thì để null). TUYỆT ĐỐI KHÔNG dán cookie/fb_dtsg.';

class FacebookProfileBio {
	constructor() {
		this.description = {
			displayName: 'Facebook - Tiểu Sử (Thêm / Sửa)',
			name: 'facebookProfileBio',
			icon: 'file:facebook.svg',
			group: ['transform'],
			version: 1,
			description: 'Thêm hoặc sửa tiểu sử của tài khoản cá nhân / Page: chưa có thì thêm, có rồi thì sửa (đã đúng thì giữ nguyên). Một hoặc tất cả tài khoản/Page, xoay vòng, chạy thử, mỗi người một nội dung, tự gửi Telegram',
			defaults: { name: 'Facebook - Tiểu Sử (Thêm / Sửa)' },
			inputs: ['main'],
			outputs: ['main'],
			credentials: [clone(TELEGRAM_CREDENTIAL)],
			properties: [
				{
					displayName: 'Thao Tác',
					name: 'operation',
					type: 'options',
					noDataExpression: true,
					default: PERSONAL_OP,
					options: [
						{ name: 'Tài Khoản Cá Nhân: Thêm / Sửa Tiểu Sử', value: PERSONAL_OP, description: 'Đặt tiểu sử (bio) cho một hoặc tất cả tài khoản cá nhân', action: 'Thêm hoặc sửa tiểu sử tài khoản cá nhân' },
						{ name: 'Page: Thêm / Sửa Tiểu Sử (Giới Thiệu)', value: PAGE_OP, description: 'Đặt tiểu sử / giới thiệu ngắn cho một hoặc tất cả Page', action: 'Thêm hoặc sửa tiểu sử Page' },
					],
				},
				{ displayName: 'Tài Khoản', name: 'account', type: 'options', typeOptions: { loadOptionsMethod: 'getAccounts' }, default: '', required: true, description: 'Tài khoản cá nhân thực hiện (hoặc "Tất cả tài khoản cá nhân đã lưu"). Với thao tác Page: tài khoản quản lý Page, hoặc "Tất cả" khi Nguồn Page là Tất Cả Page' },
				{ displayName: 'Ngoại Trừ Các Tài Khoản', name: 'excludeAccounts', type: 'multiOptions', typeOptions: { loadOptionsMethod: 'getExcludableAccounts' }, default: [], displayOptions: { show: { account: [ALL_ACCOUNTS] } }, description: 'Các tài khoản KHÔNG đụng tới (chỉ có nghĩa khi chọn Tất cả)' },
				{
					displayName: 'Nguồn Page',
					name: 'pageSource',
					type: 'options',
					default: 'fixed',
					displayOptions: { show: { operation: [PAGE_OP] } },
					options: [
						{ name: 'Một Page Cố Định', value: 'fixed' },
						{ name: 'Tất Cả Page (Tự Lấy Danh Sách, Loại Page Chỉ Có Meta Business Suite)', value: 'all' },
					],
				},
				{ displayName: 'Page', name: 'pageActorId', type: 'options', typeOptions: { loadOptionsMethod: 'getManagedPages', loadOptionsDependsOn: ['account'] }, default: '', displayOptions: { show: { operation: [PAGE_OP], pageSource: ['fixed'] } }, description: 'Page sẽ được đặt tiểu sử' },
				{ displayName: 'Chỉ Lấy Page Có Tên Chứa', name: 'pageKeywords', type: 'string', default: '', displayOptions: { show: { operation: [PAGE_OP], pageSource: ['all'] } }, description: 'Để trống = mọi Page. Mỗi dòng/dấu phẩy một từ' },
				{ displayName: 'Bỏ Page Có Tên Chứa', name: 'pageExcludeKeywords', type: 'string', default: '', displayOptions: { show: { operation: [PAGE_OP], pageSource: ['all'] } }, description: 'Để trống = không bỏ Page nào' },
				{
					displayName: 'Nội Dung Tiểu Sử',
					name: 'bioText',
					type: 'string',
					typeOptions: { rows: 4 },
					default: '',
					required: true,
					placeholder: 'Yêu golf, cuối tuần ra sân ⛳',
					description: 'Nội dung cần đặt. BIẾN: {page} = tên Page (chỉ thao tác Page), {ten} = tên người thực hiện (tên Page hoặc tên tài khoản). XUỐNG DÒNG ĐƯỢC GIỮ NGUYÊN (dòng trống bị bỏ). Độ dài tính SAU KHI thay biến, mỗi xuống dòng tính 2 ký tự, và phải NHỎ HƠN giới hạn (101 cá nhân, 255 Page): Page nào vượt thì bị bỏ qua và cảnh báo. Nếu chọn "Mỗi Người Một Nội Dung" thì mỗi dòng là một mẫu (muốn mỗi mẫu nhiều dòng: ngăn các mẫu bằng một dòng chỉ có ---).',
				},
				{
					displayName: 'Cách Dùng Nội Dung',
					name: 'bioMode',
					type: 'options',
					default: 'same',
					options: [
						{ name: 'Mọi Người Cùng Một Nội Dung', value: 'same' },
						{ name: 'Mỗi Người Một Nội Dung (Mỗi Dòng Là Một Mẫu, Gán Theo Thứ Tự, Quay Vòng)', value: 'perActor', description: 'Tránh nhiều tài khoản có tiểu sử giống hệt nhau (dễ bị nhận ra là hàng loạt). Người thứ i dùng dòng thứ i, hết thì quay lại dòng đầu; gán cố định theo thứ tự mã nên lần sau vẫn đúng mẫu cũ' },
					],
				},
				{
					displayName: 'Kiểu Ghi',
					name: 'writeMode',
					type: 'options',
					default: 'addOrEdit',
					options: [
						{ name: 'Chưa Có Thì Thêm, Có Rồi Thì Sửa', value: 'addOrEdit', description: 'Đặt nội dung mới cho mọi người; người đã có đúng nội dung này thì giữ nguyên' },
						{ name: 'Chỉ Thêm Khi Chưa Có (Không Đụng Tiểu Sử Đã Có)', value: 'addOnly' },
						{ name: 'Chỉ Sửa Khi Đã Có (Không Thêm Mới)', value: 'editOnly' },
					],
				},
				{ displayName: 'Số Người Mỗi Lần Chạy', name: 'actorsPerRun', type: 'number', typeOptions: { minValue: 1, maxValue: 50 }, default: 3, description: 'Mỗi lượt chỉ làm vài tài khoản/Page rồi xoay vòng sang người kế tiếp ở lượt sau. Sửa hàng loạt cùng lúc dễ bị Facebook để ý' },
				{ displayName: 'Khóa Xoay Vòng', name: 'rotationKey', type: 'string', default: 'default', description: 'Workflow dùng khóa khác nhau thì xoay vòng riêng' },
				{ displayName: 'Bỏ Qua Người Đã Đặt Đúng Nội Dung Này Lần Trước', name: 'skipDone', type: 'boolean', default: true, description: 'Dựa trên lịch sử công cụ tự ghi: không đọc lại, không đặt lại. Tắt đi nếu muốn kiểm tra lại cả người đã làm (ví dụ nghi có ai đó sửa tay)' },
				{ displayName: 'Giới Hạn Độ Dài (Ký Tự, 0 = Mặc Định)', name: 'maxLength', type: 'number', typeOptions: { minValue: 0, maxValue: 2000 }, default: 0, description: 'Giới hạn của Facebook: tiểu sử tài khoản cá nhân 101 ký tự, Page 255 ký tự. Nội dung phải NHỎ HƠN giá trị này (chừa 1 ký tự cho an toàn); mỗi xuống dòng tính 2 ký tự; tên Page thay vào {page} cũng được tính. Dài hơn thì báo lỗi / cảnh báo, KHÔNG tự cắt' },
				{ displayName: 'Chạy Thử (Không Lưu Thật)', name: 'dryRun', type: 'boolean', default: true, description: 'Bật: chỉ đọc tiểu sử hiện tại và cho biết sẽ thêm/sửa gì, không lưu. Tắt đi khi đã kiểm tra' },
				{ displayName: 'Chờ Ngẫu Nhiên Giữa Hai Người', name: 'randomDelay', type: 'boolean', default: true },
				{ displayName: 'Chờ Tối Thiểu (Giây)', name: 'delayMin', type: 'number', default: 30, displayOptions: { show: { randomDelay: [true] } } },
				{ displayName: 'Chờ Tối Đa (Giây)', name: 'delayMax', type: 'number', default: 90, displayOptions: { show: { randomDelay: [true] } } },
				{ displayName: 'Ngân Sách Thời Gian (Giây)', name: 'timeBudget', type: 'number', default: 240, description: 'Hết thời gian thì dừng, số người còn lại sang lượt sau' },
				{ displayName: 'Bỏ Qua Tài Khoản Đã Chết', name: 'skipDeadAccounts', type: 'boolean', default: true },
				// ---- Truy vấn LƯU (dán một lần, riêng cho tài khoản cá nhân và cho Page) ----
				{ displayName: 'Doc ID Truy Vấn Lưu Tiểu Sử (Cá Nhân)', name: 'personalDocId', type: 'string', default: DEF.docId, displayOptions: { show: { operation: [PERSONAL_OP] } }, description: 'Cần điền để LƯU THẬT (chạy thử không cần). ' + GUIDE },
				{ displayName: 'Tên Truy Vấn (Cá Nhân)', name: 'personalFriendlyName', type: 'string', default: DEF.friendlyName, displayOptions: { show: { operation: [PERSONAL_OP] } }, description: 'Giá trị fb_api_req_friendly_name của yêu cầu đã bắt' },
				{ displayName: 'Variables Mẫu (Cá Nhân)', name: 'personalVariables', type: 'string', typeOptions: { rows: 9 }, default: DEF.variables, displayOptions: { show: { operation: [PERSONAL_OP] } }, description: 'Giá trị "variables" đã bắt, sửa nội dung thử thành {{bio}}. Có thể dùng {{actorId}} (mã người thực hiện), {{sectionToken}} (tự tính theo mã người thực hiện), {{collectionToken}} (tự tìm trong trang, không thấy thì null), {{uuid}} (mã ngẫu nhiên). Đã điền sẵn mẫu đúng theo yêu cầu thật đã bắt' },
				{ displayName: 'Doc ID Truy Vấn Lưu Giới Thiệu (Page)', name: 'pageDocId', type: 'string', default: DEF.docId, displayOptions: { show: { operation: [PAGE_OP] } }, description: 'Cần điền để LƯU THẬT (chạy thử không cần). Bắt ở trang của Page khi bạn đang chuyển sang dùng Facebook với tư cách Page đó. ' + GUIDE },
				{ displayName: 'Tên Truy Vấn (Page)', name: 'pageFriendlyName', type: 'string', default: DEF.friendlyName, displayOptions: { show: { operation: [PAGE_OP] } } },
				{ displayName: 'Variables Mẫu (Page)', name: 'pageVariables', type: 'string', typeOptions: { rows: 9 }, default: DEF.variables, displayOptions: { show: { operation: [PAGE_OP] } }, description: 'Giá trị "variables" đã bắt từ trang của Page, sửa nội dung thử thành {{bio}}. Có thể dùng {{actorId}} (mã Page), {{sectionToken}} (tự tính theo mã Page), {{collectionToken}} (tự tìm trong trang), {{uuid}}. Đã điền sẵn mẫu đúng theo yêu cầu thật đã bắt (cùng cấu trúc với cá nhân)' },
				{ displayName: 'Truy Vấn Dự Phòng: Doc ID (Giao Diện Khung Intro)', name: 'fallbackDocId', type: 'string', default: DEF_FB.docId, description: 'Dùng cho tài khoản/Page KHÔNG có trang directory_intro (không tìm được collectionToken), ví dụ tài khoản có giao diện khác như Đỗ Thị Hương: lưu bằng truy vấn của khung "Intro" trên dòng thời gian (ProfileCometSetBioMutation). Đã điền sẵn theo yêu cầu thật đã bắt. Xóa trống = tắt dự phòng (tài khoản đó sẽ báo lỗi như trước)' },
				{ displayName: 'Truy Vấn Dự Phòng: Tên Truy Vấn', name: 'fallbackFriendlyName', type: 'string', default: DEF_FB.friendlyName },
				{ displayName: 'Truy Vấn Dự Phòng: Variables Mẫu', name: 'fallbackVariables', type: 'string', typeOptions: { rows: 9 }, default: DEF_FB.variables, description: 'Chỗ giữ: {{bio}}, {{actorId}}, {{profileTileViewId}} (tự tính theo mã), {{uuid}}. Đã điền sẵn theo yêu cầu thật; publish_bio_feed_story = false nên KHÔNG đăng bài thông báo đổi tiểu sử' },
				{ displayName: 'Tài Khoản Lỗi: Chờ Bao Lâu Mới Thử Lại (Giờ)', name: 'retryAfterHours', type: 'number', typeOptions: { minValue: 0, maxValue: 720 }, default: 24, description: 'Tài khoản/Page vừa bị lỗi khi cập nhật thì tạm gác bấy nhiêu giờ rồi mới thử lại, để vòng lặp không kẹt ở một tài khoản hỏng và không thử dồn dập' },
				{ displayName: 'Tài Khoản Lỗi: Thử Tối Đa Bao Nhiêu Lần', name: 'maxAttempts', type: 'number', typeOptions: { minValue: 1, maxValue: 20 }, default: 3, description: 'Lỗi từng này lần liên tiếp (cùng nội dung) thì BỎ QUA cho tới khi bạn đổi nội dung hoặc xóa lỗi. Nhờ vậy mọi vòng lặp luôn kết thúc' },
				tgProp('sendTelegram'),
				tgProp('telegramChatId'),
				tgProp('quietWhenNothing'),
				tgProp('buildNotice'),
				{ displayName: 'Gỡ Lỗi (Kèm Chẩn Đoán Đọc Trang)', name: 'debug', type: 'boolean', default: false, description: 'Thêm vào kết quả bản chẩn đoán việc đọc tiểu sử hiện tại và mục debug' },
			],
		};
		this.methods = {
			loadOptions: {
				getExcludableAccounts: baseMethods.getExcludableAccounts,
				getManagedPages: baseMethods.getManagedPages,
				async getAccounts() {
					const list = listAccounts().filter((x) => !x.pageActorId).sort((a, b) => String(b.savedAt).localeCompare(String(a.savedAt)));
					if (!list.length) return [{ name: '(Chưa có phiên — chạy node Đăng Nhập trước)', value: '' }];
					const items = list.map((x) => ({ name: (x.name || '(không tên)') + ' _ ' + x.uid + ' _ ' + vnTime(x.savedAt), value: x.uid }));
					items.unshift({ name: '⭐ Tất cả tài khoản cá nhân đã lưu (' + list.length + ')', value: ALL_ACCOUNTS, description: 'Xoay vòng giữa các tài khoản, tự bỏ tài khoản đã chết. Với thao tác Page: dùng cùng Nguồn Page = Tất Cả Page' });
					return items;
				},
			},
		};
	}

	async execute() {
		const items = this.getInputData();
		const node = this.getNode();
		const t0 = Date.now();
		const P = (k, d) => this.getNodeParameter(k, 0, d);
		const log = (m) => console.log('[FB-Bio] +' + (Date.now() - t0) + 'ms ' + m);
		const op = String(P('operation', PERSONAL_OP));
		const personal = op === PERSONAL_OP;
		const out = [];
		const results = () => out.map((o) => o.json);
		const dryRun = !!P('dryRun', true);
		const debug = !!P('debug', false);
		const writeMode = String(P('writeMode', 'addOrEdit'));
		const bioMode = String(P('bioMode', 'same'));
		const skipDone = !!P('skipDone', true);
		const perRun = Math.floor(clamp(P('actorsPerRun', 3), 1, 50, 3));
		const limit = Math.floor(clamp(P('maxLength', 0), 0, 2000, 0)) || (personal ? bio.LIMIT.personal : bio.LIMIT.page);
		let bioText = '';
		try { bioText = String(P('bioText', '') === undefined || P('bioText', '') === null ? '' : P('bioText', '')); } catch (e) { bioText = ''; }
		const tgs = await telegramState(this, 0, true, TG_TOGGLE);
		const buildNotice = !!P('buildNotice', true);
		const wantNotice = buildNotice || !!tgs.tg;
		const info = { personal, writeMode, bioMode, bioSample: bioMode === 'same' ? bio.normKeepLines(bioText) : '', bioCount: bioMode === 'perActor' ? bio.parseBioTemplates(bioText).length : 0, maxLength: limit, maxPerRun: perRun, workflow: workflowMeta(this), remaining: 0, alreadyDone: 0, skippedForTime: 0, allDone: false };
		const act = (extra) => activity.record(this, activity.fromBio({ results: results(), op, personal, dryRun, ...extra }));

		try {
			// ---------- cấu hình ----------
			if (!bio.norm(bioText) && !(bioMode === 'perActor' && bio.parseBioTemplates(bioText).length)) throw new NodeOperationError(node, 'Chưa nhập nội dung tiểu sử.');
			const cfg = personal
				? { docId: String(P('personalDocId', DEF.docId) || '').trim(), friendlyName: String(P('personalFriendlyName', DEF.friendlyName) || '').trim(), variables: String(P('personalVariables', DEF.variables) || '') }
				: { docId: String(P('pageDocId', DEF.docId) || '').trim(), friendlyName: String(P('pageFriendlyName', DEF.friendlyName) || '').trim(), variables: String(P('pageVariables', DEF.variables) || '') };
			const fbCfg = { docId: String(P('fallbackDocId', DEF_FB.docId) || '').trim(), friendlyName: String(P('fallbackFriendlyName', DEF_FB.friendlyName) || '').trim(), variables: String(P('fallbackVariables', DEF_FB.variables) || ''), crn: DEF_FB.crn };
			const retryMs = clamp(P('retryAfterHours', 24), 0, 720, 24) * 3600000;
			const maxAttempts = Math.floor(clamp(P('maxAttempts', 3), 1, 20, 3));
			if (!dryRun && !cfg.docId) throw new NodeOperationError(node, 'Chưa dán Doc ID truy vấn lưu tiểu sử ' + (personal ? '(cá nhân)' : '(Page)') + ' nên chưa lưu thật được. Cứ để Chạy Thử để xem kế hoạch thêm/sửa, hoặc làm theo hướng dẫn lấy Doc ID rồi dán vào các ô Nâng Cao.');
			if (!dryRun) { try { bio.renderVariables(cfg.variables, { bio: 'thử', actorId: '0' }); if (fbCfg.docId) bio.renderVariables(fbCfg.variables, { bio: 'thử', actorId: '0' }); } catch (e) { throw new NodeOperationError(node, e.message); } }

			// ---------- người thực hiện ----------
			const uid = String(P('account', '') || '').trim();
			const allAccounts = uid === ALL_ACCOUNTS;
			const excludedUids = allAccounts ? parseAccountList(P('excludeAccounts', [])) : [];
			const s = !allAccounts ? uid && loadSessionFor(uid) : null;
			if (!allAccounts && !s) throw new NodeOperationError(node, 'Chưa có phiên cho tài khoản đã chọn. Chạy node Đăng Nhập trước.');
			if (personal && s && s.pageActorId) throw new NodeOperationError(node, 'Thao tác cá nhân cần chọn tài khoản CÁ NHÂN, nhưng "' + (s.name || uid) + '" là phiên của một Page.');
			const pageSrc = personal ? 'personal' : String(P('pageSource', 'fixed'));
			if (allAccounts && !personal && pageSrc !== 'all') throw new NodeOperationError(node, 'Tài Khoản "Tất cả" với thao tác Page chỉ dùng được khi Nguồn Page là "Tất Cả Page".');
			const list = [];
			const accSkipped = [];
			const accErrors = [];
			if (personal) {
				const ids = allAccounts ? personalAccountIds() : [uid];
				for (const a of ids) {
					if (allAccounts && excludedUids.includes(a)) { const sx = loadSessionFor(a) || {}; accSkipped.push({ account_uid: a, account_name: sx.name || '', kind: 'excluded', reason: 'ngoại trừ theo cấu hình' }); continue; }
					const st = allAccounts ? accountUsable(a) : { ok: true, session: s };
					if (!st.ok) { accSkipped.push({ account_uid: a, reason: st.reason }); continue; }
					const nm = (st.session && st.session.name) || '';
					list.push({ id: a, name: nm, account: a, account_name: nm, personal: true });
				}
				if (!list.length) throw new NodeOperationError(node, 'Không có tài khoản cá nhân nào dùng được' + (accSkipped.length ? ' (' + [...new Set(accSkipped.map((x) => x.account_uid + ': ' + x.reason))].join('; ') + ')' : '') + '.');
			} else if (pageSrc === 'all') {
				const r = await resolveAllPages({
					uid, session: s,
					include: String(P('pageKeywords', '') || ''), exclude: String(P('pageExcludeKeywords', '') || ''),
					checkAccess: true, force: false, skipDead: !!P('skipDeadAccounts', true), priority: [], excludeAccounts: excludedUids,
				});
				list.push(...r.list); accSkipped.push(...r.skipped); accErrors.push(...r.errors);
				if (!list.length) throw new NodeOperationError(node, noPagesMessage(accSkipped, accErrors));
			} else {
				const pid = String(P('pageActorId', '') || '').trim();
				if (!pid) throw new NodeOperationError(node, 'Chưa chọn Page.');
				const entry = { id: pid, name: '', account: uid, account_name: (s && s.name) || '' };
				if (bio.usesVars(bioText)) {
					// Cần tên Page cho {page}/{ten}: lấy TÊN HIỆN TẠI từ danh sách Page của tài khoản (tên lưu trong phiên có thể là tên rất cũ, từ trước khi đổi tên)
					try { const mp = await fetchManagedPages(personalCookie(s.cookie), s.userAgent); const hit = (mp || []).find((x) => String(x.id) === pid); if (hit && hit.name) { entry.name = String(hit.name).trim(); entry.nameFresh = true; } else entry.nameFresh = false; } catch (e) { entry.nameFresh = false; log('không lấy được danh sách Page để biết tên hiện tại: ' + e.message); }
				}
				list.push(entry);
			}

			// ---------- nội dung cho từng người (kiểm tra độ dài NGAY, trước khi gọi Facebook) ----------
			const sorted = sortIds(list.map((p) => p.id));
			// Tên để thay biến {page} / {ten}: tên Page (hoặc tên tài khoản cá nhân). Page đặt cố định thì lấy từ phiên đã lưu
			const nameOfActor = (p) => String(p.name || (!p.personal && (loadSessionFor(p.id) || {}).name) || '').trim(); // tên đã lưu trong phiên chỉ là phương án cuối cùng; tên thật được đối chiếu lại sau khi đọc trang
			const tplFor = (p) => bio.chooseBio({ text: bioText, mode: bioMode, index: sorted.indexOf(String(p.id)) }); // mẫu CHƯA thay biến
			const bioFor = (p) => bio.normKeepLines(bio.fillVars(tplFor(p), { page: nameOfActor(p), ten: nameOfActor(p) }));
			const anyVar = list.some((p) => bio.usesVars(tplFor(p)));
			if (personal && list.some((p) => bio.usesPageVar(tplFor(p)))) throw new NodeOperationError(node, 'Biến {page} chỉ dùng cho thao tác Page. Với tài khoản cá nhân hãy dùng {ten} (tên tài khoản).');
			const tooLongMsg = (b) => 'Nội dung tiểu sử dài ' + bio.bioLength(b) + ' ký tự (mỗi xuống dòng tính 2 ký tự cho an toàn), PHẢI NHỎ HƠN ' + limit + ' (tối đa ' + (limit - 1) + ') ("' + bio.oneLine(b).slice(0, 40) + '…"). Rút gọn lại hoặc chỉnh ô "Giới Hạn Độ Dài".';
			const problems = []; // người không dùng được nội dung (quá dài sau khi thay biến, thiếu tên...): báo cảnh báo, KHÔNG gọi Facebook cho họ
			if (!anyVar) {
				const bad = list.map((p) => ({ p, b: bioFor(p) })).filter((x) => !x.b || bio.exceeds(x.b, limit));
				if (bad.length) throw new NodeOperationError(node, bad[0].b ? tooLongMsg(bad[0].b) : 'Có người nhận nội dung trống.');
			} else {
				// Có biến: kiểm tra TỪNG người (tên dài ngắn khác nhau). Nếu mẫu đã quá dài ngay cả khi tên để trống thì dừng hẳn.
				const blank = (p) => bio.normKeepLines(bio.fillVars(tplFor(p), { page: '', ten: '' }));
				if (list.every((p) => !blank(p) || bio.exceeds(blank(p), limit))) throw new NodeOperationError(node, 'Nội dung quá dài ngay cả khi thay {page}/{ten} bằng chuỗi trống: ' + tooLongMsg(blank(list[0]) || ' '));
				for (const p of list) {
					const tpl = tplFor(p); const text = bioFor(p);
					if (!tpl) problems.push({ p, status: 'skipped_empty', text, reason: 'nội dung trống' });
					else if (bio.usesVars(tpl) && !nameOfActor(p)) problems.push({ p, status: 'skipped_no_name', text, reason: 'không biết tên ' + (personal ? 'tài khoản' : 'Page') + ' để thay {page}/{ten}' });
					else if (bio.exceeds(text, limit)) problems.push({ p, status: 'skipped_too_long', text, reason: 'sau khi thay biến dài ' + bio.bioLength(text) + ' ký tự, phải nhỏ hơn ' + limit });
				}
				for (const x of problems) list.splice(list.indexOf(x.p), 1);
			}
			info.tooLong = problems.map((x) => ({ name: nameOfActor(x.p) || x.p.id, len: bio.bioLength(x.text), status: x.status }));

			// ---------- bỏ người đã đặt đúng nội dung này (trước khi xoay vòng, để con trỏ không kẹt) ----------
			let todo = list;
			if (skipDone) todo = list.filter((p) => (bio.usesVars(tplFor(p)) && p.nameFresh === false) || !bio.sameBioStrict((bio.getHistory(p.id) || {}).text, bioFor(p))); // tên Page chưa chắc mới thì KHÔNG tin lịch sử "đã làm"
			info.alreadyDone = list.length - todo.length;
			// Tài khoản vừa lỗi: tạm gác (chờ retryAfterHours) rồi mới thử lại; lỗi đủ maxAttempts lần với cùng nội dung thì bỏ cuộc. Nhờ đó vòng lặp luôn kết thúc.
			const cooling = [], givenUp = [];
			const nowMs0 = Date.now();
			todo = todo.filter((p) => {
				const f = bio.getFail(p.id);
				if (!f || !bio.sameBioStrict(f.text, bioFor(p))) return true;
				if (Number(f.count) >= maxAttempts) { givenUp.push(p); return false; }
				if (nowMs0 - Date.parse(f.at || 0) < retryMs) { cooling.push(p); return false; }
				return true;
			});
			info.cooling = cooling.length; info.givenUp = givenUp.length;
			let pages = todo;
			let rotation = null;
			if (todo.length > perRun) {
				const key = String(P('rotationKey', 'default') || 'default') + '#bio-' + (personal ? 'u' : 'p');
				const cur = readCursor(key);
				const chosen = pickRotation(sortIds(todo.map((p) => p.id)), cur && cur.lastPageId, perRun);
				pages = chosen.map((id) => todo.find((p) => String(p.id) === String(id)));
				rotation = { key, total: todo.length, per_run: perRun, last_before: cur && cur.lastPageId ? cur.lastPageId : null, advanced: false };
			}
			info.remaining = Math.max(0, todo.length - pages.length);
			if (!pages.length) {
				info.allDone = !cooling.length && !givenUp.length;
				out.push({ json: { success: true, count: 0, all_done: info.allDone, total: list.length, waiting_retry: cooling.length, given_up: givenUp.length, note: info.allDone ? 'Tất cả ' + list.length + ' ' + (personal ? 'tài khoản' : 'Page') + ' đã đặt đúng nội dung này, không cần làm gì thêm.' : 'Không còn tài khoản mới để làm. ' + cooling.length + ' tài khoản lỗi đang chờ thử lại, ' + givenUp.length + ' tài khoản đã lỗi ' + maxAttempts + ' lần nên bỏ qua (đổi nội dung hoặc xóa lỗi để thử lại).' } });
			}

			// ---------- xử lý từng người ----------
			const timeBudget = clamp(P('timeBudget', 240), 30, 3600, 240);
			const dMin = clamp(P('delayMin', 30), 0, 600, 30), dMax = clamp(P('delayMax', 90), 0, 600, 90);
			const randomDelay = !!P('randomDelay', true);
			const baseOf = (page) => (page.personal ? { actor_type: 'personal', account_uid: page.id, ...(page.name ? { account_name: page.name } : {}) } : { page_id: page.id, ...(page.name ? { page_name: page.name } : {}), ...(page.account ? { account_uid: page.account, ...(page.account_name ? { account_name: page.account_name } : {}) } : {}) });
			let lastAttempted = null;
			let attempted = 0;
			const diag = [];
			for (let pi = 0; pi < pages.length; pi++) {
				const page = pages[pi];
				const remaining = timeBudget - (Date.now() - t0) / 1000;
				if (pi > 0) {
					let d = 0;
					if (!dryRun && randomDelay) d = Math.min(dMin, dMax) + Math.random() * (Math.max(dMin, dMax) - Math.min(dMin, dMax));
					if (remaining - d < 45) { info.skippedForTime = pages.length - pi; log('hết ngân sách thời gian: bỏ ' + info.skippedForTime + ' người còn lại sang lượt sau'); break; }
					if (d > 0) { log('chờ ' + Math.round(d) + 's trước khi sang người kế'); await sleep(d * 1000); }
				}
				lastAttempted = page.id; attempted++;
				let base = baseOf(page);
				let desired = bioFor(page);
				let nameRefreshed = null;
				try {
					const ps = page.account ? loadSessionFor(page.account) : s;
					if (!ps) throw new Error('Tài khoản ' + page.account + ' không còn phiên.');
					const cookie = page.personal ? personalCookie(ps.cookie) : buildPageCookie(ps.cookie, page.id);
					const rb = await bio.readBio({ cookie, userAgent: ps.userAgent, actorId: page.id });
					if (rb.error) throw new Error(rb.error);
					if (debug) diag.push({ id: page.id, ...rb.diag });
					// Tên HIỆN TẠI đọc từ chính trang vừa tải là nguồn đáng tin nhất: khác tên đang dùng thì thay và tính lại nội dung + độ dài
					if (rb.liveName && bio.usesVars(tplFor(page)) && rb.liveName !== nameOfActor(page)) {
						nameRefreshed = { from: nameOfActor(page) || null, to: rb.liveName };
						page.name = rb.liveName; desired = bioFor(page); base = baseOf(page);
					}
					const needTok = /\{\{collectionToken\}\}/.test(cfg.variables) && !rb.collectionToken;
					const viaFallback = needTok && !!fbCfg.docId;
					const plan = bio.planBio({ writeMode, cur: { known: rb.known, text: rb.text }, desired, hist: bio.getHistory(page.id), useHistory: skipDone });
					const row = { success: true, ...base, bio_before: rb.known ? rb.text : null, bio_before_known: rb.known, bio_after: desired, bio_length: bio.bioLength(desired), bio_max: limit, dry_run: dryRun, save_via: viaFallback ? 'timeline_intro' : 'directory_intro', ...(nameRefreshed ? { name_refreshed: nameRefreshed } : {}) };
					if (nameRefreshed && bio.exceeds(desired, limit)) {
						// sau khi đổi sang tên hiện tại thì vượt giới hạn: không gửi, cảnh báo
						row.bio_status = 'skipped_too_long'; row.reason = 'với tên hiện tại "' + rb.liveName + '" nội dung dài ' + bio.bioLength(desired) + ' ký tự, phải nhỏ hơn ' + limit;
					} else if (plan.action === 'unchanged' || plan.action.startsWith('skip_')) {
						row.bio_status = plan.action === 'unchanged' ? 'unchanged' : 'skipped_' + plan.action.slice(5);
						row.reason = plan.reason;
						if (plan.action === 'unchanged' && !dryRun) { try { bio.recordHistory(page.id, desired, 'unchanged'); } catch (e) { /* lịch sử phụ */ } }
					} else if (rb.maxBioLength && bio.exceeds(desired, rb.maxBioLength)) {
						// Facebook báo giới hạn của CHÍNH tài khoản này (max_bio_length) nhỏ hơn giới hạn đang đặt: không gửi
						row.success = false; row.bio_status = 'error';
						row.error = 'Facebook chỉ cho tối đa ' + rb.maxBioLength + ' ký tự ở tiểu sử này (max_bio_length), nội dung dài ' + bio.bioLength(desired) + ' ký tự: phải nhỏ hơn ' + rb.maxBioLength + '.';
					} else if (dryRun) {
						row.bio_status = 'dry_run';
						row.bio_planned = plan.action;
						if (!cfg.docId) row.note = 'Chưa dán Doc ID truy vấn lưu: khi tắt Chạy Thử sẽ chưa lưu được.';
						if (needTok && !viaFallback) row.note = (row.note ? row.note + ' ' : '') + 'Không tìm thấy collectionToken và đã tắt truy vấn dự phòng: khi lưu thật tài khoản này sẽ báo lỗi.';
					} else if (needTok && !viaFallback) {
						// Facebook từ chối lưu khi thiếu mã collectionToken (CRITICAL missing_required_variable_value): không gửi yêu cầu chắc chắn lỗi
						row.success = false; row.bio_status = 'error';
						row.error = 'Không tìm thấy mã collectionToken của trang' + (rb.diag && rb.diag.truncated ? ' (trang bị cắt do quá dài)' : '') + ': chưa lưu để tránh yêu cầu chắc chắn lỗi. Bật "Gỡ Lỗi" xem read[].collection_token_found rồi gửi mình chẩn đoán.';
					} else {
						const tokens = await fetchFreshTokens('discover', cookie, ps.userAgent);
						const cfgUse = viaFallback ? { ...fbCfg, referer: 'https://www.facebook.com/profile.php?id=' + page.id } : cfg;
						const r = await bio.saveBio({ tokens, cookie, userAgent: ps.userAgent, actorId: page.id, cfg: cfgUse, bio: desired, collectionToken: rb.collectionToken });
						if (r.status === 'saved') {
							row.bio_status = plan.action === 'add' ? 'added' : plan.action === 'edit' ? 'edited' : 'set';
							row.confirmed = r.confirmed;
							try { bio.recordHistory(page.id, desired, row.bio_status, rb.known ? rb.text : ''); } catch (e) { row.store_warning = 'Đã lưu nhưng không ghi được lịch sử: ' + e.message; }
						} else {
							row.success = false; row.bio_status = 'error'; row.error = r.error; row.raw_response_snippet = String(r.raw || '').slice(0, 1500);
						}
					}
					out.push({ json: row });
					if (!dryRun) { try { if (row.success === false) bio.recordFail(page.id, desired, row.error); else if (['added', 'edited', 'set', 'unchanged'].includes(row.bio_status)) bio.clearFail(page.id); } catch (e) { /* theo dõi lỗi là phụ */ } }
				} catch (err) {
					log('LỖI ' + page.id + ': ' + err.message);
					out.push({ json: { success: false, ...base, page_error: err.message } });
					if (!dryRun) { try { bio.recordFail(page.id, desired, err.message); } catch (e) { /* phụ */ } }
				}
			}
			for (const x of problems) out.push({ json: { success: true, ...baseOf(x.p), bio_status: x.status, bio_after: x.text, bio_length: bio.bioLength(x.text), bio_max: limit, reason: x.reason, dry_run: dryRun } });
			if (info.skippedForTime) out.push({ json: { success: true, count: 0, time_budget_exceeded: true, skipped_for_time: info.skippedForTime, time_budget_seconds: timeBudget, note: 'Hết ngân sách thời gian ' + timeBudget + ' giây: còn ' + info.skippedForTime + ' người sang lượt sau (lượt kế tự làm tiếp). Muốn làm nhiều hơn mỗi lượt: tăng "Ngân Sách Thời Gian" hoặc giảm thời gian chờ giữa hai người.' } });
			info.remaining = Math.max(0, todo.length - attempted);
			// Dòng tổng kết để workflow biết có cần LẶP TIẾP không: continue_loop = còn người chưa làm (không tính người đang chờ thử lại / đã bỏ cuộc). Chạy thử không bao giờ lặp.
			out.push({ json: { bio_summary: true, processed: attempted, remaining_total: info.remaining, waiting_retry: info.cooling, given_up: info.givenUp, too_long: problems.length, all_done: info.remaining === 0 && !info.cooling && !info.givenUp && !problems.length, continue_loop: !dryRun && info.remaining > 0, dry_run: dryRun } });
			if (rotation && lastAttempted && !dryRun) { writeCursor(rotation.key, lastAttempted); rotation.advanced = true; rotation.last_after = lastAttempted; }
			if (debug) out.push({ json: { debug: true, rotation: rotation || undefined, read: diag, config: { can_save: !!cfg.docId, limit, mode: writeMode, bio_mode: bioMode }, skipped: accSkipped.length ? accSkipped : undefined, errors: accErrors.length ? accErrors : undefined, done_before: info.alreadyDone } });

			if (wantNotice) {
				const parts = formatBioNotice({ ...info, results: results(), atMs: Date.now(), durationMs: Date.now() - t0 });
				if (buildNotice) parts.forEach((text, i) => out.push({ json: { notice: true, parse_mode: 'HTML', part: i + 1, parts: parts.length, text } }));
				if (tgs.tg) {
					const sm = summarizeBio(results());
					const quiet = !!P('quietWhenNothing', false) && !sm.active && !sm.failures;
					out.push({ json: quiet ? { telegram: true, state: tgs.state, sent: 0, quiet: 'lượt này không có gì đáng chú ý nên không gửi (đang bật "Chỉ Báo Khi Có Gì Đáng Chú Ý")' } : { telegram: true, state: tgs.state, ...(await sendTelegramParts(tgs.tg, parts)) } });
				}
			}
			if (tgs.state !== 'tắt' && !tgs.tg) out.push({ json: { telegram: true, sent: 0, state: tgs.state } });
			act({});
			return [out];
		} catch (error) {
			log('LỖI: ' + error.message);
			act({ fatal: error.message });
			const keepGoing = this.continueOnFail();
			let errTg = null;
			try {
				if (wantNotice) {
					const parts = formatBioNotice({ ...info, results: [...results(), { success: false, error: error.message }], atMs: Date.now(), durationMs: Date.now() - t0 });
					if (buildNotice && keepGoing) parts.forEach((text, i) => out.push({ json: { notice: true, parse_mode: 'HTML', part: i + 1, parts: parts.length, text } }));
					if (tgs.tg) errTg = { telegram: true, state: tgs.state, ...(await sendTelegramParts(tgs.tg, parts)) };
				}
				if (!errTg && tgs.state !== 'tắt' && !tgs.tg) errTg = { telegram: true, sent: 0, state: tgs.state };
			} catch (e) { /* không dựng/gửi được tin thì giữ nguyên mục lỗi */ }
			if (keepGoing) {
				out.push({ json: { success: false, error: error.message } });
				if (errTg) out.push({ json: errTg });
				return [out];
			}
			if (error instanceof NodeOperationError) throw error;
			throw new NodeOperationError(node, error.message);
		}
	}
}

module.exports = { FacebookProfileBio };
