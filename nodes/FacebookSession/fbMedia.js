'use strict';
// Chọn ảnh cho bài đăng: đọc danh sách link, bỏ trùng, giới hạn số ảnh và (tùy chọn) chọn ngẫu nhiên.
const FB_MAX_IMAGES = 10; // giới hạn của Facebook cho một bài

// Nhận chuỗi (mỗi dòng / cách nhau dấu phẩy) hoặc mảng từ node phía trước. Chỉ giữ link http(s), bỏ trùng, giữ thứ tự.
function parseImageUrls(raw) {
	const arr = Array.isArray(raw) ? raw : String(raw === null || raw === undefined ? '' : raw).split(/[\n,]/);
	const out = [];
	const seen = new Set();
	for (const x of arr) {
		const u = String(x === null || x === undefined ? '' : x).trim();
		if (!/^https?:\/\//i.test(u) || seen.has(u)) continue;
		seen.add(u);
		out.push(u);
	}
	return out;
}

// 0 = không giới hạn (dùng tất cả); còn lại bị chặn trên ở 10
function normalizeMaxImages(v) {
	const n = Math.floor(Number(v));
	return Number.isFinite(n) && n > 0 ? Math.min(n, FB_MAX_IMAGES) : 0;
}

// Danh sách dài hơn giới hạn thì chỉ lấy đúng `max` ảnh: ngẫu nhiên (random) hoặc từ đầu danh sách. Ngắn hơn thì giữ nguyên thứ tự.
function pickImages(pool, { max = 0, random = false, rng = Math.random } = {}) {
	const limit = normalizeMaxImages(max);
	if (!limit || pool.length <= limit) return pool.slice();
	if (!random) return pool.slice(0, limit);
	const a = pool.slice();
	for (let i = 0; i < limit; i++) { // xáo trộn từng phần (Fisher–Yates): chỉ cần `limit` phần tử đầu
		const j = i + Math.floor(rng() * (a.length - i));
		[a[i], a[j]] = [a[j], a[i]];
	}
	return a.slice(0, limit);
}

const tooManyMessage = (n) => 'Có ' + n + ' link ảnh nhưng Facebook chỉ nhận tối đa ' + FB_MAX_IMAGES + ' ảnh mỗi bài. Hãy đặt "Số Ảnh Tối Đa Mỗi Bài" từ 1 đến ' + FB_MAX_IMAGES + ' (bật "Chọn Ngẫu Nhiên Ảnh" nếu muốn mỗi lần một bộ ảnh khác).';

module.exports = { FB_MAX_IMAGES, parseImageUrls, normalizeMaxImages, pickImages, tooManyMessage };
