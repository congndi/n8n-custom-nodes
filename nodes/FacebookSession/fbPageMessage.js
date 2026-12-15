'use strict';
// Gửi MỘT tin nhắn từ Fanpage tới một khách đã có hội thoại với Page, bằng phiên của nick cá nhân đang làm admin Page
// (giống admin bấm gửi trong Hộp thư Meta Business Suite). Không tự gửi lại: mỗi lần gọi = tối đa một request gửi.
//
// pageId   : ID Page kiểu cổ điển (ID mà Graph API / crm dùng, ví dụ 106543748851777), KHÔNG phải ID hồ sơ Page (pageActorId).
// customerId: ID Facebook thật của khách (ID trong Hộp thư Business Suite / kết quả quét Inbox), KHÔNG phải PSID.
//
// Kết quả: { ok, status, message, messageId, raw }
//   status: sent | auth (phiên hết hạn) | checkpoint | rate_limit | rejected (Facebook từ chối tin này) | error (mạng/không rõ)
//   auth / checkpoint / rate_limit là lỗi "dừng cả chiến dịch"; rejected chỉ ảnh hưởng khách này.
const { httpsRequest, personalCookie, jazoest } = require('./fbCompose');

const FATAL = ['auth', 'checkpoint', 'rate_limit'];
const TOKEN_TTL_MS = 6 * 60 * 60 * 1000; // token hỏng thì Facebook báo mã riêng => lấy lại ngay, không cần làm mới sớm
const VERIFY_GAP_MS = 15 * 60 * 1000;     // kiểm tra lại phiên khi bị từ chối: tối đa 1 lần / 15 phút / nick
const TOKEN_ERRORS = [1357004, 1357054];  // token cũ: tin CHƯA được gửi, an toàn để lấy token mới và gửi lại 1 lần
const tokenCache = new Map(); // uid -> { at, fbDtsg, lsd }
const aliveAt = new Map();    // uid -> lần cuối biết chắc phiên còn sống (gửi được tin / mở được trang chủ)

const cUserOf = (cookie) => { const m = /(?:^|;\s*)c_user=(\d+)/.exec(String(cookie || '')); return m ? m[1] : ''; };
const isId = (v) => /^\d{5,25}$/.test(String(v || ''));

function navHeaders(userAgent, cookie) {
	return { 'user-agent': userAgent, accept: 'text/html,application/xhtml+xml', 'accept-language': 'vi-VN,vi;q=0.9', 'accept-encoding': 'identity', 'sec-fetch-dest': 'document', 'sec-fetch-mode': 'navigate', 'sec-fetch-site': 'none', 'upgrade-insecure-requests': '1', cookie };
}

