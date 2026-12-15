'use strict';
const { NodeOperationError } = require('n8n-workflow');
const { loadSessionFor } = require('./session');
const { accountOptions, listAdminPages, listAllAccountPages, assignPages, applyKeywordFilter } = require('./fbLists');
const { ALL_ACCOUNTS, parseAccountPriority } = require('./fbAccounts');

class FacebookListPages {
	constructor() {
		this.description = {
			displayName: 'Facebook - Danh Sách Fanpage Admin',
			name: 'facebookListPages',
			icon: 'file:facebook.svg',
			group: ['transform'],
			version: 1,
			description: 'Lấy danh sách fanpage mà tài khoản đang làm admin',
			defaults: { name: 'Facebook - Danh Sách Fanpage Admin' },
			inputs: ['main'],
			outputs: ['main'],
			properties: [
				{
					displayName: 'Tài Khoản',
					name: 'account',
					type: 'options',
					typeOptions: { loadOptionsMethod: 'getAccounts' },
					default: '',
					description: 'Phiên Facebook đã lưu (nick cá nhân đang làm admin các Page). Chọn "Tất cả tài khoản cá nhân" để gom Page của mọi tài khoản (dùng cho xoay vòng nhiều tài khoản)',
				},
				{
					displayName: 'Thứ Tự Ưu Tiên Tài Khoản (UID)',
					name: 'accountPriority',
					type: 'string',
					typeOptions: { rows: 2 },
					default: '',
					placeholder: '100004721498505',
					displayOptions: { show: { account: [ALL_ACCOUNTS] } },
					description: 'Khi một Page do NHIỀU tài khoản cùng quản lý, Page chạy bằng tài khoản đứng trước trong danh sách này (mỗi dòng một UID, xem UID ở ô chọn Tài Khoản; tài khoản có quyền quản trị đầy đủ nên đứng đầu). Tài khoản không ghi ở đây xếp sau theo thứ tự UID. Để trống = theo thứ tự UID.',
				},
				{
					displayName: 'Bỏ Qua Tài Khoản Đã Chết',
					name: 'skipDeadAccounts',
					type: 'boolean',
					default: true,
					displayOptions: { show: { account: [ALL_ACCOUNTS] } },
					description: 'Bỏ qua tài khoản mà workflow Giữ Phiên đã đánh dấu hết hạn / checkpoint / sai tài khoản. Gửi lại phiên từ extension thì tài khoản tự được dùng lại',
				},
				{
					displayName: 'Từ Khóa Lọc Tên',
					name: 'keywords',
					type: 'string',
					typeOptions: { rows: 2 },
					default: '',
					placeholder: 'golf\njm',
					description: 'Mỗi dòng một từ khóa (hoặc cách nhau bằng dấu phẩy). Không phân biệt hoa/thường và dấu. Để trống = lấy tất cả.',
				},
				{
					displayName: 'Từ Khóa Loại Trừ',
					name: 'excludeKeywords',
					type: 'string',
					typeOptions: { rows: 2 },
					default: '',
					description: 'Tên Page chứa bất kỳ từ khóa nào ở đây sẽ bị loại',
				},
				{
					displayName: 'Kiểm Tra Quyền Hành Động Như Page',
					name: 'checkAccess',
					type: 'boolean',
					default: true,
					description: 'Một tài khoản có thể THẤY Page trong danh sách nhưng chỉ có quyền "tác vụ" qua Meta Business Suite, không chuyển sang hồ sơ Page được: tham gia nhóm / đăng bài bằng Page sẽ lỗi. Bật: kiểm tra từng Page (kết quả được nhớ 7 ngày, chỉ kiểm tra Page mới hoặc hết hạn) và chọn tài khoản có quyền. Học thêm từ lỗi thật khi chạy.',
				},
				{
					displayName: 'Page Chỉ Có Quyền Meta Business Suite',
					name: 'noAccessMode',
					type: 'options',
					default: 'label',
					displayOptions: { show: { checkAccess: [true] } },
					options: [
						{ name: 'Giữ Lại, Ghi " - Meta Business Suite" Sau Tên (Các Node Quyền Page Tự Bỏ Qua)', value: 'label' },
						{ name: 'Loại Khỏi Danh Sách', value: 'exclude' },
					],
					description: 'Áp dụng cho Page mà KHÔNG tài khoản nào có quyền hành động như Page',
				},
				{
					displayName: 'Kiểm Tra Lại Toàn Bộ (Bỏ Qua Kết Quả Đã Nhớ)',
					name: 'forceAccess',
					type: 'boolean',
					default: false,
					displayOptions: { show: { checkAccess: [true] } },
					description: 'Bật khi vừa đổi quyền của tài khoản trên Facebook (ví dụ nâng lên "Truy cập Facebook") để kiểm tra lại ngay, không đợi hết hạn',
				},
			],
		};

		this.methods = {
			loadOptions: {
				async getAccounts() {
					return accountOptions({ all: true });
				},
			},
		};
	}

