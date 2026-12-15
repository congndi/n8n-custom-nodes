'use strict';
// THÊM / SỬA TIỂU SỬ (bio) của tài khoản cá nhân hoặc Page.
//  - Đọc tiểu sử hiện tại từ trang cá nhân/Page (best-effort: đọc các khối JSON nhúng sẵn trong trang) để biết "chưa có -> thêm" hay "đã có -> sửa".
//  - LƯU bằng truy vấn GraphQL do người dùng dán một lần (Doc ID + Variables mẫu bắt từ DevTools): Facebook không công bố API này và mã truy vấn đổi theo thời gian.
//  - Lịch sử nội dung đã đặt cho từng người (namespace "bio_history") để không đặt lại những người đã đúng.
const crypto = require('crypto');
const D = require('./fbDiscover');
const S = require('./fbSearch');
const nodeStore = require('./nodeStore');

const HIST_NS = 'bio_history';
const MAX_HIST = 3000;
const LIMIT = { personal: 101, page: 255 }; // giới hạn của Facebook: tiểu sử cá nhân 101, tiểu sử/giới thiệu Page 255. Nội dung phải NHỎ HƠN giới hạn (chừa 1 ký tự cho an toàn): xem exceeds()
const PROFILE_ROUTE = 'comet.fbweb.CometProfileDirectoryIntroTabRoute'; // tuyến trang "Giới thiệu" khi Facebook lưu tiểu sử (theo yêu cầu thật đã bắt)
const ABOUT_SECTION_ID = '2327158227'; // mã mục "Giới thiệu" trong sectionToken = base64('app_section:<UID>:2327158227') // độ dài tối đa mặc định (ký tự) của tiểu sử cá nhân / giới thiệu Page; người dùng chỉnh được

// Truy vấn LƯU tiểu sử đã điền sẵn theo yêu cầu thật bắt từ trình duyệt (ProfileCometBioFieldSaveMutation): cá nhân và Page dùng CHUNG một Doc ID và cùng cấu trúc, khác nhau ở
// actor_id / sectionToken. Facebook đổi Doc ID theo thời gian: bắt lại rồi dán đè ở ô Nâng Cao.
const DEFAULT_SAVE = {
	docId: '28970674709249486',
	friendlyName: 'ProfileCometBioFieldSaveMutation',
	variables: '{\n  "collectionToken": "{{collectionToken}}",\n  "input": {\n    "bio": "{{bio}}",\n    "profile_field_section_type": "DIRECTORY_BIO",\n    "actor_id": "{{actorId}}",\n    "client_mutation_id": "1"\n  },\n  "scale": 2,\n  "sectionToken": "{{sectionToken}}"\n}',
};
// Truy vấn DỰ PHÒNG cho các tài khoản có giao diện khác (khung "Intro" ngay trên dòng thời gian, KHÔNG có trang directory_intro / collectionToken): bắt thật từ tài khoản Đỗ Thị Hương
// (ProfileCometSetBioMutation). Không cần collectionToken; profileTileViewID tự tính từ mã người thực hiện. publish_bio_feed_story=false: KHÔNG đăng bài thông báo đổi tiểu sử lên bảng tin.
const DEFAULT_FALLBACK = {
	docId: '39818109781166988',
	friendlyName: 'ProfileCometSetBioMutation',
	crn: 'comet.fbweb.CometProfileTimelineListViewRoute',
	variables: '{\n  "input": {\n    "attribution_id_v2": "ProfileCometTimelineListViewRoot.react,comet.profile.timeline.list,unexpected,1794762518022,697292,190055527696468,,;ProfileCometAboutTabRoot.react,comet.profile.collection.about,unexpected,1794762498242,473716,,,",\n    "bio": "{{bio}}",\n    "publish_bio_feed_story": false,\n    "actor_id": "{{actorId}}",\n    "client_mutation_id": "1"\n  },\n  "hasProfileTileViewID": true,\n  "profileTileViewID": "{{profileTileViewId}}",\n  "scale": 2,\n  "__relay_internal__pv__ProfileCometFeaturedHighlightsPortraitAspectRatioGKrelayprovider": true\n}',
};
const profileTileViewId = (actorId) => Buffer.from('profile_tile_view:' + String(actorId) + ':intro:intro_bio:intro_card_bio:profile_timeline:1').toString('base64');
const sectionToken = (actorId) => Buffer.from('app_section:' + String(actorId) + ':' + ABOUT_SECTION_ID).toString('base64');

