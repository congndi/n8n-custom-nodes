'use strict';
const { NodeOperationError } = require('n8n-workflow');
const { loadSessionFor, runWithStore, storeOption } = require('./session');
const { accountOptions } = require('./fbLists');
const { isDeadSession } = require('./fbAccounts');
const { sendPageMessage, FATAL } = require('./fbPageMessage');

// Gửi tin nhắn từ Fanpage cho khách đã có hội thoại với Page (kể cả khách đã quá 24 giờ), bằng phiên nick admin.
// Mỗi item đầu vào = một tin. Node KHÔNG tự nghỉ giữa các tin và KHÔNG tự gửi lại: nhịp gửi do nơi gọi (crm) quyết định.
// Gặp lỗi phiên / checkpoint / giới hạn tần suất thì dừng, các item còn lại trả status "skipped".
class FacebookPageMessage {
	constructor() {
		this.description = {
			displayName: 'Facebook - Gửi Tin Nhắn Page',
			name: 'facebookPageMessage',
			icon: 'file:facebook.svg',
			group: ['transform'],
			version: 1,
			description: 'Gửi tin nhắn từ Fanpage tới khách đã nhắn Page (cả khách quá 24h), bằng phiên admin',
			defaults: { name: 'Facebook - Gửi Tin Nhắn Page' },
			inputs: ['main'],
			outputs: ['main'],
			properties: [
				storeOption('crm'),
				{
					displayName: 'Tài Khoản Admin',
					name: 'account',
					type: 'options',
					typeOptions: { loadOptionsMethod: 'getAccounts' },
					default: '',
					description: 'Nick cá nhân đang làm admin Page. Có thể dùng biểu thức để lấy UID từ item đầu vào',
				},
				{
					displayName: 'ID Page',
					name: 'pageId',
					type: 'string',
					default: '',
					placeholder: '106543748851777',
					description: 'ID Page kiểu cổ điển (ID trên Graph API / crm, có trong địa chỉ Hộp thư Business Suite: asset_id=...). Không phải ID hồ sơ Page',
				},
				{
					displayName: 'ID Khách',
					name: 'customerId',
					type: 'string',
					default: '',
					placeholder: '100003486857744',
					description: 'ID Facebook thật của khách (lấy từ quét Inbox / Business Suite). Không phải PSID của Graph API',
				},
				{
					displayName: 'Nội Dung',
					name: 'text',
					type: 'string',
					typeOptions: { rows: 4 },
					default: '',
					description: 'Tối đa 2000 ký tự',
				},
				{
					displayName: 'Bỏ Qua Tài Khoản Đã Chết',
					name: 'skipDead',
					type: 'boolean',
					default: true,
					description: 'Không gửi nếu workflow Giữ Phiên đã đánh dấu tài khoản hết hạn / checkpoint (trả status "auth")',
				},
			],
		};

		this.methods = {
			loadOptions: {
				async getAccounts() {
					const store = this.getCurrentNodeParameter('sessionStore') || 'crm';
					return runWithStore(store, () => accountOptions());
				},
			},
		};
	}

	async execute() {
		const store = this.getNodeParameter('sessionStore', 0, 'crm');
		return runWithStore(store, () => FacebookPageMessage.prototype.executeInStore.call(this));
	}

	async executeInStore() {
		const node = this.getNode();
		const items = this.getInputData();
		const out = [];
		let stopped = null; // { status, message } sau lỗi nghiêm trọng
		for (let i = 0; i < items.length; i++) {
			const uid = String(this.getNodeParameter('account', i, '') || '').trim();
			const pageId = String(this.getNodeParameter('pageId', i, '') || '').trim();
			const customerId = String(this.getNodeParameter('customerId', i, '') || '').trim();
			const text = String(this.getNodeParameter('text', i, '') || '');
			const base = { account_uid: uid, page_id: pageId, customer_id: customerId, at: new Date().toISOString() };
			if (stopped) { out.push({ json: { ...base, success: false, status: 'skipped', error: 'Dừng vì lỗi trước đó: ' + stopped.message }, pairedItem: { item: i } }); continue; }
			try {
				const s = uid && loadSessionFor(uid);
				let r;
				if (!s) r = { ok: false, status: 'auth', message: 'Chưa có phiên cho tài khoản ' + (uid || '(trống)') };
				else if (s.pageActorId) r = { ok: false, status: 'rejected', message: 'Hãy chọn nick CÁ NHÂN làm admin, không chọn phiên Page' };
				else if (this.getNodeParameter('skipDead', i, true) && isDeadSession(s)) r = { ok: false, status: 'auth', message: 'Tài khoản đã bị đánh dấu ' + s.lastCheck.status + '. Gửi lại phiên từ extension' };
				else r = await sendPageMessage({ session: s, pageId, customerId, text });
				const json = { ...base, success: !!r.ok, status: r.status, message_id: r.messageId || '', ...(r.ok ? {} : { error: r.message, fb_code: r.code || null }) };
				out.push({ json, pairedItem: { item: i } });
				if (FATAL.includes(r.status)) stopped = r;
			} catch (error) {
				if (!this.continueOnFail()) throw new NodeOperationError(node, error.message, { itemIndex: i });
				out.push({ json: { ...base, success: false, status: 'error', error: error.message }, pairedItem: { item: i } });
			}
		}
		return [out];
	}
}

module.exports = { FacebookPageMessage };
