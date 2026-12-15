'use strict';
// LẤY DANH SÁCH REEL của một Page / trang cá nhân bằng phiên đăng nhập (cookie), thay cho node cộng đồng gọi API trả phí.
//  - Trang đầu: tải trang tab Reels (dữ liệu JSON nhúng sẵn). Tách reel có cấu trúc; nếu không tách được thì dò mã reel trong mã nguồn trang (dự phòng).
//  - Trang tiếp theo (tùy chọn): truy vấn GraphQL phân trang do người dùng dán một lần (Doc ID + Variables mẫu có {{pageId}} {{cursor}} {{count}}).
//  - Kết quả dựng theo CẤU TRÚC GIỐNG node cộng đồng: posts.data[].attachments.data[].target.url ... để Code lọc reel đang dùng chạy nguyên.
const crypto = require('crypto');
const D = require('./fbDiscover');
const bio = require('./fbBio');
const S = require('./fbSearch');

const RE_REEL_URL = /^https?:\/\/(?:www\.|m\.|web\.)?facebook\.com\/reel\/(\d+)/i;
const reelIdOfUrl = (u) => { const m = RE_REEL_URL.exec(String(u || '')); return m ? m[1] : null; };
const reelUrl = (id) => 'https://www.facebook.com/reel/' + id + '/';
const isDigits = (s) => /^\d{5,}$/.test(String(s || ''));

// ---------------- mục tiêu: mã số hoặc tên rút gọn (vanity) ----------------
function parseTargets(raw) {
	const out = [];
	for (const t of String(raw === null || raw === undefined ? '' : raw).split(/[\s,;]+/)) {
		let x = t.trim();
		if (!x) continue;
		const m = /facebook\.com\/(?:profile\.php\?id=(\d+)|([A-Za-z0-9._-]+))/i.exec(x); // cho phép dán cả đường link
		if (m) x = m[1] || m[2];
		x = x.replace(/^@/, '');
		if (/^[A-Za-z0-9._-]{3,}$/.test(x) && !out.includes(x)) out.push(x);
	}
	return out;
}
const reelsPath = (target) => (isDigits(target) ? '/profile.php?id=' + target + '&sk=reels_tab' : '/' + encodeURIComponent(target) + '/reels/');

// ---------------- đọc số / thời gian / chữ từ các dạng dữ liệu của Facebook ----------------
const textOf = (v) => (typeof v === 'string' ? v : v && typeof v === 'object' && typeof v.text === 'string' ? v.text : '');
function toIso(v) {
	if (v === null || v === undefined || v === '') return '';
	let ms = null;
	if (typeof v === 'number' || /^\d+$/.test(String(v))) { const n = Number(v); ms = n > 1e12 ? n : n * 1000; } else { const t = Date.parse(String(v)); if (Number.isFinite(t)) ms = t; }
	if (!Number.isFinite(ms) || ms < 946684800000 || ms > 4102444800000) return '';
	return new Date(ms).toISOString().replace(/\.\d{3}Z$/, '+0000'); // đúng kiểu node cộng đồng: 2026-11-15T19:42:07+0000
}
const pickStr = (o, keys) => { for (const k of keys) if (typeof o[k] === 'string' && o[k]) return o[k]; return ''; };
function pickThumb(o) {
	for (const k of ['thumbnailImage', 'thumbnail', 'preferred_thumbnail', 'thumbnail_image', 'image', 'poster_image']) {
		let v = o[k]; if (v && v.image && typeof v.image === 'object') v = v.image;
		if (v && typeof v === 'object' && (v.uri || v.src)) return { src: v.uri || v.src, ...(v.width ? { width: v.width } : {}), ...(v.height ? { height: v.height } : {}) };
	}
	return null;
}
function ownerOf(o) {
	for (const k of ['owner', 'video_owner', 'author', 'page', 'profile', 'actor']) { const v = o[k]; if (v && typeof v === 'object' && v.id) return { id: String(v.id), name: typeof v.name === 'string' ? v.name : '' }; }
	return null;
}

