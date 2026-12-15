'use strict';
// Gửi tin Telegram bằng credential "Telegram API" có sẵn của n8n (KHÔNG nhập token vào node/workflow). Dùng chung cho các node Facebook.
const https = require('https');
const { stripHtml } = require('./fbNotice');

// Khai báo credential. Thứ tự trong panel: n8n đặt ô credential NGAY TRƯỚC tham số hiển thị cuối cùng mà displayOptions của credential nhắc tới.
// Credential nhắc tới cả nút bật/tắt lẫn Chat ID (điều kiện "not" luôn đúng với mọi giá trị Chat ID) nên ô credential rơi vào GIỮA hai ô đó:
// [Gửi Telegram] -> [Credential Telegram API] -> [Telegram Chat ID]. Tắt nút thì cả hai ô sau đều ẩn.
const TELEGRAM_CREDENTIAL = { name: 'telegramApi', required: false, displayOptions: { show: { sendTelegram: [true], telegramChatId: [{ _cnd: { not: '__khong_the_trung_voi_chat_id__' } }] } } };

// Mô tả mã HTTP của Telegram bằng tiếng Việt để người dùng biết sửa gì (0 = lỗi mạng)
function describeTelegramStatus(code) {
	const c = Number(code);
	if (c === 0) return 'không kết nối được tới Telegram (lỗi mạng hoặc quá thời gian chờ)';
	if (c === 401 || c === 404) return 'token của bot sai hoặc đã bị thu hồi (kiểm tra credential "Telegram API")';
	if (c === 403) return 'bot bị chặn hoặc chưa bắt đầu cuộc trò chuyện (mở bot trên Telegram và bấm Start)';
	if (c === 400) return 'Chat ID sai, hoặc Telegram từ chối nội dung tin';
	if (c === 429) return 'gửi quá nhanh, Telegram yêu cầu chờ';
	return 'Telegram trả lỗi HTTP ' + c;
}

// tg = { token, chatId, baseUrl } (xem telegramState). Trả về { ok, status } — không bao giờ ném lỗi, không bao giờ để lộ token.
function sendTelegramDetailed(tg, text) {
	if (!tg || !tg.token || !tg.chatId) return Promise.resolve({ ok: false, status: -1 });
	let host = 'api.telegram.org';
	try { if (tg.baseUrl) host = new URL(tg.baseUrl).hostname || host; } catch (e) { /* dùng mặc định */ }
	// Trả về mã HTTP (0 nếu lỗi mạng). parse_mode HTML: thông báo dùng <b> và <a>
	const post = (payload) => new Promise((resolve) => {
		const body = JSON.stringify(payload);
		const req = https.request(
			{
				method: 'POST', hostname: host, path: '/bot' + tg.token + '/sendMessage', timeout: 10000,
				headers: { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(body) },
			},
			(res) => {
				res.resume();
				res.on('end', () => resolve(res.statusCode));
				res.on('close', () => resolve(res.statusCode));
			},
		);
		req.on('error', () => resolve(0));
		req.on('timeout', () => { req.destroy(); resolve(0); });
		req.write(body);
		req.end();
	});
	return (async () => {
		const okk = (c) => c >= 200 && c < 300;
		const first = await post({ chat_id: tg.chatId, text, parse_mode: 'HTML', disable_web_page_preview: true });
		if (okk(first)) return { ok: true, status: first };
		// Telegram từ chối bản HTML (lỗi cú pháp thẻ): gửi lại bản văn bản thuần để không mất thông báo
		if (first === 400) { const second = await post({ chat_id: tg.chatId, text: stripHtml(text), disable_web_page_preview: true }); return { ok: okk(second), status: second, plain: true }; }
		return { ok: false, status: first };
	})();
}

// Trả về true nếu Telegram nhận (HTTP 2xx), không bao giờ ném lỗi.
async function sendTelegram(tg, text) { return (await sendTelegramDetailed(tg, text)).ok; }

// Cấu hình Telegram của node: nút bật/tắt + (credential "Telegram API" + Chat ID — hai thứ này phải đi cùng nhau).
// Trả về { tg, state }: tg = null nghĩa là KHÔNG gửi (tắt, hoặc thiếu một trong hai). state là câu mô tả để hiện trong kết quả của node.
async function telegramState(ctx, i, defaultOn = true, toggleLabel = 'Gửi Thông Báo Telegram') {
	if (!ctx.getNodeParameter('sendTelegram', i, defaultOn)) return { tg: null, state: 'tắt' };
	const chatId = String(ctx.getNodeParameter('telegramChatId', i, '') || '').trim();
	let cred = null;
	try { cred = await ctx.getCredentials('telegramApi'); } catch (e) { cred = null; }
	const token = cred && String(cred.accessToken || '').trim();
	if (chatId && token) return { tg: { token, chatId, baseUrl: cred.baseUrl }, state: 'bật' };
	if (!chatId && !token) return { tg: null, state: 'chưa cấu hình (chọn credential Telegram và nhập Chat ID, hoặc tắt "' + toggleLabel + '")' };
	return { tg: null, state: (chatId ? 'thiếu credential Telegram' : 'thiếu Chat ID') + ' (Chat ID và credential phải đi cùng nhau) nên KHÔNG gửi' };
}

async function telegramFor(ctx, i, defaultOn = true, toggleLabel) { return (await telegramState(ctx, i, defaultOn, toggleLabel)).tg; }

// Gửi lần lượt nhiều tin (tin dài đã được tách). Trả về thống kê, KHÔNG chứa token.
async function sendTelegramParts(tg, parts) {
	const stat = { parts: parts.length, sent: 0, failed: 0 };
	const bad = [];
	for (const text of parts) {
		const r = await sendTelegramDetailed(tg, text);
		if (r.ok) stat.sent++; else { stat.failed++; bad.push(r.status); }
	}
	if (bad.length) { stat.failed_http = [...new Set(bad)]; stat.hint = [...new Set(bad)].map(describeTelegramStatus).join('; '); }
	return stat;
}

// Workflow đang chạy: tên HIỆN TẠI (đổi tên workflow thì tin tự dùng tên mới) + địa chỉ mở đúng lần chạy này. Không lấy được thì trả rỗng, không ném lỗi.
function workflowMeta(ctx) {
	try {
		const w = ctx.getWorkflow() || {};
		const base = String(ctx.getInstanceBaseUrl() || '').replace(/\/+$/, '');
		let exec = '';
		try { exec = String(ctx.getExecutionId() || ''); } catch (e) { /* bỏ qua */ }
		return { name: w.name || '', url: base && w.id ? base + '/workflow/' + w.id + (exec ? '/executions/' + exec : '') : '' };
	} catch (e) { return { name: '', url: '' }; }
}

module.exports = { workflowMeta, TELEGRAM_CREDENTIAL, describeTelegramStatus, sendTelegramDetailed, sendTelegram, telegramState, telegramFor, sendTelegramParts };
