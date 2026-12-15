'use strict';
const activity = require('./fbActivity'); // nhật ký hoạt động chung: báo cáo ngày đọc từ đây
const https = require('https');
const net = require('net');
const { ALL_ACCOUNTS, personalAccountIds, accountGapMs, removeAccount } = require('./fbAccounts');
const { NodeOperationError } = require('n8n-workflow');
const { loadSessionFor, saveSessionFor, deleteSessionFor, listAccounts, loadAllSessions, runWithStore, activeStore, storeOption } = require('./session');
const { fetchManagedPages, buildPageCookie } = require('./fbCompose');
const { formatLoginNotice, vnClock } = require('./fbNotice');
const { TELEGRAM_CREDENTIAL, sendTelegram, telegramState, telegramFor } = require('./fbTelegram'); // gửi Telegram dùng chung với các node Facebook khác

const CTRL = /[\x00-\x1f\x7f]/;
const DEFAULT_UA =
	'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0.0.0 Safari/537.36';

// ---------- tiện ích ----------
function normalizeCookies(raw) {
	let v = raw;
	if (typeof v === 'string') {
		const t = v.trim();
		if (t.startsWith('[')) { try { v = JSON.parse(t); } catch (e) { /* giữ chuỗi */ } }
	}
	const map = new Map();
	if (typeof v === 'string') {
		for (const part of v.split(';')) {
			const s = part.trim();
			const i = s.indexOf('=');
			if (i > 0) map.set(s.slice(0, i).trim(), s.slice(i + 1).trim());
		}
	} else if (Array.isArray(v)) {
		for (const c of v) {
			if (c && typeof c === 'object' && c.name) map.set(String(c.name), String(c.value === undefined ? '' : c.value));
			else if (typeof c === 'string' && c.includes('=')) {
				const i = c.indexOf('=');
				map.set(c.slice(0, i).trim(), c.slice(i + 1).trim());
			}
		}
	}
	return map;
}

function cookieString(map) {
	return [...map].map(([k, v]) => k + '=' + v).join('; ');
}

function vnTime(iso) {
	const d = new Date(new Date(iso).getTime() + 7 * 3600 * 1000);
	const p = (n) => String(n).padStart(2, '0');
	return p(d.getUTCHours()) + ':' + p(d.getUTCMinutes()) + ' ' + p(d.getUTCDate()) + '/' + p(d.getUTCMonth() + 1);
}

// Dạng chuẩn của một địa chỉ IP để so sánh (IPv6 viết gọn khác nhau, hoặc dạng ::ffff:1.2.3.4, vẫn là một địa chỉ)
function canonIp(ip) {
	const v = String(ip || '').trim().toLowerCase().replace(/^::ffff:(?=\d+\.\d+\.\d+\.\d+$)/, '');
	if (net.isIPv6(v)) { try { return new URL('http://[' + v + ']/').hostname; } catch (e) { return v; } }
	return v;
}

// IP mà VPS dùng để gọi Facebook (n8n chạy trên VPS này). Không ném lỗi; không lấy được thì trả ''.
async function lookupServerIp() {
	try {
		const r = await httpGet('https://api.ipify.org', { 'user-agent': 'fb-session-node', accept: 'text/plain', 'accept-encoding': 'identity' }, 8000);
		const ip = String(r.body || '').trim();
		return r.status === 200 && net.isIP(ip) ? ip : '';
	} catch (e) {
		return '';
	}
}

function vnDate(iso) {
	const d = new Date(new Date(iso).getTime() + 7 * 3600 * 1000);
	const p = (n) => String(n).padStart(2, '0');
	return p(d.getUTCDate()) + '/' + p(d.getUTCMonth() + 1) + '/' + d.getUTCFullYear();
}

// Tách trình duyệt + hệ điều hành từ User-Agent. Chrome "đóng băng" chuỗi này nên phiên bản hệ điều hành không đáng tin: chỉ lấy tên.
function parseUserAgent(ua) {
	const s = String(ua || '');
	let m;
	let browser = '';
	if ((m = s.match(/Edg(?:e|A|iOS)?\/(\d+)/))) browser = 'Edge ' + m[1];
	else if ((m = s.match(/OPR\/(\d+)/))) browser = 'Opera ' + m[1];
	else if ((m = s.match(/(?:Firefox|FxiOS)\/(\d+)/))) browser = 'Firefox ' + m[1];
	else if ((m = s.match(/(?:Chrome|CriOS)\/(\d+)/))) browser = 'Chrome ' + m[1];
	else if ((m = s.match(/Version\/(\d+)[^ ]* .*Safari/))) browser = 'Safari ' + m[1];
	let os = '';
	if (/Windows NT/.test(s)) os = 'Windows 10/11';
	else if (/iPhone|iPad|iPod/.test(s)) os = 'iOS';
	else if (/Android/.test(s)) os = 'Android';
	else if (/Mac OS X|Macintosh/.test(s)) os = 'macOS';
	else if (/CrOS/.test(s)) os = 'ChromeOS';
	else if (/Linux/.test(s)) os = 'Linux';
	return { browser, os };
}

// Thông tin về lần lấy phiên: IP (proxy do extension đo; vào trực tiếp thì IP kết nối tới n8n), trình duyệt/HĐH, ngôn ngữ, múi giờ, hạn cookie xs, phiên bản extension. KHÔNG chứa giá trị cookie.
function buildSessionInfo(rawIn, ua, now) {
	let raw = rawIn;
	if (typeof raw === 'string') { try { raw = JSON.parse(raw); } catch (e) { raw = {}; } }
	if (!raw || typeof raw !== 'object') raw = {};
	const clean = (v, max) => String(v == null ? '' : v).replace(/[\x00-\x1f\x7f]/g, '').trim().slice(0, max);
	// IP không tin tuyệt đối: chỉ nhận khi đúng là địa chỉ IPv4/IPv6 hợp lệ (lấy phần tử đầu nếu có danh sách; bỏ tiền tố ::ffff: của IPv4 nhúng trong IPv6)
	const validIp = (v) => { const x = clean(v, 80).split(',')[0].trim().replace(/^::ffff:(?=\d+\.\d+\.\d+\.\d+$)/i, ''); return net.isIP(x) ? x : ''; };
	let ip = validIp(raw.ip);
	let ipError = clean(raw.ipError, 120);
	// Có proxy: IP do extension đo = IP proxy (đúng IP mà Facebook thấy). Vào Facebook TRỰC TIẾP (không proxy): extension báo route = direct,
	// khi đó IP tài khoản dùng chính là IP công khai của máy, và n8n thấy nó ở kết nối gửi phiên (header x-real-ip / x-forwarded-for).
	const route = clean(raw.route, 10) === 'direct' ? 'direct' : clean(raw.route, 10) === 'proxy' ? 'proxy' : '';
	if (!ip && route === 'direct') {
		ip = validIp(raw.hookIp);
		ipError = ip ? '' : 'vào trực tiếp (không proxy) nhưng n8n không đọc được IP kết nối (cần header x-real-ip hoặc x-forwarded-for)';
	}
	const { browser, os } = parseUserAgent(ua);
	let xsExpiresAt = null;
	let xsSession = false;
	if (Array.isArray(raw.cookies)) {
		const xs = raw.cookies.find((c) => c && c.name === 'xs');
		if (xs) {
			const e = Number(xs.expirationDate);
			if (Number.isFinite(e) && e > 0) xsExpiresAt = new Date(e * 1000).toISOString();
			else xsSession = true;
		}
	}
	return { ip, ipError, browser, os, locale: clean(raw.locale, 20), timezone: clean(raw.timezone, 60), xsExpiresAt, xsSession, extVersion: clean(raw.extVersion, 20), receivedAt: now };
}

