'use strict';
const { NodeOperationError } = require('n8n-workflow');
const { loadSessionFor, listAccounts } = require('./session');
const { createGroupPost, fetchManagedPages, fetchPageGroups } = require('./fbCompose');
const { parseImageUrls, normalizeMaxImages, pickImages, FB_MAX_IMAGES, tooManyMessage } = require('./fbMedia');
const { isNoAccess, labelPageName } = require('./fbPageAccess');

function vnTime(iso) {
	const d = new Date(new Date(iso).getTime() + 7 * 3600 * 1000);
	const p = (n) => String(n).padStart(2, '0');
	return p(d.getUTCHours()) + ':' + p(d.getUTCMinutes()) + ' ' + p(d.getUTCDate()) + '/' + p(d.getUTCMonth() + 1);
}

class FacebookGroupPost {
	constructor() {
		this.description = {
			displayName: 'Facebook - Đăng Bài Nhóm',
			name: 'facebookGroupPost',
			icon: 'file:facebook.svg',
			group: ['transform'],
			version: 1,
			description: 'Đăng bài vào nhóm bằng danh nghĩa Page. Chọn tài khoản → chọn Page → chọn nhóm',
			defaults: { name: 'Facebook - Đăng Bài Nhóm' },
			inputs: ['main'],
			outputs: ['main'],
			properties: [
				{
					displayName: 'Tài Khoản',
					name: 'account',
					type: 'options',
					typeOptions: { loadOptionsMethod: 'getAccounts' },
					default: '',
					description: 'Phiên Facebook cá nhân đã lưu — từ đây sẽ tự load danh sách Page bạn đang admin.',
				},
				{
					displayName: 'Page Đăng Bài',
					name: 'pageActorId',
					type: 'options',
					typeOptions: { loadOptionsMethod: 'getManagedPages' },
					default: '',
					description: 'Chọn Page sẽ đứng ra đăng bài — chọn Tài Khoản trước.',
				},
				{
					displayName: 'Nhóm Chính',
					name: 'mainGroupId',
					type: 'options',
					typeOptions: { loadOptionsMethod: 'getPageGroups' },
					default: '',
					required: true,
					description: 'Nhóm sẽ đăng bài vào — tải từ danh sách nhóm Page đã tham gia.',
				},
				{
					displayName: 'Nội Dung Bài Viết',
					name: 'text',
					type: 'string',
					typeOptions: { rows: 4 },
					default: '',
					required: true,
				},
				{
					displayName: 'Danh Sách Ảnh (URL)',
					name: 'imageUrls',
					type: 'string',
					typeOptions: { rows: 3 },
					default: '',
					description: 'Mỗi dòng một URL ảnh (hoặc nhận danh sách từ node phía trước). Facebook nhận tối đa 10 ảnh mỗi bài: danh sách dài hơn thì dùng ô "Số Ảnh Tối Đa Mỗi Bài" bên dưới. Để trống nếu không đăng ảnh.',
					placeholder: 'https://example.com/anh1.jpg\nhttps://example.com/anh2.jpg',
				},
				{
					displayName: 'Số Ảnh Tối Đa Mỗi Bài (0 = Tất Cả)',
					name: 'maxImages',
					type: 'number',
					typeOptions: { minValue: 0, maxValue: 10 },
					default: 0,
					description: 'Danh sách ảnh dài hơn số này thì chỉ lấy đúng số này (tối đa 10). 0 = dùng tất cả ảnh trong danh sách.',
				},
				{
					displayName: 'Chọn Ngẫu Nhiên Ảnh',
					name: 'randomImages',
					type: 'boolean',
					default: false,
					displayOptions: { hide: { maxImages: [0] } },
					description: 'Bật: lấy ngẫu nhiên trong danh sách. Tắt: lấy từ đầu danh sách. Chỉ có tác dụng khi danh sách dài hơn số ảnh tối đa.',
				},
				{
					displayName: 'Nhóm Phụ (Chuyển Tiếp)',
					name: 'crosspostGroupIds',
					type: 'multiOptions',
					typeOptions: { loadOptionsMethod: 'getCrosspostGroups' },
					default: [],
					description: 'Chọn tối đa 9 nhóm để chuyển tiếp cùng lúc. ⚠️ Khi đổi Nhóm Chính: xóa hết các tag ở đây rồi chọn lại.',
				},
			],
		};

		this.methods = {
			loadOptions: {
				async getAccounts() {
					const list = listAccounts().sort((a, b) => String(b.savedAt).localeCompare(String(a.savedAt)));
					if (!list.length) return [{ name: '(Chưa có phiên — chạy node Đăng Nhập trước)', value: '' }];
					return list.map((s) => ({
						name: (s.name || '(không tên)') + ' _ ' + s.uid + ' _ ' + vnTime(s.savedAt),
						value: s.uid,
					}));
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

				async getPageGroups() {
					const uid = String(this.getCurrentNodeParameter('account') || '').trim();
					const s = uid && loadSessionFor(uid);
					if (!s) return [{ name: '(Chọn Tài Khoản trước)', value: '' }];
					const pageActorId = String(this.getCurrentNodeParameter('pageActorId') || '').trim();
					if (!pageActorId) return [{ name: '(Chọn Page trước)', value: '' }];
					try {
						const groups = await fetchPageGroups(s.cookie, s.userAgent, pageActorId);
						if (!groups.length) return [{ name: '(Page chưa tham gia nhóm nào)', value: '' }];
						return groups.map((g) => ({ name: g.name, value: g.id }));
					} catch (e) {
						return [{ name: '(Lỗi load nhóm: ' + e.message.slice(0, 60) + ')', value: '' }];
					}
				},

				async getCrosspostGroups() {
					const uid = String(this.getCurrentNodeParameter('account') || '').trim();
					const s = uid && loadSessionFor(uid);
					if (!s) return [{ name: '(Chọn Tài Khoản trước)', value: '' }];
					const pageActorId = String(this.getCurrentNodeParameter('pageActorId') || '').trim();
					if (!pageActorId) return [{ name: '(Chọn Page trước)', value: '' }];
					const mainGroupId = String(this.getCurrentNodeParameter('mainGroupId') || '').trim();
					if (!mainGroupId) return [{ name: '(Chọn Nhóm Chính trước)', value: '' }];
					// Dùng lại danh sách nhóm của Page (đã load) → lọc bỏ nhóm chính
					// Không cần gọi thêm API → không timeout, không lỗi 400
					try {
						const all = await fetchPageGroups(s.cookie, s.userAgent, pageActorId);
						const groups = all.filter((g) => g.id !== mainGroupId);
						if (!groups.length) return [{ name: '(Không có nhóm nào khác để chuyển tiếp)', value: '' }];
						return groups.map((g) => ({ name: g.name, value: g.id }));
					} catch (e) {
						return [{ name: '(Lỗi load nhóm phụ: ' + e.message.slice(0, 60) + ')', value: '' }];
					}
				},
			},
		};
	}

	async execute() {
		const items = this.getInputData();
		const out = [];

		for (let i = 0; i < items.length; i++) {
			try {
				const uid = String(this.getNodeParameter('account', i) || '').trim();
				const s = uid && loadSessionFor(uid);
				if (!s) throw new Error('Chưa có phiên cho tài khoản đã chọn. Chạy node Đăng Nhập trước.');

				const pageActorId = String(this.getNodeParameter('pageActorId', i) || '').trim();
				if (!pageActorId) throw new Error('Chưa chọn Page đăng bài.');

				const mainGroupId = String(this.getNodeParameter('mainGroupId', i) || '').trim();
				const text = String(this.getNodeParameter('text', i) || '');
				if (!mainGroupId) throw new Error('Chưa chọn Nhóm Chính.');
				if (!text.trim()) throw new Error('Nội dung bài viết đang trống.');

				// Danh sách ảnh: bỏ trùng, giới hạn số ảnh, (tùy chọn) chọn ngẫu nhiên
				const imagePool = parseImageUrls(this.getNodeParameter('imageUrls', i, ''));
				const maxImages = normalizeMaxImages(this.getNodeParameter('maxImages', i, 0));
				if (!maxImages && imagePool.length > FB_MAX_IMAGES) throw new Error(tooManyMessage(imagePool.length));
				const imageUrls = pickImages(imagePool, { max: maxImages, random: !!this.getNodeParameter('randomImages', i, false) });

				// Tự lọc bỏ nhóm chính khỏi nhóm phụ (đề phòng người dùng quên reset)
			const crosspostGroupIds = (this.getNodeParameter('crosspostGroupIds', i, []) || [])
				.filter(id => id && id !== mainGroupId);
				if (crosspostGroupIds.length > 9) {
					throw new Error('Có ' + crosspostGroupIds.length + ' nhóm phụ, vượt giới hạn 9 của Facebook.');
				}

				const result = await createGroupPost({
					cookie: s.cookie,
					userAgent: s.userAgent,
					mainGroupId,
					pageActorId,
					text,
					crosspostGroupIds,
					imageUrls,
				});

				out.push({
					json: {
						success: !result.hasErrors,
						http_status: result.httpStatus,
						post_id: result.postId,
						page_actor_id: pageActorId,
						crosspost_count: crosspostGroupIds.length,
						image_count: imageUrls.length,
						...(imagePool.length > imageUrls.length ? { image_pool: imagePool.length } : {}),
						photo_count: result.photoIds?.length || 0,
						photo_errors: result.photoErrors || [],
						errors: result.errors,
						raw_response_snippet: result.raw,
					},
					pairedItem: { item: i },
				});
			} catch (error) {
				if (this.continueOnFail()) {
					out.push({ json: { success: false, error: error.message }, pairedItem: { item: i } });
					continue;
				}
				throw new NodeOperationError(this.getNode(), error.message, { itemIndex: i });
			}
		}
		return [out];
	}
}

module.exports = { FacebookGroupPost };