// collectionToken là mã che (pfbid) RIÊNG của từng trang (hai bản bắt cho hai mã khác nhau), không tính ra được: tìm trong dữ liệu trang "directory_intro".
// Không chắc là mã của đúng mục này thì trả null (không đoán nhầm sang mục khác); Facebook chỉ cảnh báo thiếu biến, vẫn xử lý phần lưu.
function findCollectionToken(roots, ctxRe) {
	const PREFIX = 'YXBwX2NvbGxlY3Rpb246'; // base64 của "app_collection:"
	const found = [];
	for (const root of roots || []) {
		const stack = [root];
		let guard = 0;
		while (stack.length && guard++ < 2000000) {
			const o = stack.pop();
			if (!o || typeof o !== 'object') continue;
			for (const v of Array.isArray(o) ? o : Object.values(o)) {
				if (typeof v === 'string' && v.startsWith(PREFIX) && v.length < 400) {
					let dec = '';
					try { dec = Buffer.from(v, 'base64').toString('utf8'); } catch (e) { dec = ''; }
					if (/^app_collection:/.test(dec)) found.push({ tok: v, ctx: JSON.stringify(o).slice(0, 1500) });
				} else if (v && typeof v === 'object') stack.push(v);
			}
		}
	}
	const re = ctxRe || /directory_intro/i; // mục cần tìm (mặc định trang directory_intro của tiểu sử; node Reel truyền /reel/i)
	const near = found.find((c) => re.test(c.ctx));
	return near ? near.tok : null;
}

// Tên HIỆN TẠI của người đang xem (Page / tài khoản) lấy từ chính trang vừa tải, không dùng tên đã lưu trong phiên (có thể là tên rất cũ):
// ưu tiên tên xuất hiện NHIỀU NHẤT trong các đối tượng có đúng id; không có thì lấy từ thẻ <title> (bỏ tiền tố "(3) " và hậu tố "| Facebook").
const cleanTitle = (t) => String(t === null || t === undefined ? '' : t).replace(/\s+/g, ' ').replace(/^\(\d+\+?\)\s*/, '').replace(/\s*[|·\-–—]\s*(Facebook|Meta)\s*$/i, '').trim();
function extractActorName(roots, actorId, title) {
	const count = new Map();
	for (const root of roots || []) {
		const stack = [root]; let guard = 0;
		while (stack.length && guard++ < 2000000) {
			const o = stack.pop();
			if (!o || typeof o !== 'object') continue;
			if (!Array.isArray(o) && String(o.id) === String(actorId) && typeof o.name === 'string' && o.name.trim()) { const k = o.name.replace(/\s+/g, ' ').trim(); count.set(k, (count.get(k) || 0) + 1); }
			for (const v of Array.isArray(o) ? o : Object.values(o)) if (v && typeof v === 'object') stack.push(v);
		}
	}
	let best = '', n = 0;
	for (const [k, c] of count) if (c > n) { best = k; n = c; }
	return best || cleanTitle(title);
}

const norm = (s) => String(s === null || s === undefined ? '' : s).replace(/\s+/g, ' ').trim();
const sameBio = (a, b) => norm(a) === norm(b); // so sánh "mềm" (bỏ qua khác biệt xuống dòng): dùng khi so với tiểu sử ĐỌC từ Facebook
// So sánh "chặt" (xuống dòng có nghĩa): dùng với lịch sử công cụ tự ghi, vì lịch sử là đúng thứ đã gửi. Đổi từ bản viết liền sang bản nhiều dòng thì phải đặt lại.
const sameBioStrict = (a, b) => normKeepLines(a) === normKeepLines(b);
const stripTags = (s) => String(s || '').replace(/<[^>]*>/g, ' ').replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&').replace(/&quot;/g, '"').replace(/&#0?39;/g, "'");

