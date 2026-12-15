'use strict';
// TỔNG HỢP BÁO CÁO từ nhật ký hoạt động (fbActivity) + đọc sức khỏe hiện tại (phiên, tạm dừng, quyền Page, hạn mức ngày).
// Hoàn toàn TỔNG QUÁT: không có tên workflow hay loại node nào được viết cứng ở đây. Mọi dòng nhật ký đều tự có mặt trong báo cáo.
const nodeStore = require('./nodeStore');
const { isDeadSession } = require('./fbAccounts');

const DAY = 86400000;
const HOUR = 3600000;
const VN_OFFSET = 7 * HOUR; // Việt Nam UTC+7, không có giờ mùa hè
const STALE_CHECK_HOURS = 12; // phiên được kiểm tra lần cuối quá số giờ này: workflow "Giữ phiên" có thể đã ngừng
const STALE_LOOKBACK_DAYS = 7;
const pad = (n) => String(n).padStart(2, '0');

function vnParts(ms) {
	const d = new Date(ms + VN_OFFSET);
	return { y: d.getUTCFullYear(), mo: pad(d.getUTCMonth() + 1), d: pad(d.getUTCDate()), h: pad(d.getUTCHours()), mi: pad(d.getUTCMinutes()) };
}
const vnDate = (ms) => { const p = vnParts(ms); return p.d + '/' + p.mo + '/' + p.y; };
const vnShort = (ms) => { const p = vnParts(ms); return p.h + ':' + p.mi + ' ' + p.d + '/' + p.mo; };
const vnMidnight = (ms) => Math.floor((ms + VN_OFFSET) / DAY) * DAY - VN_OFFSET;

// kind: 'yesterday' (cả ngày hôm qua theo giờ Việt Nam) | 'last24h' | 'lastHours'
function periodOf(kind, now, hours) {
	if (kind === 'yesterday') {
		const end = vnMidnight(now);
		const start = end - DAY;
		return { kind, start, end, title: 'BÁO CÁO NGÀY ' + vnDate(start), range: '00:00 ' + vnDate(start).slice(0, 5) + ' → 24:00 ' + vnDate(start).slice(0, 5) + ' (giờ Việt Nam)' };
	}
	if (kind === 'lastHours') {
		const h = Math.max(1, Math.min(168, Math.floor(Number(hours) || 24)));
		return { kind, start: now - h * HOUR, end: now, title: 'BÁO CÁO ' + h + ' GIỜ QUA', range: vnShort(now - h * HOUR) + ' → ' + vnShort(now) + ' (giờ Việt Nam)' };
	}
	return { kind: 'last24h', start: now - DAY, end: now, title: 'BÁO CÁO 24 GIỜ QUA', range: vnShort(now - DAY) + ' → ' + vnShort(now) + ' (giờ Việt Nam)' };
}

const words = (s) => String(s || '').split(/[,;\n]+/).map((x) => x.trim().toLowerCase()).filter(Boolean);
function passes(entry, include, exclude) {
	const name = String(entry.wf_name || '').toLowerCase();
	if (include.length && !include.some((w) => name.includes(w))) return false;
	if (exclude.length && exclude.some((w) => name.includes(w))) return false;
	return true;
}
const wfKey = (e) => e.wf_id || e.wf_name || '(không rõ workflow)';