// ---------------- tách reel có cấu trúc: đối tượng nào có một chuỗi đường link /reel/<mã> ----------------
function extractReels(roots, pageId) {
	const found = new Map();
	for (const root of roots || []) {
		const stack = [root]; let guard = 0;
		while (stack.length && guard++ < 3000000) {
			const o = stack.pop();
			if (!o || typeof o !== 'object') continue;
			if (!Array.isArray(o)) {
				let id = null;
				for (const v of Object.values(o)) { if (typeof v === 'string') { const r = reelIdOfUrl(v); if (r) { id = r; break; } } }
				if (id) {
					const cur = found.get(id) || { reel_id: id, url: reelUrl(id) };
					const created = toIso(o.creation_time !== undefined ? o.creation_time : o.created_time !== undefined ? o.created_time : o.publish_time !== undefined ? o.publish_time : o.publishTime);
					const msg = textOf(o.message) || textOf(o.description) || textOf(o.title) || textOf(o.caption) || (typeof o.text === 'string' ? o.text : '');
					const th = pickThumb(o); const own = ownerOf(o);
					const vid = pickStr(o, ['playable_url', 'browser_native_hd_url', 'browser_native_sd_url', 'source']);
					const dur = Number(o.playable_duration_in_ms) || (Number(o.length_in_second) ? Number(o.length_in_second) * 1000 : 0);
					if (created && !cur.created_time) cur.created_time = created;
					if (msg && !cur.message) cur.message = msg;
					if (th && !cur.thumbnail) cur.thumbnail = th;
					if (own && !cur.owner) cur.owner = own;
					if (vid && !cur.video_url) cur.video_url = vid;
					if (dur && !cur.duration_ms) cur.duration_ms = dur;
					found.set(id, cur);
				}
			}
			{ const kids = (Array.isArray(o) ? o : Object.values(o)).filter((v) => v && typeof v === 'object'); for (let i = kids.length - 1; i >= 0; i--) stack.push(kids[i]); } // đẩy ngược để duyệt ĐÚNG THỨ TỰ trong trang (mới nhất trước)
		}
	}
	return [...found.values()];
}
// Dự phòng: dò mã reel trong mã nguồn trang (kể cả dạng đã thoát dấu gạch chéo \/). Thứ tự xuất hiện được giữ.
function regexReelIds(html) {
	const out = []; const seen = new Set(); const re = /facebook\.com\\?\/reel\\?\/(\d{6,})/g; let m;
	while ((m = re.exec(String(html || '')))) { if (!seen.has(m[1])) { seen.add(m[1]); out.push(m[1]); } }
	return out;
}

// ---------------- con trỏ trang kế tiếp: page_info đi cùng danh sách (edges) có chứa reel ----------------
function findCursor(roots) {
	let best = null, weak = null, countInfo = 0;
	for (const root of roots || []) {
		const stack = [root]; let guard = 0;
		while (stack.length && guard++ < 3000000) {
			const o = stack.pop();
			if (!o || typeof o !== 'object') continue;
			if (!Array.isArray(o) && o.page_info && typeof o.page_info === 'object' && typeof o.page_info.end_cursor === 'string') {
				countInfo++;
				const info = { cursor: o.page_info.end_cursor, hasNext: o.page_info.has_next_page !== false };
				let withReels = false;
				try { withReels = JSON.stringify(o.edges || o.nodes || o).includes('/reel/'); } catch (e) { withReels = false; }
				if (withReels && !best) best = { ...info, confident: true };
				else if (!weak) weak = { ...info, confident: false };
			}
			{ const kids = (Array.isArray(o) ? o : Object.values(o)).filter((v) => v && typeof v === 'object'); for (let i = kids.length - 1; i >= 0; i--) stack.push(kids[i]); } // đẩy ngược để duyệt ĐÚNG THỨ TỰ trong trang (mới nhất trước)
		}
	}
	return best || (countInfo === 1 ? weak : null) || null;
}