// Cookie hay đổi liên tục dù không đăng nhập lại: không dùng để phân biệt "thay thế" với "gửi lại"
const VOLATILE_COOKIES = new Set(['presence', 'wd', 'dpr', 'fr', 'ps_l', 'ps_n', 'locale', 'm_pixel_ratio']);

// Phân loại một lần nhận phiên: đăng nhập mới / sửa lỗi / thay thế / cập nhật / gửi lại. prev = phiên đã lưu trước đó (hoặc null), newMap = cookie mới (Map).
// Trả về { event, status, notes }: status = câu ngắn cho dòng "Trạng thái", notes = các ghi chú ngắn (nối bằng " · " trên dòng "Ghi chú").
function classifyImport(prev, newMap) {
	if (!prev) return { event: 'new', status: 'Ghi mới', notes: [] };
	const lc = prev.lastCheck && typeof prev.lastCheck === 'object' ? prev.lastCheck : null;
	const wasBad = !!(lc && lc.status && lc.status !== 'alive' && (['expired', 'checkpoint', 'mismatch'].includes(lc.status) || (lc.failures || 0) >= 2));
	const prevMap = normalizeCookies(prev.cookie);
	const diff = [];
	for (const [k, v] of newMap) if (!VOLATILE_COOKIES.has(k) && prevMap.get(k) !== v) diff.push(k);
	for (const k of prevMap.keys()) if (!VOLATILE_COOKIES.has(k) && !newMap.has(k)) diff.push(k);
	const before = prev.savedAt ? 'Lần lưu trước: ' + vnClock(prev.savedAt) : '';
	if (wasBad) return { event: 'recovered', status: 'Ghi đè · sửa lỗi phiên', notes: ['Trước đó: ' + (KEEPALIVE_MESSAGES[lc.status] || lc.status) + (lc.since ? ' từ ' + vnClock(lc.since) : '')] };
	if (diff.includes('xs')) return { event: 'replaced', status: 'Ghi đè · cookie đăng nhập đã đổi', notes: [before] };
	if (diff.length) return { event: 'refreshed', status: 'Ghi đè · cookie phụ thay đổi, cookie đăng nhập giữ nguyên', notes: [diff.length + ' cookie phụ thay đổi', before] };
	return { event: 'resent', status: 'Ghi đè · không có gì thay đổi', notes: [prev.savedAt ? 'Cookie giống hệt lần lưu trước (' + vnClock(prev.savedAt) + ')' : 'Cookie giống hệt lần lưu trước'] };
}

// Khối "Thông tin thiết bị" từ sessionInfo: hệ điều hành, trình duyệt, IP + (trùng / khác IP VPS), ngôn ngữ, múi giờ
function deviceFromInfo(info, serverIp) {
	if (!info) return {};
	let ipNote = '';
	if (info.ip) {
		if (serverIp) ipNote = canonIp(serverIp) === canonIp(info.ip) ? 'trùng IP VPS' : 'khác IP VPS';
	} else {
		ipNote = 'chưa đo được' + (info.ipError ? ' (' + info.ipError + ')' : '');
	}
	return { os: info.os, browser: info.browser, ip: info.ip, ipNote, locale: info.locale, timezone: info.timezone };
}

const expiryOf = (info, nowMs) => (info && info.xsExpiresAt ? { iso: info.xsExpiresAt, nowMs: nowMs === undefined ? Date.now() : nowMs } : info && info.xsSession ? { session: true } : null);

// Thông báo nhận phiên (gửi MỘT lần, sau khi đã lấy xong Page)
function buildSaveNotice({ isPage, personalUid, name, uid, via, cookieCount, pages, pagesError, info, serverIp, nowMs, change }) {
	const notes = [isPage
		? 'Phiên của Page' + (personalUid ? ' (nick ' + personalUid + ')' : '') + ' · ' + cookieCount + ' cookie'
		: cookieCount + ' cookie' + (pages && !pagesError ? ' · ' + pages.length + ' Page' : '')];
	notes.push(...(change.notes || []));
	const extra = !isPage && pagesError ? ['⚠️ Chưa lấy được danh sách Page: ' + pagesError + ' (phiên cá nhân vẫn lưu; bấm gửi lại để thử lại)'] : [];
	return formatLoginNotice({
		platform: 'Facebook', event: change.event, method: via, status: change.status, name, uid, atMs: nowMs,
		device: deviceFromInfo(info, serverIp), notes, extra, expiry: expiryOf(info, nowMs), extVersion: info && info.extVersion, viaExtension: true,
	});
}

// "Tất cả tài khoản", danh sách tài khoản cá nhân và khoảng nghỉ giữa hai tài khoản: dùng chung với các node khác (fbAccounts.js)

// Cảnh báo "phiên cần xử lý" gửi thẳng từ node Giữ Phiên: báo ở ALERT_FIRST lần kiểm tra lỗi đầu, sau đó cứ ALERT_EVERY lần nhắc lại một lần
const ALERT_FIRST = 3;
const ALERT_EVERY = 6;
const STATUS_LABEL = {
	expired: 'Hết hạn (đã đăng xuất)',
	checkpoint: 'Cần xác minh (checkpoint)',
	mismatch: 'Sai tài khoản',
	unknown: 'Không xác định được',
	error: 'Không kết nối được Facebook',
};

