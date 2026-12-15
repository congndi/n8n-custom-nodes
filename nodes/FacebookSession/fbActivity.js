'use strict';
// NHẬT KÝ HOẠT ĐỘNG DÙNG CHUNG của mọi node Facebook: mỗi lần một node chạy xong, nó ghi MỘT dòng ngắn "workflow nào, node nào, làm được gì".
// Node "Báo Cáo & Sức Khỏe" đọc nhật ký này để tổng hợp theo ngày. Vì nhật ký GHI KÈM tên workflow, tên node, nhãn tiếng Việt và các con số,
// báo cáo không cần biết trước workflow hay node nào: workflow mới / node Facebook mới chỉ cần gọi record() là tự xuất hiện trong báo cáo.
//
// CÁCH THÊM VÀO NODE MỚI (3 dòng ở cuối execute, kể cả khi lỗi):
//   const activity = require('./fbActivity');
//   activity.record(this, { node_label: 'Tên node', op: 'tenThaoTac', op_label: 'tên thao tác',
//     status: 'ok' | 'warn' | 'error', dry: false,
//     metrics: { daVao: 3, loi: 1 }, labels: { daVao: 'đã vào nhóm', loi: 'lỗi' },   // số liệu + nhãn tiếng Việt, báo cáo tự cộng dồn theo nhãn
//     errors: ['lý do lỗi ngắn'], who: ['Tên Page / tài khoản đã chạy'] });
// record() KHÔNG BAO GIỜ ném lỗi và không làm chậm việc chính.
const nodeStore = require('./nodeStore');

const NS = 'activity_log';
const RETAIN_DAYS = 14;
const MAX_ENTRIES = 4000;
const DAY = 86400000;

const str = (v, n) => String(v === null || v === undefined ? '' : v).replace(/\s+/g, ' ').trim().slice(0, n);
const num = (v) => { const x = Number(v); return Number.isFinite(x) ? x : 0; };

// Chỉ giữ các trường biết trước, giới hạn kích thước (nhật ký không được phình to)
function clean(e) {
	const out = {
		node_label: str(e.node_label, 80), op: str(e.op, 60), op_label: str(e.op_label, 80),
		status: ['ok', 'warn', 'error'].includes(e.status) ? e.status : 'ok', dry: !!e.dry,
	};
	const metrics = {};
	const labels = {};
	for (const k of Object.keys(e.metrics || {}).slice(0, 20)) {
		const key = str(k, 40);
		if (!key) continue;
		metrics[key] = num(e.metrics[k]);
		labels[key] = str((e.labels || {})[k] || k, 60);
	}
	out.metrics = metrics;
	out.labels = labels;
	if (Array.isArray(e.errors) && e.errors.length) out.errors = e.errors.slice(0, 5).map((x) => str(x, 240)).filter(Boolean);
	if (Array.isArray(e.notes) && e.notes.length) out.notes = e.notes.slice(0, 5).map((x) => str(x, 200)).filter(Boolean);
	if (Array.isArray(e.who) && e.who.length) out.who = [...new Set(e.who.map((x) => str(x, 60)).filter(Boolean))].slice(0, 6);
	if (e.extra && typeof e.extra === 'object') { const j = JSON.stringify(e.extra); if (j.length <= 1000) out.extra = JSON.parse(j); }
	return out;
}

let seq = 0;
function record(ctx, e) {
	try {
		const call = (fn, fallback) => { try { return typeof ctx[fn] === 'function' ? ctx[fn]() : fallback; } catch (x) { return fallback; } };
		const wf = call('getWorkflow', {}) || {};
		const node = call('getNode', {}) || {};
		const now = Date.now();
		const entry = {
			t: now, wf_id: str(wf.id, 60), wf_name: str(wf.name, 120), node: str(node.name, 120), node_type: str(node.type, 80),
			exec: str(call('getExecutionId', ''), 40), mode: str(call('getMode', ''), 20), ...clean(e || {}),
		};
		nodeStore.updateNamespace(NS, (m) => {
			for (const k of Object.keys(m)) if (!m[k] || now - Number(m[k].t) > RETAIN_DAYS * DAY) delete m[k];
			m[now.toString(36) + '-' + (seq++).toString(36) + '-' + entry.exec] = entry;
			const keys = Object.keys(m);
			if (keys.length > MAX_ENTRIES) { keys.sort((a, b) => Number(m[a].t) - Number(m[b].t)); for (const k of keys.slice(0, keys.length - MAX_ENTRIES)) delete m[k]; }
			return m;
		});
	} catch (err) { /* không ghi được nhật ký thì thôi, tuyệt đối không làm hỏng việc chính */ }
}