	async execute() {
		const node = this.getNode();
		const out = [];
		try {
			const uid = String(this.getNodeParameter('account', 0, '') || '').trim();

			// ---- Tất cả tài khoản cá nhân: gom Page của từng tài khoản, mỗi Page ghi rõ thuộc tài khoản nào ----
			if (uid === ALL_ACCOUNTS) {
				const include = this.getNodeParameter('keywords', 0, '');
				const exclude = this.getNodeParameter('excludeKeywords', 0, '');
				const r = await listAllAccountPages({ include, exclude, skipDead: !!this.getNodeParameter('skipDeadAccounts', 0, true), priority: parseAccountPriority(this.getNodeParameter('accountPriority', 0, '')), checkAccess: !!this.getNodeParameter('checkAccess', 0, true), noAccessMode: String(this.getNodeParameter('noAccessMode', 0, 'label')), forceAccess: !!this.getNodeParameter('forceAccess', 0, false) });
				r.pages.forEach((p, i) => out.push({ json: { ...p, index: i + 1, total: r.pages.length } }));
				// Tài khoản lỗi: một item riêng (node phía sau chỉ đọc item có id Page nên không bị ảnh hưởng; chỉ khi KHÔNG có Page nào thì lỗi này mới được báo)
				for (const e of r.errors) out.push({ json: { success: false, ...e } });
				if (r.no_access.length) out.push({ json: { success: true, excluded_no_access: r.no_access.map((p) => ({ id: p.id, name: p.name, account_name: p.account_name, reason: p.access_reason })), count: r.no_access.length, note: r.no_access.length + ' Page bị loại vì chỉ có quyền Meta Business Suite (không hành động như Page được).' } });
				if (r.access_untrusted) out.push({ json: { success: true, warning: 'Không Page nào xác nhận được quyền hành động như Page, nên bộ kiểm tra chưa đáng tin và KHÔNG loại Page nào dựa trên nó. Nếu Page vẫn lỗi, hệ thống sẽ học từ lỗi thật.' } });
				if (r.priority_unknown.length) out.push({ json: { success: true, warning: 'UID ưu tiên không có trong các tài khoản cá nhân đã lưu (bỏ qua): ' + r.priority_unknown.join(', ') } });
				if (!r.pages.length && !r.errors.length && !r.no_access.length) {
					out.push({ json: { success: true, count: 0, accounts_total: r.accounts_total, accounts_skipped: r.skipped.length, note: r.accounts_total ? (r.skipped.length === r.accounts_total ? 'Mọi tài khoản đều đã chết (Giữ Phiên đánh dấu), hãy gửi lại phiên từ extension' : 'Không có Page nào khớp từ khóa lọc') : 'Chưa có tài khoản cá nhân nào được lưu' } });
				}
				return [out];
			}

			const s = uid && loadSessionFor(uid);
			if (!s) throw new NodeOperationError(node, 'Chưa có phiên cho tài khoản đã chọn. Chạy node Đăng Nhập trước.');

			const all = await listAdminPages(s.cookie, s.userAgent);
			const pages = applyKeywordFilter(all, this.getNodeParameter('keywords', 0, ''), this.getNodeParameter('excludeKeywords', 0, ''));

			if (!pages.length) {
				out.push({ json: { success: true, count: 0, total_admin_pages: all.length, note: all.length ? 'Không có Page nào khớp từ khóa lọc' : 'Tài khoản không làm admin Page nào' } });
				return [out];
			}
			let shown = pages;
			let excluded = [];
			let untrusted = false;
			if (this.getNodeParameter('checkAccess', 0, true)) {
				const cands = new Map(pages.map((p) => [p.id, [{ uid, session: s, page: p }]]));
				const r = await assignPages(cands, { checkAccess: true, mode: String(this.getNodeParameter('noAccessMode', 0, 'label')), force: !!this.getNodeParameter('forceAccess', 0, false) });
				shown = r.pages.map(({ account_uid, account_name, also_managed_by, skipped_no_access, ...rest }) => rest); // chế độ một tài khoản: không cần các trường của nhiều tài khoản
				excluded = r.noAccess;
				untrusted = r.untrusted;
			}
			shown.forEach((p, i) => out.push({ json: { ...p, index: i + 1, total: shown.length } }));
			if (excluded.length) out.push({ json: { success: true, excluded_no_access: excluded.map((p) => ({ id: p.id, name: p.name, reason: p.access_reason })), count: excluded.length, note: excluded.length + ' Page bị loại vì chỉ có quyền Meta Business Suite (không hành động như Page được).' } });
			if (untrusted) out.push({ json: { success: true, warning: 'Không Page nào xác nhận được quyền hành động như Page, nên bộ kiểm tra chưa đáng tin và KHÔNG loại Page nào dựa trên nó.' } });
			return [out];
		} catch (error) {
			if (this.continueOnFail()) return [[{ json: { success: false, error: error.message } }]];
			if (error instanceof NodeOperationError) throw error;
			throw new NodeOperationError(node, error.message);
		}
	}
}

module.exports = { FacebookListPages };
