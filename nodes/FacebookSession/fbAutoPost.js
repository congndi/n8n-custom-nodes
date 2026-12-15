'use strict';
// Logic đăng bài tự động: chọn nhóm, chống đăng trùng, nghỉ giữa các lần đăng. Lưu trong kho chung (nodeStore):
//   group_posts : mỗi cặp "<page_id>:<group_id>" một bản ghi = lịch sử đăng của Page đó trong nhóm đó (đồng thời là nhật ký kiểm tra)
//   post_runs   : mỗi lượt đăng một bản ghi (bài nào, Page nào, nhóm chính, các nhóm phụ, kết quả)
//
// Quy tắc cho từng nhóm (không đăng nếu một trong các điều kiện sau đúng):
//   already_posted : Page này đã đăng đúng bài này (cùng postKey) vào nhóm này rồi
//   in_progress    : lượt chạy khác đang đăng vào nhóm này (dấu "posting" mới hơn 15 phút)
//   cooldown       : Page này vừa đăng bất kỳ bài nào vào nhóm này trong vòng N ngày
//   recent_error   : lần đăng bài này vào nhóm này vừa lỗi, chưa hết thời gian chờ (6 giờ, rồi 24 giờ, 3 ngày, 7 ngày nếu lỗi lặp lại)
//   blocked        : Facebook từ chối quyền đăng của người này trong nhóm này ("không được phép đăng bài"): nghỉ nhóm 30 ngày
//   group_busy     : Page/nick KHÁC vừa đăng một bài (bài nào cũng tính) vào nhóm này trong vòng N ngày (groupCooldownDays)
const nodeStore = require('./nodeStore');
const { matchesKeywords } = require('./fbDiscover');
const actorBlock = require('./fbActorBlock');

const NS = 'group_posts';
const RUNS_NS = 'post_runs';
const POSTING_FRESH_MS = 15 * 60 * 1000;
const ERROR_RETRY_MS = 6 * 3600 * 1000;
// Lỗi lặp lại ở cùng nhóm thì chờ ngày càng lâu mới thử lại: 6 giờ, 24 giờ, 3 ngày, 7 ngày (theo số lần lỗi liên tiếp của nhóm đó)
const ERROR_BACKOFF_MS = [6, 24, 72, 168].map((h) => h * 3600000);
const NO_PERMISSION_BLOCK_MS = 30 * 86400000; // Facebook báo "không được phép đăng trong nhóm này": nghỉ nhóm đó 30 ngày
const errorWindowMs = (entry) => ERROR_BACKOFF_MS[Math.min(Math.max((Number(entry.error_count) || 1) - 1, 0), ERROR_BACKOFF_MS.length - 1)];
const MAX_KEYS = 50;
const MAX_RUNS = 5000;

const keyOf = (pageId, groupId) => String(pageId) + ':' + String(groupId);
const vnDay = (ms) => new Date(ms + 7 * 3600 * 1000).toISOString().slice(0, 10);
const iso = (ms) => new Date(ms).toISOString();

// Lý do bỏ qua, hoặc '' nếu được đăng
function verdict(entry, postKey, nowMs, cooldownMs) {
	if (!entry) return '';
	if (Array.isArray(entry.posted_keys) && entry.posted_keys.includes(postKey)) return 'already_posted';
	if (entry.blocked_until && Date.parse(entry.blocked_until) > nowMs) return 'blocked';
	if (entry.status === 'posting') {
		const age = nowMs - Date.parse(entry.claimed_at || entry.updated_at || 0);
		if (age < POSTING_FRESH_MS) return 'in_progress';
		if (entry.claim_key === postKey) return 'already_posted'; // dấu cũ không rõ đã đăng chưa: chặn riêng bài này cho chắc
	}
	if (entry.last_posted_at && cooldownMs > 0 && nowMs - Date.parse(entry.last_posted_at) < cooldownMs) return 'cooldown';
	if (entry.status === 'error' && entry.error_key === postKey && nowMs - Date.parse(entry.last_error_at || 0) < errorWindowMs(entry)) return 'recent_error';
	return '';
}