// Các dòng nhật ký trong khoảng [start, end), cũ trước mới sau
function readRange(startMs, endMs) {
	let m = {};
	try { m = nodeStore.getNamespace(NS, {}); } catch (e) { return []; }
	return Object.values(m).filter((x) => x && Number(x.t) >= startMs && Number(x.t) < endMs).sort((a, b) => a.t - b.t);
}
function readAll() { return readRange(0, Infinity); }

// ======================= HÀM DỰNG DÒNG NHẬT KÝ CHO TỪNG LOẠI NODE (nhãn tiếng Việt nằm ở đây, báo cáo không cần biết) =======================
const WORDS = {
	importSession: 'nhập phiên', checkSession: 'kiểm tra phiên', keepAlive: 'giữ phiên', deleteAccount: 'xóa tài khoản', refreshPageSessions: 'làm mới phiên Page',
};
function fromLogin(op, rows, fatal) {
	const r = (rows || []).filter((x) => x && typeof x === 'object');
	const isFail = (x) => x.success === false;
	const m = {};
	const errors = r.filter(isFail).map((x) => (x.uid ? x.uid + ': ' : '') + (x.error || 'lỗi'));
	if (fatal) errors.push(fatal);
	let labels;
	const who = [];
	let status = 'ok';
	if (op === 'importSession') {
		m.saved = r.filter((x) => !isFail(x) && (x.action === 'created' || x.action === 'updated')).length;
		m.auto_refresh = r.filter((x) => !isFail(x) && x.action === 'refreshed').length;
		m.ext_failed = r.filter((x) => x.action === 'extension_failed').length;
		labels = { saved: 'phiên nhận vào', auto_refresh: 'phiên tự làm mới', ext_failed: 'extension không lấy được cookie' };
		if (m.ext_failed) status = 'warn';
	} else if (op === 'checkSession' || op === 'keepAlive') {
		const acc = r.filter((x) => !isFail(x) && x.uid && x.status);
		m.checked = acc.length;
		m.alive = acc.filter((x) => x.status === 'alive').length;
		const dead = acc.filter((x) => ['expired', 'checkpoint', 'mismatch'].includes(x.status));
		m.dead = dead.length;
		m.refreshed = acc.filter((x) => x.refreshed === true).length;
		labels = { checked: 'tài khoản kiểm tra', alive: 'còn sống', dead: 'hết hạn / bị khóa', refreshed: 'làm mới cookie' };
		for (const x of dead) who.push((x.name || x.uid) + ' (' + x.status + ')');
		if (m.dead) status = 'warn';
	} else if (op === 'deleteAccount') {
		m.deleted = r.filter((x) => x.deleted === true).length;
		labels = { deleted: 'tài khoản đã xóa' };
	} else if (op === 'refreshPageSessions') {
		m.refreshed = r.reduce((n, x) => n + (isFail(x) ? 0 : num(x.refreshed)), 0);
		labels = { refreshed: 'phiên Page làm mới' };
	} else {
		m.items = r.length;
		labels = { items: 'kết quả' };
	}
	m.errors = errors.length;
	labels.errors = 'lỗi';
	if (errors.length) status = fatal && !r.some((x) => !isFail(x)) ? 'error' : status === 'ok' ? 'warn' : status;
	if (fatal) status = 'error';
	return { node_label: 'Đăng nhập / phiên', op, op_label: WORDS[op] || op, status, metrics: m, labels, errors, who };
}

