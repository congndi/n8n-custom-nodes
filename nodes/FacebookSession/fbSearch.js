'use strict';
// NGUỒN NHÓM = KẾT QUẢ TÌM KIẾM của Facebook (https://www.facebook.com/search/groups/?q=<từ khóa>), dùng thay cho "nhóm gợi ý".
// Chỉ thay phần LẤY DANH SÁCH nhóm; lọc, tham gia, xoay vòng, hạn mức ngày, Telegram dùng lại nguyên phần đã chạy thật của node Tham Gia Nhóm.
//
// Hai cách lấy kết quả:
//  1) TỰ ĐỘNG (mặc định): mở trang tìm kiếm bằng phiên đăng nhập và đọc dữ liệu nhóm nhúng sẵn trong trang (các khối JSON).
//  2) GRAPHQL TỰY CHỈNH (dùng khi 1 không ra nhóm, hoặc muốn lật thêm nhiều trang kết quả): người dùng dán Doc ID + Variables mẫu bắt từ
//     trình duyệt (DevTools > Network > graphql, truy vấn SearchCometResults...). Mẫu có chỗ giữ {{keyword}} và {{cursor}}.
const crypto = require('crypto');
const { httpsRequest } = require('./fbCompose');
const D = require('./fbDiscover');
const nodeStore = require('./nodeStore');

const NS = 'search_kw'; // con trỏ xoay vòng từ khóa theo khóa rotationKey
const ID_RE = /^\d{5,}$/;
const HTML_MAX_BYTES = 20 * 1024 * 1024; // trang tìm kiếm / trang cá nhân có thể dài hơn 3 MB: không cắt, kẻo mất phần dữ liệu ở cuối trang
const LOGIN_RE = /\/login|checkpoint|\/recover|two_step|\/confirm/i;

// ---------------- từ khóa ----------------
function parseSearchKeywords(raw) {
	const out = [];
	for (const part of String(raw === null || raw === undefined ? '' : raw).split(/[\n;,]+/)) {
		const k = part.replace(/\s+/g, ' ').trim().slice(0, 80);
		if (k && !out.some((x) => x.toLowerCase() === k.toLowerCase())) out.push(k);
		if (out.length >= 50) break;
	}
	return out;
}

// Chọn các từ khóa của lượt này (quay vòng); CHƯA dời con trỏ: chỉ dời khi lượt chạy là thật (advanceSearchKeywords)
function pickSearchKeywords(list, perRun, key) {
	if (!list.length) return { chosen: [], next: 0 };
	let idx = 0;
	try { const e = nodeStore.getEntry(NS, String(key)); idx = e && Number.isFinite(Number(e.next)) ? Math.max(0, Math.floor(Number(e.next))) : 0; } catch (err) { idx = 0; }
	idx %= list.length;
	const chosen = [];
	for (let i = 0; i < Math.min(perRun, list.length); i++) chosen.push(list[(idx + i) % list.length]);
	return { chosen, next: (idx + chosen.length) % list.length };
}
function advanceSearchKeywords(key, next) {
	try { nodeStore.updateNamespace(NS, (m) => { m[String(key)] = { next, at: new Date().toISOString() }; return m; }); } catch (err) { /* không ghi được con trỏ thì lượt sau dùng lại từ khóa cũ */ }
}

// ---------------- đọc trang HTML ----------------
function extractJsonBlocks(html) {
	const blocks = [];
	let total = 0;
	const re = /<script[^>]*type="application\/json"[^>]*>([\s\S]*?)<\/script>/gi;
	let m;
	while ((m = re.exec(html)) && total < 800) {
		total++;
		const t = m[1].trim();
		if (t.length < 2) continue;
		try { blocks.push(JSON.parse(t)); } catch (e) { /* khối không phải JSON hợp lệ */ }
	}
	return { blocks, total };
}

const NBSP = /[\u00a0\u202f\u2009]/g;
// Từ một đoạn chữ kiểu "Công khai · 24K thành viên · 90+ bài viết/ngày" tách riêng quyền riêng tư / số thành viên / mức hoạt động
function parseSnippetText(text) {
	const parts = String(text || '').replace(NBSP, ' ').split(/[·•]/).map((x) => x.trim()).filter(Boolean);
	const out = { members: '', activity: '', privacy: '' };
	for (const p of parts) {
		if (!out.members && /\d.*(thành viên|members?)/i.test(p)) out.members = p;
		else if (!out.activity && /\d.*(bài viết|posts?)/i.test(p)) out.activity = p;
		else if (!out.privacy && /^(Công khai|Riêng tư|Public|Private)/i.test(p)) out.privacy = p;
	}
	return out;
}

