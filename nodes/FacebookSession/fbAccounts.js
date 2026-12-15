'use strict';
// Dùng chung cho các node: các giá trị đặc biệt trong ô "Tài Khoản", nhận diện tài khoản cá nhân và tài khoản đã chết.
const { loadAllSessions, loadSessionFor, deleteSessionFor } = require('./session');

// "Tất cả tài khoản cá nhân đã lưu" (Danh Sách Fanpage Admin, Kiểm Tra Phiên, Giữ Phiên)
const ALL_ACCOUNTS = '__all__';
// "Theo từng Page": tài khoản lấy từ item đầu vào (trường account_uid do Danh Sách Fanpage Admin tạo ra)
const FROM_INPUT = '__fromInput__';
// Kết quả kiểm tra phiên (Giữ Phiên ghi vào lastCheck) cho thấy tài khoản không dùng được
const DEAD_STATUSES = ['expired', 'checkpoint', 'mismatch'];

const idOrder = (a, b) => a.length - b.length || (a < b ? -1 : a > b ? 1 : 0);

function isDeadSession(s) {
	const st = s && s.lastCheck && s.lastCheck.status;
	return DEAD_STATUSES.includes(st);
}

// Các tài khoản CÁ NHÂN đã lưu cookie (bỏ phiên của Page: phiên Page tự cập nhật theo nick cá nhân), thứ tự cố định theo UID
function personalAccountIds() {
	return Object.entries(loadAllSessions())
		.filter(([, v]) => v && !v.pageActorId && v.cookie)
		.map(([k]) => String(k))
		.sort(idOrder);
}

// Tài khoản có dùng được cho lượt chạy này không: có phiên và chưa bị đánh dấu chết
function accountUsable(uid) {
	const s = uid ? loadSessionFor(uid) : null;
	if (!s || !s.cookie) return { ok: false, reason: 'chưa có phiên' };
	if (isDeadSession(s)) return { ok: false, reason: 'đã chết (' + s.lastCheck.status + ')' };
	return { ok: true, session: s };
}

// Nghỉ giữa hai tài khoản để không dồn nhiều yêu cầu tới Facebook cùng lúc
const accountGapMs = () => {
	const v = process.env.FB_ACCOUNT_GAP_MS !== undefined ? process.env.FB_ACCOUNT_GAP_MS : process.env.FB_KEEPALIVE_GAP_MS;
	return Number(v !== undefined ? v : 2500);
};

// Facebook trả hai lỗi này khi tài khoản KHÔNG được phép hành động với tư cách Page (thiếu quyền / sai vai trò), hoặc lỗi phía họ
const ACTOR_ERROR_RE = /field_exception|missing_required_variable_value/i;
const actorErrorHint = (accountName) => ' (có thể ' + (accountName ? 'nick ' + accountName : 'nick đang dùng') + ' chỉ có quyền Meta Business Suite hoặc không đủ quyền với tư cách Page này)';

// Lỗi khi tham gia nhóm bằng QUYỀN CÁ NHÂN (không liên quan Page / Meta Business Suite)
const personalErrorHint = (accountName) => ' (có thể ' + (accountName ? 'nick ' + accountName : 'nick đang dùng') + ' đang bị Facebook hạn chế tham gia nhóm, hoặc phiên chưa dùng được: kiểm tra bằng Giữ Phiên)';

// Danh sách UID ưu tiên: mỗi dòng/phẩy một UID, bỏ trùng và giá trị không phải UID
// Danh sách UID từ ô "chọn nhiều" (mảng) hoặc chuỗi/biểu thức (mỗi dòng/phẩy một UID): bỏ trùng và giá trị không phải UID
function parseAccountList(raw) {
	return parseAccountPriority(Array.isArray(raw) ? raw.join(',') : raw);
}

function parseAccountPriority(raw) {
	return [...new Set(String(raw === null || raw === undefined ? '' : raw).split(/[\s,;]+/).map((x) => x.trim()).filter((x) => /^\d{5,}$/.test(x)))];
}

// Con trỏ xoay vòng nhắc tới một tài khoản (pageCursors[uid], lastAccountId). Dọn (hoặc chỉ đếm khi dryRun). Lỗi kho không được chặn việc gỡ tài khoản.
function cleanRotationFor(uid, dryRun) {
	const nodeStore = require('./nodeStore');
	let n = 0;
	const visit = (m) => {
		for (const k of Object.keys(m)) {
			const e = m[k];
			if (!e || typeof e !== 'object') continue;
			let touched = false;
			if (e.pageCursors && typeof e.pageCursors === 'object' && e.pageCursors[uid] !== undefined) { if (!dryRun) delete e.pageCursors[uid]; touched = true; }
			if (String(e.lastAccountId) === uid) { if (!dryRun) e.lastAccountId = null; touched = true; }
			if (touched) n++;
		}
		return m;
	};
	if (dryRun) visit(nodeStore.getNamespace('rotation', {}));
	else nodeStore.updateNamespace('rotation', visit);
	return n;
}

// Gỡ một tài khoản khỏi n8n: phiên cá nhân + MỌI phiên Page sinh ra từ tài khoản đó (cùng mang cookie của nick) + con trỏ xoay vòng của nick.
// Chọn nhầm phiên của một Page thì chỉ xóa đúng phiên đó. Lịch sử đăng bài / tham gia nhóm (theo Page) được giữ nguyên. dryRun = chỉ liệt kê.
function removeAccount(uid, { dryRun = false } = {}) {
	uid = String(uid);
	const all = loadAllSessions();
	const s = all[uid];
	if (!s) return { found: false };
	const isPage = !!s.pageActorId;
	const pageSessions = isPage ? [] : Object.entries(all).filter(([, v]) => v && v.pageActorId && String(v.personalUid) === uid).map(([k, v]) => ({ id: k, name: v.name || '' }));
	let rotationRecords = 0;
	let rotationWarning;
	if (!isPage) {
		try { rotationRecords = cleanRotationFor(uid, dryRun); } catch (e) { rotationWarning = 'Không dọn được con trỏ xoay vòng (' + e.message + '); tài khoản vẫn được gỡ.'; }
	}
	if (!dryRun) {
		for (const p of pageSessions) deleteSessionFor(p.id);
		deleteSessionFor(uid);
	}
	return { found: true, name: s.name || '', is_page: isPage, page_sessions: pageSessions, rotation_records: rotationRecords, rotation_warning: rotationWarning };
}

module.exports = { parseAccountList, removeAccount, ALL_ACCOUNTS, FROM_INPUT, DEAD_STATUSES, ACTOR_ERROR_RE, isDeadSession, personalAccountIds, accountUsable, accountGapMs, actorErrorHint, personalErrorHint, parseAccountPriority };