// Gom nhật ký theo workflow rồi theo node (+ thao tác + chạy thử hay thật)
function aggregate(entries, { include = '', exclude = '' } = {}) {
	const inc = words(include);
	const exc = words(exclude);
	const wfs = new Map();
	const totals = { runs: 0, ok: 0, warn: 0, error: 0, manual: 0, dryRuns: 0 };
	const overview = new Map(); // nhãn -> tổng, chỉ tính lượt chạy THẬT
	for (const e of entries) {
		if (!passes(e, inc, exc)) continue;
		const key = wfKey(e);
		if (!wfs.has(key)) wfs.set(key, { id: e.wf_id || '', name: e.wf_name || key, runs: 0, ok: 0, warn: 0, error: 0, manual: 0, first: e.t, last: e.t, nodes: new Map(), errors: new Map() });
		const w = wfs.get(key);
		if (e.wf_name) w.name = e.wf_name; // lấy tên MỚI NHẤT nếu workflow được đổi tên
		w.runs++; w[e.status === 'error' ? 'error' : e.status === 'warn' ? 'warn' : 'ok']++;
		if (e.mode === 'manual') w.manual++;
		w.first = Math.min(w.first, e.t); w.last = Math.max(w.last, e.t);
		totals.runs++; totals[e.status === 'error' ? 'error' : e.status === 'warn' ? 'warn' : 'ok']++;
		if (e.mode === 'manual') totals.manual++;
		if (e.dry) totals.dryRuns++;
		const nk = [e.node, e.node_type, e.op, e.dry ? 'd' : 'r'].join('|');
		if (!w.nodes.has(nk)) w.nodes.set(nk, { node: e.node, node_label: e.node_label || e.node || 'Node Facebook', op_label: e.op_label || '', dry: !!e.dry, runs: 0, ok: 0, warn: 0, error: 0, metrics: {}, labels: {}, who: new Set(), extra: null, last: e.t });
		const n = w.nodes.get(nk);
		n.runs++; n[e.status === 'error' ? 'error' : e.status === 'warn' ? 'warn' : 'ok']++; n.last = Math.max(n.last, e.t);
		for (const k of Object.keys(e.metrics || {})) {
			n.metrics[k] = (n.metrics[k] || 0) + (Number(e.metrics[k]) || 0);
			n.labels[k] = (e.labels && e.labels[k]) || n.labels[k] || k;
			if (!e.dry && (Number(e.metrics[k]) || 0) > 0) overview.set(n.labels[k], (overview.get(n.labels[k]) || 0) + Number(e.metrics[k]));
		}
		if (e.status !== 'ok') for (const x of e.who || []) n.who.add(x);
		if (e.extra) n.extra = e.extra;
		for (const msg of e.errors || []) w.errors.set(msg, (w.errors.get(msg) || 0) + 1);
	}
	const workflows = [...wfs.values()].map((w) => ({
		...w,
		nodes: [...w.nodes.values()].sort((a, b) => Number(a.dry) - Number(b.dry) || a.node_label.localeCompare(b.node_label, 'vi') || a.op_label.localeCompare(b.op_label, 'vi')).map((n) => ({ ...n, who: [...n.who] })),
		errors: [...w.errors.entries()].sort((a, b) => b[1] - a[1]).map(([msg, count]) => ({ msg, count })),
	})).sort((a, b) => a.name.localeCompare(b.name, 'vi'));
	return { totals, workflows, overview: [...overview.entries()].map(([label, sum]) => ({ label, sum })) };
}

// Node chạy THEO LỊCH (không phải chạy tay) từng chạy đều trong 7 ngày trước kỳ báo cáo nhưng KHÔNG chạy lượt nào trong kỳ: có thể workflow đã bị tắt / lịch hỏng
function staleWorkflows(allEntries, start, end, { include = '', exclude = '' } = {}) {
	const inc = words(include);
	const exc = words(exclude);
	const before = new Map();
	const during = new Set();
	for (const e of allEntries) {
		if (!passes(e, inc, exc) || e.mode === 'manual') continue;
		const k = wfKey(e) + '|' + e.node + '|' + e.op + '|' + (e.dry ? 'd' : 'r');
		if (e.t >= start && e.t < end) during.add(k);
		else if (e.t < start && e.t >= start - STALE_LOOKBACK_DAYS * DAY) {
			const cur = before.get(k) || { count: 0, last: 0, name: e.wf_name, node: e.node_label || e.node, op: e.op_label };
			cur.count++; cur.last = Math.max(cur.last, e.t); cur.name = e.wf_name || cur.name;
			before.set(k, cur);
		}
	}
	return [...before.entries()].filter(([k, v]) => v.count >= 2 && !during.has(k)).map(([, v]) => ({ workflow: v.name, node: v.node, op_label: v.op, last: v.last }));
}

