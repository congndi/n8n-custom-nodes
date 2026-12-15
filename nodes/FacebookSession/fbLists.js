'use strict';
// Helper dùng chung cho 2 node: "Danh Sách Fanpage Admin" và "Nhóm Đã Tham Gia".
const { listAccounts, loadSessionFor } = require('./session');
const { ALL_ACCOUNTS, FROM_INPUT, isDeadSession, personalAccountIds, accountGapMs } = require('./fbAccounts');
const { resolveAccess, keyOf, labelPageName } = require('./fbPageAccess');
const { fetchManagedPages, fetchPageGroups, personalCookie } = require('./fbCompose');
const { parseKeywords, matchesKeywords } = require('./fbDiscover');

function vnTime(iso) {
	const d = new Date(new Date(iso).getTime() + 7 * 3600 * 1000);
	const p = (n) => String(n).padStart(2, '0');
	return p(d.getUTCHours()) + ':' + p(d.getUTCMinutes()) + ' ' + p(d.getUTCDate()) + '/' + p(d.getUTCMonth() + 1);
}

// Dropdown "Tài Khoản" (cùng kiểu với các node Facebook khác)
function accountOptions(opt = {}) {
	const list = listAccounts().sort((a, b) => String(b.savedAt).localeCompare(String(a.savedAt)));
	if (!list.length) return [{ name: '(Chưa có phiên — chạy node Đăng Nhập trước)', value: '' }];
	const items = list.map((s) => ({ name: (s.name || '(không tên)') + ' _ ' + s.uid + ' _ ' + vnTime(s.savedAt), value: s.uid }));
	const personal = list.filter((s) => !s.pageActorId).length;
	if (opt.fromInput && personal) items.unshift({ name: '⭐ Theo từng Page (lấy tài khoản từ item đầu vào)', value: FROM_INPUT, description: 'Dùng với node Danh Sách Fanpage Admin ở chế độ "Tất cả tài khoản": mỗi Page chạy bằng đúng tài khoản của nó, xoay vòng giữa các tài khoản' });
	if (opt.all && personal) items.unshift({ name: '⭐ Tất cả tài khoản cá nhân đã lưu (' + personal + ')', value: ALL_ACCOUNTS, description: 'Gom Page của mọi tài khoản cá nhân (bỏ qua tài khoản đã chết)' });
	return items;
}

function cUserOf(cookie) {
	const m = /(?:^|;\s*)c_user=(\d+)/.exec(String(cookie || ''));
	return m ? m[1] : '';
}

// Fanpage mà nick cá nhân đang làm admin. Luôn dùng cookie cá nhân (bỏ i_user) và loại chính nick cá nhân khỏi danh sách.
async function listAdminPages(cookie, userAgent) {
	const base = personalCookie(cookie);
	const me = cUserOf(base);
	const all = await fetchManagedPages(base, userAgent);
	return all
		.filter((p) => p.id !== me)
		.map((p) => ({ id: p.id, name: p.name, url: 'https://www.facebook.com/' + p.id }));
}

// Gán mỗi Page cho một tài khoản. candidates: Map pageId -> [{ uid, session, page }] theo thứ tự ưu tiên.
// checkAccess: bỏ qua tài khoản chỉ có quyền Meta Business Suite (không hành động được như Page); nếu KHÔNG tài khoản nào có quyền thì Page được gắn nhãn
// (mode 'label': giữ lại, tên thêm " - Meta Business Suite", page_access = 'no_fb_access') hoặc đưa vào noAccess (mode 'exclude').
async function assignPages(candidates, { checkAccess = false, mode = 'label', force = false, sleepFn, log } = {}) {
	const access = checkAccess ? await resolveAccess(candidates, { force, sleepFn, log }) : null;
	const statusOf = (uid, pid) => (access && access.result.get(keyOf(uid, pid))) || null;
	const pages = [];
	const noAccess = [];
	for (const [pid, cands] of candidates) {
		const usable = checkAccess ? cands.find((c) => (statusOf(c.uid, pid) || {}).status !== 'no_fb_access') : cands[0];
		const chosen = usable || cands[0];
		const others = cands.filter((c) => c !== chosen).map((c) => (c.session.name ? c.session.name + ' ' : '') + '(' + c.uid + ')');
		const item = { ...chosen.page, account_uid: chosen.uid, account_name: chosen.session.name || '' };
		if (others.length) item.also_managed_by = others;
		if (checkAccess) {
			const st = statusOf(chosen.uid, pid);
			item.page_access = usable ? ((st && st.status) || 'unknown') : 'no_fb_access';
			if (st && st.status !== 'ok' && st.reason) item.access_reason = st.reason; // vì sao chưa rõ / không có quyền (để chẩn đoán)
			const lacking = cands.filter((c) => c !== chosen && (statusOf(c.uid, pid) || {}).status === 'no_fb_access');
			if (usable && cands.indexOf(chosen) > 0) item.skipped_no_access = cands.slice(0, cands.indexOf(chosen)).map((c) => (c.session.name || c.uid));
			if (!usable) {
				item.fb_access = false;
				item.access_reason = (st && st.reason) || 'Chỉ có quyền Meta Business Suite';
				if (mode === 'exclude') { noAccess.push(item); continue; }
				item.name = labelPageName(item.name, true);
			} else if (lacking.length && !item.skipped_no_access) item.skipped_no_access = lacking.map((c) => c.session.name || c.uid);
		}
		pages.push(item);
	}
	return { pages, noAccess, probes: access ? access.probes : 0, untrusted: access ? access.untrusted : false };
}

