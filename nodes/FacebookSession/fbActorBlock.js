'use strict';
// Kho "TẠM DỪNG NGƯỜI THỰC HIỆN" dùng chung cho đăng bài (khóa = id Page / nick) và tham gia nhóm (khóa = "join:" + id), namespace "actor_block".
// Khi Facebook báo giới hạn / lỗi liên tiếp thì dừng người đó một thời gian thay vì thử lại dồn dập (thử lại làm tình trạng xấu hơn).
//  - Có sẵn thời điểm kết thúc (Facebook ghi "đến 20 tháng 7") thì dừng đến đúng lúc đó (info.untilMs).
//  - Không có thì dừng "hours" giờ; tái phạm trong vòng 14 ngày sau khi hết hạn thì TĂNG GẤP ĐÔI mỗi lần (tối đa x4).
const nodeStore = require('./nodeStore');

const NS = 'actor_block';
const DAY = 86400000;
const REMEMBER_MS = 14 * DAY; // bản ghi đã hết hạn vẫn được giữ chừng này để biết "đây là lần tái phạm thứ mấy"
const MAX_FACTOR = 4;

// info: { reason, code, untilMs }. Trả về thời điểm hết hạn (ISO).
function block(key, hours, info = {}, nowMs = Date.now()) {
	let until = '';
	nodeStore.updateNamespace(NS, (m) => {
		for (const k of Object.keys(m)) if (Date.parse((m[k] || {}).until || 0) + REMEMBER_MS <= nowMs) delete m[k]; // dọn bản ghi quá cũ
		const prev = m[String(key)];
		const prevUntil = prev ? Date.parse(prev.until || 0) : 0;
		let strikes = 1;
		if (prev && prevUntil > nowMs) strikes = Number(prev.strikes) || 1; // đang dừng sẵn: không tính thêm lần tái phạm
		else if (prev && nowMs - prevUntil < REMEMBER_MS) strikes = (Number(prev.strikes) || 1) + 1;
		const factor = Math.min(2 ** (strikes - 1), MAX_FACTOR);
		const ms = info.untilMs ? Math.max(0, info.untilMs - nowMs) : Math.max(0, Number(hours) || 0) * 3600000 * factor;
		until = new Date(nowMs + ms).toISOString();
		m[String(key)] = {
			until, at: new Date(nowMs).toISOString(), strikes,
			...(info.reason ? { reason: String(info.reason).slice(0, 300) } : {}),
			...(info.code !== undefined && info.code !== '' ? { code: info.code } : {}),
		};
		return m;
	});
	return until;
}

// Đang bị dừng thì trả bản ghi, không thì null. Kho lỗi => coi như không bị dừng (không chặn nhầm)
function get(key, nowMs = Date.now()) {
	try {
		const e = nodeStore.getEntry(NS, String(key));
		return e && Date.parse(e.until || 0) > nowMs ? e : null;
	} catch (err) { return null; }
}

function clear(key) {
	try { nodeStore.updateNamespace(NS, (m) => { delete m[String(key)]; return m; }); } catch (e) { /* bỏ qua */ }
}

module.exports = { NS, REMEMBER_MS, MAX_FACTOR, block, get, clear };