// ---------------- nội dung cần đặt ----------------
// Độ dài tính THẬN TRỌNG để không vượt giới hạn của Facebook: mỗi xuống dòng tính 2 ký tự (có nơi đếm \r\n); ký tự ngoài bảng cơ bản (nhiều emoji) tính theo UTF-16 (2 đơn vị)
const bioLength = (s) => { const t = String(s === null || s === undefined ? '' : s); return t.length + (t.match(/\n/g) || []).length; };
// Vượt giới hạn khi độ dài (tính thận trọng) KHÔNG nhỏ hơn giới hạn: tối đa limit - 1 ký tự
const exceeds = (s, limit) => bioLength(s) >= limit;
const oneLine = (s) => String(s === null || s === undefined ? '' : s).replace(/\s*\n\s*/g, ' ⏎ '); // để hiện trong tin nhắn / nhật ký trên một dòng
// Giữ XUỐNG DÒNG: mỗi dòng gọn khoảng trắng, bỏ dòng trống, nối lại bằng \n
const normKeepLines = (s) => String(s === null || s === undefined ? '' : s).replace(/\r\n?/g, '\n').split('\n').map(norm).filter(Boolean).join('\n');
// Các mẫu nội dung ("mỗi người một nội dung"): nếu có dòng chỉ gồm --- thì các mẫu được ngăn bằng dòng đó (mỗi mẫu được nhiều dòng); không có thì MỖI DÒNG là một mẫu
function parseBioTemplates(raw) {
	const text = String(raw === null || raw === undefined ? '' : raw).replace(/\r\n?/g, '\n');
	if (/^\s*-{3,}\s*$/m.test(text)) return text.split(/^\s*-{3,}\s*$/m).map(normKeepLines).filter(Boolean);
	return text.split('\n').map(norm).filter(Boolean);
}

// Biến trong nội dung: {page} = tên Page (chỉ thao tác Page), {ten} = tên người thực hiện (tên Page, hoặc tên tài khoản cá nhân). Cũng nhận {{page}} / {{ten}}
const VAR_PAGE = /\{\{?\s*page\s*\}?\}/gi;
const VAR_TEN = /\{\{?\s*ten\s*\}?\}/gi;
const usesPageVar = (t) => /\{\{?\s*page\s*\}?\}/i.test(String(t || ''));
const usesVars = (t) => usesPageVar(t) || /\{\{?\s*ten\s*\}?\}/i.test(String(t || ''));
const fillVars = (t, { page, ten }) => String(t === null || t === undefined ? '' : t).replace(VAR_PAGE, () => (page === undefined || page === null ? '' : String(page))).replace(VAR_TEN, () => (ten === undefined || ten === null ? '' : String(ten)));

function parseBioLines(raw) {
	return String(raw === null || raw === undefined ? '' : raw).split(/\r?\n/).map(norm).filter(Boolean);
}
// mode 'same': cả đoạn là một tiểu sử, GIỮ xuống dòng. mode 'perActor': người thứ i dùng mẫu thứ i (quay vòng); xem parseBioTemplates
function chooseBio({ text, mode, index }) {
	if (mode === 'perActor') {
		const lines = parseBioTemplates(text);
		return lines.length ? lines[((index % lines.length) + lines.length) % lines.length] : '';
	}
	return normKeepLines(text);
}