// Chỉ mục theo nhóm: group_id -> mọi bản ghi (của MỌI Page/nick) liên quan tới nhóm đó
function indexByGroup(table) {
	const idx = new Map();
	for (const e of Object.values(table)) {
		if (!e || !e.group_id) continue;
		const g = String(e.group_id);
		if (!idx.has(g)) idx.set(g, []);
		idx.get(g).push(e);
	}
	return idx;
}

// Có Page/nick KHÁC đã đăng (hoặc đang đăng) đúng bài này vào nhóm chưa? Mỗi nhóm chỉ nhận một bài đúng một lần.
//   posted_by_other : Page/nick khác đã đăng bài này vào nhóm (kể cả dấu cũ không rõ kết quả: chặn cho chắc)
//   in_progress     : Page/nick khác đang đăng bài này vào nhóm (dấu "posting" mới hơn 15 phút)
function crossVerdict(entries, actorId, postKey, nowMs) {
	for (const e of entries || []) {
		if (String(e.page_id) === String(actorId)) continue;
		if (Array.isArray(e.posted_keys) && e.posted_keys.includes(postKey)) return 'posted_by_other';
		if (e.status === 'posting' && e.claim_key === postKey) {
			return nowMs - Date.parse(e.claimed_at || e.updated_at || 0) < POSTING_FRESH_MS ? 'in_progress' : 'posted_by_other';
		}
	}
	return '';
}

// Nhóm vừa có Page/nick KHÁC đăng một bài bất kỳ (hoặc đang đăng) trong vòng groupCooldownMs: nghỉ để nhóm không nhận dồn bài từ nhiều nơi
function groupBusyVerdict(entries, actorId, nowMs, groupCooldownMs) {
	if (!(groupCooldownMs > 0)) return '';
	for (const e of entries || []) {
		if (String(e.page_id) === String(actorId)) continue;
		if (e.last_posted_at && nowMs - Date.parse(e.last_posted_at) < groupCooldownMs) return 'group_busy';
		if (e.status === 'posting' && nowMs - Date.parse(e.claimed_at || e.updated_at || 0) < POSTING_FRESH_MS) return 'group_busy';
	}
	return '';
}

// Lần cuối BẤT KỲ Page/nick nào đăng vào nhóm (ISO, '' nếu chưa ai đăng): để ưu tiên nhóm chưa ai đăng
const lastPostedByAnyone = (entries) => (entries || []).reduce((m, e) => (e.last_posted_at && e.last_posted_at > m ? e.last_posted_at : m), '');

// groups: [{id,name}], table: namespace group_posts. Trả về { targets (đã sắp xếp, tối đa max), skipped:{lý do:số}, eligible_total }
function planTargets({ groups, table, pageId, postKey, nowMs, cooldownMs, groupCooldownMs = 0, include, exclude, max }) {
	const skipped = {};
	const bump = (r) => { skipped[r] = (skipped[r] || 0) + 1; };
	const eligible = [];
	const byGroup = indexByGroup(table);
	for (const g of groups) {
		if ((include.length || exclude.length) && !matchesKeywords(g.name, include, exclude, 'any')) { bump('filtered'); continue; }
		const e = table[keyOf(pageId, g.id)];
		const ents = byGroup.get(String(g.id));
		const why = verdict(e, postKey, nowMs, cooldownMs) || crossVerdict(ents, pageId, postKey, nowMs) || groupBusyVerdict(ents, pageId, nowMs, groupCooldownMs);
		if (why) { bump(why); continue; }
		eligible.push({ ...g, last: e && e.last_posted_at ? e.last_posted_at : '', lastAny: lastPostedByAnyone(ents) });
	}
	// Ưu tiên nhóm CHƯA AI đăng (rồi tới nhóm lâu nhất chưa ai đăng), sau đó mới xét riêng Page/nick này => các nhóm được luân phiên công bằng
	eligible.sort((a, b) => (a.lastAny < b.lastAny ? -1 : a.lastAny > b.lastAny ? 1 : 0) || (a.last < b.last ? -1 : a.last > b.last ? 1 : 0) || String(a.id).localeCompare(String(b.id)));
	return { targets: eligible.slice(0, Math.max(1, Math.min(10, max))), skipped, eligible_total: eligible.length };
}

