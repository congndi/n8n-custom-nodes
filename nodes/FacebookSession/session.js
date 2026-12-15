'use strict';
const fs = require('fs');
const path = require('path');
const { AsyncLocalStorage } = require('async_hooks');

// Nơi lưu phiên. Có thể đổi bằng biến môi trường FB_SESSIONS_FILE.
const FILE = process.env.FB_SESSIONS_FILE || '/home/node/.n8n/fb-sessions.json';
// Kho riêng cho CRM nhắn tin: nick ở đây KHÔNG bị các workflow Facebook khác (đăng bài, tham gia nhóm…) dùng tới.
const CRM_FILE = process.env.FB_CRM_SESSIONS_FILE || '/home/node/.n8n/crm-fb-sessions.json';
const STORES = { shared: FILE, crm: CRM_FILE };
const current = new AsyncLocalStorage();
const fileNow = () => current.getStore() || FILE;
// Chạy fn với kho phiên đã chọn ('shared' | 'crm'); mọi hàm đọc/ghi phiên bên trong (kể cả việc chạy nền) dùng kho đó.
function runWithStore(store, fn) { return current.run(STORES[store] || FILE, fn); }
const activeStore = () => (fileNow() === CRM_FILE ? 'crm' : 'shared');
const storeOption = (def) => ({
	displayName: 'Kho Phiên',
	name: 'sessionStore',
	type: 'options',
	noDataExpression: true,
	default: def,
	options: [
		{ name: 'Kho chung (các workflow Facebook)', value: 'shared', description: 'fb-sessions.json: dùng cho đăng bài, tham gia nhóm, giữ phiên…' },
		{ name: 'Kho riêng CRM nhắn tin', value: 'crm', description: 'crm-fb-sessions.json: chỉ dùng để nhắn khách từ crm, không bị workflow khác dùng' },
	],
});

function loadAllSessions() {
	try {
		const data = JSON.parse(fs.readFileSync(fileNow(), 'utf8'));
		return data && typeof data === 'object' && !Array.isArray(data) ? data : {};
	} catch (e) {
		if (e.code === 'ENOENT') return {};
		throw new Error('Không đọc được file phiên Facebook (' + fileNow() + '): ' + e.message);
	}
}

function writeAll(data) {
	const file = fileNow();
	fs.mkdirSync(path.dirname(file), { recursive: true });
	const tmp = file + '.' + process.pid + '.tmp';
	fs.writeFileSync(tmp, JSON.stringify(data, null, 2), { mode: 0o600 });
	fs.renameSync(tmp, file);
	try { fs.chmodSync(file, 0o600); } catch (e) { /* bỏ qua */ }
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

module.exports = { FILE, CRM_FILE, runWithStore, activeStore, storeOption, loadAllSessions, loadSessionFor, saveSessionFor, deleteSessionFor, listAccounts, listPageSessions };
