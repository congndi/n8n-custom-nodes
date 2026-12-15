'use strict';
const fs = require('fs');
const path = require('path');

// Nơi lưu phiên. Có thể đổi bằng biến môi trường FB_SESSIONS_FILE.
const FILE = process.env.FB_SESSIONS_FILE || '/home/node/.n8n/fb-sessions.json';

function loadAllSessions() {
	try {
		const data = JSON.parse(fs.readFileSync(FILE, 'utf8'));
		return data && typeof data === 'object' && !Array.isArray(data) ? data : {};
	} catch (e) {
		if (e.code === 'ENOENT') return {};
		throw new Error('Không đọc được file phiên Facebook (' + FILE + '): ' + e.message);
	}
}

function writeAll(data) {
	fs.mkdirSync(path.dirname(FILE), { recursive: true });
	const tmp = FILE + '.' + process.pid + '.tmp';
	fs.writeFileSync(tmp, JSON.stringify(data, null, 2), { mode: 0o600 });
	fs.renameSync(tmp, FILE);
	try { fs.chmodSync(FILE, 0o600); } catch (e) { /* bỏ qua */ }
}

function loadSessionFor(uid) {
	return loadAllSessions()[uid] || null;
}

// Ghi đè/hợp nhất theo uid.
// Nếu data chứa pageActorId (i_user != c_user), key theo pageActorId.
function saveSessionFor(uid, data) {
	const all = loadAllSessions();
	const previous = all[uid] || null;
	all[uid] = Object.assign({}, previous || {}, data, { uid });
	writeAll(all);
	return { created: !previous, previous };
}

function deleteSessionFor(uid) {
	const all = loadAllSessions();
	if (!all[uid]) return false;
	delete all[uid];
	writeAll(all);
	return true;
}

function listAccounts() {
	return Object.values(loadAllSessions());
}

// Trả về danh sách session là Page (có pageActorId)
function listPageSessions() {
	return listAccounts().filter(s => s.pageActorId);
}

module.exports = { FILE, loadAllSessions, loadSessionFor, saveSessionFor, deleteSessionFor, listAccounts, listPageSessions };
