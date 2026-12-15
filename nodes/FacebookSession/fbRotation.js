'use strict';
// Con trỏ xoay vòng Page giữa các lần chạy workflow. Lưu trong kho chung (nodeStore), namespace "rotation":
// mỗi "tên vòng xoay" (key) một bản ghi, chỉ nhớ ID của Page đã chạy gần nhất.
const fs = require('fs');
const nodeStore = require('./nodeStore');

const NS = 'rotation';
// File cũ (trước khi có kho chung). Chỉ đọc để chép sang đúng MỘT lần, không bị sửa hay xóa.
const legacyFile = () => process.env.FB_ROTATION_FILE || '/home/node/.n8n/fb-rotation.json';
let ready = false;

function ensureReady() {
	if (ready) return;
	const migrated = nodeStore.getNamespace('_migrated', {});
	if (!migrated.rotation) {
		let data = null;
		try {
			data = JSON.parse(fs.readFileSync(legacyFile(), 'utf8'));
		} catch (e) {
			data = null; // không có hoặc hỏng: bỏ qua (nhiều nhất mất một lượt xoay), vẫn đánh dấu để khỏi thử lại
		}
		let n = 0;
		nodeStore.updateNamespace(NS, (m) => {
			if (data && typeof data === 'object') {
				for (const [k, v] of Object.entries(data)) {
					if (v && v.lastPageId && !m[k]) { m[k] = { lastPageId: String(v.lastPageId), movedAt: v.updatedAt || null }; n++; }
				}
			}
			return m;
		});
		nodeStore.updateNamespace('_migrated', (m) => { m.rotation = { from: legacyFile(), found: data !== null, count: n, at: new Date().toISOString() }; return m; });
	}
	ready = true;
}

function readCursor(key) {
	ensureReady();
	const r = nodeStore.getEntry(NS, String(key));
	return r ? { lastPageId: r.lastPageId, updatedAt: r.movedAt || null, lastAccountId: r.lastAccountId || null, pageCursors: r.pageCursors && typeof r.pageCursors === 'object' ? r.pageCursors : {} } : null;
}

function writeCursor(key, lastPageId) {
	ensureReady();
	nodeStore.updateNamespace(NS, (m) => { m[String(key)] = { lastPageId: String(lastPageId), movedAt: new Date().toISOString() }; return m; });
}

// Thứ tự xoay vòng cố định theo ID tăng dần, để thứ tự Facebook trả về thay đổi không làm lệch vòng
function sortIds(ids) {
	return [...new Set(ids.map(String))].sort((a, b) => a.length - b.length || (a < b ? -1 : a > b ? 1 : 0));
}

// Lấy n Page kế tiếp sau lastId (quay vòng). lastId không còn trong danh sách => bắt đầu từ đầu.
function pickRotation(sortedIds, lastId, n) {
	const len = sortedIds.length;
	if (!len) return [];
	const take = Math.min(Math.max(1, Math.floor(n) || 1), len);
	const li = lastId === null || lastId === undefined ? -1 : sortedIds.indexOf(String(lastId));
	const start = li >= 0 ? (li + 1) % len : 0;
	return Array.from({ length: take }, (_, k) => sortedIds[(start + k) % len]);
}

// ---------- Xoay HAI TẦNG (nhiều tài khoản): tài khoản kế tiếp (vòng tròn) -> Page kế tiếp CỦA tài khoản đó (vòng tròn riêng) ----------
// Mỗi tài khoản có tần suất hoạt động ngang nhau (rủi ro bị hạn chế tính theo tài khoản cá nhân), còn Page trong từng tài khoản xoay riêng.
const rotateFrom = (arr, last) => {
	const i = last === null || last === undefined ? -1 : arr.indexOf(String(last));
	const start = i >= 0 ? (i + 1) % arr.length : 0;
	return arr.slice(start).concat(arr.slice(0, start));
};

// cands: [{ id, account }] (id Page duy nhất). Trả về TOÀN BỘ ứng viên theo thứ tự sẽ được dùng, kể từ trạng thái cursor:
// vòng 1 mỗi tài khoản một Page, vòng 2 mỗi tài khoản Page kế tiếp... Nơi gọi lấy n phần tử đầu (n = số Page mỗi lượt, hoặc số Page thử tối đa).
function orderTwoLevel(cands, cursor) {
	const byAcc = new Map();
	for (const c of cands) {
		const a = String(c.account);
		if (!byAcc.has(a)) byAcc.set(a, []);
		byAcc.get(a).push(String(c.id));
	}
	if (!byAcc.size) return [];
	const accounts = rotateFrom(sortIds([...byAcc.keys()]), cursor && cursor.lastAccountId);
	const queues = new Map(accounts.map((a) => [a, rotateFrom(sortIds(byAcc.get(a)), cursor && cursor.pageCursors && cursor.pageCursors[a])]));
	const out = [];
	let left = true;
	while (left) {
		left = false;
		for (const a of accounts) {
			const q = queues.get(a);
			if (q.length) { out.push({ id: q.shift(), account: a }); left = true; }
		}
	}
	return out;
}

// Ghi con trỏ sau một lượt: attempted = các { id, account } ĐÃ THỬ, đúng thứ tự. Giữ nguyên con trỏ của các tài khoản khác.
// lastPageId cũng được ghi để nếu quay lại chế độ một tài khoản thì con trỏ cũ vẫn dùng được.
function advanceTwoLevel(key, attempted) {
	if (!attempted || !attempted.length) return;
	ensureReady();
	nodeStore.updateNamespace(NS, (m) => {
		const prev = m[String(key)] || {};
		const pageCursors = { ...(prev.pageCursors && typeof prev.pageCursors === 'object' ? prev.pageCursors : {}) };
		for (const a of attempted) pageCursors[String(a.account)] = String(a.id);
		const last = attempted[attempted.length - 1];
		m[String(key)] = { lastPageId: String(last.id), lastAccountId: String(last.account), pageCursors, movedAt: new Date().toISOString() };
		return m;
	});
}

module.exports = { readCursor, writeCursor, sortIds, pickRotation, orderTwoLevel, advanceTwoLevel };