// Đặt dấu "posting" cho các nhóm sắp đăng, nguyên tử và kiểm tra lại điều kiện. Trả về các nhóm thật sự được giữ chỗ.
function claimGroups(page, targets, postKey, cooldownMs, groupCooldownMs = 0) {
	let accepted = [];
	nodeStore.updateNamespace(NS, (m) => {
		const now = Date.now();
		accepted = [];
		const byGroup = indexByGroup(m);
		for (const g of targets) {
			const k = keyOf(page.id, g.id);
			if (verdict(m[k], postKey, now, cooldownMs) || crossVerdict(byGroup.get(String(g.id)), page.id, postKey, now) || groupBusyVerdict(byGroup.get(String(g.id)), page.id, now, groupCooldownMs)) continue;
			m[k] = {
				...(m[k] || {}),
				...(m[k] && m[k].status && m[k].status !== 'posting' ? { prev_status: m[k].status } : {}),
				page_id: String(page.id), page_name: page.name || '', group_id: String(g.id), group_name: g.name || '',
				status: 'posting', claim_key: postKey, claimed_at: iso(now), updated_at: iso(now),
			};
			accepted.push(g);
		}
		return accepted.length ? m : false;
	});
	return accepted;
}

// outcome: { status: 'posted'|'pending_approval'|'unknown'|'error', postId, error, errorKind }. mainId = nhóm chính.
// errorKind 'no_permission': chỉ NHÓM CHÍNH (nơi mở trình soạn bài) bị chặn dài hạn; các nhóm phụ chưa hề được thử nên trả lại trạng thái cũ, được chọn lại ngay.
function recordResults(page, targets, postKey, outcome, mainId) {
	nodeStore.updateNamespace(NS, (m) => {
		const now = Date.now();
		for (const g of targets) {
			const k = keyOf(page.id, g.id);
			const e = m[k] || { page_id: String(page.id), page_name: page.name || '', group_id: String(g.id), group_name: g.name || '' };
			delete e.claim_key; delete e.claimed_at;
			e.updated_at = iso(now);
			if (outcome.status === 'error') {
				const isMain = String(g.id) === String(mainId);
				if (outcome.errorKind === 'no_permission' && !isMain) {
					e.status = e.prev_status || (Array.isArray(e.posted_keys) && e.posted_keys.length ? 'posted' : 'idle');
					delete e.prev_status;
					m[k] = e;
					continue;
				}
				e.status = 'error'; e.last_error = String(outcome.error || '').slice(0, 300); e.error_key = postKey; e.last_error_at = iso(now);
				e.error_count = (Number(e.error_count) || 0) + 1;
				delete e.prev_status;
				if (outcome.errorKind === 'no_permission') { e.blocked_until = iso(now + NO_PERMISSION_BLOCK_MS); e.block_kind = 'no_permission'; e.block_reason = String(outcome.error || '').slice(0, 200); }
			} else {
				delete e.error_count; delete e.blocked_until; delete e.block_kind; delete e.block_reason; delete e.prev_status;
				// posted / pending_approval / unknown: đều tính là "đã đăng" để không đăng lại (unknown = không rõ, chặn cho chắc)
				e.status = g.id === mainId ? outcome.status : (outcome.status === 'pending_approval' ? 'posted' : outcome.status);
				e.posted_keys = [...(Array.isArray(e.posted_keys) ? e.posted_keys : []), postKey].slice(-MAX_KEYS);
				e.last_posted_at = iso(now);
				e.last_post_key = postKey;
				e.count = (e.count || 0) + 1;
				e.via = g.id === mainId ? 'main' : 'crosspost';
				if (g.id === mainId && outcome.postId) e.last_post_id = String(outcome.postId);
				delete e.last_error; delete e.error_key; delete e.last_error_at;
			}
			m[k] = e;
		}
		return m;
	});
}

// ---------------- Tiến độ từng bài (để biết khi nào chuyển sang bài kế tiếp trong hàng đợi) ----------------
// Một bài "hoàn tất" khi MỌI Page (hoặc nick) trong danh sách đã hết nhóm để đăng bài đó, hoặc đã đăng quá maxActiveDays ngày.
const PROGRESS_NS = 'post_progress';
const MAX_PROGRESS = 500;

