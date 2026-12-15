'use strict';
// Dọn dẹp TỰ ĐỘNG kho dữ liệu chung (fb-node-data.json) để file không phình: mỗi lần node chạy thật, tối đa mỗi 24 giờ một lần.
// Mỗi loại dữ liệu có thời gian giữ khác nhau, tùy việc nó còn cần để chống trùng hay chỉ là nhật ký:
//   post_runs      nhật ký mỗi lượt đăng              : giữ 90 ngày
//   post_progress  tiến độ hàng đợi của từng bài      : bài đã hoàn tất giữ 60 ngày; bài dở dang không có động tĩnh 30 ngày thì bỏ
//   join_requests  lịch sử xin tham gia nhóm          : lỗi 30 ngày; đang chờ/không rõ 90 ngày; đã vào 365 ngày; dấu "đang gửi" bỏ sót 1 ngày
//   group_posts    lịch sử đăng theo (Page, nhóm)     : 365 ngày không động tĩnh thì bỏ; dấu "đang đăng" bỏ sót quá 7 ngày thì gỡ dấu
//   *.corrupt-*    bản sao file hỏng để điều tra      : xóa sau 14 ngày
// KHÔNG đụng: rotation (con trỏ xoay vòng), _migrated, các namespace của node khác.
const fs = require('fs');
const path = require('path');
const nodeStore = require('./nodeStore');

const DAY = 86400000;
const RULES = {
	postRunsDays: 90,
	progressDoneDays: 60,
	progressActiveDays: 30,
	joinErrorDays: 30,
	joinPendingDays: 90,
	joinJoinedDays: 365,
	joinSendingDays: 1,
	groupPostsDays: 365,
	groupPostingClaimDays: 7,
	corruptFileDays: 14,
};

const age = (iso, nowMs) => (iso ? (nowMs - Date.parse(iso)) / DAY : Infinity);

function pruneNamespace(name, nowMs, decide) {
	let removed = 0;
	let changed = 0;
	nodeStore.updateNamespace(name, (m) => {
		for (const k of Object.keys(m)) {
			const e = m[k];
			if (!e || typeof e !== 'object') continue;
			const r = decide(e, nowMs);
			if (r === 'delete') { delete m[k]; removed++; }
			else if (r === 'edit') changed++;
		}
		return removed || changed ? m : false;
	});
	return { removed, changed };
}

function run(nowMs) {
	const now = nowMs || Date.now();
	const out = {};

	out.post_runs = pruneNamespace('post_runs', now, (e) => (age(e.at, now) > RULES.postRunsDays ? 'delete' : ''));

	out.post_progress = pruneNamespace('post_progress', now, (e) => {
		if (e.status === 'done') return age(e.done_at || e.updated_at, now) > RULES.progressDoneDays ? 'delete' : '';
		return age(e.updated_at || e.started_at, now) > RULES.progressActiveDays ? 'delete' : '';
	});

	out.join_requests = pruneNamespace('join_requests', now, (e) => {
		const a = age(e.updated_at || e.at, now);
		if (e.status === 'sending') return a > RULES.joinSendingDays ? 'delete' : '';
		if (e.status === 'error') return a > RULES.joinErrorDays ? 'delete' : '';
		if (e.status === 'joined') return a > RULES.joinJoinedDays ? 'delete' : '';
		return a > RULES.joinPendingDays ? 'delete' : '';
	});

	out.group_posts = pruneNamespace('group_posts', now, (e) => {
		if (e.status === 'posting' && age(e.claimed_at || e.updated_at, now) > RULES.groupPostingClaimDays) {
			// Dấu "đang đăng" bị bỏ sót (n8n sập giữa chừng): gỡ dấu. Không còn lịch sử đăng nào thì xóa luôn bản ghi.
			delete e.claim_key;
			delete e.claimed_at;
			if (!Array.isArray(e.posted_keys) || !e.posted_keys.length) return 'delete';
			e.status = 'posted';
			return 'edit';
		}
		return age(e.updated_at || e.last_posted_at, now) > RULES.groupPostsDays ? 'delete' : '';
	});

	// Bản sao file hỏng để điều tra: xóa sau 14 ngày
	let corruptRemoved = 0;
	try {
		const f = nodeStore.file();
		const dir = path.dirname(f);
		const base = path.basename(f) + '.corrupt-';
		for (const name of fs.readdirSync(dir)) {
			if (!name.startsWith(base)) continue;
			const st = fs.statSync(path.join(dir, name));
			if ((now - st.mtimeMs) / DAY > RULES.corruptFileDays) { fs.unlinkSync(path.join(dir, name)); corruptRemoved++; }
		}
	} catch (e) { /* bỏ qua */ }
	out.corrupt_files = { removed: corruptRemoved };
	return out;
}

// Chạy tối đa mỗi `everyMs` (mặc định 24 giờ). Trả về null nếu chưa tới lúc.
function maybeRun({ nowMs, everyMs } = {}) {
	const now = nowMs || Date.now();
	const every = everyMs === undefined ? DAY : everyMs;
	const meta = nodeStore.getEntry('_meta', 'housekeeping');
	if (meta && meta.at && now - Date.parse(meta.at) < every) return null;
	const res = run(now);
	nodeStore.updateNamespace('_meta', (m) => {
		m.housekeeping = { at: new Date(now).toISOString(), removed: Object.values(res).reduce((a, x) => a + (x.removed || 0), 0), detail: res };
		return m;
	});
	return res;
}

module.exports = { RULES, run, maybeRun };