// ---------------- đọc tiểu sử hiện tại ----------------
const BIO_KEYS = ['bio', 'bio_text', 'profile_bio', 'intro_bio'];
const textOf = (v) => {
	if (v === null) return '';
	if (typeof v === 'string') return v;
	if (v && typeof v === 'object') { if (typeof v.text === 'string') return v.text; if (typeof v.__html === 'string') return stripTags(v.__html); if (v.text === null) return ''; }
	return null;
};
// Chỉ nhận "bio" của CHÍNH người này: (a) dữ liệu của ô chỉnh sửa tiểu sử, nhận ra bởi các trường đi kèm max_bio_length / edit_label / placeholder (cấu trúc thật Facebook trả:
// {"data":{"bio":{"text":"..."},"edit_label":"Chỉnh sửa tiểu sử","max_bio_length":101,...}}), hoặc (b) đối tượng có đúng id, hoặc (c) nằm trong khu "intro". Không lấy bio của bạn bè / người khác.
// Trả { found, text, max }: found=false là KHÔNG đọc được (khác với "đã đọc và để trống"); max = max_bio_length Facebook báo (0 nếu không có).
function extractBio(roots, actorId) {
	const cands = [];
	for (const root of roots || []) {
		const stack = [{ o: root, path: [], owner: null }];
		let guard = 0;
		while (stack.length && guard++ < 2000000) {
			const { o, path, owner } = stack.pop();
			if (!o || typeof o !== 'object') continue;
			const own = !Array.isArray(o) && typeof o.id === 'string' ? o.id : owner;
			if (!Array.isArray(o)) {
				for (const k of BIO_KEYS) {
					if (!(k in o)) continue;
					const t = textOf(o[k]);
					if (t === null) continue;
					const isEditData = 'max_bio_length' in o || ('edit_label' in o && 'placeholder' in o);
					const mine = String(own) === String(actorId) || isEditData;
					const inIntro = path.some((p) => /intro/i.test(p));
					if (mine || inIntro) cands.push({ text: normKeepLines(t), mine, max: Number(o.max_bio_length) || 0 });
				}
			}
			const entries = Array.isArray(o) ? o.map((v, i) => [String(i), v]) : Object.entries(o);
			const np = path.length >= 8 ? path.slice(1).concat([Array.isArray(o) ? '[]' : '']) : path;
			for (let i = entries.length - 1; i >= 0; i--) { const [k, v] = entries[i]; if (v && typeof v === 'object') stack.push({ o: v, path: Array.isArray(o) ? np : np.concat([k]).slice(-8), owner: own }); }
		}
	}
	const nonEmpty = cands.filter((c) => c.text);
	const pick = nonEmpty.find((c) => c.mine) || nonEmpty[0];
	const max = (cands.find((c) => c.max) || {}).max || 0;
	if (pick) return { found: true, text: pick.text, max };
	if (cands.length) return { found: true, text: '', max };
	return { found: false, text: '', max: 0 };
}

// Đọc tiểu sử hiện tại. known=false: không đọc được (không có nghĩa là trống). Lỗi đăng nhập/chuyển hướng thì error.
async function readBio({ cookie, userAgent, actorId }) {
	const r = await S.fetchHtmlPath('/profile.php?id=' + encodeURIComponent(actorId) + '&sk=directory_intro', { cookie, userAgent });
	if (r.loginRedirect) return { known: false, text: '', error: 'Facebook chuyển sang trang đăng nhập/xác minh khi mở trang cá nhân: phiên có thể đã hết hạn hoặc bị checkpoint', diag: { http_status: r.status, redirect: r.loginRedirect } };
	if (r.tooManyRedirects || r.badRedirect) return { known: false, text: '', error: 'Facebook chuyển hướng bất thường khi mở trang cá nhân', diag: { http_status: r.status } };
	if (!r.status || r.status >= 400) return { known: false, text: '', error: 'Facebook trả về HTTP ' + r.status + ' khi mở trang cá nhân', diag: { http_status: r.status } };
	const { blocks, total } = S.extractJsonBlocks(r.body);
	const b = extractBio(blocks, actorId);
	const title = ((/<title[^>]*>([\s\S]*?)<\/title>/i.exec(r.body) || [])[1] || '').replace(/\s+/g, ' ').trim().slice(0, 100);
	const collectionToken = findCollectionToken(blocks);
	const liveName = extractActorName(blocks, actorId, title);
	const samples = []; const re = /"bio"\s*:/g; let mm;
	while ((mm = re.exec(r.body)) && samples.length < 3) samples.push(r.body.slice(Math.max(0, mm.index - 100), mm.index + 160).replace(/\s+/g, ' ')); // đoạn dữ liệu quanh chữ "bio" để chỉnh bộ đọc khi không nhận ra tiểu sử hiện tại
	const cnt = (re) => (r.body.match(re) || []).length;
	return { known: b.found, text: b.text, maxBioLength: b.max, collectionToken, liveName, error: '', diag: { live_name: liveName, final_path: r.path, profile_field_sections_hits: cnt(/profile_field_sections/g), edit_renderer_hits: cnt(/edit_renderer/g), app_collection_hits: cnt(/YXBwX2NvbGxlY3Rpb246/g), directory_intro_hits: cnt(/directory_intro/g), max_bio_length: b.max, truncated: !!r.truncated, bio_samples: samples, collection_token_found: !!collectionToken, http_status: r.status, html_length: r.body.length, json_blocks: { parsed: blocks.length, total }, bio_key_hits: (r.body.match(/"bio"\s*:/g) || []).length, title, mentions_actor: r.body.includes(String(actorId)) } };
}