// ----------------------- sức khỏe HIỆN TẠI (đọc từ các kho sẵn có) -----------------------
const safe = (fn, fallback) => { try { return fn(); } catch (e) { return fallback; } };
const PENDING_ST = ['pending', 'needs_answers', 'submitted'];
function collectHealth(now = Date.now()) {
	const session = require('./session');
	const actorStats = require('./fbActorStats');
	const accounts = safe(() => session.listAccounts().filter((s) => s && !s.pageActorId && s.cookie).map((s) => {
		const lc = s.lastCheck || {};
		const at = lc.at ? Date.parse(lc.at) : NaN;
		return { uid: String(s.uid || ''), name: s.name || '', status: lc.status || 'unknown', dead: isDeadSession(s), checked_at: Number.isFinite(at) ? at : null, hours_since_check: Number.isFinite(at) ? Math.round(((now - at) / HOUR) * 10) / 10 : null };
	}), []);
	const pageSessions = safe(() => session.listPageSessions().length, 0);
	const names = safe(() => { const o = {}; for (const s of session.listAccounts()) { if (!s) continue; if (s.pageActorId) o[String(s.pageActorId)] = s.name || ''; else if (s.uid) o[String(s.uid)] = s.name || ''; } return o; }, {}); // tên theo mã Page / mã tài khoản để báo cáo dễ đọc
	// Tạm dừng: khóa thường = Page/nick bị Facebook giới hạn ĐĂNG BÀI; khóa "join:<id>" = bị dừng THAM GIA NHÓM vì lỗi giới hạn liên tiếp
	const paused = safe(() => Object.entries(nodeStore.getNamespace('actor_block', {})).filter(([, v]) => v && Date.parse(v.until || 0) > now).map(([key, v]) => { const join = key.startsWith('join:'); const id = join ? key.slice(5) : key; return { id, kind: join ? 'join' : 'post', name: names[id] || '', until: Date.parse(v.until), strikes: Number(v.strikes) || 1, reason: String(v.reason || '').slice(0, 160) }; }), []);
	const groupBlocks = safe(() => Object.values(nodeStore.getNamespace('group_posts', {})).filter((e) => e && e.blocked_until && Date.parse(e.blocked_until) > now).length, 0); // nhóm đang nghỉ dài vì Facebook từ chối quyền đăng
	const noAccess = safe(() => Object.values(nodeStore.getNamespace('page_access', {})).filter((v) => v && v.status === 'no_fb_access' && now - Date.parse(v.checked_at || 0) < (v.source === 'learned' ? DAY : 7 * DAY)).length, 0);
	const daily = safe(() => {
		const rows = [];
		for (const [k, arr] of Object.entries(nodeStore.getNamespace('daily_counter', {}))) {
			const [action, kind, id] = k.split('|');
			if (kind !== 'acct') continue;
			const used = (Array.isArray(arr) ? arr : []).filter((x) => x && now - Number(x.t) < DAY).reduce((s, x) => s + (Number(x.n) || 0), 0);
			if (used > 0) rows.push({ action, uid: id, used });
		}
		const names = Object.fromEntries(accounts.map((a) => [a.uid, a.name]));
		return rows.map((r) => ({ ...r, name: names[r.uid] || '' }));
	}, []);
	// Tổng quan từng tài khoản: bao nhiêu Page quản lý, đang ở bao nhiêu nhóm (số liệu node tự ghi lúc chạy), đã vào bao nhiêu nhóm qua tool
	const fleet = safe(() => {
		const stats = actorStats.readAll();
		const joins = nodeStore.getNamespace('join_requests', {});
		const byActor = {};
		for (const e of Object.values(joins)) {
			if (!e || !e.page_id) continue;
			const j = byActor[e.page_id] || (byActor[e.page_id] = { joined: 0, pending: 0 });
			if (e.status === 'joined') j.joined++; else if (PENDING_ST.includes(e.status)) j.pending++;
		}
		const pageSess = session.listPageSessions();
		const rows = accounts.map((a) => {
			const pages = pageSess.filter((p) => String(p.personalUid) === a.uid);
			const own = stats[a.uid] && stats[a.uid].kind === 'personal' ? stats[a.uid] : null;
			let pg = 0, known = 0, joined = 0, pending = 0;
			for (const p of pages) { const st = stats[String(p.pageActorId)]; if (st && Number.isFinite(st.groups)) { pg += st.groups; known++; } }
			for (const id of [a.uid, ...pages.map((p) => String(p.pageActorId))]) { const j = byActor[id]; if (j) { joined += j.joined; pending += j.pending; } }
			return { uid: a.uid, name: a.name, dead: a.dead, pages: pages.length, nick_groups: own ? own.groups : null, page_groups: known ? pg : null, pages_with_data: known, joined, pending };
		});
		const sum = (f) => rows.reduce((s, r) => s + (r[f] || 0), 0);
		return { accounts: rows, pages_total: sum('pages'), nick_groups_total: sum('nick_groups'), page_groups_total: sum('page_groups'), joined_total: sum('joined'), pending_total: sum('pending'), has_group_data: rows.some((r) => r.nick_groups !== null || r.page_groups !== null) };
	}, null);
	const issues = [];
	for (const a of accounts) {
		if (a.dead) issues.push('Tài khoản ' + (a.name || a.uid) + ' đã hết hạn / bị khóa (' + a.status + '): cần gửi lại phiên bằng extension');
		else if (a.hours_since_check === null) issues.push('Tài khoản ' + (a.name || a.uid) + ' chưa được kiểm tra phiên lần nào');
		else if (a.hours_since_check > STALE_CHECK_HOURS) issues.push('Tài khoản ' + (a.name || a.uid) + ' lần kiểm tra phiên cuối cách đây ' + Math.round(a.hours_since_check) + ' giờ (workflow Giữ phiên có đang chạy không?)');
	}
	if (!accounts.length) issues.push('Chưa lưu tài khoản cá nhân nào');
	return { accounts, page_sessions: pageSessions, paused, no_access_pages: noAccess, group_blocks: groupBlocks, fleet, daily, issues };
}