const JOIN_ATTEMPT = ['joined', 'pending', 'needs_answers', 'not_joined', 'submitted', 'unknown', 'error'];
function fromJoin({ results, op, personal, dryRun, daily, fatal, nodeLabel, joinPaused }) {
	const rows = (results || []).filter((x) => x && typeof x === 'object');
	const groups = rows.filter((x) => x.id && x.join_status);
	const n = (...st) => groups.filter((g) => st.includes(g.join_status)).length;
	const failures = rows.filter((x) => x.success === false && (x.error || x.page_error));
	const errors = failures.map((x) => (x.page_name || x.account_name ? (x.page_name || x.account_name) + ': ' : '') + (x.page_error || x.error));
	for (const g of groups.filter((x) => x.join_status === 'error').slice(0, 2)) errors.push((g.name ? g.name + ': ' : '') + (g.error || 'lỗi khi tham gia'));
	if (fatal) errors.push(fatal);
	const m = {
		joined: n('joined'), pending: n('pending', 'needs_answers', 'submitted'), not_joined: n('not_joined', 'unknown'), group_errors: n('error'),
		dry: n('dry_run'), skipped: groups.filter((g) => /^skipped_/.test(g.join_status)).length, failed_actors: failures.length, capped: (daily && daily.capped ? daily.capped.length : 0), paused: (joinPaused || []).length,
	};
	const labels = { joined: 'đã vào', pending: 'chờ duyệt', not_joined: 'chưa vào được', group_errors: 'nhóm lỗi', dry: 'sẽ tham gia', skipped: 'bỏ qua', failed_actors: 'Page/tài khoản lỗi', capped: 'đạt giới hạn ngày', paused: 'tạm dừng vì lỗi giới hạn' };
	const attempted = n(...JOIN_ATTEMPT);
	let status = 'ok';
	if (fatal || (failures.length && !attempted && !m.dry)) status = 'error';
	else if (failures.length || m.group_errors) status = 'warn';
	const who = [...new Set(groups.concat(failures).map((x) => x.page_name || x.account_name || '').filter(Boolean))];
	return { node_label: nodeLabel || 'Tham gia nhóm theo gợi ý', op, op_label: personal ? 'quyền cá nhân' : 'quyền Page', status, dry: !!dryRun, metrics: m, labels, errors, who };
}

// Thêm / sửa tiểu sử: mỗi dòng kết quả có bio_status = added | edited | set | unchanged | dry_run | skipped_* | error
function fromBio({ results, op, personal, dryRun, fatal }) {
	const rows = (results || []).filter((x) => x && typeof x === 'object');
	const bios = rows.filter((x) => x.bio_status);
	const n = (...st) => bios.filter((b) => st.includes(b.bio_status)).length;
	const failures = rows.filter((x) => !x.bio_status && x.success === false && (x.error || x.page_error));
	const errors = failures.map((x) => (x.page_name || x.account_name ? (x.page_name || x.account_name) + ': ' : '') + (x.page_error || x.error));
	for (const b of bios.filter((x) => x.bio_status === 'error').slice(0, 2)) errors.push((b.page_name || b.account_name || '') + (b.page_name || b.account_name ? ': ' : '') + (b.error || 'lỗi khi lưu tiểu sử'));
	if (fatal) errors.push(fatal);
	const m = { added: n('added'), edited: n('edited'), set: n('set'), unchanged: n('unchanged'), skipped: bios.filter((b) => /^skipped_/.test(b.bio_status)).length, too_long: n('skipped_too_long', 'skipped_no_name'), dry: n('dry_run'), errors: n('error'), failed_actors: failures.length };
	const labels = { added: 'đã thêm', edited: 'đã sửa', set: 'đã đặt', unchanged: 'giữ nguyên', skipped: 'bỏ qua', too_long: 'quá dài / thiếu tên', dry: 'sẽ đặt', errors: 'lỗi lưu', failed_actors: 'Page/tài khoản lỗi' };
	const changed = m.added + m.edited + m.set;
	let status = 'ok';
	if (fatal || (failures.length && !changed && !m.dry && !m.unchanged)) status = 'error';
	else if (failures.length || m.errors || m.too_long) status = 'warn';
	const who = [...new Set(bios.concat(failures).map((x) => x.page_name || x.account_name || '').filter(Boolean))];
	return { node_label: 'Cập nhật tiểu sử', op, op_label: personal ? 'quyền cá nhân' : 'quyền Page', status, dry: !!dryRun, metrics: m, labels, errors, who };
}

