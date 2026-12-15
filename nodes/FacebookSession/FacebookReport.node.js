'use strict';
// Node "Facebook - Báo Cáo & Sức Khỏe": tổng hợp mọi việc các node Facebook đã làm (ở BẤT KỲ workflow nào) trong một kỳ, kèm sức khỏe hiện tại.
// Đọc từ nhật ký hoạt động chung (fbActivity). Không có workflow hay loại node nào được viết cứng: workflow mới / node Facebook mới tự xuất hiện.
const { NodeOperationError } = require('n8n-workflow');
const activity = require('./fbActivity');
const { periodOf, buildReport } = require('./fbReport');
const { formatReportNotice, esc, bold, link } = require('./fbNotice');
const { TELEGRAM_CREDENTIAL, telegramState, sendTelegramParts, workflowMeta } = require('./fbTelegram');

const TG_TOGGLE = 'Gửi Tin Telegram (Mẫu Chung)';
const PERIOD_OPTIONS = ['yesterday', 'last24h', 'lastHours'];

class FacebookReport {
	constructor() {
		this.description = {
			displayName: 'Facebook - Báo Cáo & Sức Khỏe',
			name: 'facebookReport',
			icon: 'file:facebook.svg',
			group: ['transform'],
			version: 1,
			description: 'Tổng hợp theo ngày mọi việc các node Facebook đã làm ở mọi workflow (tham gia nhóm, đăng bài, giữ phiên...) kèm sức khỏe hiện tại, gửi Telegram. Workflow hoặc node Facebook mới tự được nhận',
			defaults: { name: 'Facebook - Báo Cáo & Sức Khỏe' },
			inputs: ['main'],
			outputs: ['main'],
			// Telegram dùng credential "Telegram API" có sẵn của n8n (chọn trong node). Thứ tự ô: [Gửi Telegram] -> [Credential] -> [Chat ID]
			credentials: [TELEGRAM_CREDENTIAL],
			properties: [
				{
					displayName: 'Kỳ Báo Cáo',
					name: 'period',
					type: 'options',
					default: 'yesterday',
					options: [
						{ name: 'Cả Ngày Hôm Qua (0h–24h Giờ Việt Nam)', value: 'yesterday', description: 'Phù hợp đặt lịch buổi sáng hằng ngày, ví dụ 6h' },
						{ name: '24 Giờ Gần Nhất', value: 'last24h' },
						{ name: 'Số Giờ Gần Nhất (Tự Chọn)', value: 'lastHours' },
					],
				},
				{
					displayName: 'Số Giờ',
					name: 'hours',
					type: 'number',
					typeOptions: { minValue: 1, maxValue: 168 },
					default: 24,
					displayOptions: { show: { period: ['lastHours'] } },
					description: 'Tính ngược từ bây giờ, tối đa 168 giờ (7 ngày). Nhật ký chỉ được giữ 14 ngày',
				},
				{
					displayName: 'Chỉ Tính Workflow Có Tên Chứa',
					name: 'workflowFilter',
					type: 'string',
					default: '',
					placeholder: 'ví dụ: Facebook',
					description: 'Để TRỐNG = báo cáo MỌI workflow có dùng node Facebook (kể cả workflow mới tạo sau này). Điền từ khóa (cách nhau bằng dấu phẩy) thì chỉ tính workflow có tên chứa một trong các từ đó, không phân biệt hoa thường',
				},
				{
					displayName: 'Bỏ Workflow Có Tên Chứa',
					name: 'workflowExclude',
					type: 'string',
					default: '',
					placeholder: 'ví dụ: thử nghiệm, test',
					description: 'Bỏ các workflow có tên chứa một trong các từ này (cách nhau bằng dấu phẩy). Để trống = không bỏ workflow nào',
				},
				{
					displayName: 'Kèm Mục Sức Khỏe Hiện Tại',
					name: 'includeHealth',
					type: 'boolean',
					default: true,
					description: 'Bật (mặc định): thêm phần tình trạng tài khoản (còn sống / hết hạn, lần kiểm tra cuối), Page đang tạm dừng, Page chỉ có quyền Meta Business Suite, số nhóm đã dùng trong 24 giờ qua, và cảnh báo (ví dụ workflow Giữ Phiên có vẻ đã ngừng)',
				},
				{
					displayName: 'Gửi Tin Telegram (Mẫu Chung)',
					name: 'sendTelegram',
					type: 'boolean',
					default: true,
					description: 'Bật: node tự gửi báo cáo qua Telegram theo mẫu chung (tiêu đề + nhãn in đậm; tên workflow là hyperlink). Cần chọn credential "Telegram API" ở ô Credential phía trên VÀ nhập Chat ID bên dưới, hai thứ đi cùng nhau (thiếu một trong hai thì không gửi và kết quả ghi rõ lý do). Tắt: không gửi gì, ẩn cả credential lẫn Chat ID',
				},
				{
					displayName: 'Telegram Chat ID',
					name: 'telegramChatId',
					type: 'string',
					default: '',
					placeholder: '5115455792',
					displayOptions: { show: { sendTelegram: [true] } },
					description: 'ID cuộc trò chuyện nhận báo cáo. Đi cùng credential "Telegram API" ở phần Credential phía trên',
				},
				{
					displayName: 'Xuất Thêm Mục Tin (Notice) Ở Kết Quả',
					name: 'buildNotice',
					type: 'boolean',
					default: true,
					description: 'Bật (mặc định): ngoài việc tự gửi Telegram, kết quả còn có thêm các mục notice = true / text (báo cáo dạng HTML đã dựng sẵn) để nối sang kênh khác (Zalo, email...). Mục đầu tiên của kết quả luôn là dữ liệu báo cáo có cấu trúc (report = true)',
				},
			],
		};
	}

