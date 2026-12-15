'use strict';
// Chống gửi yêu cầu tham gia nhóm TRÙNG, dùng kho chung (nodeStore), namespace "join_requests".
// Mỗi bản ghi theo khóa "<page_id>:<group_id>" = lịch sử yêu cầu của Page đó với nhóm đó (đồng thời là nhật ký để kiểm tra).
//
// Quy tắc: không gửi lại nếu Page đó đã từng gửi cho nhóm đó, trừ khi lần trước báo lỗi và đã qua thời gian chờ:
// 24 giờ, rồi 3 ngày, 7 ngày, 30 ngày nếu cùng nhóm đó cứ lỗi liên tiếp (không thử lại dồn dập).
// Ngoài ra khi một Page/nick bị Facebook báo lỗi giới hạn liên tiếp thì TẠM DỪNG cả người đó (blockJoin), thay vì lượt nào cũng thử rồi lỗi.
// Chống "cùng lúc": TRƯỚC khi gửi, ghi dấu "sending" bằng thao tác nguyên tử; lượt chạy khác thấy dấu này sẽ bỏ qua.
const nodeStore = require('./nodeStore');
const actorBlock = require('./fbActorBlock');

const NS = 'join_requests';
const BLOCKING = new Set(['joined', 'pending', 'submitted', 'unknown', 'not_joined', 'needs_answers']);
const SENDING_FRESH_MS = 15 * 60 * 1000; // dấu "sending" mới hơn mức này = lượt khác đang gửi
const ERROR_RETRY_MS = 24 * 3600 * 1000; // lần trước lỗi: chờ đủ 24 giờ mới thử lại (lần đầu)
const ERROR_BACKOFF_MS = [24, 72, 168, 720].map((h) => h * 3600000); // lỗi liên tiếp lần 1, 2, 3, 4 trở đi
const errorWindowMs = (e) => ERROR_BACKOFF_MS[Math.min(Math.max((Number(e.error_count) || 1) - 1, 0), ERROR_BACKOFF_MS.length - 1)];
const MAX_ENTRIES = 20000;

const vnDay = (ms) => new Date(ms + 7 * 3600 * 1000).toISOString().slice(0, 10);
const keyOf = (pageId, groupId) => String(pageId) + ':' + String(groupId);

// Lý do bỏ qua, hoặc '' nếu được phép gửi
function verdict(entry, nowMs) {
	if (!entry) return '';
	const age = nowMs - Date.parse(entry.updated_at || entry.at || 0);
	if (entry.status === 'sending') return age < SENDING_FRESH_MS ? 'skipped_in_progress' : 'skipped_already_requested';
	if (entry.status === 'error') return age < errorWindowMs(entry) ? 'skipped_recent_error' : '';
	return BLOCKING.has(entry.status) ? 'skipped_already_requested' : '';
}

function prune(m) {
	const keys = Object.keys(m);
	if (keys.length <= MAX_ENTRIES) return;
	keys.sort((a, b) => String(m[a].at).localeCompare(String(m[b].at)));
	for (const k of keys.slice(0, keys.length - MAX_ENTRIES)) delete m[k];
}

// page = { id, name }. Trả về { precheck, claim, record } cho runJoins.
function makeGuard(page) {
	const pid = String(page.id);
	const base = (e) => ({ page_id: pid, page_name: page.name || '', group_id: String(e.id), group_name: e.name || '', members: e.members || '', join_type: e.join_type || '' });
	return {
		// Chỉ đọc: dùng cho cả chạy thử
		precheck(e) {
			return verdict(nodeStore.getEntry(NS, keyOf(pid, e.id)), Date.now());
		},
		// Ngay trước khi gửi: kiểm tra + đặt dấu "sending" trong MỘT thao tác nguyên tử
		claim(e) {
			let why = '';
			nodeStore.updateNamespace(NS, (m) => {
				const k = keyOf(pid, e.id);
				why = verdict(m[k], Date.now());
				if (why) return false;
				const now = Date.now();
				const prev = m[k];
				m[k] = { ...base(e), status: 'sending', ...(prev && prev.error_count ? { error_count: prev.error_count } : {}), attempts: (prev && prev.attempts ? prev.attempts : 0) + 1, at: prev && prev.at ? prev.at : new Date(now).toISOString(), updated_at: new Date(now).toISOString(), day: vnDay(now) };
				return m;
			});
			return why;
		},
		// Sau khi có kết quả: ghi trạng thái cuối
		record(e) {
			nodeStore.updateNamespace(NS, (m) => {
				const k = keyOf(pid, e.id);
				const cur = m[k] || { ...base(e), attempts: 1, at: new Date().toISOString() };
				m[k] = {
					...cur,
					status: e.join_status,
					error_count: e.join_status === 'error' ? (Number(cur.error_count) || 0) + 1 : 0,
					state_raw: e.join_state_raw || '',
					has_questions: e.has_membership_questions === undefined ? null : e.has_membership_questions,
					delay_s: e.delay_s === undefined ? null : e.delay_s,
					error: e.error || '',
					updated_at: new Date().toISOString(),
				};
				prune(m);
				return m;
			});
		},
	};
}

// ---------- Tạm dừng cả người thực hiện khi Facebook báo lỗi giới hạn liên tiếp ----------
// Lỗi dạng "A server error field_exception occured" / "bị hạn chế" / "tạm thời" lặp lại ở nhiều nhóm khác nhau là dấu hiệu CẢ tài khoản/Page đang
// bị Facebook giới hạn tham gia nhóm: thử thêm chỉ làm nặng hơn. Lỗi mạng (ECONNRESET, timeout...) KHÔNG tính.
const JOIN_BLOCK_PREFIX = 'join:';
const JOIN_RESTRICT_RE = /field_exception|server error|hạn chế|giới hạn|tạm thời|temporarily|restricted|blocked|spam|too many|try again later|thử lại sau/i;
const isJoinRestriction = (text) => JOIN_RESTRICT_RE.test(String(text || ''));
// entries: các nhóm đã xử lý trong lượt của MỘT người. Từ 2 lỗi dạng giới hạn trở lên thì trả { count, reason }, không thì null
function restrictionSignal(entries) {
	const errs = (entries || []).filter((e) => e && e.join_status === 'error' && isJoinRestriction(e.error));
	return errs.length >= 2 ? { count: errs.length, reason: String(errs[0].error).slice(0, 200) } : null;
}
const blockJoin = (actorId, hours, info = {}, nowMs = Date.now()) => actorBlock.block(JOIN_BLOCK_PREFIX + actorId, hours, info, nowMs);
const getJoinBlock = (actorId, nowMs = Date.now()) => actorBlock.get(JOIN_BLOCK_PREFIX + actorId, nowMs);
const clearJoinBlock = (actorId) => actorBlock.clear(JOIN_BLOCK_PREFIX + actorId);

module.exports = { NS, verdict, makeGuard, keyOf, vnDay, BLOCKING, ERROR_RETRY_MS, ERROR_BACKOFF_MS, errorWindowMs, SENDING_FRESH_MS, JOIN_BLOCK_PREFIX, isJoinRestriction, restrictionSignal, blockJoin, getJoinBlock, clearJoinBlock };