// ---------------- truy vấn phân trang do người dùng dán ----------------
function renderVariables(template, { pageId, cursor, count, collectionToken }) {
	const t = String(template || '').trim();
	if (!t) throw new Error('Chưa dán "Variables" mẫu cho truy vấn phân trang (cần {{cursor}}).');
	if (!t.includes('{{cursor}}')) throw new Error('"Variables" mẫu thiếu {{cursor}}.');
	const esc = (s) => JSON.stringify(String(s)).slice(1, -1);
	if (t.includes('{{collectionToken}}') && !collectionToken) throw new Error('Không tìm thấy mã collection của tab Reels trong trang (truy vấn phân trang cần {{collectionToken}}).');
	const filled = t.replace(/\{\{collectionToken\}\}/g, esc(collectionToken || '')).replace(/\{\{pageId\}\}/g, esc(pageId)).replace(/\{\{cursor\}\}/g, esc(cursor)).replace(/\{\{count\}\}/g, String(Math.max(1, Math.floor(Number(count) || 10)))).replace(/\{\{uuid\}\}/g, crypto.randomUUID());
	try { return JSON.parse(filled); } catch (e) { throw new Error('"Variables" mẫu không phải JSON hợp lệ: ' + e.message); }
}

// ---------------- dựng kết quả: giống node cộng đồng ----------------
function toCommunityPost(r, pageId, pageName) {
	const att = { ...(r.thumbnail || r.video_url ? { media: { ...(r.thumbnail ? { image: r.thumbnail } : {}), ...(r.video_url ? { source: r.video_url } : {}) } } : {}), target: { id: r.reel_id, url: r.url }, type: 'video_inline', url: r.url };
	const owner = r.owner || { id: pageId, name: pageName || '' };
	return { ...(r.created_time ? { created_time: r.created_time } : {}), attachments: { data: [att] }, ...(r.message ? { message: r.message } : {}), id: owner.id + '_' + r.reel_id, from: { name: owner.name || pageName || '', id: owner.id } };
}
function toFlatRow(r, pageId, pageName) {
	return { success: true, reel_id: r.reel_id, reel_url: r.url, ...(r.created_time ? { created_time: r.created_time } : {}), message: r.message || '', thumbnail: r.thumbnail ? r.thumbnail.src : '', video_url: r.video_url || '', ...(r.duration_ms ? { duration_ms: r.duration_ms } : {}), page_id: pageId, page_name: (r.owner && r.owner.name) || pageName || '', owner_verified: !!(r.owner && String(r.owner.id) === String(pageId)), source: r.source || 'structured' };
}