// Tìm đoạn chữ "thành viên" trong vùng xung quanh nhóm (cha/ông của đối tượng Group).
// Vùng nào chứa NHÓM KHÁC thì bỏ (trả về null): tránh lấy nhầm số thành viên của nhóm bên cạnh trong cùng danh sách
function scanSnippet(root, self) {
	const found = { members: '', activity: '', privacy: '' };
	const queue = [root];
	let n = 0;
	while (queue.length && n++ < 400) {
		const cur = queue.shift();
		if (!cur || typeof cur !== 'object') continue;
		if (!Array.isArray(cur) && cur.__typename === 'Group' && cur !== self && cur.id !== self.id) return null;
		for (const k of Object.keys(cur)) {
			const v = cur[k];
			if (typeof v === 'string' && v.length < 200 && /(thành viên|members?)/i.test(v)) {
				const p = parseSnippetText(v);
				if (!found.members && p.members) Object.assign(found, { members: p.members, activity: p.activity || found.activity, privacy: p.privacy || found.privacy });
			} else if (v && typeof v === 'object') queue.push(v);
		}
	}
	return found;
}

// Bản ghi nhóm có CÙNG HÌNH DẠNG với nhóm gợi ý (để dùng lại toàn bộ phần lọc / tham gia)
function toRecord(o, parents) {
	const own = D.pickSnippet(o);
	let snip = { members: own.members || '', activity: own.activity || '', privacy: '' };
	if (!snip.members) {
		for (let i = parents.length - 1; i >= Math.max(0, parents.length - 5) && !snip.members; i--) {
			const f = scanSnippet(parents[i], o);
			if (f === null) break; // vùng này đã gồm nhóm khác: dừng leo, để trống còn hơn gán nhầm
			if (f.members) snip = f;
		}
	}
	if (own.members && /[·•]/.test(own.members)) { const p = parseSnippetText(own.members); snip = { members: p.members || own.members, activity: p.activity || snip.activity, privacy: p.privacy || snip.privacy }; }
	const ja = o.join_action && typeof o.join_action === 'object' ? o.join_action : null;
	const jg = ja && ja.group && typeof ja.group === 'object' ? ja.group : null;
	return {
		id: o.id,
		name: D.pickGroupName(o),
		url: typeof o.url === 'string' ? o.url : typeof o.profile_url === 'string' ? o.profile_url : 'https://www.facebook.com/groups/' + o.id + '/',
		members: snip.members,
		activity: snip.activity,
		privacy: snip.privacy || (o.privacy_info && o.privacy_info.title && o.privacy_info.title.text) || '',
		viewer_join_state: typeof o.viewer_join_state === 'string' ? o.viewer_join_state : (jg && typeof jg.viewer_join_state === 'string' ? jg.viewer_join_state : null),
		has_membership_questions: typeof o.has_membership_questions === 'boolean' ? o.has_membership_questions : (jg && typeof jg.has_membership_questions === 'boolean' ? jg.has_membership_questions : null),
		join_type: ja && typeof ja.__typename === 'string' ? ja.__typename : '',
	};
}

// Mọi đối tượng Group có id + tên, theo ĐÚNG THỨ TỰ xuất hiện (độ liên quan của kết quả tìm kiếm), không phụ thuộc vị trí trong cây JSON
function extractSearchGroups(roots) {
	const seen = new Map();
	for (const root of roots || []) {
		const stack = [{ o: root, parents: [] }];
		let guard = 0;
		while (stack.length && guard++ < 3000000) {
			const { o, parents } = stack.pop();
			if (!o || typeof o !== 'object') continue;
			if (!Array.isArray(o) && o.__typename === 'Group' && typeof o.id === 'string' && ID_RE.test(o.id) && !seen.has(o.id) && D.pickGroupName(o)) seen.set(o.id, toRecord(o, parents));
			const kids = Array.isArray(o) ? o : Object.values(o);
			const np = parents.length >= 6 ? parents.slice(1).concat([o]) : parents.concat([o]);
			for (let i = kids.length - 1; i >= 0; i--) { const k = kids[i]; if (k && typeof k === 'object') stack.push({ o: k, parents: np }); }
		}
	}
	return [...seen.values()];
}

