'use strict';
// Một tài khoản có thể THẤY một Page (trong danh sách) mà không thể HÀNH ĐỘNG như Page đó: khi chỉ có quyền "tác vụ" qua Meta Business Suite
// (không có "quyền truy cập Facebook"). Facebook khi đó bỏ qua i_user và trả lỗi field_exception / missing_required_variable_value lúc tham gia nhóm hoặc đăng bài.
// Mô-đun này (1) kiểm tra từng cặp (tài khoản, Page), (2) nhớ kết quả trong kho chung, (3) học từ lỗi thật khi chạy.
const nodeStore = require('./nodeStore');

const NS = 'page_access';
const LABEL = ' - Meta Business Suite';
const DAY = 86400000;
// Thời hạn nhớ kết quả
const TTL = { ok: 7 * DAY, probe_no: 7 * DAY, learned_no: DAY, unknown: 12 * 3600000 };
const keyOf = (account, pageId) => String(account) + ':' + String(pageId);
const sleepDefault = (ms) => new Promise((r) => setTimeout(r, ms));
const gapMs = () => Number(process.env.FB_PROBE_GAP_MS !== undefined ? process.env.FB_PROBE_GAP_MS : 600);

function getAccess(account, pageId, nowMs = Date.now()) {
	const e = nodeStore.getEntry(NS, keyOf(account, pageId));
	if (!e) return null;
	const ttl = e.status === 'no_fb_access' ? (e.source === 'learned' ? TTL.learned_no : TTL.probe_no) : (TTL[e.status] || TTL.unknown);
	if (nowMs - Date.parse(e.checked_at || 0) > ttl) return null;
	return e;
}

function setAccess(account, pageId, status, extra = {}) {
	nodeStore.updateNamespace(NS, (m) => {
		m[keyOf(account, pageId)] = { status, source: extra.source || 'probe', checked_at: new Date().toISOString(), ...(extra.reason ? { reason: String(extra.reason).slice(0, 300) } : {}) };
		const keys = Object.keys(m);
		if (keys.length > 800) { // dọn bản ghi cũ hơn 30 ngày
			const cut = Date.now() - 30 * DAY;
			for (const k of keys) if (Date.parse(m[k].checked_at || 0) < cut) delete m[k];
		}
		return m;
	});
}

// Đã có kết quả kiểm tra nào CHO THẤY bộ kiểm tra nhận ra được "có quyền" (ok) còn hạn trong kho chưa? (bằng chứng bộ kiểm tra đọc đúng)
function storeHasProbeOk(nowMs = Date.now()) {
	try {
		const m = nodeStore.getNamespace(NS, {});
		return Object.values(m).some((e) => e && e.status === 'ok' && e.source === 'probe' && nowMs - Date.parse(e.checked_at || 0) <= TTL.ok);
	} catch (e) { return false; }
}

const isNoAccess = (account, pageId) => { try { const e = getAccess(account, pageId); return !!e && e.status === 'no_fb_access'; } catch (e) { return false; } };
const labelPageName = (name, noAccess) => (noAccess && !String(name || '').endsWith(LABEL) ? String(name || '') + LABEL : String(name || ''));

// Học từ lỗi/thành công thật khi chạy (ghi đè kết quả kiểm tra cũ). Không bao giờ làm hỏng lượt chạy.
function recordOutcome(account, pageId, ok, reason) {
	try { setAccess(account, pageId, ok ? 'ok' : 'no_fb_access', { source: 'learned', reason }); } catch (e) { /* bỏ qua */ }
}

// ---------- đọc "ai đang đăng nhập" từ HTML của Facebook ----------
function parseIdentity(html) {
	const t = String(html || '');
	const block = t.match(/"CurrentUserInitialData"\s*,\s*\[\]\s*,\s*\{([^}]{0,2000})\}/);
	const src = block ? block[1] : t;
	const num = (re, s) => { const m = (s || src).match(re); return m ? m[1] : ''; };
	let name = '';
	const nm = src.match(/"NAME":"((?:[^"\\]|\\.)*)"/);
	if (nm) { try { name = JSON.parse('"' + nm[1] + '"'); } catch (e) { name = nm[1]; } }
	return { account: num(/"ACCOUNT_ID":"(\d+)"/), user: num(/"USER_ID":"(\d+)"/), actor: num(/"actorID":"(\d+)"/, t), name };
}

const sameIdentity = (a, b) => ['account', 'user', 'actor', 'name'].every((k) => (a[k] || '') === (b[k] || ''));

// personal / pageMode: { status, location, identity }. Trả về { status: ok | no_fb_access | unknown, reason, evidence }
function classify(personal, pageMode, pageId) {
	const pid = String(pageId);
	if (!pageMode || pageMode.status !== 200) return { status: 'unknown', reason: 'Facebook trả HTTP ' + (pageMode && pageMode.status) + (pageMode && pageMode.location ? ' → ' + String(pageMode.location).slice(0, 60) : '') };
	const pm = pageMode.identity;
	const ids = [pm.account, pm.user, pm.actor].filter(Boolean);
	const evidence = { personal: personal && personal.identity, page_mode: pm };
	if (ids.includes(pid)) return { status: 'ok', evidence };
	if (!ids.length) return { status: 'unknown', reason: 'Không đọc được danh tính trong trang Facebook', evidence };
	if (personal && personal.status === 200 && sameIdentity(personal.identity, pm)) return { status: 'no_fb_access', reason: 'Facebook bỏ qua quyền Page: vẫn là danh tính cá nhân (chỉ có quyền Meta Business Suite)', evidence };
	return { status: 'unknown', reason: 'Danh tính đổi nhưng không phải Page này', evidence };
}