function summarizeProgress(e, actorIds, nowMs) {
	const pages = e.pages || {};
	const exhausted = actorIds.filter((id) => pages[id] && pages[id].exhausted).length;
	const vals = Object.values(pages);
	return {
		pages_total: actorIds.length,
		pages_exhausted: exhausted,
		pages_posted: vals.filter((x) => x.groups > 0).length,
		groups_posted: vals.reduce((a, x) => a + (x.groups || 0), 0),
		started_at: e.started_at,
		active_days: Math.round(((nowMs - Date.parse(e.started_at)) / 86400000) * 10) / 10,
	};
}

// events: [{ page_id, exhausted, posted_groups }] của lượt chạy này. Trả về tiến độ + post_complete.
function updateProgress({ postKey, actorIds, events, maxActiveDays, nowMs }) {
	let result;
	nodeStore.updateNamespace(PROGRESS_NS, (m) => {
		const now = nowMs || Date.now();
		const e = m[postKey] || { status: 'active', started_at: iso(now), pages: {} };
		for (const ev of events || []) {
			const cur = e.pages[ev.page_id] || { groups: 0, exhausted: false };
			cur.groups += ev.posted_groups || 0;
			cur.exhausted = !!ev.exhausted;
			cur.at = iso(now);
			e.pages[ev.page_id] = cur;
		}
		const sum = summarizeProgress(e, actorIds, now);
		let reason = e.status === 'done' ? e.done_reason || 'all_pages_exhausted' : '';
		if (!reason && actorIds.length && sum.pages_exhausted >= actorIds.length) reason = 'all_pages_exhausted';
		if (!reason && maxActiveDays > 0 && sum.active_days >= maxActiveDays) reason = 'max_active_days';
		if (reason && e.status !== 'done') { e.status = 'done'; e.done_at = iso(now); e.done_reason = reason; }
		e.updated_at = iso(now);
		m[postKey] = e;
		const keys = Object.keys(m);
		if (keys.length > MAX_PROGRESS) {
			keys.sort((a, b) => String(m[a].updated_at).localeCompare(String(m[b].updated_at)));
			for (const k of keys.slice(0, keys.length - MAX_PROGRESS)) delete m[k];
		}
		result = { post_complete: e.status === 'done', complete_reason: reason, ...sum };
		return m;
	});
	return result;
}

// Chỉ đọc (dùng cho chạy thử): tiến độ hiện tại, không ghi gì
function readProgress({ postKey, actorIds, maxActiveDays, nowMs }) {
	const now = nowMs || Date.now();
	const e = nodeStore.getEntry(PROGRESS_NS, postKey) || { status: 'active', started_at: iso(now), pages: {} };
	const sum = summarizeProgress(e, actorIds, now);
	return { post_complete: e.status === 'done', complete_reason: e.done_reason || '', ...sum };
}

function logRun(rec) {
	nodeStore.updateNamespace(RUNS_NS, (m) => {
		const now = Date.now();
		m[String(rec.post_key) + ':' + String(rec.page_id) + ':' + now.toString(36)] = { at: iso(now), day: vnDay(now), ...rec };
		const keys = Object.keys(m);
		if (keys.length > MAX_RUNS) {
			keys.sort((a, b) => String(m[a].at).localeCompare(String(m[b].at)));
			for (const k of keys.slice(0, keys.length - MAX_RUNS)) delete m[k];
		}
		return m;
	});
}

// ======================= LỖI THẬT CỦA FACEBOOK + TẠM DỪNG PAGE BỊ GIỚI HẠN =======================
// Facebook trả nhiều lỗi cùng lúc: các WARNING "missing_required_variable_value" xuất hiện cả ở bài đăng THÀNH CÔNG (vô hại);
// lý do thật của một lần thất bại nằm ở lỗi nặng nhất (CRITICAL/ERROR), kèm lời giải thích tiếng Việt trong summary + description.
const BLOCK_NS = actorBlock.NS;
const SEVERITY_RANK = { CRITICAL: 4, ERROR: 3, '': 2, WARNING: 0 };