function keepAliveAlertText({ name, uid, status, message, failures, since, info }) {
	return formatLoginNotice({
		platform: 'Facebook', event: 'alert', method: 'keepalive', name, uid,
		status: (STATUS_LABEL[status] || status || 'Có vấn đề') + ' · lỗi từ ' + (since ? vnClock(since) : 'vừa rồi') + ' (' + failures + ' lần liên tiếp)',
		device: deviceFromInfo(info),
		notes: [message, info && info.receivedAt ? 'Phiên lấy lúc ' + vnClock(info.receivedAt) : ''],
		extra: [
			'👉 Mở Facebook trên trình duyệt đã đăng nhập tài khoản này, xem có bị đăng xuất hoặc yêu cầu xác minh (checkpoint) không và xử lý.',
			'👉 Đăng nhập lại nếu cần, rồi bấm extension "Lấy & Gửi Phiên" để gửi cookie mới về n8n (n8n sẽ tự làm mới các Page).',
			'👉 Trong lúc chờ, các workflow đăng bài và tham gia nhóm sẽ báo lỗi.',
		],
		expiry: expiryOf(info),
	});
}

// Phiên tự hoạt động lại sau khi đã báo lỗi (không cần gửi lại từ extension)
function keepAliveBackText({ name, uid, failures, since, info }) {
	return formatLoginNotice({
		platform: 'Facebook', event: 'back_alive', method: 'keepalive', name, uid,
		status: 'Hoạt động lại · đã lỗi từ ' + (since ? vnClock(since) : 'trước đó') + ' (' + failures + ' lần liên tiếp)',
		device: deviceFromInfo(info),
		notes: ['Phiên tự hoạt động lại, không cần gửi lại phiên từ extension'],
		expiry: expiryOf(info),
	});
}

function httpGet(urlStr, headers, timeoutMs) {
	return new Promise((resolve, reject) => {
		const u = new URL(urlStr);
		const MAX = 1500000;
		let done = false;
		const finish = (fn, val) => { if (!done) { done = true; fn(val); } };
		const req = https.request(
			{ method: 'GET', hostname: u.hostname, path: u.pathname + u.search, headers, timeout: timeoutMs },
			(res) => {
				const chunks = [];
				let size = 0;
				res.on('data', (c) => {
					size += c.length;
					chunks.push(c);
					if (size > MAX) res.destroy();
				});
				const end = () => finish(resolve, {
					status: res.statusCode,
					location: String(res.headers.location || ''),
					setCookie: [].concat((res.headers && res.headers['set-cookie']) || []),
					body: Buffer.concat(chunks).toString('utf8'),
				});
				res.on('end', end);
				res.on('close', end);
				res.on('error', (e) => finish(reject, e));
			},
		);
		req.on('timeout', () => { req.destroy(); finish(reject, new Error('Hết thời gian chờ khi gọi facebook.com')); });
		req.on('error', (e) => finish(reject, e));
		req.end();
	});
}

// Facebook trả HTTP 400 cho yêu cầu GET trang chủ nếu thiếu các header điều hướng này (đã kiểm chứng với trang chủ khi chưa đăng nhập)
const NAV_HEADERS = {
	'sec-fetch-dest': 'document',
	'sec-fetch-mode': 'navigate',
	'sec-fetch-site': 'none',
	'sec-fetch-user': '?1',
	'upgrade-insecure-requests': '1',
};

function judge(res, uid) {
	if (res.status >= 300 && res.status < 400) {
		if (/checkpoint/i.test(res.location)) return 'checkpoint';
		if (/login/i.test(res.location)) return 'expired';
		return 'unknown';
	}
	if (res.status !== 200) return 'unknown';
	const m = res.body.match(/"USER_ID":"(\d+)"/) || res.body.match(/"actorID":"(\d+)"/);
	if (!m) return 'unknown';
	if (m[1] === uid) return 'alive';
	if (m[1] === '0') return 'expired';
	return 'mismatch';
}

// ---------- Giữ phiên: hấp thụ cookie Facebook làm mới ----------
// Chỉ nhận các cookie phiên quan trọng; KHÔNG bao giờ đụng i_user (do node tự quản lý theo từng Page) và fr (đổi liên tục, không cần cho đăng nhập)
const REFRESHABLE = ['xs', 'datr', 'sb'];

function parseSetCookie(line) {
	const parts = String(line).split(';');
	const first = parts[0];
	const eq = first.indexOf('=');
	if (eq < 1) return null;
	const name = first.slice(0, eq).trim();
	const value = first.slice(eq + 1).trim();
	const attrs = parts.slice(1).map((x) => x.trim().toLowerCase());
	const deleted = value === '' || value.toLowerCase() === 'deleted' || attrs.some((a) => a === 'max-age=0' || (a.startsWith('expires=') && /19(69|70)/.test(a)));
	return { name, value, deleted };
}

