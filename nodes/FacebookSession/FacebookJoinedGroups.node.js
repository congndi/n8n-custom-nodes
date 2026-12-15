'use strict';
const { NodeOperationError } = require('n8n-workflow');
const { loadSessionFor } = require('./session');
const { accountOptions, listAdminPages, listJoinedGroups, applyKeywordFilter } = require('./fbLists');

class FacebookJoinedGroups {
	constructor() {
		this.description = {
			displayName: 'Facebook - Nhóm Đã Tham Gia',
			name: 'facebookJoinedGroups',
			icon: 'file:facebook.svg',
			group: ['transform'],
			version: 1,
			description: 'Lấy danh sách nhóm đã tham gia, theo quyền Page hoặc quyền cá nhân',
			defaults: { name: 'Facebook - Nhóm Đã Tham Gia' },
			inputs: ['main'],
			outputs: ['main'],
			properties: [
				{
					displayName: 'Tài Khoản',
					name: 'account',
					type: 'options',
					typeOptions: { loadOptionsMethod: 'getAccounts' },
					default: '',
				},
				{
					displayName: 'Quyền Truy Cập',
					name: 'actAs',
					type: 'options',
					default: 'page',
					options: [
						{ name: 'Quyền Page (Nhóm Mà Page Đã Tham Gia)', value: 'page' },
						{ name: 'Quyền Cá Nhân (Nhóm Mà Nick Cá Nhân Đã Tham Gia)', value: 'personal' },
					],
					description: 'Nhóm của Page và nhóm của nick cá nhân là hai danh sách khác nhau',
				},
				{
					displayName: 'Page',
					name: 'pageActorId',
					type: 'options',
					typeOptions: { loadOptionsMethod: 'getManagedPages', loadOptionsDependsOn: ['account'] },
					default: '',
					displayOptions: { show: { actAs: ['page'] } },
				},
				{
					displayName: 'Từ Khóa Lọc Tên Nhóm',
					name: 'keywords',
					type: 'string',
					typeOptions: { rows: 2 },
					default: '',
					placeholder: 'golf\ngậy',
					description: 'Mỗi dòng một từ khóa (hoặc cách nhau bằng dấu phẩy). Không phân biệt hoa/thường và dấu. Để trống = lấy tất cả.',
				},
				{
					displayName: 'Từ Khóa Loại Trừ',
					name: 'excludeKeywords',
					type: 'string',
					typeOptions: { rows: 2 },
					default: '',
				},
			],
		};

		this.methods = {
			loadOptions: {
				async getAccounts() {
					return accountOptions();
				},

				async getManagedPages() {
					const uid = String(this.getCurrentNodeParameter('account') || '').trim();
					const s = uid && loadSessionFor(uid);
					if (!s) return [{ name: '(Chọn Tài Khoản trước)', value: '' }];
					try {
						const pages = await listAdminPages(s.cookie, s.userAgent);
						if (!pages.length) return [{ name: '(Không tìm thấy Page nào)', value: '' }];
						return pages.map((p) => ({ name: p.name, value: p.id }));
					} catch (e) {
						return [{ name: '(Lỗi load Page: ' + e.message.slice(0, 60) + ')', value: '' }];
					}
				},
			},
		};
	}

	async execute() {
		const node = this.getNode();
		try {
			const uid = String(this.getNodeParameter('account', 0, '') || '').trim();
			const s = uid && loadSessionFor(uid);
			if (!s) throw new NodeOperationError(node, 'Chưa có phiên cho tài khoản đã chọn. Chạy node Đăng Nhập trước.');

			const actAs = String(this.getNodeParameter('actAs', 0, 'page'));
			const pageActorId = actAs === 'page' ? String(this.getNodeParameter('pageActorId', 0, '') || '').trim() : '';
			if (actAs === 'page' && !pageActorId) throw new NodeOperationError(node, 'Chưa chọn Page (đang ở chế độ quyền Page).');

			const all = await listJoinedGroups({ cookie: s.cookie, userAgent: s.userAgent, actAs, pageActorId });
			const groups = applyKeywordFilter(all, this.getNodeParameter('keywords', 0, ''), this.getNodeParameter('excludeKeywords', 0, ''));

			if (!groups.length) {
				return [[{ json: { success: true, count: 0, total_joined: all.length, acting_as: actAs, note: all.length ? 'Không có nhóm nào khớp từ khóa lọc' : 'Không đọc được nhóm nào' } }]];
			}
			const out = groups.map((g, i) => ({
				json: { ...g, index: i + 1, total: groups.length, acting_as: actAs, page_actor_id: pageActorId || null },
			}));
			return [out];
		} catch (error) {
			if (this.continueOnFail()) return [[{ json: { success: false, error: error.message } }]];
			if (error instanceof NodeOperationError) throw error;
			throw new NodeOperationError(node, error.message);
		}
	}
}

module.exports = { FacebookJoinedGroups };