function navHeaders(userAgent, cookie) {
	return { 'user-agent': userAgent, accept: 'text/html,application/xhtml+xml', 'accept-language': 'vi-VN,vi;q=0.9', 'accept-encoding': 'identity', 'sec-fetch-dest': 'document', 'sec-fetch-mode': 'navigate', 'sec-fetch-site': 'none', 'upgrade-insecure-requests': '1', cookie };
}

async function fetchIdentity(cookie, userAgent) {
	const { httpsRequest } = require('./fbCompose'); // nạp lúc gọi (kiểm thử thay thế được)
	const res = await httpsRequest({ method: 'GET', hostname: 'www.facebook.com', path: '/', headers: navHeaders(userAgent, cookie), timeoutMs: 20000 });
	return { status: res.status, location: res.location || '', identity: res.status === 200 ? parseIdentity(res.body) : { account: '', user: '', actor: '', name: '' } };
}

// candidatesByPage: Map pageId -> [{ uid, session }] theo thứ tự ưu tiên. Với mỗi Page chỉ kiểm tra tới khi gặp một tài khoản CÓ quyền.
// Lớp an toàn: nếu không cặp nào xác nhận được quyền (ok), coi bộ kiểm tra là chưa đáng tin và KHÔNG loại ai dựa trên kết quả kiểm tra.
async function resolveAccess(candidatesByPage, { force = false, sleepFn = sleepDefault, log } = {}) {
	const result = new Map(); // "uid:page" -> { status, source, reason, evidence }
	const fresh = []; // [uid, pageId, entry] mới kiểm tra lần này
	const personalCache = new Map();
	let probes = 0;
	let anyOk = false;
	const personalOf = async (uid, session) => {
		if (!personalCache.has(uid)) {
			const { personalCookie } = require('./fbCompose');
			try { personalCache.set(uid, await fetchIdentity(personalCookie(session.cookie), session.userAgent)); } catch (e) { personalCache.set(uid, null); }
		}
		return personalCache.get(uid);
	};
	for (const [pageId, cands] of candidatesByPage) {
		for (const c of cands) {
			const k = keyOf(c.uid, pageId);
			let e = force ? null : getAccess(c.uid, pageId);
			if (e) { e = { status: e.status, source: e.source, reason: e.reason, cached: true }; }
			else {
				const g = gapMs();
				if (probes > 0 && g > 0) await sleepFn(g);
				probes++;
				try {
					const { buildPageCookie } = require('./fbCompose');
					const personal = await personalOf(c.uid, c.session);
					const pageMode = await fetchIdentity(buildPageCookie(c.session.cookie, pageId), c.session.userAgent);
					e = { ...classify(personal, pageMode, pageId), source: 'probe' };
				} catch (err) { e = { status: 'unknown', reason: 'Lỗi khi kiểm tra: ' + (err.message || err), source: 'probe', error: true }; }
				fresh.push([c.uid, pageId, e]);
				if (log) log('kiểm tra quyền ' + c.uid + ' → Page ' + pageId + ': ' + e.status);
			}
			result.set(k, e);
			if (e.status === 'ok') { anyOk = true; break; } // có một tài khoản đủ quyền là đủ, khỏi kiểm tra tài khoản còn lại
		}
	}
	// Lớp an toàn: không có bất kỳ xác nhận "ok" nào thì kết quả "không có quyền" từ kiểm tra (không phải từ lỗi thật) không đáng tin
	let untrusted = false;
	if (!anyOk && storeHasProbeOk()) anyOk = true; // nick khác đã được xác nhận ở lần kiểm tra trước: bộ kiểm tra đáng tin
	if (!anyOk) {
		for (const [k, e] of result) if (e.status === 'no_fb_access' && e.source === 'probe') { result.set(k, { ...e, status: 'unknown', reason: 'Chưa xác nhận được bộ kiểm tra (không Page nào cho thấy đổi danh tính), nên không loại: ' + e.reason }); untrusted = true; }
		for (const f of fresh) if (f[2].status === 'no_fb_access') f[2] = { ...f[2], status: 'unknown', reason: 'Bộ kiểm tra chưa được xác nhận' };
	}
	for (const [uid, pageId, e] of fresh) { if (e.error) continue; try { setAccess(uid, pageId, e.status, { source: 'probe', reason: e.reason }); } catch (err) { /* bỏ qua */ } }
	return { result, probes, untrusted, anyOk };
}

module.exports = { NS, LABEL, getAccess, setAccess, isNoAccess, labelPageName, recordOutcome, parseIdentity, classify, resolveAccess, keyOf };