// ---------------- quyết định thêm / sửa ----------------
// writeMode: 'addOrEdit' (chưa có -> thêm, có rồi -> sửa) | 'addOnly' (chỉ khi chưa có) | 'editOnly' (chỉ khi đã có)
// cur: { known, text }. hist: { text } lần cuối công cụ này đặt cho người đó (dự phòng khi không đọc được)
function planBio({ writeMode, cur, desired, hist, useHistory = true }) {
	if (!norm(desired)) return { action: 'skip_empty', reason: 'nội dung trống' };
	if (cur && cur.known) {
		const exists = !!norm(cur.text);
		if (exists && sameBio(cur.text, desired)) return { action: 'unchanged', reason: 'đã đúng nội dung' };
		if (exists) return writeMode === 'addOnly' ? { action: 'skip_exists', reason: 'đã có tiểu sử, đang để chế độ chỉ thêm' } : { action: 'edit' };
		return writeMode === 'editOnly' ? { action: 'skip_missing', reason: 'chưa có tiểu sử, đang để chế độ chỉ sửa' } : { action: 'add' };
	}
	if (useHistory && hist && sameBioStrict(hist.text, desired)) return { action: 'unchanged', reason: 'lần trước công cụ đã đặt đúng nội dung này (không đọc được tiểu sử hiện tại)' };
	if (writeMode === 'addOnly' || writeMode === 'editOnly') return { action: 'skip_unknown', reason: 'không đọc được tiểu sử hiện tại nên không biết đã có hay chưa' };
	return { action: 'set', reason: 'không đọc được tiểu sử hiện tại: đặt thẳng nội dung mới' };
}

// ---------------- lưu bằng truy vấn GraphQL người dùng dán ----------------
function renderVariables(template, { bio, actorId, collectionToken }) {
	const t = String(template || '').trim();
	if (!t) throw new Error('Chưa dán "Variables" mẫu của truy vấn lưu tiểu sử (cần có chỗ giữ {{bio}}).');
	if (!t.includes('{{bio}}')) throw new Error('"Variables" mẫu thiếu {{bio}}: hãy thay nội dung tiểu sử trong mẫu bằng {{bio}}.');
	const filled = t
		.replace(/"\{\{collectionToken\}\}"/g, collectionToken ? JSON.stringify(String(collectionToken)) : 'null') // mã riêng của trang; không tìm được thì null
		.replace(/\{\{collectionToken\}\}/g, collectionToken ? String(collectionToken) : '')
		.replace(/\{\{sectionToken\}\}/g, sectionToken(actorId)) // tự tính cho từng tài khoản/Page
		.replace(/\{\{profileTileViewId\}\}/g, profileTileViewId(actorId))
		.replace(/\{\{bio\}\}/g, JSON.stringify(String(bio)).slice(1, -1))
		.replace(/\{\{actorId\}\}/g, String(actorId))
		.replace(/\{\{uuid\}\}/g, crypto.randomUUID());
	try { return JSON.parse(filled); } catch (e) { throw new Error('"Variables" mẫu không phải JSON hợp lệ sau khi thay {{bio}}: ' + e.message); }
}

// Phản hồi của truy vấn lưu: lỗi nặng => error; có dữ liệu và không lỗi => saved (confirmed nếu phản hồi lặp lại đúng nội dung)
function interpretSave(parsed, bio) {
	const errors = D.collectErrors(parsed).filter((e) => e.severity === 'ERROR' || e.severity === 'CRITICAL');
	if (errors.length) return { status: 'error', error: errors.map((e) => e.message).join(' | ').slice(0, 300), confirmed: false };
	let hasData = false;
	for (const root of parsed || []) if (root && root.data && typeof root.data === 'object' && Object.values(root.data).some((v) => v !== null && v !== undefined)) hasData = true;
	if (!hasData) return { status: 'error', error: 'Facebook không trả dữ liệu cho truy vấn lưu tiểu sử (Doc ID có thể đã đổi hoặc sai)', confirmed: false };
	const echo = JSON.stringify(parsed).includes(JSON.stringify(String(bio)).slice(1, -1));
	return { status: 'saved', error: '', confirmed: echo };
}

