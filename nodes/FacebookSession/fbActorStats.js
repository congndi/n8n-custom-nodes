'use strict';
// Số liệu nhẹ theo từng người thực hiện (nick cá nhân / Page), namespace "actor_stats", để báo cáo ngày có thể nói
// "tài khoản này có bao nhiêu Page, đang ở bao nhiêu nhóm". Chỉ ghi lại con số các node đã tự lấy được khi chạy.
//   groups: số nhóm người đó đang là thành viên (lấy từ danh sách nhóm lúc đăng bài, kể cả chạy thử)
const nodeStore = require('./nodeStore');

const NS = 'actor_stats';
const MAX_ENTRIES = 3000;

// kind: 'personal' | 'page'. account: UID nick quản lý (với Page)
function record(actorId, { groups, kind, account }, nowMs = Date.now()) {
	if (!actorId || !Number.isFinite(Number(groups))) return;
	nodeStore.updateNamespace(NS, (m) => {
		m[String(actorId)] = { groups: Math.max(0, Math.floor(Number(groups))), kind: kind === 'personal' ? 'personal' : 'page', ...(account ? { account: String(account) } : {}), at: new Date(nowMs).toISOString() };
		const keys = Object.keys(m);
		if (keys.length > MAX_ENTRIES) { keys.sort((a, b) => String(m[a].at).localeCompare(String(m[b].at))); for (const k of keys.slice(0, keys.length - MAX_ENTRIES)) delete m[k]; }
		return m;
	});
}

function readAll() {
	try { return nodeStore.getNamespace(NS, {}); } catch (e) { return {}; }
}

module.exports = { NS, record, readAll };