// Trả về { cookie (chuỗi mới), changed:[tên cookie đã đổi], invalidated:[lý do bị vô hiệu] }
function mergeSetCookie(cookieStr, setCookies) {
	const map = normalizeCookies(cookieStr);
	const changed = [];
	const invalidated = [];
	for (const line of setCookies || []) {
		const sc = parseSetCookie(line);
		if (!sc) continue;
		if (sc.name === 'c_user') {
			if (sc.deleted) invalidated.push('c_user');
			else if (sc.value !== map.get('c_user')) invalidated.push('c_user_changed');
			continue;
		}
		if (!REFRESHABLE.includes(sc.name)) continue;
		if (sc.deleted) { if (sc.name === 'xs') invalidated.push('xs'); continue; }
		if (map.get(sc.name) !== sc.value) { map.set(sc.name, sc.value); if (!changed.includes(sc.name)) changed.push(sc.name); }
	}
	return { cookie: cookieString(map), changed, invalidated };
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// ---- Việc chạy NỀN sau khi đã trả kết quả cho extension ----
const pendingBackground = new Set();
function runInBackground(promise) {
	const p = Promise.resolve(promise).catch(() => { /* lỗi nền không bao giờ được làm hỏng gì */ });
	pendingBackground.add(p);
	p.finally(() => pendingBackground.delete(p));
	return p;
}
async function waitBackground() {
	while (pendingBackground.size) await Promise.all([...pendingBackground]);
}

// Lấy danh sách Page đang quản lý bằng cookie cá nhân và tạo/làm mới phiên cho từng Page. Không bao giờ ném lỗi.
// Kho CRM: chỉ ghi danh sách Page (id, tên) vào bản ghi nick, không tạo phiên Page.
async function listPagesForAccount(cookie, ua, cUser, now) {
	try {
		const list = await fetchManagedPages(cookie, ua || DEFAULT_UA);
		const pages = list.map((p) => ({ id: String(p.id || ''), name: String(p.name || '').slice(0, 200) }))
			.filter((p) => /^\d{5,}$/.test(p.id) && p.id !== cUser);
		saveSessionFor(cUser, { managedPages: pages, pagesAt: now });
		return { pages, error: '' };
	} catch (e) {
		return { pages: [], error: e.message || String(e) };
	}
}

async function refreshPagesFromCookie(cookie, ua, cUser, now) {
	const pages = [];
	try {
		const list = await fetchManagedPages(cookie, ua || DEFAULT_UA);
		for (const page of list) {
			const pageId = String(page.id || '');
			if (!/^\d{5,}$/.test(pageId) || pageId === cUser) continue;
			const pageName = String(page.name || pageId).slice(0, 200);
			const pageCookie = cookie
				.replace(/(?:^|;\s*)i_user=[^;]*/g, '')
				.replace(/;\s*;/g, ';').replace(/^;\s*/g, '').trim()
				+ '; i_user=' + pageId;
			const prevPage = loadSessionFor(pageId);
			saveSessionFor(pageId, {
				name: pageName || (prevPage && prevPage.name) || pageId,
				cookie: pageCookie,
				userAgent: ua || DEFAULT_UA,
				savedAt: now,
				pageActorId: pageId,
				personalUid: cUser,
			});
			pages.push({ id: pageId, name: pageName });
		}
		return { pages, error: '' };
	} catch (e) {
		return { pages, error: e.message || String(e) };
	}
}
const retryMs = () => (process.env.FB_KEEPALIVE_RETRY_MS !== undefined ? Number(process.env.FB_KEEPALIVE_RETRY_MS) : 5000);

const EXT_FAIL_MESSAGES = {
	not_logged_in: 'Extension không lấy được cookie: trình duyệt hiện KHÔNG có phiên đăng nhập Facebook (đã đăng xuất hoặc cookie bị xóa)',
};

const KEEPALIVE_MESSAGES = {
	alive: 'Phiên còn đăng nhập',
	expired: 'Facebook đã đăng xuất hoặc cookie đã hết hạn',
	checkpoint: 'Facebook đang yêu cầu xác minh tài khoản (checkpoint)',
	mismatch: 'Cookie đang thuộc về một tài khoản khác với tài khoản đã lưu',
	unknown: 'Không xác định được tình trạng phiên (Facebook trả về trang lạ)',
	error: 'Không kết nối được tới Facebook',
};

// ---------- node ----------
class FacebookLogin {
	constructor() {
		this.description = {
			displayName: 'Facebook - Đăng Nhập (Login)',
			name: 'facebookLogin',
			icon: 'file:facebook.svg',
			group: ['transform'],
			version: 1,
			subtitle: '={{$parameter["operation"]}}',
			description: 'Nhận phiên Facebook từ extension qua Webhook và lưu theo UID trên VPS',
			defaults: { name: 'Facebook - Đăng Nhập' },
			inputs: ['main'],
			outputs: ['main'],
			// Telegram dùng credential "Telegram API" có sẵn của n8n (chọn trong node), không nhập token vào workflow
			// Thứ tự trong panel: n8n đặt ô credential NGAY TRƯỚC tham số hiển thị cuối cùng mà displayOptions của credential nhắc tới.
			// Credential nhắc tới cả nút bật/tắt lẫn Chat ID (điều kiện "not" luôn đúng với mọi giá trị Chat ID) nên ô credential rơi vào GIỮA hai ô đó:
			// [Gửi Thông Báo Telegram] -> [Credential Telegram API] -> [Telegram Chat ID]. Tắt nút thì cả hai ô sau đều ẩn.
			credentials: [TELEGRAM_CREDENTIAL],
			properties: [
				storeOption('shared'),
				{
					displayName: 'Thao Tác',
					name: 'operation',
					type: 'options',
					noDataExpression: true,
					default: 'importSession',
					options: [
						{ name: 'Nhập Phiên (Webhook)', value: 'importSession', description: 'Lưu/ghi đè phiên theo UID từ dữ liệu extension gửi tới' },
						{ name: 'Kiểm Tra Phiên', value: 'checkSession', description: 'Kiểm tra cookie đã lưu còn đăng nhập hay không' },
						{ name: 'Giữ Phiên (Tự Làm Mới Cookie + Cảnh Báo)', value: 'keepAlive', description: 'Kiểm tra phiên, tự thử lại khi lỗi tạm, hấp thụ cookie Facebook làm mới và cập nhật cho các Page; nếu hết hạn thì trả cờ needs_attention để workflow cảnh báo qua Telegram' },
						{ name: 'Xóa Tài Khoản', value: 'deleteAccount', description: 'Gỡ một tài khoản khỏi n8n: xóa phiên của nick, các phiên Page sinh ra từ nick đó và con trỏ xoay vòng của nick. Có chế độ chạy thử' },
						{ name: 'Làm Mới Sessions Tất Cả Page', value: 'refreshPageSessions', description: 'Dùng cookie cá nhân đã lưu để tự động tạo/cập nhật sessions cho tất cả Page đang quản lý' },
					],
				},
				{
					displayName: 'Cookie',
					name: 'cookie',
					type: 'string',
					default: '={{ $json.body.cookie }}',
					description: 'Chuỗi cookie (a=b; c=d) hoặc mảng cookie',
					displayOptions: { show: { operation: ['importSession'] } },
				},
				{
					displayName: 'UID',
					name: 'uid',
					type: 'string',
					default: '={{ $json.body.uid }}',
					description: 'Để trống sẽ lấy từ cookie c_user. Nếu có thì phải khớp c_user',
					displayOptions: { show: { operation: ['importSession'] } },
				},
				{
					displayName: 'Tên Hiển Thị',
					name: 'displayName',
					type: 'string',
					default: '={{ $json.body.name }}',
					displayOptions: { show: { operation: ['importSession'] } },
				},
				{
					displayName: 'User Agent',
					name: 'userAgent',
					type: 'string',
					default: '={{ $json.body.userAgent }}',
					displayOptions: { show: { operation: ['importSession'] } },
				},
				{
					displayName: 'Chế Độ Gửi (Từ Extension)',
					name: 'syncMode',
					type: 'options',
					default: "={{ $json.body.ok === false ? 'failed' : ($json.body.mode === 'auto' ? 'auto' : 'manual') }}",
					displayOptions: { show: { operation: ['importSession'] } },
					options: [
						{ name: 'Bấm Tay (Đầy Đủ: Quét Lại Danh Sách Page)', value: 'manual' },
						{ name: 'Tự Động Định Kỳ (Nhẹ: Chỉ Cập Nhật Cookie Khi Có Đổi, Không Quét Page)', value: 'auto' },
						{ name: 'Extension Báo Lỗi (Không Lấy Được Cookie)', value: 'failed' },
					],
					description: 'Mặc định tự nhận biết từ dữ liệu extension gửi: body.mode = "auto" là gửi tự động, body.ok = false là extension báo không lấy được cookie',
				},
				{
					displayName: 'Lý Do Extension Báo Lỗi',
					name: 'failReason',
					type: 'string',
					default: '={{ $json.body.reason || "" }}',
					displayOptions: { show: { operation: ['importSession'] } },
				},
				{
					displayName: 'Tài Khoản',
					name: 'account',
					type: 'options',
					typeOptions: { loadOptionsMethod: 'getAccounts' },
					default: '',
					displayOptions: { show: { operation: ['checkSession', 'keepAlive', 'deleteAccount', 'refreshPageSessions'] } },
				},
				{
					displayName: 'Chạy Thử (Chỉ Liệt Kê, Chưa Xóa)',
					name: 'dryRun',
					type: 'boolean',
					default: true,
					displayOptions: { show: { operation: ['deleteAccount'] } },
					description: 'Bật: chỉ cho biết sẽ xóa những gì (phiên của nick, các phiên Page của nick đó, con trỏ xoay vòng), chưa xóa gì. Tắt để xóa thật. Xóa xong muốn dùng lại phải gửi phiên từ extension.',
				},
				{
					displayName: 'Thông Tin Phiên (Tự Động Lấy Từ Webhook)',
					name: 'clientInfo',
					type: 'json',
					default: "={{ ({ ip: ($json.body || {}).egressIp, ipError: ($json.body || {}).egressIpError, route: ($json.body || {}).egressRoute, hookIp: ($json.headers || {})['cf-connecting-ip'] || ($json.headers || {})['x-real-ip'] || String(($json.headers || {})['x-forwarded-for'] || '').split(',')[0].trim(), locale: ($json.body || {}).locale, timezone: ($json.body || {}).timezone, extVersion: ($json.body || {}).extVersion, cookies: ($json.body || {}).cookies }) }}",
					description: 'IP tài khoản dùng để vào Facebook: có proxy thì là IP proxy (extension đo); vào trực tiếp không proxy thì là IP công khai của máy (n8n đọc từ kết nối gửi phiên). Kèm ngôn ngữ, múi giờ, hạn cookie xs, phiên bản extension. Để mặc định',
					displayOptions: { show: { operation: ['importSession'] } },
				},
				// ---- Thông báo Telegram: luôn nằm CUỐI danh sách tùy chọn, dùng chung cho mọi thao tác ----
				{
					displayName: 'Gửi Thông Báo Telegram',
					name: 'sendTelegram',
					type: 'boolean',
					default: true,
					description: 'Bật: gửi thông báo của thao tác này qua Telegram (cần chọn credential "Telegram API" ở ô Credential phía trên VÀ nhập Chat ID bên dưới, hai thứ đi cùng nhau; thiếu một trong hai thì không gửi). Tắt: không gửi gì, ẩn cả credential lẫn Chat ID',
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
			],
		};

		this.methods = {
			loadOptions: {
				async getAccounts() {
					let op = '';
					try { op = this.getCurrentNodeParameter('operation'); } catch (e) { /* bỏ qua */ }
					const check = op === 'checkSession' || op === 'keepAlive';
					let list = listAccounts().sort((a, b) => String(b.savedAt).localeCompare(String(a.savedAt)));
					if (check) list = list.filter((s) => !s.pageActorId); // kiểm tra phiên chỉ áp dụng cho nick cá nhân
					if (!list.length) return [{ name: '(Chưa có tài khoản — chạy "Nhập Phiên" trước)', value: '' }];
					const items = list.map((s) => ({
						name: (s.name || '(không tên)') + ' _ ' + s.uid + ' _ ' + vnTime(s.savedAt),
						value: s.uid,
					}));
					if (check) items.unshift({ name: '⭐ Tất cả tài khoản cá nhân đã lưu (' + list.length + ')', value: ALL_ACCOUNTS, description: 'Kiểm tra lần lượt từng tài khoản, mỗi tài khoản một kết quả' });
					return items;
				},
			},
		};
	}

	async execute() {
		const store = this.getNodeParameter('sessionStore', 0, 'shared');
		return runWithStore(store, () => FacebookLogin.prototype.executeInStore.call(this));
	}

	async executeInStore() {
		const items = this.getInputData();
		const out = [];

		for (let i = 0; i < items.length; i++) {
			const op = this.getNodeParameter('operation', i);
			// Chạy một tác vụ cho MỘT tài khoản, hoặc lần lượt cho TẤT CẢ tài khoản cá nhân (mỗi tài khoản một kết quả, lỗi của một tài khoản không làm dừng các tài khoản còn lại)
			const forEachAccount = async (accountParam, runOne) => {
				if (accountParam !== ALL_ACCOUNTS) return runOne(accountParam);
				const ids = personalAccountIds();
				if (!ids.length) {
					out.push({ json: { success: true, accounts_total: 0, message: 'Chưa có tài khoản cá nhân nào được lưu' }, pairedItem: { item: i } });
					return undefined;
				}
				for (let k = 0; k < ids.length; k++) {
					if (k > 0) await sleep(accountGapMs());
					try { await runOne(ids[k]); } catch (e) { out.push({ json: { success: false, uid: ids[k], error: e.message || String(e) }, pairedItem: { item: i } }); }
				}
				return undefined;
			};
			try {
				if (op === 'importSession') {
					const syncMode = String(this.getNodeParameter('syncMode', i, 'manual') || 'manual');
					if (syncMode === 'failed') {
						// Extension đang chạy nhưng không lấy được cookie: không đụng tới phiên đã lưu, chỉ trả cờ để workflow cảnh báo Telegram
						const reason = String(this.getNodeParameter('failReason', i, '') || '').slice(0, 200);
						out.push({
							json: { success: true, action: 'extension_failed', mode: 'auto', needs_attention: true, reason, message: EXT_FAIL_MESSAGES[reason] || 'Extension không lấy được cookie Facebook' + (reason ? ' (' + reason + ')' : '') },
							pairedItem: { item: i },
						});
						continue;
					}
					const map = normalizeCookies(this.getNodeParameter('cookie', i));
					if (!map.size) throw new Error('Không nhận được cookie. Kiểm tra mapping $json.body.cookie.');
					for (const [k, v] of map) {
						if (CTRL.test(k + v)) throw new Error('Cookie chứa ký tự điều khiển không hợp lệ.');
					}
					const cUser = map.get('c_user');
					if (!cUser || !map.get('xs')) {
						throw new Error('Cookie thiếu c_user hoặc xs: chưa đăng nhập Facebook hoặc lấy cookie chưa đủ.');
					}
					if (!/^\d{5,}$/.test(cUser)) throw new Error('c_user không hợp lệ: ' + cUser);

					const uidParam = String(this.getNodeParameter('uid', i, '') || '').trim();
					if (uidParam && uidParam !== cUser) {
						throw new Error('UID (' + uidParam + ') không khớp c_user trong cookie (' + cUser + ').');
					}
					const name = String(this.getNodeParameter('displayName', i, '') || '').trim().slice(0, 200);
					const ua = String(this.getNodeParameter('userAgent', i, '') || '').trim().slice(0, 500);
					if (CTRL.test(name) || CTRL.test(ua)) throw new Error('Tên hoặc User Agent chứa ký tự không hợp lệ.');

					const cookie = cookieString(map);
					const iUser = map.get('i_user');
					// Nếu i_user khác c_user → đang act as Page → key theo i_user
					const isPage = iUser && iUser !== cUser;
					const saveKey = isPage ? iUser : cUser;
					const prev = loadSessionFor(saveKey);
					const now = new Date().toISOString();
					const sessionInfo = buildSessionInfo(this.getNodeParameter('clientInfo', i, {}), ua || (prev && prev.userAgent) || DEFAULT_UA, now);

					// ---- Gửi tự động định kỳ từ extension: nhẹ, chỉ cập nhật khi cookie phiên thật sự đổi, KHÔNG quét lại Page, không Telegram ----
					if (syncMode === 'auto' && !isPage && prev) {
						const prevMap = normalizeCookies(prev.cookie);
						const diff = ['c_user', 'xs', 'datr', 'sb'].filter((k) => (prevMap.get(k) || '') !== (map.get(k) || ''));
						const update = { extensionSyncAt: now };
						if (diff.length) {
							map.delete('i_user');
							const fresh = cookieString(map);
							update.cookie = fresh;
							update.cookiePrev = prev.cookie;
							update.cookieRefreshedAt = now;
							if (ua) update.userAgent = ua;
							if (diff.includes('xs')) update.lastCheck = null; // cookie đăng nhập mới => đánh giá lại từ đầu
						}
						saveSessionFor(saveKey, update);
						let pagesUpdated = 0;
						if (diff.length) {
							for (const [key, ps] of Object.entries(loadAllSessions())) {
								if (ps && ps.pageActorId && String(ps.personalUid) === saveKey) {
									saveSessionFor(key, { cookie: buildPageCookie(update.cookie, ps.pageActorId) });
									pagesUpdated++;
								}
							}
						}
						out.push({
							json: { success: true, action: diff.length ? 'refreshed' : 'unchanged', mode: 'auto', uid: saveKey, name: prev.name || '', cookies_updated: diff, pages_updated: pagesUpdated, saved_at: now },
							pairedItem: { item: i },
						});
						continue;
					}

					const change = classifyImport(prev, map); // đăng nhập mới / thay thế / sửa lỗi ... (tính TRƯỚC khi ghi đè phiên cũ)
					const { created } = saveSessionFor(saveKey, {
						name: name || (prev && prev.name) || '',
						cookie,
						userAgent: ua || (prev && prev.userAgent) || '',
						savedAt: now,
						firstSavedAt: (prev && prev.firstSavedAt) || now,
						lastCheck: null,
						// Thông tin Page (nếu đang act as Page)
						pageActorId: isPage ? iUser : null,
						personalUid: isPage ? cUser : null,
						sessionInfo,
					});

					const shownName = name || (prev && prev.name) || (isPage ? iUser : cUser);

					// Đã LƯU PHIÊN xong: trả kết quả ngay cho extension. Việc lấy danh sách Page và tin Telegram chạy NỀN sau đó.
					const tgs = await telegramState(this, i);
					const tg = tgs.tg;
					const scan = isPage ? Promise.resolve(null) : activeStore() === 'crm' ? listPagesForAccount(cookie, ua, cUser, now) : refreshPagesFromCookie(cookie, ua, cUser, now);
					const serverIpP = isPage || !tg ? Promise.resolve('') : lookupServerIp(); // chỉ tra khi sẽ gửi Telegram
					runInBackground(
						(async () => {
							// Đợi lấy xong Page rồi mới nhắn MỘT tin gộp (extension đã báo "đã gửi" ngay từ đầu)
							const r = await scan;
							const vps = await serverIpP;
							await sendTelegram(tg, buildSaveNotice({
								isPage, personalUid: isPage ? cUser : null, name: shownName, uid: saveKey,
								via: syncMode === 'auto' ? 'extension_auto' : 'extension', cookieCount: map.size,
								pages: r && r.pages, pagesError: r && r.error,
								info: sessionInfo, serverIp: vps, nowMs: Date.now(), change,
							}));
						})(),
					);

					out.push({
						json: {
							success: true,
							action: created ? 'created' : 'updated',
							event: change.event, // new | replaced | refreshed | resent | recovered
							telegram: tgs.state,
							uid: saveKey,
							name: name || (prev && prev.name) || '',
							is_page: !!isPage,
							page_actor_id: isPage ? iUser : null,
							personal_uid: isPage ? cUser : null,
							cookie_count: map.size,
							saved_at: now,
							session_info: sessionInfo,
							pages_scan: isPage ? 'skipped' : 'background', // danh sách Page được lấy ở nền, kết quả báo qua Telegram
							auto_pages_count: null,
							auto_pages_error: null,
							auto_pages: [],
						},
						pairedItem: { item: i },
					});
				} else if (op === 'checkSession') {
					const accountParam = String(this.getNodeParameter('account', i) || '').trim();
					const tgsCheck = await telegramState(this, i);
					const runOne = async (uid) => {
					const s = uid && loadSessionFor(uid);
					if (!s) throw new Error('Chưa có phiên cho tài khoản đã chọn.');
					const res = await httpGet(
						'https://www.facebook.com/',
						{
							'user-agent': s.userAgent || DEFAULT_UA,
							accept: 'text/html,application/xhtml+xml',
							'accept-language': 'vi-VN,vi;q=0.9,en;q=0.8',
							'accept-encoding': 'identity',
							...NAV_HEADERS,
							cookie: s.cookie,
						},
						20000,
					);
					const status = judge(res, uid);
					const at = new Date().toISOString();
					saveSessionFor(uid, { lastCheck: { status, at } });

					if (status === 'expired' || status === 'checkpoint' || status === 'mismatch') {
						await sendTelegram(tgsCheck.tg, formatLoginNotice({
							platform: 'Facebook', event: 'check_bad', method: 'check', name: s.name, uid,
							status: (STATUS_LABEL[status] || status) + ' (HTTP ' + res.status + ')',
							device: deviceFromInfo(s.sessionInfo),
							notes: [KEEPALIVE_MESSAGES[status] || status], extra: ['👉 Đăng nhập lại Facebook rồi bấm extension "Lấy & Gửi Phiên" để gửi cookie mới về n8n.'],
							expiry: expiryOf(s.sessionInfo),
						}));
					}
					out.push({
						json: { success: true, uid, name: s.name || '', status, alive: status === 'alive', http_status: res.status, checked_at: at, session_info: s.sessionInfo || null, telegram: tgsCheck.state },
						pairedItem: { item: i },
					});
					};
					await forEachAccount(accountParam, runOne);
				} else if (op === 'keepAlive') {
					const accountParam = String(this.getNodeParameter('account', i) || '').trim();
					const tgsKeep = await telegramState(this, i);
					const runOne = async (uid) => {
					const s = uid && loadSessionFor(uid);
					if (!s) throw new Error('Chưa có phiên cho tài khoản đã chọn.');
					if (s.pageActorId) throw new Error('Hãy chọn tài khoản CÁ NHÂN (không phải phiên của một Page). Phiên của Page tự cập nhật theo nick cá nhân.');
					const URL_HOME = 'https://www.facebook.com/';
					const headersFor = (cookie) => ({
						'user-agent': s.userAgent || DEFAULT_UA,
						accept: 'text/html,application/xhtml+xml',
						'accept-language': 'vi-VN,vi;q=0.9,en;q=0.8',
						'accept-encoding': 'identity',
						...NAV_HEADERS,
						cookie,
					});

					// 1) Kiểm tra, tự thử lại tối đa 3 lần nếu kết quả "không rõ" hoặc lỗi mạng (lỗi tạm)
					let res = null;
					let status = 'error';
					let lastErr = '';
					for (let attempt = 0; attempt < 3; attempt++) {
						try {
							res = await httpGet(URL_HOME, headersFor(s.cookie), 20000);
							status = judge(res, uid);
							lastErr = '';
						} catch (e) {
							res = null;
							status = 'error';
							lastErr = e.message;
						}
						if (status !== 'unknown' && status !== 'error') break;
						if (attempt < 2) await sleep(retryMs() * (attempt + 1));
					}

					// 2) Còn đăng nhập: hấp thụ cookie Facebook làm mới (xs/datr/sb), kiểm tra lại trước khi lưu nếu xs đổi
					const at = new Date().toISOString();
					let changed = [];
					let pagesUpdated = 0;
					let refreshRejected = false;
					let newCookie = null;
					if (status === 'alive' && res) {
						const m = mergeSetCookie(s.cookie, res.setCookie);
						if (m.invalidated.length) {
							status = m.invalidated.includes('c_user_changed') ? 'mismatch' : 'expired';
						} else if (m.changed.length) {
							let ok = true;
							if (m.changed.includes('xs')) {
								try { ok = judge(await httpGet(URL_HOME, headersFor(m.cookie), 20000), uid) === 'alive'; } catch (e) { ok = false; }
							}
							if (ok) { newCookie = m.cookie; changed = m.changed; } else refreshRejected = true;
						}
					}

					// 3) Ghi lại kết quả kiểm tra (đếm số lần lỗi liên tiếp) + cookie mới nếu có
					const prev = s.lastCheck && typeof s.lastCheck === 'object' ? s.lastCheck : {};
					const wasFailing = prev.status && prev.status !== 'alive';
					const failing = status !== 'alive';
					const failures = failing ? (wasFailing ? (prev.failures || 1) + 1 : 1) : 0;
					const since = failing ? (wasFailing && prev.since ? prev.since : at) : null;
					const update = { lastCheck: { status, at, failures, since } };
					if (newCookie) { update.cookie = newCookie; update.cookiePrev = s.cookie; update.cookieRefreshedAt = at; }
					saveSessionFor(uid, update);
					if (newCookie) {
						// Phiên của các Page = cookie cá nhân + i_user của Page đó: cập nhật theo
						for (const [key, ps] of Object.entries(loadAllSessions())) {
							if (ps && ps.pageActorId && String(ps.personalUid) === uid) {
								saveSessionFor(key, { cookie: buildPageCookie(newCookie, ps.pageActorId) });
								pagesUpdated++;
							}
						}
					}

					const needsAttention = ['expired', 'checkpoint', 'mismatch'].includes(status) || ((status === 'unknown' || status === 'error') && failures >= 2);
					const messageText = KEEPALIVE_MESSAGES[status] + (lastErr ? ': ' + lastErr : '') + (changed.length ? ' · đã làm mới cookie: ' + changed.join(', ') : '');
					let alertSent = false;
					if (needsAttention && (failures <= ALERT_FIRST || failures % ALERT_EVERY === 0)) {
						alertSent = await sendTelegram(tgsKeep.tg, keepAliveAlertText({ name: s.name, uid, status, message: messageText, failures, since, info: s.sessionInfo }));
					}
					// Phiên đã báo lỗi nay tự hoạt động lại (không ai gửi lại từ extension): báo MỘT lần để biết đã ổn
					let backSent = false;
					if (status === 'alive' && wasFailing && (['expired', 'checkpoint', 'mismatch'].includes(prev.status) || (prev.failures || 0) >= 2)) {
						backSent = await sendTelegram(tgsKeep.tg, keepAliveBackText({ name: s.name, uid, failures: prev.failures || 1, since: prev.since, info: s.sessionInfo }));
					}
					out.push({
						json: {
							success: true,
							uid,
							name: s.name || '',
							status,
							alive: status === 'alive',
							needs_attention: needsAttention,
							message: messageText,
							alert_sent: alertSent,
							back_alive_sent: backSent,
							telegram: tgsKeep.state,
							session_info: s.sessionInfo || null,
							refreshed: changed.length > 0,
							cookies_updated: changed,
							refresh_rejected: refreshRejected,
							pages_updated: pagesUpdated,
							failures,
							since,
							http_status: res ? res.status : null,
							checked_at: at,
							extension_sync_at: s.extensionSyncAt || null,
							extension_sync_age_hours: s.extensionSyncAt ? Math.round(((Date.now() - Date.parse(s.extensionSyncAt)) / 3600000) * 10) / 10 : null,
						},
						pairedItem: { item: i },
					});
					};
					await forEachAccount(accountParam, runOne);
				} else if (op === 'refreshPageSessions') {
					const uid = String(this.getNodeParameter('account', i) || '').trim();
					if (uid === ALL_ACCOUNTS) throw new Error('Thao tác này cần chọn MỘT tài khoản cụ thể (không áp dụng cho "Tất cả tài khoản").');
					const s = uid && loadSessionFor(uid);
					if (!s) throw new Error('Chưa có session. Chạy "Nhập Phiên" trước.');
					
					// Dùng cookie cá nhân để fetch danh sách Page đang quản lý
					const pages = await fetchManagedPages(s.cookie, s.userAgent);
					if (!pages.length) throw new Error('Không tìm thấy Page nào. Kiểm tra cookie còn hạn không.');
					
					const now = new Date().toISOString();
					const created = [];
					for (const page of pages) {
						// Bỏ qua chính nick cá nhân: trả session về dạng cá nhân (không i_user, không pageActorId)
						if (String(page.id) === uid) {
							saveSessionFor(uid, {
								cookie: s.cookie.replace(/(?:^|;\s*)i_user=[^;]*/g, '').replace(/;\s*;/g, ';').replace(/^;\s*/g, '').trim(),
								pageActorId: null,
								personalUid: null,
							});
							continue;
						}
						// Tạo page cookie: personal cookie + i_user=pageActorId
						const pageCookie = s.cookie
							.replace(/(?:^|;\s*)i_user=[^;]*/g, '')
							.replace(/;\s*;/g, ';').replace(/^;\s*/g, '').trim()
							+ '; i_user=' + page.id;
						const prev = loadSessionFor(page.id);
						saveSessionFor(page.id, {
							name: page.name || (prev && prev.name) || page.id,
							cookie: pageCookie,
							userAgent: s.userAgent,
							savedAt: now,
							pageActorId: page.id,
							personalUid: uid,
						});
						created.push({ id: page.id, name: page.name });
					}
					
					// Telegram (credential của n8n)
					const tgsPages = await telegramState(this, i);
					const SHOW = 15;
					await sendTelegram(tgsPages.tg, formatLoginNotice({
						platform: 'Facebook', event: 'pages', method: 'pages', name: s.name, uid,
						status: 'Đã cập nhật ' + created.length + ' phiên Page',
						notes: ['Các Page đã làm mới:'], extra: [...created.slice(0, SHOW).map((p) => '• ' + p.name + ' (' + p.id + ')'), ...(created.length > SHOW ? ['… và ' + (created.length - SHOW) + ' Page nữa'] : [])],
					}));

					out.push({ json: {
						success: true,
						uid,
						refreshed: created.length,
						pages: created,
						telegram: tgsPages.state,
					}, pairedItem: { item: i } });
				} else if (op === 'deleteAccount') {
					const uid = String(this.getNodeParameter('account', i) || '').trim();
					if (!uid) throw new Error('Chưa chọn tài khoản.');
					if (uid === ALL_ACCOUNTS) throw new Error('Xóa Tài Khoản cần chọn MỘT tài khoản cụ thể (không áp dụng cho "Tất cả tài khoản").');
					const dry = !!this.getNodeParameter('dryRun', i, true);
					const r = removeAccount(uid, { dryRun: dry });
					if (!r.found) {
						out.push({ json: { success: true, uid, deleted: false, note: 'Không có tài khoản này trong các phiên đã lưu (có thể đã xóa trước đó).' }, pairedItem: { item: i } });
					} else {
						const json = { success: true, uid, name: r.name, kind: r.is_page ? 'page' : 'personal', dry_run: dry, deleted: !dry, page_sessions: r.page_sessions, rotation_records_cleaned: r.rotation_records };
						if (r.rotation_warning) json.rotation_warning = r.rotation_warning;
						const tgsDel = await telegramState(this, i);
						json.telegram = tgsDel.state;
						json.note = dry
							? 'CHẠY THỬ: chưa xóa gì. Tắt "Chạy Thử" rồi chạy lại để xóa thật các mục ở trên.'
							: (r.is_page ? 'Đã xóa phiên của Page này (nick cá nhân và các Page khác giữ nguyên).' : 'Đã gỡ khỏi n8n. Cookie vẫn còn hiệu lực trên Facebook cho tới khi nick đăng xuất hoặc đổi mật khẩu. Lịch sử đăng bài / tham gia nhóm của các Page được giữ nguyên.');
						if (!dry) { // chỉ báo khi xóa THẬT
							await sendTelegram(tgsDel.tg, formatLoginNotice({
								platform: 'Facebook', event: 'removed', method: 'remove', name: r.name, uid,
								status: 'Đã gỡ · ' + (r.is_page ? 'phiên của một Page' : 'tài khoản cá nhân'),
								notes: [
									r.page_sessions.length ? 'Đã xóa ' + r.page_sessions.length + ' phiên Page: ' + r.page_sessions.slice(0, 8).map((p) => p.name || p.id).join(', ') + (r.page_sessions.length > 8 ? '…' : '') : 'Đã xóa phiên đăng nhập',
									r.rotation_records ? 'Đã dọn ' + r.rotation_records + ' bản ghi xoay vòng' : '',
								],
								extra: [
									'ℹ️ Cookie vẫn còn hiệu lực trên Facebook cho tới khi nick đăng xuất hoặc đổi mật khẩu. Lịch sử đăng bài / tham gia nhóm của các Page được giữ nguyên.',
								],
							}));
						}
						out.push({ json, pairedItem: { item: i } });
					}
				}
			} catch (error) {
				if (this.continueOnFail()) {
					out.push({ json: { success: false, error: error.message }, pairedItem: { item: i } });
					continue;
				}
				activity.record(this, activity.fromLogin(op, out.map((o) => o.json), error.message));
				throw new NodeOperationError(this.getNode(), error.message, { itemIndex: i });
			}
		}
		if (items.length) activity.record(this, activity.fromLogin(String(this.getNodeParameter('operation', 0)), out.map((o) => o.json)));
		return [out];
	}
}

module.exports = { FacebookLogin, _test: { normalizeCookies, cookieString, judge, parseSetCookie, mergeSetCookie, waitBackground, parseUserAgent, buildSessionInfo, buildSaveNotice, deviceFromInfo, classifyImport, keepAliveAlertText, keepAliveBackText, telegramState } };
