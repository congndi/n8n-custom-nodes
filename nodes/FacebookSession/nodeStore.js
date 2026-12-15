'use strict';
// KHO DỮ LIỆU DÙNG CHUNG cho các node Facebook: MỘT file JSON dễ đọc (fb-node-data.json) nằm ngay trong thư mục node,
// nên copy cả thư mục sang n8n khác là dùng được ngay. (Cùng quy ước với nodeStore.js bên node Zalo.)
//
// Cách dùng: mỗi tính năng tự đặt 1 "namespace" riêng và lưu bên trong đó bất kỳ cấu trúc nào nó cần.
// Thêm trường mới lúc nào cũng được, không phải khai báo cột trước (vì là JSON).
//   getNamespace('join_requests')                  -> bản sao dữ liệu của namespace ({} nếu chưa có)
//   setNamespace('join_requests', {...})           -> ghi đè cả namespace
//   updateNamespace('join_requests', (data) => {   -> đọc-sửa-ghi NGUYÊN TỬ (đồng bộ, không xen kẽ với execution khác)
//       data[key] = {...}; return data;            //    return false = không ghi gì
//   })
//   getEntry('join_requests', key)                 -> chỉ lấy 1 khóa trong namespace
//
// Mở file lên là thấy từng namespace tách bạch; với namespace dạng "bảng" (khóa -> bản ghi) mỗi bản ghi nằm trên MỘT dòng,
// nên lọc nhanh bằng grep được, ví dụ: grep '"status":"joined"' fb-node-data.json
//
// An toàn: ghi qua file tạm rồi đổi tên (không bao giờ ghi dở dang), luôn giữ bản sao .bak của lần ghi trước,
// file hỏng thì tự đọc từ .bak. Chỉ hỗ trợ MỘT tiến trình n8n ghi cùng lúc (n8n bản thường / một container).
const fs = require('fs');
const path = require('path');

const file = () => process.env.FB_NODE_DATA_FILE || path.join(__dirname, 'fb-node-data.json');
const bakFile = () => file() + '.bak';

const clone = (v) => (v === undefined ? v : JSON.parse(JSON.stringify(v)));

function checkName(name) {
	if (typeof name !== 'string' || !/^[A-Za-z0-9_\-]{1,60}$/.test(name)) throw new Error('Tên namespace không hợp lệ: ' + name);
}

function parseFile(f) {
	const text = fs.readFileSync(f, 'utf8');
	if (!text.trim()) return {};
	const v = JSON.parse(text);
	if (!v || typeof v !== 'object' || Array.isArray(v)) throw new Error('nội dung không phải một đối tượng JSON');
	return v;
}

let warnedCorrupt = false;

// Trả về { data, ok } — ok=false nghĩa là file chính hỏng và đã phải đọc từ bản .bak
function readAll() {
	const f = file();
	try {
		return { data: parseFile(f), ok: true };
	} catch (e) {
		if (e.code === 'ENOENT') return { data: {}, ok: true };
		// Lỗi hệ thống (quyền, đường dẫn không phải thư mục...) khác với file hỏng nội dung: báo đúng nguyên nhân
		if (e.code) throw new Error('Không đọc được kho dữ liệu (' + f + '): ' + e.message);
		// File chính hỏng nội dung: giữ lại một bản để điều tra rồi thử bản dự phòng
		if (!warnedCorrupt) {
			warnedCorrupt = true;
			try { fs.copyFileSync(f, f + '.corrupt-' + Date.now()); } catch (e2) { /* bỏ qua */ }
		}
		try {
			return { data: parseFile(bakFile()), ok: false };
		} catch (e3) {
			throw new Error('Kho dữ liệu hỏng và không đọc được bản dự phòng (' + f + '): ' + e.message + '. Sửa hoặc đổi tên file này rồi chạy lại.');
		}
	}
}

// Mỗi namespace dạng "bảng" (khóa -> bản ghi) in mỗi bản ghi trên một dòng; các dạng khác in JSON thụt lề bình thường.
function serialize(data) {
	const names = Object.keys(data);
	if (!names.length) return '{}\n';
	const parts = names.map((ns) => {
		const v = data[ns];
		const isTable = v && typeof v === 'object' && !Array.isArray(v) && Object.keys(v).length > 0 &&
			Object.values(v).every((x) => x && typeof x === 'object' && !Array.isArray(x));
		if (isTable) {
			const rows = Object.keys(v).map((k) => '    ' + JSON.stringify(k) + ': ' + JSON.stringify(v[k]));
			return '  ' + JSON.stringify(ns) + ': {\n' + rows.join(',\n') + '\n  }';
		}
		return '  ' + JSON.stringify(ns) + ': ' + JSON.stringify(v, null, 2).replace(/\n/g, '\n  ');
	});
	return '{\n' + parts.join(',\n') + '\n}\n';
}

function writeAll(data, currentIsValid) {
	const f = file();
	try {
		fs.mkdirSync(path.dirname(f), { recursive: true });
		// Bản sao lưu của lần ghi trước (chỉ khi bản hiện tại đọc được, để không chép đè bản tốt bằng bản hỏng)
		if (fs.existsSync(f)) {
			let good = currentIsValid;
			if (good === undefined) { try { parseFile(f); good = true; } catch (e) { good = false; } }
			if (good) fs.copyFileSync(f, bakFile());
		}
		const tmp = f + '.' + process.pid + '.tmp';
		fs.writeFileSync(tmp, serialize(data), { mode: 0o600 });
		fs.renameSync(tmp, f);
		try { fs.chmodSync(f, 0o600); } catch (e) { /* bỏ qua */ }
	} catch (e) {
		throw new Error('Không ghi được kho dữ liệu (' + f + '): ' + e.message + '. Kiểm tra quyền ghi của thư mục node.');
	}
}

function getNamespace(name, fallback) {
	checkName(name);
	const v = readAll().data[name];
	return v === undefined ? (fallback === undefined ? {} : clone(fallback)) : clone(v);
}

function getEntry(name, key) {
	checkName(name);
	const ns = readAll().data[name];
	return ns && typeof ns === 'object' && ns[key] !== undefined ? clone(ns[key]) : null;
}

function setNamespace(name, value) {
	checkName(name);
	const { data, ok } = readAll();
	data[name] = clone(value);
	writeAll(data, ok);
}

// Đọc-sửa-ghi nguyên tử. fn nhận bản sao của namespace; trả về giá trị mới, hoặc undefined (dùng chính bản đã sửa),
// hoặc false (không ghi gì). Trả về giá trị mới đã ghi (null nếu không ghi).
function updateNamespace(name, fn, fallback) {
	checkName(name);
	const { data, ok } = readAll();
	const cur = data[name] === undefined ? (fallback === undefined ? {} : clone(fallback)) : clone(data[name]);
	const res = fn(cur);
	if (res === false) return null;
	data[name] = res === undefined ? cur : clone(res);
	writeAll(data, ok);
	return clone(data[name]);
}

function deleteNamespace(name) {
	checkName(name);
	const { data, ok } = readAll();
	if (data[name] === undefined) return false;
	delete data[name];
	writeAll(data, ok);
	return true;
}

function listNamespaces() {
	const data = readAll().data;
	return Object.keys(data).map((n) => ({ name: n, entries: data[n] && typeof data[n] === 'object' ? Object.keys(data[n]).length : 1 }));
}

module.exports = { file, getNamespace, getEntry, setNamespace, updateNamespace, deleteNamespace, listNamespaces, serialize };