function buildReport({ now = Date.now(), period, entries, include = '', exclude = '', health = true, baseUrl = '' }) {
	const inPeriod = entries.filter((e) => e.t >= period.start && e.t < period.end);
	const agg = aggregate(inPeriod, { include, exclude });
	const stale = staleWorkflows(entries, period.start, period.end, { include, exclude });
	const h = health ? collectHealth(now) : null;
	const logStart = entries.length ? entries.reduce((m, e) => Math.min(m, e.t), Infinity) : null;
	const base = String(baseUrl || '').replace(/\/+$/, '');
	for (const w of agg.workflows) w.url = base && w.id ? base + '/workflow/' + w.id : '';
	const t = agg.totals;
	let level = 'ok';
	if (!t.runs && !stale.length) level = 'none';
	else if ((t.runs && t.error / t.runs >= 0.5) || (h && h.accounts.length && h.accounts.every((a) => a.dead))) level = 'bad';
	else if (t.error || t.warn || stale.length || (h && (h.issues.length || h.paused.length))) level = 'warn';
	return { period, level, totals: t, overview: agg.overview, workflows: agg.workflows, stale, health: h, log_start: logStart, partial: logStart !== null && logStart > period.start, log_empty: logStart === null };
}

module.exports = { periodOf, aggregate, staleWorkflows, collectHealth, buildReport, vnDate, vnShort, vnMidnight, STALE_CHECK_HOURS };