// Gom Page của TẤT CẢ tài khoản cá nhân. Mỗi Page kèm account_uid / account_name. Một Page do nhiều tài khoản cùng quản lý chỉ giữ MỘT tài khoản:
// theo thứ tự ưu tiên, và (nếu checkAccess) tài khoản đầu tiên thật sự hành động được như Page.
// Tài khoản đã chết (Giữ Phiên đánh dấu expired/checkpoint/mismatch) bị bỏ qua nếu skipDead; một tài khoản lỗi không làm dừng các tài khoản khác.
async function listAllAccountPages({ include, exclude, skipDead = true, priority = [], excludeAccounts = [], checkAccess = false, noAccessMode = 'label', forceAccess = false, sleepFn, log } = {}) {
	const excludedSet = new Set((excludeAccounts || []).map(String)); // tài khoản NGOẠI TRỪ: không dùng, không gọi Facebook bằng phiên của nó (thắng cả danh sách ưu tiên)
	const sleepMs = sleepFn || ((ms) => new Promise((r) => setTimeout(r, ms)));
	const idsAll = personalAccountIds();
	// Tài khoản ưu tiên đứng trước: khi một Page do nhiều tài khoản cùng quản lý, Page thuộc về tài khoản đứng trước
	const pri = (priority || []).filter((u) => idsAll.includes(u));
	const priorityUnknown = (priority || []).filter((u) => !idsAll.includes(u));
	const ids = [...pri, ...idsAll.filter((u) => !pri.includes(u))];
	const candidates = new Map(); // Page -> các tài khoản cùng quản lý (theo thứ tự ưu tiên)
	const errors = [];
	const skipped = [];
	let requested = 0;
	for (const uid of ids) {
		const s = loadSessionFor(uid);
		if (excludedSet.has(uid)) { skipped.push({ account_uid: uid, account_name: (s && s.name) || '', kind: 'excluded', reason: 'ngoại trừ theo cấu hình' }); continue; }
		if (skipDead && isDeadSession(s)) {
			skipped.push({ account_uid: uid, account_name: s.name || '', reason: 'đã chết (' + s.lastCheck.status + ')' });
			continue;
		}
		if (requested > 0) { const g = accountGapMs(); if (g > 0) await sleepMs(g); }
		requested++;
		try {
			const all = await listAdminPages(s.cookie, s.userAgent);
			const filtered = applyKeywordFilter(all, include, exclude);
			if (log) log('tài khoản ' + uid + ': ' + all.length + ' Page, khớp lọc ' + filtered.length);
			for (const p of filtered) {
				if (!candidates.has(p.id)) candidates.set(p.id, []);
				candidates.get(p.id).push({ uid, session: s, page: p });
			}
		} catch (e) {
			errors.push({ account_uid: uid, account_name: s.name || '', error: e.message || String(e) });
		}
	}
	const r = await assignPages(candidates, { checkAccess, mode: noAccessMode, force: forceAccess, sleepFn, log });
	return { pages: r.pages, no_access: r.noAccess, access_probes: r.probes, access_untrusted: r.untrusted, errors, skipped, accounts_total: ids.length, accounts_requested: requested, priority_unknown: priorityUnknown };
}