function extractTokens(html) {
	const t = String(html || '');
	const dtsg = t.match(/"DTSGInitialData"\s*,\s*\[\]\s*,\s*\{"token":"([^"]+)"/) || t.match(/name="fb_dtsg"\s+value="([^"]+)"/) || t.match(/"DTSGInitData".*?"token":"([^"]+)"/);
	const lsd = t.match(/"LSD"\s*,\s*\[\]\s*,\s*\{"token":"([^"]+)"/) || t.match(/name="lsd"\s+value="([^"]+)"/);
	const user = t.match(/"USER_ID":"(\d+)"/);
	return { fbDtsg: dtsg ? dtsg[1] : '', lsd: lsd ? lsd[1] : '', userId: user ? user[1] : '' };
}

// Lấy fb_dtsg/lsd từ trang chủ (cookie cá nhân). Nhớ 6 giờ theo uid để không mở trang chủ trước mỗi tin.
async function getTokens(uid, cookie, userAgent, { force = false } = {}) {
	const c = tokenCache.get(uid);
	if (!force && c && Date.now() - c.at < TOKEN_TTL_MS) return c;
	const res = await httpsRequest({ method: 'GET', hostname: 'www.facebook.com', path: '/', headers: navHeaders(userAgent, cookie), timeoutMs: 25000, maxBytes: 8000000 });
	if (res.status !== 200) {
		const loc = String(res.location || '');
		const e = new Error('Facebook trả HTTP ' + res.status + ' khi mở trang chủ' + (loc ? ' → ' + loc.slice(0, 80) : ''));
		e.status = /checkpoint/i.test(loc) ? 'checkpoint' : /login/i.test(loc) ? 'auth' : 'error';
		throw e;
	}
	const tk = extractTokens(res.body);
	if (!tk.userId || tk.userId === '0' || !tk.fbDtsg || !tk.lsd) {
		const e = new Error('Phiên không còn đăng nhập (không lấy được fb_dtsg). Gửi lại phiên từ extension.');
		// Trang đăng nhập cũng chứa chữ "checkpoint" trong mã JS: chỉ coi là checkpoint khi tiêu đề trang nói vậy
		const title = (String(res.body).match(/<title[^>]*>([^<]{0,200})<\/title>/i) || [])[1] || '';
		e.status = /checkpoint|security check|xác minh|kiểm tra bảo mật|tạm khóa|suspended|disabled/i.test(title) ? 'checkpoint' : 'auth';
		throw e;
	}
	const v = { at: Date.now(), fbDtsg: tk.fbDtsg, lsd: tk.lsd };
	tokenCache.set(uid, v);
	aliveAt.set(uid, Date.now());
	return v;
}

// Phân loại phản hồi lỗi của Facebook (tham khảo cách AutoRMKT nhận diện): trả về status hoặc '' nếu không nhận ra
function classifyProblem(httpStatus, location, rawText, parsed) {
	const err = (parsed && typeof parsed.error === 'object' && parsed.error) || {};
	const code = Number(err.code || (parsed && typeof parsed.error !== 'object' ? parsed.error : 0) || 0);
	const sub = Number(err.error_subcode || 0);
	const text = (String(location || '') + ' ' + String(rawText || '').slice(0, 20000) + ' ' + String((parsed && (parsed.errorSummary || parsed.errorDescription)) || err.message || '')).toLowerCase();
	if (httpStatus === 429 || /too many requests|rate limit|rate-limit|temporarily blocked|temporarily restricted|try again later|slow down|spam|tạm thời bị chặn|bị giới hạn|thử lại sau|gửi quá nhanh|bị chặn tạm thời/.test(text)) return 'rate_limit';
	if (/checkpoint|checkpointed|challenge|security check|confirm your identity|xác nhận danh tính|kiểm tra bảo mật|account suspended|account disabled/.test(text)) return 'checkpoint';
	if (httpStatus === 401 || httpStatus === 403 || /login\.php|login_attempt|not logged in|logged out|session has expired|session expired|please log in|đăng nhập lại|đăng nhập để tiếp tục|phiên.*hết hạn/.test(text)) return 'auth';
	if ([102, 190, 2500, 1357001, 1357004].includes(code) || [458, 459, 460, 463, 464, 467].includes(sub)) return 'auth';
	return '';
}

function cleanText(s, n) { return String(s == null ? '' : s).replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ').trim().slice(0, n || 300); }

async function sendPageMessage({ session, pageId, customerId, text }) {
	const body = String(text || '');
	if (!session || !session.cookie) return { ok: false, status: 'auth', message: 'Chưa có phiên cho tài khoản này.' };
	if (!isId(pageId)) return { ok: false, status: 'rejected', message: 'ID Page không hợp lệ.' };
	if (!isId(customerId)) return { ok: false, status: 'rejected', message: 'ID khách không hợp lệ.' };
	if (!body.trim() || body.length > 2000) return { ok: false, status: 'rejected', message: 'Nội dung tin rỗng hoặc dài quá 2000 ký tự.' };
	const cookie = personalCookie(session.cookie);
	const uid = cUserOf(cookie);
	if (!uid) return { ok: false, status: 'auth', message: 'Cookie thiếu c_user. Gửi lại phiên từ extension.' };

	let tk;
	try { tk = await getTokens(uid, cookie, session.userAgent); } catch (e) { return { ok: false, status: e.status || 'error', message: e.message }; }

	let res = await postSend(uid, cookie, session.userAgent, tk, pageId, customerId, body);
	if (res.error) return res.error;
	let out = readSend(res);
	if (!out.ok && TOKEN_ERRORS.includes(Number(out.code))) {
		tokenCache.delete(uid);
		try { tk = await getTokens(uid, cookie, session.userAgent, { force: true }); } catch (e) { return { ok: false, status: e.status || 'error', message: e.message }; }
		res = await postSend(uid, cookie, session.userAgent, tk, pageId, customerId, body);
		if (res.error) return res.error;
		out = readSend(res);
	}
	if (out.ok) { aliveAt.set(uid, Date.now()); return out; }
	if (out.status === 'auth' || out.status === 'checkpoint') { tokenCache.delete(uid); aliveAt.delete(uid); return out; }
	// Facebook có lúc trả "Người này hiện không có mặt" (1545041) khi chính phiên đã bị đăng xuất.
	// Chỉ kiểm tra lại phiên nếu 15 phút gần đây chưa có bằng chứng phiên còn sống (một tin gửi được là bằng chứng),
	// để không mở trang chủ sau mỗi lần bị từ chối.
	if (Date.now() - (aliveAt.get(uid) || 0) > VERIFY_GAP_MS) {
		try { await getTokens(uid, cookie, session.userAgent, { force: true }); }
		catch (e) {
			if (e.status === 'auth' || e.status === 'checkpoint') {
				tokenCache.delete(uid); aliveAt.delete(uid);
				return { ok: false, status: e.status, message: e.message + ' (khi gửi Facebook báo: ' + out.message + ')', code: out.code || null };
			}
		}
	}
	return out;
}

async function postSend(uid, cookie, userAgent, tk, pageId, customerId, body) {
	const mid = String(Math.floor(Math.random() * 1e14) + 1e13);
	const form = new URLSearchParams({
		client: 'mercury', source: 'source:page_unified_inbox', action_type: 'ma-type:user-generated-message',
		timestamp: String(Date.now()), message_id: mid, offline_threading_id: mid,
		'specific_to_list[0]': 'fbid:' + customerId, 'specific_to_list[1]': 'fbid:' + pageId,
		other_user_fbid: String(customerId), request_user_id: String(pageId),
		__user: uid, __a: '1', ephemeral_ttl_mode: '0', has_attachment: 'false',
		fb_dtsg: tk.fbDtsg, jazoest: jazoest(tk.fbDtsg), lsd: tk.lsd, body,
	}).toString();

	try {
		return await httpsRequest({
			method: 'POST', hostname: 'www.facebook.com', path: '/messaging/send/',
			headers: { 'user-agent': userAgent, 'content-type': 'application/x-www-form-urlencoded; charset=utf-8', 'accept-encoding': 'identity', 'accept-language': 'vi-VN,vi;q=0.9', origin: 'https://www.facebook.com', referer: 'https://www.facebook.com/', 'sec-fetch-site': 'same-origin', 'sec-fetch-mode': 'cors', 'sec-fetch-dest': 'empty', 'x-fb-lsd': tk.lsd, cookie },
			body: form, timeoutMs: 30000,
		});
	} catch (e) {
		// Không biết Facebook đã nhận hay chưa: KHÔNG gửi lại, để người dùng kiểm tra hội thoại
		return { error: { ok: false, status: 'error', message: 'Lỗi mạng khi gửi (' + e.message + '). Chưa rõ tin đã tới khách chưa: kiểm tra hội thoại trước khi gửi lại.' } };
	}
}

function readSend(res) {
	const raw = String(res.body || '').replace(/^for \(;;\);/, '');
	let parsed = null;
	try { parsed = JSON.parse(raw); } catch (e) { /* không phải JSON */ }

	if (parsed && parsed.payload && !parsed.error) {
		const a = (parsed.payload.actions || [])[0] || {};
		return { ok: true, status: 'sent', message: 'Đã gửi', messageId: a.message_id || '', timestamp: a.timestamp || Date.now() };
	}
	const problem = classifyProblem(res.status, res.location, raw, parsed);
	const fbMsg = cleanText(parsed && (parsed.errorDescription || parsed.errorSummary || (parsed.error && parsed.error.message)));
	const code = parsed && (typeof parsed.error === 'object' ? parsed.error.code : parsed.error);
	if (problem) return { ok: false, status: problem, message: (fbMsg || 'Facebook báo lỗi phiên/giới hạn') + (code ? ' (mã ' + code + ')' : ''), code: code || null };
	return { ok: false, status: parsed ? 'rejected' : 'error', message: (fbMsg || ('Facebook không xác nhận đã gửi (HTTP ' + res.status + ')')) + (code ? ' (mã ' + code + ')' : ''), code: code || null };
}

module.exports = { sendPageMessage, getTokens, classifyProblem, extractTokens, FATAL, _test: { tokenCache, aliveAt, readSend } };