	async execute() {
		const node = this.getNode();
		const P = (k, d) => this.getNodeParameter(k, 0, d);
		const now = Date.now();
		const tgs = await telegramState(this, 0, true, TG_TOGGLE);
		const buildNotice = !!P('buildNotice', true);
		const wf = workflowMeta(this);
		const out = [];
		let parts;
		try {
			let kind = String(P('period', 'yesterday'));
			if (!PERIOD_OPTIONS.includes(kind)) kind = 'yesterday';
			const period = periodOf(kind, now, P('hours', 24));
			let base = '';
			try { base = String(this.getInstanceBaseUrl() || ''); } catch (e) { /* không lấy được địa chỉ: bỏ hyperlink workflow */ }
			const report = buildReport({ now, period, entries: activity.readAll(), include: String(P('workflowFilter', '') || ''), exclude: String(P('workflowExclude', '') || ''), health: !!P('includeHealth', true), baseUrl: base });
			parts = formatReportNotice(report, { workflow: wf, atMs: now });
			out.push({ json: { report: true, ...report } });
		} catch (error) {
			// Không dựng được báo cáo: vẫn báo Telegram (nếu đã cấu hình) để không im lặng, rồi báo lỗi như thường
			const msg = String((error && error.message) || error);
			const failParts = ['<b>❌ FACEBOOK · BÁO CÁO · LỖI</b>\n\n🌐 ' + bold('Nền tảng:') + ' Facebook' + (wf && wf.name ? '\n🔑 ' + bold('Workflow:') + ' ' + link(wf.name, wf.url) : '') + '\n📌 ' + bold('Trạng thái:') + ' Không dựng được báo cáo\n\n❌ ' + esc(msg.slice(0, 300))];
			let st = null;
			try { if (tgs.tg) st = { telegram: true, state: tgs.state, ...(await sendTelegramParts(tgs.tg, failParts)) }; } catch (e) { /* bỏ qua */ }
			if (this.continueOnFail()) { out.push({ json: { success: false, error: msg } }); if (st) out.push({ json: st }); return [out]; }
			throw new NodeOperationError(node, msg);
		}
		if (buildNotice) parts.forEach((text, i) => out.push({ json: { notice: true, parse_mode: 'HTML', part: i + 1, parts: parts.length, text } }));
		if (tgs.tg) out.push({ json: { telegram: true, state: tgs.state, ...(await sendTelegramParts(tgs.tg, parts)) } }); // gửi lỗi KHÔNG làm hỏng báo cáo; kết quả ghi rõ lý do
		else if (tgs.state !== 'tắt') out.push({ json: { telegram: true, sent: 0, state: tgs.state } }); // bật nhưng thiếu cấu hình: nói rõ vì sao không gửi
		return [out];
	}
}

module.exports = { FacebookReport };