// Nhóm đã tham gia: actAs='page' (cần pageActorId) hoặc 'personal'
async function listJoinedGroups({ cookie, userAgent, actAs, pageActorId }) {
	if (actAs === 'page' && !pageActorId) throw new Error('Chưa chọn Page (đang ở chế độ quyền Page).');
	const groups = await fetchPageGroups(cookie, userAgent, actAs === 'page' ? pageActorId : null);
	return groups.map((g) => ({
		id: g.id,
		name: g.name,
		url: 'https://www.facebook.com/groups/' + g.id + '/',
		name_found: !/^\[ID: \d+\]$/.test(g.name),
	}));
}

function applyKeywordFilter(list, includeRaw, excludeRaw) {
	const include = parseKeywords(includeRaw);
	const exclude = parseKeywords(excludeRaw);
	if (!include.length && !exclude.length) return list;
	return list.filter((x) => matchesKeywords(x.name, include, exclude, 'any'));
}

// Dùng cho các node tự lấy Page (nguồn Page = "Tất Cả Page"), không cần node Danh Sách Fanpage Admin:
// lọc theo tên Page, LOẠI Page chỉ có quyền Meta Business Suite (không hành động như Page được), mỗi Page gắn đúng tài khoản sẽ chạy nó.
//  uid = UID một tài khoản (kèm session) hoặc ALL_ACCOUNTS (gom Page của mọi tài khoản cá nhân, bỏ tài khoản chết, theo thứ tự ưu tiên).
// Trả về { list: [{ id, name, account, account_name }], skipped: [{ page_id?, account_uid, reason }], errors: [{ account_uid, error }] }
async function resolveAllPages({ uid, session, include, exclude, checkAccess = true, force = false, skipDead = true, priority = [], excludeAccounts = [], log } = {}) {
	const list = [];
	const skipped = [];
	const errors = [];
	if (uid === ALL_ACCOUNTS) {
		const r = await listAllAccountPages({ include, exclude, skipDead, priority, excludeAccounts, checkAccess, noAccessMode: 'exclude', forceAccess: force, log });
		for (const p of r.pages) list.push({ id: p.id, name: p.name, account: p.account_uid, account_name: p.account_name });
		for (const p of r.no_access) skipped.push({ page_id: p.id, account_uid: p.account_uid, reason: 'chỉ có quyền Meta Business Suite' });
		for (const d of r.skipped) skipped.push({ account_uid: d.account_uid, ...(d.kind ? { kind: d.kind } : {}), reason: d.reason });
		for (const e of r.errors) errors.push(e);
	} else {
		const all = await listAdminPages(session.cookie, session.userAgent);
		const cands = new Map(applyKeywordFilter(all, include, exclude).map((pg) => [pg.id, [{ uid, session, page: pg }]]));
		const r = await assignPages(cands, { checkAccess, mode: 'exclude', force, log });
		for (const p of r.pages) list.push({ id: p.id, name: p.name, account: uid, account_name: session.name || '' });
		for (const p of r.noAccess) skipped.push({ page_id: p.id, account_uid: uid, reason: 'chỉ có quyền Meta Business Suite' });
	}
	return { list, skipped, errors };
}

// Thông báo lỗi khi không còn Page nào dùng được (kèm lý do và cách xử lý)
function noPagesMessage(skipped, errors) {
	const why = [...new Set((skipped || []).map((x) => (x.account_uid ? x.account_uid + ' ' : '') + x.reason))];
	const errs = (errors || []).map((e) => (e.account_uid || '') + ': ' + (e.error || e.message || e));
	return 'Không có Page nào dùng được' + (why.length ? ' — ' + skipped.length + ' mục bị bỏ qua (' + why.join('; ') + ')' : '') + (errs.length ? ' — lỗi: ' + errs.join('; ') : '') + '. '
		+ ((skipped || []).some((x) => /Meta Business Suite/.test(x.reason)) ? 'Page chỉ có quyền Meta Business Suite không dùng được cho thao tác quyền Page: hãy cấp "Truy cập Facebook" cho nick trên Page, hoặc dùng nick khác. ' : '')
		+ (errs.length ? 'Nếu là lỗi cookie: gửi lại phiên từ extension.' : '');
}

module.exports = { vnTime, accountOptions, cUserOf, listAdminPages, listAllAccountPages, assignPages, resolveAllPages, noPagesMessage, listJoinedGroups, applyKeywordFilter, personalCookie, fetchManagedPages };
