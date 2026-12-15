'use strict';
// GIỚI HẠN THEO NGÀY (cửa sổ TRƯỢT 24 giờ) cho hành động có rủi ro bị Facebook hạn chế: tham gia nhóm ('join') và đăng bài vào nhóm ('post').
// Hai tầng, dùng chung mọi workflow cùng loại hành động (wf2 Page + wf2 cá nhân dùng chung bộ đếm 'join'; wf3 + wf4 dùng chung bộ đếm 'post'):
//   - theo NGƯỜI THỰC HIỆN: mỗi Page hoặc mỗi tài khoản cá nhân
//   - theo TÀI KHOẢN ĐĂNG NHẬP: mọi Page do cùng một tài khoản quản lý cộng dồn vào tài khoản đó (vì cookie của tài khoản đó là thứ thực hiện hành động)
// Cap = 0 nghĩa là KHÔNG giới hạn (mặc định), nên node cũ chạy y như trước. Chỉ chạy THẬT mới ghi số đếm; chạy thử chỉ đọc.
const nodeStore = require('./nodeStore');

const NS = 'daily_counter';
const WINDOW_MS = 24 * 3600 * 1000;
const keyActor = (action, actorId) => action + '|actor|' + String(actorId);
const keyAccount = (action, uid) => action + '|acct|' + String(uid);

function usedOf(key, now) {
	let e;
	try { e = nodeStore.getEntry(NS, key); } catch (err) { e = null; } // kho lỗi: coi như chưa dùng (không chặn nhầm)
	return (Array.isArray(e) ? e : []).filter((x) => x && now - Number(x.t) < WINDOW_MS && Number(x.t) <= now + 60000).reduce((n, x) => n + (Number(x.n) || 0), 0);
}

// Còn được dùng bao nhiêu? remaining = Infinity khi không đặt giới hạn nào.
function readQuota({ action, actorId, accountUid, capActor = 0, capAccount = 0, now = Date.now() }) {
	const usedActor = capActor > 0 || capAccount > 0 ? usedOf(keyActor(action, actorId), now) : 0;
	const usedAccount = accountUid && (capActor > 0 || capAccount > 0) ? usedOf(keyAccount(action, accountUid), now) : 0;
	let remaining = Infinity;
	let limitedBy = null;
	if (capActor > 0) { const r = capActor - usedActor; if (r < remaining) { remaining = r; limitedBy = 'actor'; } }
	if (capAccount > 0 && accountUid) { const r = capAccount - usedAccount; if (r < remaining) { remaining = r; limitedBy = 'account'; } }
	return { remaining: remaining === Infinity ? Infinity : Math.max(0, remaining), limitedBy, usedActor, usedAccount, capActor, capAccount };
}

// Ghi n hành động vừa làm cho cả người thực hiện lẫn tài khoản đăng nhập. Tự bỏ bản ghi quá 24 giờ.
function addUsage({ action, actorId, accountUid, n, now = Date.now() }) {
	const add = Math.floor(Number(n) || 0);
	if (add <= 0) return;
	try {
		nodeStore.updateNamespace(NS, (m) => {
			for (const k of Object.keys(m)) { m[k] = (Array.isArray(m[k]) ? m[k] : []).filter((x) => x && now - Number(x.t) < WINDOW_MS); if (!m[k].length) delete m[k]; }
			const push = (key) => { (m[key] = m[key] || []).push({ t: now, n: add }); };
			push(keyActor(action, actorId));
			if (accountUid) push(keyAccount(action, accountUid));
			return m;
		});
	} catch (err) { /* không ghi được số đếm thì thôi, không làm hỏng việc chính */ }
}

module.exports = { NS, WINDOW_MS, readQuota, addUsage, usedOf, keyActor, keyAccount };