// ---------------- tải một Page: trang đầu (HTML) rồi phân trang (GraphQL, nếu có cấu hình) ----------------
async function fetchPageReels({ cookie, userAgent, actorId, target, limit, strictOwner, gql, tokens, sleepFn, pageDelayMs, diag }) {
	const r = await S.fetchHtmlPath(reelsPath(target), { cookie, userAgent });
	if (r.loginRedirect) { const e = new Error('Facebook chuyển sang trang đăng nhập/xác minh: phiên có thể đã hết hạn hoặc bị checkpoint'); e.code = 'login'; throw e; }
	if (r.tooManyRedirects || r.badRedirect) { const e = new Error('Facebook chuyển hướng bất thường khi mở trang Reels'); e.code = 'redirect'; throw e; }
	if (!r.status || r.status >= 400) { const e = new Error('Facebook trả về HTTP ' + r.status + ' khi mở trang Reels của "' + target + '"'); e.code = r.status === 404 ? 'notfound' : 'http'; throw e; }
	const { blocks, total } = S.extractJsonBlocks(r.body);
	const title = ((/<title[^>]*>([\s\S]*?)<\/title>/i.exec(r.body) || [])[1] || '').replace(/\s+/g, ' ').trim().slice(0, 100);
	const pageId = isDigits(target) ? target : ((/"(?:pageID|page_id|userID|owner_id)"\s*:\s*"(\d{8,})"/.exec(r.body) || [])[1] || '');
	let reels = extractReels(blocks, pageId).map((x) => ({ ...x, source: 'structured' }));
	let used = 'structured';
	if (!reels.length) { reels = regexReelIds(r.body).map((id) => ({ reel_id: id, url: reelUrl(id), source: 'regex' })); used = reels.length ? 'regex' : 'none'; }
	let owned = reels.filter((x) => !x.owner || !pageId || String(x.owner.id) === String(pageId));
	const foreign = reels.length - owned.length;
	if (strictOwner && pageId) owned = owned.filter((x) => x.owner && String(x.owner.id) === String(pageId));
	reels = owned;
	let pageName = ''; for (const x of reels) if (x.owner && x.owner.name && String(x.owner.id) === String(pageId)) { pageName = x.owner.name; break; }
	if (!pageName) pageName = cleanTitle(title);
	const info = { html_length: r.body.length, truncated: !!r.truncated, json_blocks: { parsed: blocks.length, total }, title, final_path: r.path, first_page: reels.length, via: used, foreign_filtered: foreign };
	const collectionToken = bio.findCollectionToken(blocks, /reel/i); // mã collection RIÊNG của tab Reels từng Page (dùng cho {{collectionToken}})
	let cur = findCursor(blocks); let pages = 1;
	info.cursor_found = !!cur; info.collection_token_found = !!collectionToken;
	const seen = new Set(reels.map((x) => x.reel_id));
	if (reels.length < limit && cur && cur.hasNext && gql && gql.docId) {
		let cursor = cur.cursor; let guard = 0;
		while (reels.length < limit && cursor && guard++ < 60) {
			try {
				if (sleepFn) await sleepFn(pageDelayMs);
				const variables = renderVariables(gql.variables, { pageId: pageId || target, cursor, count: Math.min(20, limit - reels.length), collectionToken });
				const resp = await D.postGraphql({ tokens, cookie, userAgent, pageActorId: actorId, friendlyName: gql.friendlyName || 'ProfileCometReelsTabFeedPaginationQuery', docId: String(gql.docId), variables, referer: 'https://www.facebook.com' + reelsPath(target), crn: gql.crn });
				pages++;
				const errs = D.collectErrors(resp.parsed).filter((e) => e.severity === 'ERROR' || e.severity === 'CRITICAL');
				if (errs.length) { info.graphql_error = errs.map((e) => e.message).join(' | ').slice(0, 200); break; }
				let add = extractReels(resp.parsed, pageId).map((x) => ({ ...x, source: 'graphql' }));
				if (strictOwner && pageId) add = add.filter((x) => x.owner && String(x.owner.id) === String(pageId));
				else add = add.filter((x) => !x.owner || !pageId || String(x.owner.id) === String(pageId));
				let fresh = 0; for (const x of add) if (!seen.has(x.reel_id)) { seen.add(x.reel_id); reels.push(x); fresh++; }
				const nx = findCursor(resp.parsed);
				cursor = nx && nx.hasNext && nx.cursor !== cursor ? nx.cursor : '';
				cur = nx || cur;
				if (!fresh) break;
			} catch (e) { info.graphql_error = String(e.message || e).slice(0, 200); break; } // lỗi ở trang sau KHÔNG làm mất reel đã lấy ở trang đầu
		}
		info.pages_fetched = pages;
	}
	const more = !!(cur && cur.hasNext && reels.length >= limit) || !!(cur && cur.hasNext && !(gql && gql.docId));
	reels = reels.slice(0, limit);
	info.total = reels.length;
	return { reels, pageId, pageName, next: cur && cur.hasNext ? cur.cursor : '', hasMore: more, pagesFetched: pages, info, canPaginate: !!(gql && gql.docId) };
}
const cleanTitle = (t) => String(t || '').replace(/\s+/g, ' ').replace(/^\(\d+\+?\)\s*/, '').replace(/\s*[|·\-–—]\s*(Reels?|Facebook|Meta)\s*$/i, '').replace(/\s*[|·\-–—]\s*(Reels?|Facebook|Meta)\s*$/i, '').trim();

module.exports = { RE_REEL_URL, reelIdOfUrl, reelUrl, parseTargets, reelsPath, toIso, extractReels, regexReelIds, findCursor, renderVariables, toCommunityPost, toFlatRow, fetchPageReels, cleanTitle };