// ---------------- gọi Facebook ----------------
const gapMs = () => (process.env.FB_SEARCH_GAP_MS !== undefined ? Number(process.env.FB_SEARCH_GAP_MS) : 800 + Math.random() * 1000);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// Tải một trang facebook.com bằng phiên đăng nhập, đi theo chuyển hướng cùng tên miền (tối đa 3 lần); chuyển sang trang đăng nhập/xác minh thì báo riêng.
async function fetchHtmlPath(startPath, { cookie, userAgent }) {
	let path = startPath;
	for (let hop = 0; hop <= 3; hop++) {
		const res = await httpsRequest({
			method: 'GET', hostname: 'www.facebook.com', path, timeoutMs: 45000, maxBytes: HTML_MAX_BYTES,
			headers: { 'user-agent': userAgent, accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8', 'accept-language': 'vi-VN,vi;q=0.9,en-US;q=0.8,en;q=0.7', 'upgrade-insecure-requests': '1', 'sec-fetch-dest': 'document', 'sec-fetch-mode': 'navigate', 'sec-fetch-site': 'none', 'sec-fetch-user': '?1', cookie },
		});
		if ([301, 302, 303, 307, 308].includes(res.status) && res.location) {
			if (LOGIN_RE.test(res.location)) return { status: res.status, body: '', path, loginRedirect: res.location };
			const next = String(res.location).replace(/^https?:\/\/(www\.)?facebook\.com/i, '');
			if (!next.startsWith('/')) return { status: res.status, body: '', path, badRedirect: res.location };
			path = next;
			continue;
		}
		return { status: res.status, body: String(res.body || ''), path, truncated: !!res.truncated };
	}
	return { status: 0, body: '', path, tooManyRedirects: true };
}

async function fetchSearchHtml({ cookie, userAgent, keyword }) {
	return fetchHtmlPath('/search/groups/?q=' + encodeURIComponent(keyword), { cookie, userAgent });
}

// Trang đầu: đọc trang tìm kiếm. raw = bản chẩn đoán gọn (không phải cả HTML) để gửi lại cho mình chỉnh bộ đọc khi cần
async function htmlPage({ cookie, userAgent, keyword }) {
	const r = await fetchSearchHtml({ cookie, userAgent, keyword });
	if (r.loginRedirect) return { status: r.status, raw: JSON.stringify({ keyword, redirect: r.loginRedirect }), groups: [], pageInfo: null, errors: [{ message: 'Facebook chuyển sang trang đăng nhập/xác minh khi mở trang tìm kiếm: phiên của tài khoản này có thể đã hết hạn hoặc bị checkpoint', severity: 'ERROR' }] };
	if (r.tooManyRedirects || r.badRedirect) return { status: r.status, raw: JSON.stringify({ keyword, redirect: r.badRedirect || 'quá nhiều lần chuyển hướng' }), groups: [], pageInfo: null, errors: [{ message: 'Facebook chuyển hướng bất thường khi mở trang tìm kiếm', severity: 'ERROR' }] };
	if (r.status >= 400 || !r.status) return { status: r.status, raw: JSON.stringify({ keyword, http_status: r.status }), groups: [], pageInfo: null, errors: [{ message: 'Facebook trả về HTTP ' + r.status + ' khi mở trang tìm kiếm', severity: 'ERROR' }] };
	const html = r.body;
	const { blocks, total } = extractJsonBlocks(html);
	const groups = extractSearchGroups(blocks);
	const pi = D.extractPageInfo(blocks);
	const hits = (html.match(/"__typename":"Group"/g) || []).length;
	const title = ((/<title[^>]*>([\s\S]*?)<\/title>/i.exec(html) || [])[1] || '').replace(/\s+/g, ' ').trim().slice(0, 100);
	const diag = { keyword, http_status: r.status, final_path: r.path, html_length: html.length, json_blocks: { parsed: blocks.length, total }, group_typename_hits: hits, groups_found: groups.length, has_next_page: !!(pi && pi.hasNextPage), login_form: /id="login_form"|name="login"/i.test(html), mentions_search_query: /SearchCometResults/.test(html), title };
	let sample = '';
	if (!groups.length) { const k = html.indexOf('"__typename":"Group"'); sample = k >= 0 ? html.slice(Math.max(0, k - 300), k + 700) : html.replace(/<script[\s\S]*?<\/script>/gi, ' ').replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 500); }
	// Chế độ tự động KHÔNG lật trang (cần Doc ID): has_next_page chỉ để báo cho người dùng biết còn kết quả
	return { status: r.status, raw: JSON.stringify(sample ? { diag, sample } : { diag }), groups, pageInfo: null, errors: [], diag };
}