// Lấy danh sách Reel: mỗi dòng kết quả là một Page/trang (success, count, has_more, can_paginate, error)
function fromReels({ results, op, fatal }) {
	const rows = (results || []).filter((x) => x && typeof x === 'object' && (x.reels_summary || x.success === false || x.count !== undefined));
	const ok = rows.filter((x) => x.success !== false && !x.error);
	const failed = rows.filter((x) => x.success === false || x.error);
	const reels = ok.reduce((a, x) => a + (Number(x.count) || 0), 0);
	const partial = ok.filter((x) => x.has_more && !x.can_paginate).length;
	const errors = failed.map((x) => (x.page_name || x.target || x.id || '') + (x.page_name || x.target || x.id ? ': ' : '') + (x.error || 'lỗi'));
	if (fatal) errors.push(fatal);
	const status = fatal || (failed.length && !ok.length) ? 'error' : failed.length ? 'warn' : 'ok';
	return { node_label: 'Lấy danh sách Reel', op, op_label: 'trang Reels', status, dry: false, metrics: { pages: ok.length, reels, partial, failed_pages: failed.length }, labels: { pages: 'Page lấy được', reels: 'reel', partial: 'chỉ lấy trang đầu', failed_pages: 'Page lỗi' }, errors, who: [...new Set(ok.concat(failed).map((x) => x.page_name || x.target || x.id || '').filter(Boolean))] };
}

const POST_OK = ['posted', 'pending_approval', 'unknown'];
function fromPost({ results, queue, daily, rotation, dryRun, postLabel, personal, fatal }) {
	const rows = (results || []).filter((x) => x && typeof x === 'object' && x.status);
	const gc = (st) => rows.filter((x) => st.includes(x.status)).reduce((s, x) => s + num(x.groups_count), 0);
	const errRows = rows.filter((x) => x.status === 'error' || x.success === false);
	const errors = errRows.map((x) => (x.page_name || x.account_name ? (x.page_name || x.account_name) + ': ' : '') + (x.error || x.page_error || 'lỗi đăng bài'));
	if (fatal) errors.push(fatal);
	const sk = (rotation && rotation.skipped_pages) || [];
	const m = {
		posts: rows.filter((x) => POST_OK.includes(x.status)).length, groups: gc(['posted']), pending: gc(['pending_approval']), unknown: gc(['unknown']),
		errors: errRows.length, dry: gc(['dry_run']), paused: sk.filter((x) => x.kind === 'paused').length, capped: (daily && daily.capped ? daily.capped.length : 0),
	};
	const labels = { posts: 'bài đăng', groups: 'nhóm đã đăng', pending: 'nhóm chờ duyệt', unknown: 'nhóm chưa rõ kết quả', errors: 'lỗi', dry: 'nhóm sẽ đăng', paused: 'Page/tài khoản bị tạm dừng', capped: 'đạt giới hạn ngày' };
	let status = 'ok';
	if (fatal || (errRows.length && !m.posts && !m.dry)) status = 'error';
	else if (errRows.length) status = 'warn';
	const who = [...new Set(rows.map((x) => x.page_name || x.account_name || '').filter(Boolean))];
	const q = queue && typeof queue === 'object' ? { label: postLabel || '', pages_total: queue.pages_total, pages_done: queue.pages_exhausted, complete: !!queue.post_complete } : null;
	return { node_label: 'Đăng bài nhóm', op: personal ? 'personal' : 'page', op_label: personal ? 'quyền cá nhân' : 'quyền Page', status, dry: !!dryRun, metrics: m, labels, errors, who, ...(q ? { extra: { queue: q } } : {}) };
}

module.exports = {
	fromReels, fromBio, NS, RETAIN_DAYS, MAX_ENTRIES, record, readRange, readAll, fromLogin, fromJoin, fromPost, clean };