// Làm sạch một đoạn chữ của Facebook: bỏ thẻ HTML, bỏ đoạn "Nếu bạn có câu hỏi..." phía sau
function cleanFbText(v) {
	let s = typeof v === 'string' ? v : (v && typeof v === 'object' && typeof v.__html === 'string' ? v.__html : '');
	s = s.replace(/<br\s*\/?>/gi, ' ').replace(/<[^>]*>/g, ' ').replace(/&nbsp;/g, ' ').replace(/&quot;/g, '"').replace(/&#0?39;|&#x27;/g, "'").replace(/&amp;/g, '&').replace(/\s+/g, ' ').trim();
	s = s.replace(/\s*(Nếu bạn có bất kỳ câu hỏi|Nếu bạn cho rằng|Nếu bạn muốn|If you have any questions|If you think|If you believe).*$/i, '').trim();
	return s;
}

// Một lỗi thô -> { severity, code, apiCode, raw, text }  (text = lời giải thích dễ hiểu của Facebook, nếu không có thì dùng message)
function describeFbError(e) {
	const x = e && typeof e === 'object' ? e : { message: String(e || '') };
	const summary = cleanFbText(x.summary || x.errorSummary);
	const desc = cleanFbText(x.description || x.errorDescription);
	const raw = String(x.message || '').trim();
	const text = [summary, desc].filter(Boolean).join(' ') || raw || 'Facebook báo lỗi';
	return { severity: String(x.severity || ''), code: x.code !== undefined && x.code !== '' ? x.code : (x.error_code !== undefined ? x.error_code : ''), apiCode: x.api_error_code, raw, text: text.slice(0, 300) };
}

const errorRank = (d) => (SEVERITY_RANK[d.severity] !== undefined ? SEVERITY_RANK[d.severity] : 2);

// Lỗi nặng nhất: CRITICAL > ERROR > không ghi mức > WARNING; cùng mức thì lỗi có lời giải thích của Facebook đứng trước
function pickMainError(errors) {
	const list = (errors || []).filter(Boolean).map(describeFbError);
	if (!list.length) return null;
	const rank = errorRank;
	return list.map((d, i) => ({ d, i })).sort((a, b) => rank(b.d) - rank(a.d) || (b.d.text !== b.d.raw) - (a.d.text !== a.d.raw) || a.i - b.i)[0].d;
}

// Facebook đang GIỚI HẠN quyền đăng (vì lý do bảo mật / spam), thường kéo dài vài ngày. Đây KHÔNG phải lỗi quyền Page; thử lại liên tục có thể làm tình trạng xấu hơn.
function isRestrictionError(d) {
	if (!d) return false;
	if (Number(d.code) === 1404112) return true;
	return /giới hạn quyền truy cập|không thể đăng lên Facebook|tạm thời bị chặn|(?:tài khoản|bạn)[^.]{0,40}(?:tạm thời )?bị hạn chế|tạm thời bị hạn chế|temporarily (blocked|restricted)|you(?:'|’)?re (?:temporarily )?(?:blocked|restricted)|you can(?:'|’)?t post|restricted from (?:posting|using)|limited your access|your account (?:is|has been) restricted/i.test(String(d.text || ''));
}

// Facebook ghi rõ hạn chế kéo dài "đến 20 tháng 7, 2027 lúc 21:01" (giờ Việt Nam) / "until July 20, 2027 at 9:01 PM": đọc ra mili-giây (UTC), không đọc được thì null
const MONTH_EN = { january: 1, february: 2, march: 3, april: 4, may: 5, june: 6, july: 7, august: 8, september: 9, october: 10, november: 11, december: 12 };
function parseRestrictionUntil(text, nowMs = Date.now()) {
	const s = String(text || '');
	let y, mo, d, hh = 23, mi = 59, m;
	if ((m = /đến\s+(?:ngày\s+)?(\d{1,2})\s+tháng\s+(\d{1,2})\s*,?\s*(?:năm\s+)?(\d{4})(?:\s+(?:vào\s+)?lúc\s+(\d{1,2})[:h](\d{2}))?/i.exec(s))) { d = +m[1]; mo = +m[2]; y = +m[3]; if (m[4] !== undefined) { hh = +m[4]; mi = +m[5]; } }
	else if ((m = /đến\s+(?:ngày\s+)?(\d{1,2})[\/-](\d{1,2})[\/-](\d{4})(?:\s+(?:vào\s+)?lúc\s+(\d{1,2})[:h](\d{2}))?/i.exec(s))) { d = +m[1]; mo = +m[2]; y = +m[3]; if (m[4] !== undefined) { hh = +m[4]; mi = +m[5]; } }
	else if ((m = /until\s+([A-Za-z]+)\s+(\d{1,2}),?\s+(\d{4})(?:\s+at\s+(\d{1,2}):(\d{2})\s*(AM|PM)?)?/i.exec(s)) && MONTH_EN[m[1].toLowerCase()]) {
		mo = MONTH_EN[m[1].toLowerCase()]; d = +m[2]; y = +m[3];
		if (m[4] !== undefined) { hh = +m[4]; mi = +m[5]; if (/pm/i.test(m[6] || '') && hh < 12) hh += 12; if (/am/i.test(m[6] || '') && hh === 12) hh = 0; }
	} else return null;
	if (!(mo >= 1 && mo <= 12 && d >= 1 && d <= 31 && hh >= 0 && hh <= 23 && mi >= 0 && mi <= 59 && y >= 2000)) return null;
	const ms = Date.UTC(y, mo - 1, d, hh - 7, mi); // giờ Việt Nam = UTC+7
	return Number.isFinite(ms) && ms > nowMs && ms < nowMs + 800 * 86400000 ? ms : null;
}

// Lỗi lúc đăng thuộc loại nào: restriction (Facebook giới hạn CẢ Page/nick: dừng người đó), no_permission (không được đăng trong NHÓM này: nghỉ nhóm đó dài), other
const NO_PERMISSION_RE = /không được phép đăng|không có quyền đăng|không thể đăng bài trong nhóm|not allowed to post|aren(?:'|’)?t allowed to post|don(?:'|’)?t have permission to post|only (?:group )?admins can post|chỉ quản trị viên|đã bị chặn khỏi nhóm|blocked from (?:this|the) group/i;
function classifyPostError(d, nowMs = Date.now()) {
	if (!d) return { kind: 'other' };
	if (isRestrictionError(d)) return { kind: 'restriction', untilMs: parseRestrictionUntil(d.text, nowMs) };
	if (NO_PERMISSION_RE.test(String(d.text || '') + ' ' + String(d.raw || ''))) return { kind: 'no_permission' };
	return { kind: 'other' };
}

// Số nhóm đang bị nghỉ dài vì Facebook từ chối quyền đăng (cho báo cáo sức khỏe)
function countGroupBlocks(nowMs = Date.now()) {
	try { return Object.values(nodeStore.getNamespace(NS, {})).filter((e) => e && e.blocked_until && Date.parse(e.blocked_until) > nowMs).length; } catch (err) { return 0; }
}

// ---- Kho "tạm dừng Page / nick" (dùng chung, xem fbActorBlock.js) ----
// info: { reason, code, untilMs }. Có untilMs (Facebook ghi rõ "đến ...") thì dừng đến đúng lúc đó; không thì "hours" giờ, tái phạm thì tăng gấp đôi.
const blockActor = (pageId, hours, info = {}, nowMs = Date.now()) => actorBlock.block(pageId, hours, info, nowMs);
const getActorBlock = (pageId, nowMs = Date.now()) => actorBlock.get(pageId, nowMs);
const clearActorBlock = (pageId) => actorBlock.clear(pageId);

module.exports = { BLOCK_NS, ERROR_BACKOFF_MS, NO_PERMISSION_BLOCK_MS, errorWindowMs, groupBusyVerdict, lastPostedByAnyone, parseRestrictionUntil, classifyPostError, countGroupBlocks, errorRank, cleanFbText, describeFbError, pickMainError, isRestrictionError, blockActor, getActorBlock, clearActorBlock, NS, RUNS_NS, PROGRESS_NS, updateProgress, readProgress, verdict, crossVerdict, indexByGroup, planTargets, claimGroups, recordResults, logRun, keyOf, vnDay, ERROR_RETRY_MS, POSTING_FRESH_MS };