async function saveBio({ tokens, cookie, userAgent, actorId, cfg, bio, collectionToken }) {
	if (!cfg || !cfg.docId) throw new Error('Chưa cấu hình truy vấn lưu tiểu sử (Doc ID)');
	const variables = renderVariables(cfg.variables, { bio, actorId, collectionToken });
	const r = await D.postGraphql({
		tokens, cookie, userAgent, pageActorId: actorId, variables,
		friendlyName: cfg.friendlyName || 'ProfileCometBioFieldSaveMutation', docId: String(cfg.docId),
		referer: cfg.referer || 'https://www.facebook.com/profile.php?id=' + actorId + '&sk=directory_intro', crn: cfg.crn || PROFILE_ROUTE,
	});
	return { ...interpretSave(r.parsed, bio), http_status: r.status, raw: r.raw };
}

// ---------------- lịch sử nội dung đã đặt ----------------
// ---------- lỗi từng tài khoản: chờ rồi mới thử lại, thử vài lần mà vẫn lỗi thì bỏ qua (để vòng lặp tự kết thúc, không kẹt ở một tài khoản hỏng) ----------
const FAIL_NS = 'bio_fail';
function getFail(actorId) { try { return nodeStore.getEntry(FAIL_NS, String(actorId)) || null; } catch (e) { return null; } }
function recordFail(actorId, text, error) {
	nodeStore.updateNamespace(FAIL_NS, (m) => {
		const prev = m[String(actorId)];
		const same = prev && sameBioStrict(prev.text, text); // đổi nội dung thì đếm lại từ đầu
		m[String(actorId)] = { text: normKeepLines(text), count: (same ? Number(prev.count) || 0 : 0) + 1, error: String(error || '').slice(0, 300), at: new Date().toISOString() };
		const keys = Object.keys(m);
		if (keys.length > 3000) { keys.sort((a, b) => String(m[a].at).localeCompare(String(m[b].at))); for (const k of keys.slice(0, keys.length - 3000)) delete m[k]; }
		return m;
	});
}
function clearFail(actorId) { try { nodeStore.updateNamespace(FAIL_NS, (m) => { if (!m[String(actorId)]) return false; delete m[String(actorId)]; return m; }); } catch (e) { /* bỏ qua */ } }

function getHistory(actorId) {
	try { return nodeStore.getEntry(HIST_NS, String(actorId)) || null; } catch (e) { return null; }
}
function recordHistory(actorId, text, action, before) {
	nodeStore.updateNamespace(HIST_NS, (m) => {
		m[String(actorId)] = { text: normKeepLines(text), action, at: new Date().toISOString(), ...(before ? { before: String(before).slice(0, 400) } : {}) }; // giữ xuống dòng để lần sau so sánh đúng; before = tiểu sử TRƯỚC khi đổi (nếu đọc được) để khôi phục
		const keys = Object.keys(m);
		if (keys.length > MAX_HIST) { keys.sort((a, b) => String(m[a].at).localeCompare(String(m[b].at))); for (const k of keys.slice(0, keys.length - MAX_HIST)) delete m[k]; }
		return m;
	});
}

module.exports = { cleanTitle, extractActorName, FAIL_NS, getFail, recordFail, clearFail, DEFAULT_FALLBACK, profileTileViewId, exceeds, usesPageVar, usesVars, fillVars, sameBioStrict, bioLength, oneLine, normKeepLines, parseBioTemplates, DEFAULT_SAVE, sectionToken, findCollectionToken, PROFILE_ROUTE, ABOUT_SECTION_ID, HIST_NS, LIMIT, norm, sameBio, parseBioLines, chooseBio, extractBio, readBio, planBio, renderVariables, interpretSave, saveBio, getHistory, recordHistory };