// ---------------- chế độ GraphQL tùy chỉnh ----------------
function renderVariables(template, { keyword, cursor }) {
	const t = String(template || '').trim();
	if (!t) throw new Error('Chưa dán "Variables" mẫu cho chế độ GraphQL (cần có chỗ giữ {{keyword}} và {{cursor}}).');
	if (!t.includes('{{keyword}}')) throw new Error('"Variables" mẫu thiếu {{keyword}}: hãy thay từ khóa trong mẫu bằng {{keyword}}.');
	const filled = t
		.replace(/"?\{\{cursor\}\}"?/g, cursor ? JSON.stringify(String(cursor)) : 'null')
		.replace(/\{\{keyword\}\}/g, JSON.stringify(String(keyword)).slice(1, -1))
		.replace(/\{\{uuid\}\}/g, crypto.randomUUID());
	try { return JSON.parse(filled); } catch (e) { throw new Error('"Variables" mẫu không phải JSON hợp lệ sau khi thay {{keyword}}/{{cursor}}: ' + e.message); }
}

async function graphqlPage({ tokens, cookie, userAgent, pageActorId, keyword, cursor, cfg }) {
	const variables = renderVariables(cfg.variables, { keyword, cursor });
	const r = await D.postGraphql({
		tokens, cookie, userAgent, pageActorId, variables,
		friendlyName: cfg.friendlyName || 'SearchCometResultsPaginatedResultsQuery', docId: String(cfg.docId),
		referer: 'https://www.facebook.com/search/groups/?q=' + encodeURIComponent(keyword),
	});
	return {
		status: r.status, raw: r.raw, groups: extractSearchGroups(r.parsed), pageInfo: D.extractPageInfo(r.parsed),
		errors: D.collectErrors(r.parsed).filter((e) => e.severity === 'ERROR' || e.severity === 'CRITICAL'),
	};
}

// Hàm lấy-trang cùng khuôn với fetchSuggestedGroupsPage, để dùng lại vòng quét collectSuggestions
function makeSearchPageFn({ keyword, cfg }) {
	return async function pageFn(args) {
		if (cfg && cfg.docId) return graphqlPage({ ...args, keyword, cfg });
		if (args.cursor) return { status: 200, raw: '', groups: [], pageInfo: null, errors: [] };
		return htmlPage({ cookie: args.cookie, userAgent: args.userAgent, keyword });
	};
}

// Quét lần lượt các từ khóa của lượt này, gộp kết quả theo mã nhóm (từ khóa tìm thấy trước được giữ), cắt ở maxScan
async function scanKeywords({ keywords, maxScan, tokens, cookie, userAgent, pageActorId, deadline, log, cfg, sleepFn }) {
	const merged = new Map();
	const per = [];
	let pages = 0, firstRaw = '', firstStatus = null, pageInfoSeen = null, timedOut = false, firstDone = false;
	for (let i = 0; i < keywords.length; i++) {
		const kw = keywords[i];
		if (merged.size >= maxScan) break;
		if (deadline && Date.now() > deadline) { timedOut = true; break; }
		if (i > 0) await (sleepFn || sleep)(gapMs());
		let r;
		try { r = await D.collectSuggestions({ tokens, cookie, userAgent, pageActorId, maxScan, pageFn: makeSearchPageFn({ keyword: kw, cfg }), sleepFn, deadline, log }); } catch (e) { r = { groups: [], pages: 0, firstRaw: '', firstStatus: null, error: e.message, pageInfoSeen: null, timedOut: false }; }
		pages += r.pages;
		per.push({ keyword: kw, found: r.groups.length, pages: r.pages, error: r.error || undefined, http_status: r.firstStatus });
		if (!firstDone) { firstRaw = r.firstRaw; firstStatus = r.firstStatus; pageInfoSeen = r.pageInfoSeen; firstDone = true; }
		if (r.timedOut) timedOut = true;
		for (const g of r.groups) if (!merged.has(g.id)) merged.set(g.id, { ...g, search_keyword: kw });
	}
	const error = !merged.size && per.length && per.every((p) => p.error) ? per[0].error : '';
	return { groups: [...merged.values()].slice(0, maxScan), pages, firstRaw, firstStatus, error, pageInfoSeen, timedOut, per };
}

module.exports = { fetchHtmlPath, NS, parseSearchKeywords, pickSearchKeywords, advanceSearchKeywords, extractJsonBlocks, parseSnippetText, extractSearchGroups, fetchSearchHtml, htmlPage, renderVariables, graphqlPage, makeSearchPageFn, scanKeywords };
