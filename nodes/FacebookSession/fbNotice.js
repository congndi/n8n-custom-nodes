'use strict';
// KHUÔN THÔNG BÁO TELEGRAM ĐĂNG NHẬP — dùng chung cho Facebook và Zalo (mô-đun tự đứng, không phụ thuộc gì: chép nguyên tệp này sang gói node Zalo là dùng được).
// Gửi bằng parse_mode = "HTML": chỉ tiêu đề và nhãn in đậm (<b>), mọi giá trị là chữ thường (không có kiểu code bấm-để-copy). Giá trị động đều được thoát (& < >) nên tên có ký tự lạ cũng không làm hỏng tin.
//
//   <b>✅ FACEBOOK · ĐĂNG NHẬP MỚI</b>
//
//   👤 Tài khoản: Thế Long Nguyễn · 100004721498505
//   🌐 Nền tảng: Facebook
//   🔑 Phương thức: Extension Chrome (gửi tay)
//   📌 Trạng thái: Ghi mới
//
//   📱 Thông tin thiết bị                       <- chỉ hiện khi có dữ liệu thiết bị
//   • Thiết bị / Trình duyệt / IP (chú thích IP nằm trong ngoặc, chữ thường) / Ngôn ngữ-múi giờ / Vị trí   (dòng nào không có thì bỏ)
//
//   ⏰ Thời gian: 11:58 - 11/11/2026
//   📄 Ghi chú: 16 cookie · 25 Page · Lần lưu trước: 11:47 - 11/11/2026   <- các ghi chú ngắn nối bằng " · " trên MỘT dòng; cảnh báo/việc cần làm (extra) xuống dòng riêng
//   ⏳ Cookie đăng nhập hạn: 11/11/2027 (còn 364 ngày)
//   🧩 Extension version: 1.9.0                 <- HOẶC "Custom Node version: 2.0.0" (xem versionLine)

const NODE_VERSION = '2.23.0'; // phiên bản gói node tùy chỉnh (tăng mỗi lần có thay đổi lớn)

const EVENTS = {
	new: { icon: '✅', title: 'Đăng nhập mới' },
	replaced: { icon: '🔄', title: 'Thay thế phiên' },
	refreshed: { icon: '♻️', title: 'Cập nhật phiên' },
	resent: { icon: '📥', title: 'Gửi lại phiên' },
	recovered: { icon: '🛠️', title: 'Sửa lỗi phiên' },
	alert: { icon: '🚨', title: 'Phiên cần xử lý' },
	back_alive: { icon: '👍', title: 'Phiên đã hoạt động lại' },
	check_bad: { icon: '⚠️', title: 'Kiểm tra phiên: có vấn đề' },
	pages: { icon: '🏢', title: 'Làm mới phiên các Page' },
	removed: { icon: '🗑️', title: 'Đã gỡ tài khoản' },
};

const VIA = {
	extension: 'Extension Chrome (gửi tay)',
	extension_auto: 'Extension Chrome (gửi tự động)',
	keepalive: 'Giữ phiên tự động (workflow)',
	check: 'Kiểm tra phiên (chạy tay)',
	pages: 'Làm mới Page (chạy tay)',
	remove: 'Gỡ tài khoản (chạy tay)',
	qr: 'Quét mã QR',
	manual: 'Nhập phiên thủ công',
};

// Telegram TỰ BIẾN địa chỉ IP và tên miền thành liên kết xanh. Chèn ký tự rộng-bằng-không (U+200B) sau mỗi dấu chấm để chúng hiện là chữ thường (nhìn y hệt, nhưng không còn là liên kết và không bấm-để-copy).
const ZWSP = '\u200B';
const unlink = (t) => t
	.replace(/\b(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})\b/g, '$1.' + ZWSP + '$2.' + ZWSP + '$3.' + ZWSP + '$4')
	.replace(/\b([a-z0-9-]+)\.(com|net|org|vn|io|me|app|dev|info|co)\b/gi, '$1.' + ZWSP + '$2');
const esc = (v) => unlink(String(v === null || v === undefined ? '' : v).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;'));
const bold = (v) => '<b>' + esc(v) + '</b>';
const dot = (n) => String(Math.round(Number(n) || 0)).replace(/\B(?=(\d{3})+(?!\d))/g, '.'); // 1250 -> 1.250 (kiểu Việt Nam)
const p2 = (n) => String(n).padStart(2, '0');
const vn = (v) => { const t = typeof v === 'number' ? v : Date.parse(v); return Number.isFinite(t) ? new Date(t + 7 * 3600 * 1000) : null; };

// "11:58 - 11/11/2026" (giờ Việt Nam, GMT+7). Nhận ISO hoặc mili-giây.
function vnClock(v) {
	const d = vn(v);
	return d ? p2(d.getUTCHours()) + ':' + p2(d.getUTCMinutes()) + ' - ' + p2(d.getUTCDate()) + '/' + p2(d.getUTCMonth() + 1) + '/' + d.getUTCFullYear() : '';
}
function vnDay(v) {
	const d = vn(v);
	return d ? p2(d.getUTCDate()) + '/' + p2(d.getUTCMonth() + 1) + '/' + d.getUTCFullYear() : '';
}

// Từ hệ điều hành (kết quả đọc User-Agent) suy ra loại thiết bị. Không biết được tên model máy.
function deviceLabel(os) {
	const s = String(os || '');
	if (!s) return '';
	if (/^iOS/.test(s)) return 'iPhone / iPad (iOS)';
	if (/^Android/.test(s)) return 'Điện thoại Android';
	if (/ChromeOS/.test(s)) return 'Chromebook';
	if (/^Windows/.test(s)) return 'Máy tính Windows';
	if (/^macOS/.test(s)) return 'Máy tính macOS';
	if (/^Linux/.test(s)) return 'Máy tính Linux';
	return s;
}

// Dòng phiên bản: HOẶC phiên bản extension (khi phiên do extension gửi và có số phiên bản), HOẶC phiên bản node tùy chỉnh.
function versionLine({ extVersion, viaExtension } = {}) {
	if (viaExtension && extVersion) return '🧩 ' + bold('Extension version:') + ' ' + esc(extVersion);
	return '🧩 ' + bold('Custom Node version:') + ' ' + esc(NODE_VERSION);
}

// opts:
//   platform: 'Facebook' | 'Zalo'            event: khóa trong EVENTS (hoặc truyền icon + title)
//   method: khóa trong VIA hoặc chuỗi tự do   status: câu ngắn cho "Trạng thái"
//   name, uid                                device: { os, browser, ip, ipNote, locale, timezone, location, deviceName }
//   atMs: thời điểm sự kiện (mặc định bây giờ)  notes: mảng ghi chú NGẮN, nối bằng " · " thành MỘT dòng "Ghi chú:"   extra: mảng dòng riêng (⚠️ cảnh báo, 👉 việc cần làm, ℹ️ lưu ý, • danh sách) đặt ngay dưới dòng ghi chú
//   expiry: { iso, nowMs } hoặc { session: true }   extVersion + viaExtension: xem versionLine
function formatLoginNotice(opts) {
	const o = opts || {};
	const platform = o.platform || 'Facebook';
	const ev = EVENTS[o.event] || { icon: o.icon || 'ℹ️', title: o.title || String(o.event || 'Thông báo') };
	const title = String(o.title || ev.title).toLocaleUpperCase('vi-VN');
	const lines = [bold((o.icon || ev.icon) + ' ' + platform.toLocaleUpperCase('vi-VN') + ' · ' + title), ''];
	const who = [o.name, o.uid].filter(Boolean).join(' · ');
	lines.push('👤 ' + bold('Tài khoản:') + ' ' + esc(who || 'Không rõ'));
	lines.push('🌐 ' + bold('Nền tảng:') + ' ' + esc(platform));
	lines.push('🔑 ' + bold('Phương thức:') + ' ' + esc(VIA[o.method] || o.method || 'Không rõ'));
	lines.push('📌 ' + bold('Trạng thái:') + ' ' + esc(o.status || ev.title));

	const d = o.device || {};
	const dev = [];
	const devName = d.deviceName || deviceLabel(d.os);
	if (devName) dev.push('• Thiết bị: ' + esc(devName));
	if (d.browser) dev.push('• Trình duyệt: ' + esc(d.browser));
	if (d.ip) dev.push('• IP: ' + esc(d.ip) + (d.ipNote ? ' (' + esc(d.ipNote) + ')' : '')); // phần sau IP chỉ là chú thích: chữ thường trong ngoặc, không nhấn mạnh
	else if (d.ipNote) dev.push('• IP: ' + esc(d.ipNote));
	const lt = [d.locale, d.timezone].filter(Boolean).join(' · ');
	if (lt) dev.push('• Ngôn ngữ / múi giờ: ' + esc(lt));
	if (d.location) dev.push('• Vị trí: ' + esc(d.location));
	if (dev.length) lines.push('', '📱 ' + bold('Thông tin thiết bị'), ...dev);

	lines.push('');
	lines.push('⏰ ' + bold('Thời gian:') + ' ' + esc(vnClock(o.atMs === undefined ? Date.now() : o.atMs)));
	const clean = (arr) => (arr || []).map((n) => String(n === null || n === undefined ? '' : n).trim()).filter(Boolean);
	const notes = clean(o.notes);
	if (notes.length) lines.push('📄 ' + bold('Ghi chú:') + ' ' + esc(notes.join(' · ')));
	clean(o.extra).forEach((e) => lines.push(esc(e)));
	const ex = o.expiry;
	if (ex && ex.iso) {
		const left = Math.floor((Date.parse(ex.iso) - (ex.nowMs === undefined ? Date.now() : ex.nowMs)) / 86400000);
		lines.push('⏳ ' + bold('Cookie đăng nhập hạn:') + ' ' + esc(vnDay(ex.iso)) + (left >= 0 ? ' (còn ' + left + ' ngày)' : ' (ĐÃ QUÁ HẠN)'));
	} else if (ex && ex.session) {
		lines.push('⏳ ' + bold('Cookie đăng nhập:') + ' cookie phiên (không có hạn ghi sẵn)');
	}
	lines.push(versionLine({ extVersion: o.extVersion, viaExtension: o.viaExtension }));

	// Telegram giới hạn 4096 ký tự: cắt theo DÒNG (không cắt giữa thẻ HTML)
	const LIMIT = 3900;
	let text = lines.join('\n');
	if (text.length > LIMIT) {
		const keep = [];
		let len = 0;
		for (const l of lines) { if (len + l.length + 1 > LIMIT - 30) break; keep.push(l); len += l.length + 1; }
		text = keep.join('\n') + '\n…(đã cắt bớt)';
	}
	return text;
}

// ======================= TIN ĐĂNG BÀI NHÓM (cùng khuôn với tin đăng nhập) =======================
//   ✅ FACEBOOK · ĐĂNG BÀI NHÓM
//   👤 Tài khoản / 🏢 Page / 🌐 Nền tảng / 🔑 Workflow (hyperlink tên workflow hiện tại, mở lần chạy) / 📌 Trạng thái
//   📝 Thông tin bài: • ID bài (mongo) · • ID bài (nhóm chính): <hyperlink tới bài> (7 ảnh | kèm link video | chỉ chữ ...)
//   👥 Nhóm đã đăng (N): ★ nhóm chính, • các nhóm phụ — tên nhóm là hyperlink mở trang nhóm
//   ⏰ Thời gian / 📄 Ghi chú / 🧩 phiên bản
const escAttr = (u) => String(u).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
const isHttpUrl = (u) => /^https?:\/\/[^\s<>"]+$/i.test(String(u || '').trim());
// Hyperlink HTML; url không hợp lệ thì chỉ hiện chữ
const link = (text, url) => (isHttpUrl(url) ? '<a href="' + escAttr(String(url).trim()) + '">' + esc(text) + '</a>' : esc(text));
const groupUrl = (id) => 'https://www.facebook.com/groups/' + id;
const postUrl = (groupId, postId) => 'https://www.facebook.com/groups/' + groupId + '/permalink/' + postId + '/';
const shortErr = (m) => String(m === undefined || m === null || m === '' ? 'lỗi' : m).replace(/\s*Snippet:[\s\S]*$/, '').replace(/\s+/g, ' ').trim().slice(0, 240) || 'lỗi';
const COOKIE_ERR = /cookie|fb_dtsg|token|đăng nhập|login|HTTP 400|checkpoint|phiên/i;
// Lý do một nhóm bị LOẠI TRƯỚC KHI ĐĂNG (không phải lỗi, chưa hề thử đăng): để nhóm chưa ai đăng được ưu tiên
const SKIP_LABEL = { cooldown: 'đang nghỉ', group_busy: 'vừa có Page/nick khác đăng bài (nghỉ nhóm)', filtered: 'không khớp từ khóa', already_posted: 'đã đăng bài này', posted_by_other: 'Page/nick khác đã đăng bài này (bỏ qua, chọn nhóm khác)', in_progress: 'lượt khác đang đăng', recent_error: 'vừa lỗi (chờ rồi thử lại)', blocked: 'Facebook không cho đăng (nghỉ dài)' };

// Mô tả loại bài trong ngoặc: 7 ảnh | 1 ảnh | kèm link video | 2 link video | 7 ảnh + link video | chỉ chữ
function mediaText(images, videos) {
	const i = Number(images) || 0;
	const v = Number(videos) || 0;
	const vt = v > 1 ? v + ' link video' : 'link video';
	if (i && v) return i + ' ảnh + ' + vt;
	if (i) return i + ' ảnh';
	if (v) return v > 1 ? v + ' link video' : 'kèm link video';
	return 'chỉ chữ';
}

// o: { platform, results (các dòng kết quả của từng Page), queue, rotation, failures: [chuỗi], workflow: { name, url }, postLabel, videoCount, account: { name, uid }, atMs, durationMs, limit }
// Trả về MẢNG tin (thường 1; nhiều hơn khi quá giới hạn Telegram — tách theo dòng, mỗi tin tự đủ thẻ HTML).
function formatPostNotice(o) {
	const platform = o.platform || 'Facebook';
	const results = (o.results || []).filter((r) => r && typeof r === 'object' && r.status);
	const ACT = ['posted', 'pending_approval', 'unknown', 'dry_run'];
	const act = results.filter((r) => ACT.includes(r.status));
	const errs = results.filter((r) => r.status === 'error' || r.status === 'page_error');
	const idle = results.filter((r) => r.status === 'no_eligible_groups');
	const failures = (o.failures || []).filter(Boolean);
	const queue = o.queue || null;
	const rot = o.rotation || null;
	const sum = (arr) => arr.reduce((n, r) => n + (Number(r.groups_count) || 0), 0);
	const dry = results.some((r) => r.dry_run === true || r.status === 'dry_run') || !!(queue && queue.dry_run);
	const complete = !!(queue && queue.post_complete && !queue.dry_run);
	const postedG = sum(act.filter((r) => r.status === 'posted' || r.status === 'unknown'));
	const pendingG = sum(act.filter((r) => r.status === 'pending_approval'));
	const dryG = sum(act.filter((r) => r.status === 'dry_run'));
	const okStatus = postedG ? 'Đã đăng · ' + postedG + ' nhóm' + (pendingG ? ' · ' + pendingG + ' nhóm chờ duyệt' : '') : pendingG ? 'Chờ admin duyệt · ' + pendingG + ' nhóm' : '';

	let icon, title, status;
	if (dry && act.length) { icon = '🧪'; title = 'ĐĂNG BÀI NHÓM · CHẠY THỬ'; status = 'Sẽ đăng · ' + dryG + ' nhóm (chưa đăng thật)'; }
	else if (complete) { icon = '🏁'; title = 'BÀI ĐÃ HOÀN TẤT'; status = 'Hoàn tất · ' + (queue.complete_reason === 'max_active_days' ? 'đã quá ' + queue.active_days + ' ngày' : 'mọi ' + (queue.actor === 'personal' || (rot && rot.actor === 'personal') ? 'tài khoản' : 'Page') + ' đã hết nhóm'); }
	else if (!act.length && (errs.length || failures.length)) { icon = '❌'; title = 'ĐĂNG BÀI NHÓM · LỖI'; status = 'Không đăng được'; }
	else if (errs.length) { icon = '⚠️'; title = errs.every((e) => e.acting_as === 'personal') ? 'ĐĂNG BÀI NHÓM · CÓ TÀI KHOẢN LỖI' : 'ĐĂNG BÀI NHÓM · CÓ PAGE LỖI'; status = (okStatus || 'Chưa đăng được') + ' · ' + errs.length + ' ' + (errs.every((e) => e.acting_as === 'personal') ? 'tài khoản' : 'Page') + ' lỗi'; }
	else if (act.length && !postedG && pendingG) { icon = '⏳'; title = 'ĐĂNG BÀI NHÓM · CHỜ DUYỆT'; status = okStatus; }
	else if (act.length) { icon = '✅'; title = 'ĐĂNG BÀI NHÓM'; status = okStatus || 'Đã đăng'; }
	else if (o.daily && o.daily.capped && o.daily.capped.length && !idle.length) { icon = 'ℹ️'; title = 'ĐĂNG BÀI NHÓM · ĐÃ ĐẠT GIỚI HẠN NGÀY'; status = 'Đã đạt giới hạn ngày, chờ hạn mức hồi lại'; }
	else { icon = 'ℹ️'; title = 'ĐĂNG BÀI NHÓM · KHÔNG CÓ NHÓM'; status = 'Không có nhóm đủ điều kiện'; }
	const titleLine = (suffix) => bold(icon + ' ' + platform.toLocaleUpperCase('vi-VN') + ' · ' + title + (suffix ? ' ' + suffix : ''));

	// ----- tài khoản + Page -----
	const people = [];
	const seen = new Set();
	for (const r of results) {
		if (r.account_uid && !seen.has(r.account_uid)) { seen.add(r.account_uid); people.push((r.account_name ? r.account_name + ' · ' : '') + r.account_uid); }
	}
	if (!people.length && o.account && (o.account.name || o.account.uid)) people.push([o.account.name, o.account.uid].filter(Boolean).join(' · '));
	const blocks = act.concat(errs);
	const personalRun = blocks.length > 0 && blocks.every((r) => r.acting_as === 'personal');
	const single = act.length === 1 && errs.length === 0;
	const personalMode = personalRun || !!(rot && rot.actor === 'personal') || !!(queue && queue.actor === 'personal'); // người đăng là TÀI KHOẢN CÁ NHÂN (không phải Page)
	const unit = personalMode ? 'tài khoản' : 'Page';
	const pageLabel = (r) => [r.page_name, r.page_id].filter(Boolean).join(' · ');
	const mt = (r) => mediaText(r.image_count, o.videoCount);

	const postIdLine = (r) => {
		const head = '• ID bài (nhóm chính): ';
		if (r.status === 'dry_run') return head + 'chưa đăng, chạy thử (' + mt(r) + ')';
		if (r.status === 'pending_approval') {
			if (!r.post_id) return head + 'chờ admin duyệt (' + mt(r) + ')';
			// Facebook vẫn trả mã bài cho bài chờ duyệt: link mở trang "bài đang chờ duyệt" của nhóm chính
			const url = r.main_group && r.main_group.id ? 'https://www.facebook.com/groups/' + r.main_group.id + '/pending_posts/' + r.post_id + '/' : '';
			return head + link(r.post_id + ' (chờ duyệt, ' + mt(r) + ')', url);
		}
		if (r.status === 'unknown' || !r.post_id) return head + 'chưa lấy được mã (' + mt(r) + ')';
		const url = r.post_url || (r.main_group && r.main_group.id ? postUrl(r.main_group.id, r.post_id) : '');
		return head + link(r.post_id + ' (' + mt(r) + ')', url);
	};
	const groupLines = (r) => {
		const out = [];
		if (r.main_group) out.push('★ ' + link(r.main_group.name, groupUrl(r.main_group.id)) + ' (nhóm chính)');
		for (const g of r.crosspost_groups || []) out.push('• ' + link(g.name, groupUrl(g.id)));
		return out;
	};
	const heading = (r) => ({ posted: 'Nhóm đã đăng', pending_approval: 'Nhóm chờ duyệt', unknown: 'Nhóm đã gửi', dry_run: 'Nhóm sẽ đăng' })[r.status] + ' (' + (r.groups_count || 0) + ')';
	const tailLines = (r) => {
		const out = [];
		const sk = Object.keys(SKIP_LABEL).filter((k) => r.skipped && r.skipped[k]).map((k) => r.skipped[k] + ' nhóm ' + SKIP_LABEL[k]);
		const more = r.eligible_total !== undefined && r.groups_count !== undefined ? r.eligible_total - r.groups_count : 0;
		if (sk.length || more > 0) out.push('⏭ ' + esc([sk.length ? 'Bỏ qua ' + sk.join(' · ') : '', more > 0 ? 'còn ' + more + ' nhóm cho các lượt sau' : ''].filter(Boolean).join(' · ')));
		if (r.status === 'unknown') {
			const w = (r.warnings || []).map((x) => x.message).filter(Boolean)[0] || (r.errors && r.errors[0] && r.errors[0].message) || '';
			out.push('⚠️ ' + esc('Facebook không trả mã bài' + (w ? ': ' + shortErr(w) : '') + ' — hãy kiểm tra thủ công; các nhóm này bị chặn gửi lại bài này cho tới khi bạn xóa dấu "unknown".'));
		}
		if (r.photo_errors && r.photo_errors.length) out.push('⚠️ ' + esc(r.photo_errors.length + ' ảnh lỗi'));
		if (r.store_warning) out.push('⚠️ ' + esc(shortErr(r.store_warning)));
		return out;
	};
	const errorLines = (r) => {
		if (r.restricted) { // Facebook đang giới hạn quyền đăng (khác với lỗi quyền Page)
			const out = ['❌ ' + esc('Facebook đang giới hạn quyền đăng — ' + shortErr(r.fb_reason || r.error))];
			if (r.pause_until) out.push('ℹ️ ' + esc('Tạm dừng ' + (r.acting_as === 'personal' ? 'tài khoản' : 'Page') + ' này ' + (r.pause_hours ? r.pause_hours + ' giờ ' : '') + '(đến ' + vnClock(Date.parse(r.pause_until)) + ') để tránh thử lại liên tục, vì thử dồn dập có thể làm hạn chế kéo dài hơn.'));
			return out;
		}
		if (r.status === 'error') return ['❌ ' + esc('Lỗi khi đăng — ' + shortErr(r.error || 'không rõ'))];
		const out = ['⚠️ ' + esc(shortErr(r.page_error))];
		if (COOKIE_ERR.test(String(r.page_error))) out.push('👉 ' + esc('Có thể cookie' + (r.account_name ? ' của nick ' + r.account_name : '') + ' đã hết hạn: bấm "Lấy & Gửi Phiên" trong extension của nick đó.'));
		return out;
	};

	const L = [titleLine(''), ''];
	if (people.length) L.push('👤 ' + bold('Tài khoản:') + ' ' + esc(people.join(', ')));
	if (single && !personalRun) L.push('🏢 ' + bold('Page:') + ' ' + esc(pageLabel(act[0])));
	L.push('🌐 ' + bold('Nền tảng:') + ' ' + esc(platform));
	if (o.workflow && o.workflow.name) L.push('🔑 ' + bold('Workflow:') + ' ' + link(o.workflow.name, o.workflow.url));
	L.push('📌 ' + bold('Trạng thái:') + ' ' + esc(status));

	const info = [];
	if (o.postLabel) info.push('• ID bài (mongo): ' + esc(o.postLabel));
	if (single) info.push(postIdLine(act[0]));
	if (info.length) L.push('', '📝 ' + bold('Thông tin bài'), ...info);

	if (single) {
		L.push('', '👥 ' + bold(heading(act[0])), ...groupLines(act[0]), ...tailLines(act[0]));
	} else {
		for (const r of blocks) {
			if (r.acting_as === 'personal') L.push('', '👤 ' + bold(r.account_name || r.page_name || r.page_id) + ' · ' + esc(r.account_uid || r.page_id));
			else L.push('', '🏢 ' + bold(r.page_name || r.page_id) + (r.page_name ? ' · ' + esc(r.page_id) : '') + (r.account_name ? ' · nick ' + esc(r.account_name) : ''));
			if (ACT.includes(r.status)) L.push(postIdLine(r), ...groupLines(r), ...tailLines(r));
			else L.push(...errorLines(r));
		}
	}
	for (const f of failures) {
		L.push('', '❌ ' + esc(shortErr(f)));
		if (COOKIE_ERR.test(String(f))) L.push('👉 ' + esc('Có thể cookie đã hết hạn: bấm "Lấy & Gửi Phiên" trong extension của nick cá nhân rồi chạy lại workflow (workflow Giữ Phiên cũng sẽ báo).'));
	}
	if (idle.length) {
		const rs = (r) => (r.joined_groups_total === 0 ? 'chưa tham gia nhóm nào' : 'không còn nhóm đủ điều kiện' + (Object.keys(SKIP_LABEL).some((k) => r.skipped && r.skipped[k]) ? ' (' + Object.keys(SKIP_LABEL).filter((k) => r.skipped && r.skipped[k]).map((k) => r.skipped[k] + ' ' + SKIP_LABEL[k]).join(', ') + ')' : ''));
		const lines = idle.slice(0, 5).map((r) => (r.acting_as === 'personal' ? 'ℹ️ Tài khoản bỏ qua: ' + esc(r.account_name || r.page_name || r.page_id) : 'ℹ️ Page bỏ qua: ' + esc(r.page_name || r.page_id)) + ' · ' + esc(rs(r)));
		if (idle.length > 5) lines.push('ℹ️ ' + esc('… và ' + (idle.length - 5) + ' ' + (idle.every((r) => r.acting_as === 'personal') ? 'tài khoản' : 'Page') + ' nữa cũng bỏ qua'));
		if (blocks.length || failures.length) L.push(...lines); else L.push('', ...lines);
	}

	// ----- thời gian + ghi chú + phiên bản -----
	const sk0 = (rot && rot.skipped_pages) || [];
	const noFb = sk0.filter((x) => /Meta Business Suite/.test(x.reason || ''));
	const paused = sk0.filter((x) => x.kind === 'paused');
	const excludedAcc = sk0.filter((x) => x.kind === 'excluded');
	const dead = sk0.filter((x) => !/Meta Business Suite/.test(x.reason || '') && x.kind !== 'paused' && x.kind !== 'excluded' && x.account_uid);
	const pausedWho = (x) => (x.personal ? (x.account_name || x.account_uid || x.page_id) : (x.page_name || x.page_id));
	const notes = [];
	if (dry) notes.push('Chạy thử nên không đăng và không ghi trạng thái');
	else if (queue && queue.pages_total !== undefined) {
		notes.push('Tiến độ bài ' + queue.pages_exhausted + '/' + queue.pages_total + ' ' + unit + ' đã hết nhóm');
		if (queue.groups_posted) notes.push(queue.groups_posted + ' nhóm đã nhận bài');
	}
	if (rot && rot.total_pages !== undefined) notes.push('Vòng xoay ' + rot.total_pages + ' ' + unit + (!personalMode && rot.accounts > 1 ? ' / ' + rot.accounts + ' tài khoản' : ''));
	if (noFb.length) notes.push('Loại ' + noFb.length + ' Page chỉ có Meta Business Suite');
	if (paused.length) notes.push('Tạm dừng ' + paused.length + ' ' + (paused.every((x) => x.personal) ? 'tài khoản' : 'Page') + ' bị Facebook giới hạn');
	if (o.daily && o.daily.capped && o.daily.capped.length) notes.push('Đạt giới hạn ngày ' + o.daily.capped.length + ' ' + (o.daily.capped.every((c) => c.personal) ? 'tài khoản' : 'Page'));
	if (dead.length) notes.push('Bỏ qua ' + dead.length + ' tài khoản không dùng được');
	if (excludedAcc.length) notes.push('Loại trừ ' + excludedAcc.length + ' tài khoản');
	if (complete) notes.push('Bài chuyển sang trạng thái hoàn tất');
	if (o.durationMs) notes.push('Chạy ' + Math.max(1, Math.round(o.durationMs / 1000)) + ' giây');
	L.push('', '⏰ ' + bold('Thời gian:') + ' ' + esc(vnClock(o.atMs === undefined ? Date.now() : o.atMs)));
	if (notes.length) L.push('📄 ' + bold('Ghi chú:') + ' ' + esc(notes.join(' · ')));
	for (const x of paused.slice(0, 3)) L.push('ℹ️ ' + esc('Tạm dừng ' + pausedWho(x) + ' đến ' + vnClock(Date.parse(x.until)) + ' (Facebook đang giới hạn quyền đăng)'));
	if (paused.length > 3) L.push('ℹ️ ' + esc('… và ' + (paused.length - 3) + ' ' + (paused.every((x) => x.personal) ? 'tài khoản' : 'Page') + ' nữa đang tạm dừng'));
	L.push(...dailyLines(o.daily, 'nhóm'));
	if (queue && queue.queue_warning) L.push('⚠️ ' + esc(shortErr(queue.queue_warning)));
	L.push(versionLine({}));

	// ----- tách tin nếu quá giới hạn Telegram (theo dòng, mỗi dòng tự đủ thẻ) -----
	const LIMIT = o.limit || 3800;
	if (L.join('\n').length <= LIMIT) return [L.join('\n')];
	const body = L.slice(2); // bỏ tiêu đề + dòng trống
	const chunks = [];
	let cur = [];
	let len = 0;
	for (const line of body) {
		if (len + line.length + 1 > LIMIT - 160 && cur.length) { chunks.push(cur); cur = []; len = 0; }
		if (!cur.length && !line) continue; // không mở đầu tin bằng dòng trống
		cur.push(line);
		len += line.length + 1;
	}
	if (cur.length) chunks.push(cur);
	return chunks.map((c, i) => [titleLine('(' + (i + 1) + '/' + chunks.length + ')'), '', ...c].join('\n'));
}

// ----- Giới hạn theo NGÀY: dòng "đã dùng trong 24 giờ qua" và dòng "người đã đủ hạn mức" (dùng chung tin đăng bài và tin tham gia nhóm) -----
// daily = { caps: { actor, account }, capped: [{ who, scope: 'actor'|'account', used, cap, account_name }], usage: [{ who, actor_used, actor_cap, account_used, account_cap, account_name }] }
function dailyLines(daily, unitName) {
	if (!daily || !daily.caps || (!(daily.caps.actor > 0) && !(daily.caps.account > 0))) return [];
	const out = [];
	const usage = [];
	const seen = new Set();
	for (const u of daily.usage || []) {
		if (daily.caps.actor > 0) { const t = u.who + ' ' + u.actor_used + '/' + daily.caps.actor; if (!seen.has(t)) { seen.add(t); usage.push(t); } }
		if (daily.caps.account > 0 && u.account_uid) { const t = 'tài khoản đăng nhập ' + (u.account_name || u.account_uid) + ' ' + u.account_used + '/' + daily.caps.account; if (!seen.has(t)) { seen.add(t); usage.push(t); } }
	}
	if (usage.length) out.push('ℹ️ ' + esc('Đã dùng trong 24 giờ qua: ' + usage.slice(0, 6).join(' · ') + ' ' + unitName + (usage.length > 6 ? ' · …' : '')));
	const capped = daily.capped || [];
	for (const c of capped.slice(0, 3)) out.push('⏸ ' + esc('Đạt giới hạn ngày: ' + (c.scope === 'account' ? 'tài khoản đăng nhập ' + (c.account_name || c.who) + ' (cùng các Page của tài khoản này)' : c.who) + ' ' + c.used + '/' + c.cap + ' ' + unitName + ' trong 24 giờ qua, bỏ qua lượt này'));
	if (capped.length > 3) out.push('⏸ ' + esc('… và ' + (capped.length - 3) + ' nữa cũng đã đạt giới hạn ngày'));
	return out;
}

// ======================= TIN THAM GIA NHÓM (cùng khuôn với tin đăng nhập / đăng bài) =======================
//   ✅ FACEBOOK · THAM GIA NHÓM THEO GỢI Ý   (hoặc THAM GIA NHÓM THEO TỪ KHÓA, tùy node tạo ra tin: để biết tin này từ node nào)
//   👤 Tài khoản / 🏢 Page / 🌐 Nền tảng / 🔑 Workflow (hyperlink) / 📌 Trạng thái
//   📝 Thông tin lượt chạy: • Từ khóa nhóm · • Nhóm gợi ý đã quét · • Tối đa mỗi lượt
//   ✅ Đã vào (N) / ⏳ Chờ duyệt (N) / ...: • <tên nhóm = hyperlink tới trang nhóm> — số thành viên
//   ⏭ Bỏ qua ... · ⏰ Thời gian / 📄 Ghi chú / 🧩 phiên bản
const JOIN_SECTIONS = [
	['joined', '✅', 'Đã vào'], ['pending', '⏳', 'Chờ duyệt'], ['needs_answers', '❓', 'Cần trả lời câu hỏi'], ['not_joined', '⚠️', 'Chưa vào được'],
	['submitted', '📨', 'Đã gửi yêu cầu (chưa xác nhận)'], ['unknown', '❔', 'Trạng thái lạ'], ['error', '❌', 'Lỗi khi tham gia'], ['dry_run', '🧪', 'Sẽ tham gia (chạy thử)'],
];
const JOIN_SKIP = { skipped_after_errors: 'dừng sau lỗi', skipped_in_progress: 'đang được lượt chạy khác gửi', skipped_recent_error: 'vừa lỗi, chờ 24 giờ', skipped_already_requested: 'đã gửi yêu cầu trước đó', skipped_needs_approval: 'cần duyệt/có câu hỏi', skipped_time_budget: 'hết thời gian', skipped_limit: 'quá giới hạn lượt' };

function classifyJoin(results) {
	const rows = (results || []).filter((r) => r && typeof r === 'object');
	return {
		groups: rows.filter((r) => r.id && r.join_status),
		failures: rows.filter((r) => r.success === false && (r.error || r.page_error)),
		empties: rows.filter((r) => r.count === 0 && r.success !== false && !r.paused), // dòng "đang tạm dừng" không phải "không có nhóm": được nói riêng bằng dòng ⏸
	};
}

// Thống kê nhanh (dùng cho "không gửi tin khi không có gì đáng báo").
// active = số nhóm ĐÃ ĐƯỢC THỬ hoặc SẼ được thử (đã vào, chờ duyệt, cần trả lời, chưa vào được, đã gửi yêu cầu, trạng thái lạ, LỖI, hoặc "sẽ tham gia" khi chạy thử).
// Nhóm bị bỏ qua theo cấu hình (cần duyệt, quá giới hạn, đã gửi trước đó...) KHÔNG phải active. Im lặng chỉ khi active = 0 và không có lỗi.
function summarizeJoin(results) {
	const { groups, failures } = classifyJoin(results);
	const n = (st) => groups.filter((g) => g.join_status === st).length;
	const active = JOIN_SECTIONS.reduce((sum, [st]) => sum + n(st), 0);
	return { joined: n('joined'), pending: n('pending'), errors: n('error'), dry: n('dry_run'), active, failures: failures.length, groups: groups.length };
}

// Chia tin theo dòng khi quá giới hạn Telegram; mỗi tin tự đủ thẻ HTML
function splitByLines(L, titleLine, limit) {
	if (L.join('\n').length <= limit) return [L.join('\n')];
	const body = L.slice(2);
	const chunks = [];
	let cur = [];
	let len = 0;
	for (const line of body) {
		if (len + line.length + 1 > limit - 160 && cur.length) { chunks.push(cur); cur = []; len = 0; }
		if (!cur.length && !line) continue;
		cur.push(line);
		len += line.length + 1;
	}
	if (cur.length) chunks.push(cur);
	return chunks.map((c, i) => [titleLine('(' + (i + 1) + '/' + chunks.length + ')'), '', ...c].join('\n'));
}

// o: { platform, results (các dòng kết quả của node), rotation, workflow: { name, url }, personal, keywords, maxJoin, account: { name, uid }, skippedForTime, atMs, durationMs, limit }
function formatJoinNotice(o) {
	const platform = o.platform || 'Facebook';
	const { groups, failures, empties } = classifyJoin(o.results);
	const rot = o.rotation || null;
	const personal = !!o.personal || !!(rot && rot.actor === 'personal') || groups.concat(empties, failures).some((r) => r.actor_type === 'personal');
	const unit = personal ? 'tài khoản' : 'Page';
	// Tên nguồn nằm ngay trong tiêu đề để phân biệt tin của hai node (nhóm gợi ý / tìm theo từ khóa)
	const JOIN_KIND = o.source === 'search' ? 'THAM GIA NHÓM THEO TỪ KHÓA' : 'THAM GIA NHÓM THEO GỢI Ý';
	const cnt = (st) => groups.filter((g) => g.join_status === st).length;
	const J = cnt('joined'), PEN = cnt('pending'), NEED = cnt('needs_answers'), NOT = cnt('not_joined'), SUB = cnt('submitted'), UNK = cnt('unknown'), ERR = cnt('error'), DRY = cnt('dry_run');
	const active = J + PEN + NEED + NOT + SUB + UNK + ERR + DRY;
	const parts = [];
	if (J) parts.push('Đã vào ' + J + ' nhóm');
	if (PEN) parts.push('Chờ duyệt ' + PEN + ' nhóm');
	if (NEED) parts.push('Cần trả lời câu hỏi ' + NEED + ' nhóm');
	if (SUB) parts.push('Đã gửi yêu cầu ' + SUB + ' nhóm');
	if (NOT) parts.push('Chưa vào được ' + NOT + ' nhóm');
	if (UNK) parts.push('Trạng thái lạ ' + UNK + ' nhóm');
	if (ERR) parts.push(ERR + ' nhóm lỗi');

	let icon, title, status;
	if (DRY) { icon = '🧪'; title = JOIN_KIND + ' · CHẠY THỬ'; status = 'Sẽ tham gia · ' + DRY + ' nhóm (chưa tham gia thật)'; }
	else if (!active && failures.length) { icon = '❌'; title = JOIN_KIND + ' · LỖI'; status = 'Không tham gia được'; }
	else if (failures.length || ERR) { icon = '⚠️'; title = JOIN_KIND + ' · CÓ LỖI'; status = parts.concat(failures.length ? [failures.length + ' ' + unit + ' lỗi'] : []).join(' · '); }
	else if (J) { icon = '✅'; title = JOIN_KIND; status = parts.join(' · '); }
	else if (PEN + NEED + SUB) { icon = '⏳'; title = JOIN_KIND + ' · CHỜ DUYỆT'; status = parts.join(' · '); }
	else if (active) { icon = '⚠️'; title = JOIN_KIND + ' · CHƯA VÀO ĐƯỢC'; status = parts.join(' · '); }
	else if (groups.length) { icon = 'ℹ️'; title = JOIN_KIND + ' · KHÔNG CÓ NHÓM MỚI'; status = 'Không có nhóm mới để gửi yêu cầu'; }
	else if (o.joinPaused && o.joinPaused.length && !empties.length && !(o.daily && o.daily.capped && o.daily.capped.length)) { icon = '⏸'; title = JOIN_KIND + ' · ĐANG TẠM DỪNG'; status = (o.joinPaused.length > 1 ? o.joinPaused.length + ' ' + unit : (personal ? 'Tài khoản' : 'Page')) + ' đang tạm dừng tham gia nhóm vì Facebook báo lỗi liên tiếp'; }
	else if (o.daily && o.daily.capped && o.daily.capped.length && !empties.length) { icon = 'ℹ️'; title = JOIN_KIND + ' · ĐÃ ĐẠT GIỚI HẠN NGÀY'; status = 'Đã đạt giới hạn ngày, chờ hạn mức hồi lại'; }
	else { icon = 'ℹ️'; title = JOIN_KIND + ' · KHÔNG CÓ NHÓM'; status = 'Không có nhóm nào khớp từ khóa'; }
	const titleLine = (suffix) => bold(icon + ' ' + platform.toLocaleUpperCase('vi-VN') + ' · ' + title + (suffix ? ' ' + suffix : ''));

	// ----- người thực hiện (tài khoản / Page), theo thứ tự xuất hiện -----
	const keyOf = (r) => (r.actor_type === 'personal' ? 'u:' + (r.account_uid || '') : 'p:' + (r.page_id || ''));
	const actors = new Map();
	for (const r of groups.concat(empties, failures.filter((f) => f.page_id || f.account_uid))) {
		if (!actors.has(keyOf(r))) actors.set(keyOf(r), { r, groups: [], scanned: undefined, empty: false, fail: null });
		const a = actors.get(keyOf(r));
		if (r.join_status) { a.groups.push(r); if (r.scanned !== undefined && a.scanned === undefined) a.scanned = r.scanned; }
		else if (r.count === 0) { a.empty = true; a.scanned = r.scanned; }
		else if (r.success === false) a.fail = r;
	}
	const people = [];
	const seen = new Set();
	for (const a of actors.values()) if (a.r.account_uid && !seen.has(a.r.account_uid)) { seen.add(a.r.account_uid); people.push((a.r.account_name ? a.r.account_name + ' · ' : '') + a.r.account_uid); }
	if (!people.length && o.account && (o.account.name || o.account.uid)) people.push([o.account.name, o.account.uid].filter(Boolean).join(' · '));
	const list = [...actors.values()];
	const single = list.length <= 1;
	const actorHead = (r) => (r.actor_type === 'personal' ? '👤 ' + bold(r.account_name || r.account_uid || 'Tài khoản') + (r.account_name && r.account_uid ? ' · ' + esc(r.account_uid) : '') : '🏢 ' + bold(r.page_name || r.page_id) + (r.page_name ? ' · ' + esc(r.page_id) : '') + (r.account_name ? ' · nick ' + esc(r.account_name) : ''));
	const actorWho = (r) => (r.actor_type === 'personal' ? 'Tài khoản ' + (r.account_name || r.account_uid || '') : 'Page ' + (r.page_name || r.page_id || '') + (r.account_name ? ' (nick ' + r.account_name + ')' : ''));

	const sectionLines = (gs) => {
		const out = [];
		for (const [st, ic, label] of JOIN_SECTIONS) {
			const g = gs.filter((x) => x.join_status === st);
			if (!g.length) continue;
			out.push(ic + ' ' + bold(label + ' (' + g.length + ')'));
			for (const x of g) out.push('• ' + link(x.name || x.id, groupUrl(x.id)) + (x.members ? ' — ' + esc(x.members) : '') + (st === 'error' && x.error ? ' — lỗi: ' + esc(shortErr(x.error)) : ''));
		}
		return out;
	};

	const L = [titleLine(''), ''];
	if (people.length) L.push('👤 ' + bold('Tài khoản:') + ' ' + esc(people.join(', ')));
	if (single && list.length && list[0].r.actor_type !== 'personal' && list[0].r.page_id) L.push('🏢 ' + bold('Page:') + ' ' + esc([list[0].r.page_name, list[0].r.page_id].filter(Boolean).join(' · ')));
	L.push('🌐 ' + bold('Nền tảng:') + ' ' + esc(platform));
	if (o.workflow && o.workflow.name) L.push('🔑 ' + bold('Workflow:') + ' ' + link(o.workflow.name, o.workflow.url));
	L.push('📌 ' + bold('Trạng thái:') + ' ' + esc(status));

	const info = [];
	if (o.searchKeywords && o.searchKeywords.length) info.push('• Từ khóa tìm kiếm: ' + esc(o.searchKeywords.join(', ')));
	if (o.keywords) info.push('• ' + (o.searchKeywords && o.searchKeywords.length ? 'Lọc thêm theo tên nhóm: ' : 'Từ khóa nhóm: ') + esc(String(o.keywords).replace(/\s+/g, ' ').trim()));
	if (single && list.length && list[0].scanned !== undefined) info.push('• Nhóm gợi ý đã quét: ' + list[0].scanned);
	if (o.maxJoin) info.push('• Tối đa mỗi lượt: ' + o.maxJoin + ' nhóm');
	if (info.length) L.push('', '📝 ' + bold('Thông tin lượt chạy'), ...info);

	if (single) {
		const sl = list.length ? sectionLines(list[0].groups) : [];
		if (sl.length) L.push('', ...sl);
	} else {
		for (const a of list) {
			L.push('', actorHead(a.r));
			if (a.scanned !== undefined) L.push('• Nhóm gợi ý đã quét: ' + a.scanned);
			const sl = sectionLines(a.groups);
			if (sl.length) L.push(...sl);
			else if (a.fail) L.push('❌ ' + esc(shortErr(a.fail.page_error || a.fail.error)));
			else L.push('ℹ️ Không có nhóm nào khớp từ khóa');
		}
	}
	const sk = Object.keys(JOIN_SKIP).filter((k) => cnt(k)).map((k) => cnt(k) + ' ' + JOIN_SKIP[k]);
	if (sk.length) L.push('⏭ ' + esc('Bỏ qua: ' + sk.join(' · ')));
	// Người đang/vừa bị tạm dừng tham gia nhóm: nói rõ để biết vì sao không thấy họ chạy và khi nào quay lại
	for (const p of o.joinPaused || []) {
		const when = vnClock(Date.parse(p.until));
		L.push('⏸ ' + esc((p.now ? 'Vừa tạm dừng tham gia nhóm: ' : 'Đang tạm dừng tham gia nhóm: ') + p.who + ' đến ' + when + (p.now ? ' (' + (p.hours || '') + ' giờ; Facebook báo lỗi liên tiếp, thử thêm chỉ làm nặng hơn)' : '') + (!p.now && p.reason ? ' — ' + shortErr(p.reason) : '')));
	}

	// ----- lỗi -----
	const shown = new Set();
	for (const f of failures) {
		const msg = String(f.error || f.page_error);
		if (!single && actors.has(keyOf(f)) && actors.get(keyOf(f)).fail === f && !actors.get(keyOf(f)).groups.length) { // đã hiện trong khối của người thực hiện
			if (COOKIE_ERR.test(msg)) L.push('👉 ' + esc('Có thể cookie' + (f.account_name ? ' của nick ' + f.account_name : '') + ' đã hết hạn: bấm "Lấy & Gửi Phiên" trong extension của nick đó.'));
			continue;
		}
		const hasWho = f.page_id || f.account_uid;
		L.push('', '❌ ' + esc((hasWho ? actorWho(f) + ': ' : '') + shortErr(msg)));
		if (COOKIE_ERR.test(msg)) L.push('👉 ' + esc(hasWho ? 'Có thể cookie' + (f.account_name ? ' của nick ' + f.account_name : '') + ' đã hết hạn: bấm "Lấy & Gửi Phiên" trong extension của nick đó.' : 'Có thể cookie đã hết hạn: bấm "Lấy & Gửi Phiên" trong extension của nick cá nhân rồi chạy lại workflow (workflow Giữ Phiên cũng sẽ báo).'));
		shown.add(f);
	}

	// ----- thời gian + ghi chú + phiên bản -----
	const sk0 = (rot && rot.skipped_pages) || [];
	const noFb = sk0.filter((x) => /Meta Business Suite/.test(x.reason || ''));
	const excl = sk0.filter((x) => x.kind === 'excluded');
	const dead = sk0.filter((x) => !/Meta Business Suite/.test(x.reason || '') && x.kind !== 'excluded' && x.account_uid);
	const notes = [];
	if (DRY) notes.push('Chạy thử nên chưa tham gia thật');
	if (rot) notes.push('Vòng xoay ' + (personal ? (rot.total_accounts || rot.total_pages) + ' tài khoản' : rot.total_pages + ' Page' + (rot.accounts > 1 ? ' / ' + rot.accounts + ' tài khoản' : '')));
	if (noFb.length) notes.push('Loại ' + noFb.length + ' Page chỉ có Meta Business Suite');
	if (dead.length) notes.push('Bỏ qua ' + dead.length + ' tài khoản không dùng được');
	if (excl.length) notes.push('Loại trừ ' + excl.length + ' tài khoản');
	if (o.skippedForTime) notes.push('Hết thời gian: còn ' + o.skippedForTime + ' ' + unit + ' sang lượt sau');
	if (o.durationMs) notes.push('Chạy ' + Math.max(1, Math.round(o.durationMs / 1000)) + ' giây');
	L.push('', '⏰ ' + bold('Thời gian:') + ' ' + esc(vnClock(o.atMs === undefined ? Date.now() : o.atMs)));
	if (o.daily && o.daily.capped && o.daily.capped.length) notes.push('Đạt giới hạn ngày ' + o.daily.capped.length + ' ' + (o.daily.capped.every((c) => c.personal) ? 'tài khoản' : 'Page'));
	if (o.joinPaused && o.joinPaused.length) notes.push('Tạm dừng tham gia nhóm ' + o.joinPaused.length + ' ' + (o.joinPaused.every((c) => c.personal) ? 'tài khoản' : 'Page'));
	if (notes.length) L.push('📄 ' + bold('Ghi chú:') + ' ' + esc(notes.join(' · ')));
	L.push(...dailyLines(o.daily, 'nhóm'));
	L.push(versionLine({}));
	return splitByLines(L, titleLine, o.limit || 3800);
}

// ======================= TIN THÊM / SỬA TIỂU SỬ (cùng khuôn với các tin khác) =======================
//   ✅ FACEBOOK · CẬP NHẬT TIỂU SỬ   (🧪 CHẠY THỬ · ⚠️ CÓ LỖI · ❌ LỖI · ℹ️ KHÔNG CÓ GÌ THAY ĐỔI)
//   mỗi dòng kết quả có bio_status = added | edited | set | unchanged | dry_run (bio_planned) | skipped_* | error; bio_before / bio_after
const BIO_WRITE_LABEL = { addOrEdit: 'Chưa có thì thêm, có rồi thì sửa', addOnly: 'Chỉ thêm khi chưa có (không đụng tiểu sử đã có)', editOnly: 'Chỉ sửa khi đã có (không thêm mới)' };
const BIO_SKIP = { skipped_too_long: 'quá giới hạn độ dài (sau khi thay biến)', skipped_no_name: 'không biết tên để thay biến', skipped_exists: 'đã có tiểu sử (chế độ chỉ thêm)', skipped_missing: 'chưa có tiểu sử (chế độ chỉ sửa)', skipped_unknown: 'không đọc được tiểu sử hiện tại', skipped_empty: 'nội dung trống' };
const oneLine = (s) => String(s === null || s === undefined ? '' : s).replace(/\s*\n\s*/g, ' ⏎ ');
const clip = (s, n = 90) => { const t = String(s === null || s === undefined ? '' : s); return t.length > n ? t.slice(0, n - 1) + '…' : t; };
function summarizeBio(results) {
	const rows = (results || []).filter((r) => r && typeof r === 'object');
	const bios = rows.filter((r) => r.bio_status);
	const failures = rows.filter((r) => !r.bio_status && r.success === false && (r.error || r.page_error)).length + bios.filter((b) => b.bio_status === 'error').length;
	return { active: bios.filter((b) => ['added', 'edited', 'set', 'dry_run', 'error'].includes(b.bio_status)).length, failures: failures + bios.filter((b) => ['skipped_too_long', 'skipped_no_name'].includes(b.bio_status)).length };
}
function formatBioNotice(o) {
	const platform = o.platform || 'Facebook';
	const rows = (o.results || []).filter((r) => r && typeof r === 'object');
	const bios = rows.filter((r) => r.bio_status);
	const failures = rows.filter((r) => !r.bio_status && r.success === false && (r.error || r.page_error));
	const personal = !!o.personal || bios.concat(failures).some((r) => r.actor_type === 'personal');
	const unit = personal ? 'tài khoản' : 'Page';
	const st = (...s) => bios.filter((b) => s.includes(b.bio_status));
	const A = st('added'), E = st('edited'), S = st('set'), U = st('unchanged'), D = st('dry_run'), ERR = st('error');
	const SK = bios.filter((b) => /^skipped_/.test(b.bio_status));
	const WARN = st('skipped_too_long', 'skipped_no_name');
	const changed = A.length + E.length + S.length;
	const planned = (k) => D.filter((d) => d.bio_planned === k).length;
	const parts = [];
	if (A.length) parts.push('Đã thêm ' + A.length);
	if (E.length) parts.push('Đã sửa ' + E.length);
	if (S.length) parts.push('Đã đặt ' + S.length);
	if (U.length) parts.push('Giữ nguyên ' + U.length);
	if (ERR.length) parts.push(ERR.length + ' lỗi lưu');
	let icon, title, status;
	if (D.length) { icon = '🧪'; title = 'CẬP NHẬT TIỂU SỬ · CHẠY THỬ'; status = ['Sẽ thêm ' + planned('add'), 'sẽ sửa ' + planned('edit'), planned('set') ? 'sẽ đặt ' + planned('set') : ''].filter(Boolean).join(' · ') + ' (chưa lưu thật)'; }
	else if (!changed && !U.length && (failures.length || ERR.length || WARN.length)) { icon = '❌'; title = 'CẬP NHẬT TIỂU SỬ · LỖI'; status = WARN.length && !failures.length && !ERR.length ? WARN.length + ' ' + unit + ' không dùng được nội dung (quá dài / thiếu tên)' : 'Không cập nhật được'; }
	else if (failures.length || ERR.length || WARN.length) { icon = '⚠️'; title = 'CẬP NHẬT TIỂU SỬ · CÓ LỖI'; status = parts.concat(failures.length ? [failures.length + ' ' + unit + ' lỗi'] : [], WARN.length ? [WARN.length + ' ' + unit + ' quá dài / thiếu tên'] : []).join(' · '); }
	else if (changed) { icon = '✅'; title = 'CẬP NHẬT TIỂU SỬ'; status = parts.join(' · '); }
	else if (bios.length) { icon = 'ℹ️'; title = 'CẬP NHẬT TIỂU SỬ · KHÔNG CÓ GÌ THAY ĐỔI'; status = parts.concat(SK.length ? ['Bỏ qua ' + SK.length] : []).join(' · ') || 'Không có gì thay đổi'; }
	else { icon = 'ℹ️'; title = 'CẬP NHẬT TIỂU SỬ · KHÔNG CÓ VIỆC'; status = o.allDone ? 'Tất cả đã đúng nội dung, không cần làm gì thêm' : (o.cooling || o.givenUp) ? 'Không còn việc mới (' + (o.cooling || 0) + ' ' + unit + ' lỗi đang chờ thử lại, ' + (o.givenUp || 0) + ' đã bỏ qua)' : 'Không có ' + unit + ' nào cần cập nhật'; }
	const titleLine = (suffix) => bold(icon + ' ' + platform.toLocaleUpperCase('vi-VN') + ' · ' + title + (suffix ? ' ' + suffix : ''));
	const who = (r) => (r.actor_type === 'personal' ? r.account_name || r.account_uid || 'Tài khoản' : r.page_name || r.page_id || 'Page');
	const L = [titleLine(''), ''];
	const people = [...new Set(bios.concat(failures).map((r) => (r.account_name ? r.account_name + ' · ' : '') + (r.account_uid || '')).filter((x) => x && x !== ' · '))];
	if (people.length) L.push('👤 ' + bold('Tài khoản:') + ' ' + esc(people.slice(0, 6).join(', ') + (people.length > 6 ? ', …' : '')));
	L.push('🌐 ' + bold('Nền tảng:') + ' ' + esc(platform));
	if (o.workflow && o.workflow.name) L.push('🔑 ' + bold('Workflow:') + ' ' + link(o.workflow.name, o.workflow.url));
	L.push('📌 ' + bold('Trạng thái:') + ' ' + esc(status));
	const info = [];
	if (o.writeMode) info.push('• Kiểu ghi: ' + esc(BIO_WRITE_LABEL[o.writeMode] || o.writeMode));
	if (o.bioMode === 'perActor') info.push('• Mỗi ' + unit + ' một nội dung' + (o.bioCount ? ' (' + o.bioCount + ' mẫu)' : ''));
	else if (o.bioSample) info.push('• Nội dung: ' + esc('"' + clip(oneLine(o.bioSample), 120) + '"'));
	if (o.maxLength) info.push('• Độ dài: phải nhỏ hơn ' + o.maxLength + ' ký tự');
	if (o.maxPerRun) info.push('• Tối đa mỗi lượt: ' + o.maxPerRun + ' ' + unit);
	if (info.length) L.push('', '📝 ' + bold('Thông tin lượt chạy'), ...info);
	const sect = (ic, label, list, line) => { if (!list.length) return; L.push('', ic + ' ' + bold(label + ' (' + list.length + ')'), ...list.map(line)); };
	sect('➕', 'Đã thêm tiểu sử', A, (r) => '• ' + esc(who(r)) + ' — ' + esc('"' + clip(oneLine(r.bio_after)) + '"'));
	sect('✏️', 'Đã sửa tiểu sử', E, (r) => '• ' + esc(who(r)) + ' — ' + esc('"' + clip(oneLine(r.bio_before), 60) + '" → "' + clip(oneLine(r.bio_after), 60) + '"'));
	sect('📝', 'Đã đặt (không đọc được tiểu sử cũ)', S, (r) => '• ' + esc(who(r)) + ' — ' + esc('"' + clip(oneLine(r.bio_after)) + '"'));
	sect('🧪', 'Sẽ cập nhật', D, (r) => '• ' + esc(who(r)) + ' — ' + esc((r.bio_planned === 'add' ? 'thêm' : r.bio_planned === 'edit' ? 'sửa' : 'đặt') + ': ' + (r.bio_planned === 'edit' ? '"' + clip(oneLine(r.bio_before), 50) + '" → ' : '') + '"' + clip(oneLine(r.bio_after), 70) + '"'));
	if (U.length) L.push('', '✅ ' + bold('Giữ nguyên, đã đúng (' + U.length + ')') + ' ' + esc(U.slice(0, 6).map(who).join(', ') + (U.length > 6 ? ', …' : '')));
	const sk = Object.keys(BIO_SKIP).filter((k) => bios.some((b) => b.bio_status === k)).map((k) => bios.filter((b) => b.bio_status === k).length + ' ' + BIO_SKIP[k]);
	if (sk.length) L.push('⏭ ' + esc('Bỏ qua: ' + sk.join(' · ')));
	if (WARN.length) { L.push('', '⚠️ ' + bold('Không dùng được nội dung (' + WARN.length + ')') + ' ' + esc('(độ dài sau khi thay biến phải nhỏ hơn ' + (o.maxLength || '?') + ')')); for (const r of WARN.slice(0, 12)) L.push('• ' + esc(who(r) + ' — ' + (r.bio_status === 'skipped_no_name' ? 'không biết tên' : r.bio_length + '/' + (r.bio_max || o.maxLength || '?') + ' ký tự'))); if (WARN.length > 12) L.push(esc('… và ' + (WARN.length - 12) + ' nữa')); }
	for (const r of ERR) L.push('❌ ' + esc(who(r) + ': ' + shortErr(r.error)));
	for (const f of failures) L.push('❌ ' + esc((f.page_id || f.account_uid ? who(f) + ': ' : '') + shortErr(f.page_error || f.error)));
	const notes = [];
	if (D.length) notes.push('Chạy thử nên chưa lưu thật');
	if (o.remaining > 0) notes.push('Còn ' + o.remaining + ' ' + unit + ' chưa làm, sang các lượt sau');
	if (o.skippedForTime) notes.push('Hết thời gian: còn ' + o.skippedForTime + ' ' + unit + ' sang lượt sau');
	if (o.alreadyDone > 0) notes.push(o.alreadyDone + ' ' + unit + ' đã đúng từ trước, không đụng tới');
	if (o.cooling > 0) notes.push(o.cooling + ' ' + unit + ' lỗi đang chờ thử lại sau');
	if (o.givenUp > 0) notes.push(o.givenUp + ' ' + unit + ' đã lỗi nhiều lần nên bỏ qua (đổi nội dung hoặc xóa lỗi để thử lại)');
	if (o.durationMs) notes.push('Chạy ' + Math.max(1, Math.round(o.durationMs / 1000)) + ' giây');
	L.push('', '⏰ ' + bold('Thời gian:') + ' ' + esc(vnClock(o.atMs === undefined ? Date.now() : o.atMs)));
	if (notes.length) L.push('📄 ' + bold('Ghi chú:') + ' ' + esc(notes.join(' · ')));
	L.push(versionLine({}));
	return splitByLines(L, titleLine, o.limit || 3800);
}

// ======================= TIN LẤY DANH SÁCH REEL (cùng khuôn với các tin khác) =======================
//   ✅ FACEBOOK · LẤY DANH SÁCH REEL   (ℹ️ KHÔNG CÓ REEL · ⚠️ CÓ LỖI · ❌ LỖI)
//   mỗi dòng kết quả là một Page: { success, target, page_id, page_name, count, has_more, can_paginate, via, error }
function summarizeReels(results) {
	const rows = (results || []).filter((r) => r && typeof r === 'object' && (r.count !== undefined || r.success === false));
	const failures = rows.filter((r) => r.success === false || r.error).length;
	const reels = rows.filter((r) => r.success !== false && !r.error).reduce((a, r) => a + (Number(r.count) || 0), 0);
	return { active: reels, failures };
}
function formatReelsNotice(o) {
	const platform = o.platform || 'Facebook';
	const rows = (o.results || []).filter((r) => r && typeof r === 'object' && (r.count !== undefined || r.success === false));
	const ok = rows.filter((r) => r.success !== false && !r.error);
	const bad = rows.filter((r) => r.success === false || r.error);
	const total = ok.reduce((a, r) => a + (Number(r.count) || 0), 0);
	const partial = ok.filter((r) => r.has_more && !r.can_paginate);
	let icon, title, status;
	if (!rows.length || (bad.length && !ok.length)) { icon = '❌'; title = 'LẤY DANH SÁCH REEL · LỖI'; status = 'Không lấy được danh sách reel'; }
	else if (bad.length) { icon = '⚠️'; title = 'LẤY DANH SÁCH REEL · CÓ LỖI'; status = 'Lấy được ' + total + ' reel từ ' + ok.length + ' Page · ' + bad.length + ' Page lỗi'; }
	else if (!total) { icon = 'ℹ️'; title = 'LẤY DANH SÁCH REEL · KHÔNG CÓ REEL'; status = 'Không thấy reel nào ở ' + ok.length + ' Page'; }
	else { icon = '✅'; title = 'LẤY DANH SÁCH REEL'; status = 'Lấy được ' + total + ' reel từ ' + ok.length + ' Page'; }
	const titleLine = (suffix) => bold(icon + ' ' + platform.toLocaleUpperCase('vi-VN') + ' · ' + title + (suffix ? ' ' + suffix : ''));
	const L = [titleLine(''), ''];
	if (o.accountName || o.accountUid) L.push('👤 ' + bold('Tài khoản:') + ' ' + esc((o.accountName ? o.accountName + ' · ' : '') + (o.accountUid || '')));
	L.push('🌐 ' + bold('Nền tảng:') + ' ' + esc(platform));
	if (o.workflow && o.workflow.name) L.push('🔑 ' + bold('Workflow:') + ' ' + link(o.workflow.name, o.workflow.url));
	L.push('📌 ' + bold('Trạng thái:') + ' ' + esc(status));
	const info = [];
	if (o.limit) info.push('• Tối đa mỗi Page: ' + o.limit + ' reel');
	if (o.outputMode) info.push('• Kiểu kết quả: ' + esc(o.outputMode === 'rows' ? 'mỗi reel một dòng' : 'giống node cộng đồng (posts.data)'));
	if (o.fetchVia) info.push('• Cách lấy: ' + esc(o.fetchVia === 'browser' ? 'trình duyệt thật (tự cuộn)' : o.fetchVia === 'mixed' ? 'trình duyệt thật, có Page phải lùi về HTTP' : 'HTTP nhẹ (chỉ trang đầu hoặc phân trang đã dán)'));
	if (o.browserNote) info.push('• Trình duyệt không dùng được: ' + esc(String(o.browserNote).slice(0, 140)));
	if (o.accountTries > 1) info.push('• Đã đổi tài khoản ' + (o.accountTries - 1) + ' lần vì phiên lỗi');
	if (info.length) L.push('', '📝 ' + bold('Thông tin lượt chạy'), ...info);
	if (ok.length) L.push('', '🎬 ' + bold('Kết quả (' + ok.length + ' Page)'), ...ok.slice(0, 12).map((r) => '• ' + esc((r.page_name || r.target || r.id || 'Page') + (r.page_id ? ' · ' + r.page_id : '') + ': ' + (r.count || 0) + ' reel' + (r.has_more && !r.can_paginate ? ' (chỉ trang đầu)' : r.has_more ? ' (còn nữa)' : ''))), ...(ok.length > 12 ? [esc('… và ' + (ok.length - 12) + ' Page nữa')] : []));
	for (const r of bad) L.push('❌ ' + esc((r.page_name || r.target || r.id || 'Page') + ': ' + shortErr(r.error)));
	const notes = [];
	if (partial.length) notes.push(partial.length + ' Page còn reel nhưng mới lấy trang đầu: dán Doc ID phân trang để lấy thêm');
	const gerr = ok.filter((r) => r.graphql_error);
	if (gerr.length) notes.push(gerr.length + ' Page lỗi khi phân trang (Doc ID có thể đã đổi, bắt lại và dán đè): ' + shortErr(gerr[0].graphql_error));
	if (o.durationMs) notes.push('Chạy ' + Math.max(1, Math.round(o.durationMs / 1000)) + ' giây');
	L.push('', '⏰ ' + bold('Thời gian:') + ' ' + esc(vnClock(o.atMs === undefined ? Date.now() : o.atMs)));
	if (notes.length) L.push('📄 ' + bold('Ghi chú:') + ' ' + esc(notes.join(' · ')));
	L.push(versionLine({}));
	return splitByLines(L, titleLine, o.limitChars || 3800);
}

// ======================= TIN BÁO CÁO NGÀY (cùng khuôn với các tin khác) =======================
//   ✅ FACEBOOK · BÁO CÁO NGÀY dd/mm/yyyy
//   🌐 Nền tảng / 🔑 Workflow (hyperlink) / 📌 Trạng thái / 🗓 Kỳ báo cáo
//   📊 Tổng quan: số workflow, lượt chạy, tổng số liệu cộng dồn theo nhãn
//   🔹 <tên workflow = hyperlink> — N lượt: mỗi node một dòng (số liệu tự lấy từ nhật ký, không viết cứng loại node)
//   🩺 Sức khỏe hiện tại: tài khoản, tạm dừng, Page chỉ có Meta Business Suite, hạn mức ngày đã dùng
// r: kết quả của fbReport.buildReport. o: { platform, workflow: { name, url }, atMs, limit }
function formatReportNotice(r, o = {}) {
	const platform = o.platform || 'Facebook';
	const t = r.totals;
	const vnc = (ms) => vnClock(ms);
	const hhmm = (ms) => vnClock(ms).replace(/^(\d\d:\d\d) - (\d\d\/\d\d)\/\d{4}$/, '$1 $2');
	let icon, head;
	if (r.level === 'none') { icon = 'ℹ️'; head = r.log_empty ? 'Chưa có nhật ký hoạt động' : 'Không có hoạt động nào trong kỳ báo cáo'; }
	else if (r.level === 'bad') { icon = '❌'; head = 'Có vấn đề nghiêm trọng'; }
	else if (r.level === 'warn') { icon = '⚠️'; head = 'Có cảnh báo'; }
	else { icon = '✅'; head = 'Ổn'; }
	const parts = [head];
	if (t.runs) parts.push(t.runs + ' lượt chạy');
	if (t.error) parts.push(t.error + ' lượt lỗi');
	if (t.warn) parts.push(t.warn + ' lượt cảnh báo');
	if (r.stale.length) parts.push(r.stale.length + ' node không thấy chạy');
	const titleLine = (suffix) => bold(icon + ' ' + platform.toLocaleUpperCase('vi-VN') + ' · ' + r.period.title + (suffix ? ' ' + suffix : ''));

	const L = [titleLine(''), ''];
	L.push('🌐 ' + bold('Nền tảng:') + ' ' + esc(platform));
	if (o.workflow && o.workflow.name) L.push('🔑 ' + bold('Workflow:') + ' ' + link(o.workflow.name, o.workflow.url));
	L.push('📌 ' + bold('Trạng thái:') + ' ' + esc(parts.join(' · ')));
	L.push('🗓 ' + bold('Kỳ báo cáo:') + ' ' + esc(r.period.range));

	if (t.runs) {
		L.push('', '📊 ' + bold('Tổng quan'));
		L.push('• ' + esc(r.workflows.length + ' workflow · ' + t.runs + ' lượt chạy' + (t.manual ? ' (' + t.manual + ' chạy tay)' : '') + ' · ' + t.ok + ' ổn · ' + t.warn + ' cảnh báo · ' + t.error + ' lỗi'));
		if (t.dryRuns) L.push('• ' + esc('Chạy thử: ' + t.dryRuns + ' lượt (không tính vào số liệu bên dưới)'));
		if (r.overview.length) L.push('• ' + esc(r.overview.slice(0, 8).map((x) => x.label + ' ' + x.sum).join(' · ') + (r.overview.length > 8 ? ' · …' : '')));
		for (const w of r.workflows) {
			L.push('', '🔹 ' + (w.url ? link(w.name, w.url).replace(/^<a /, '<b><a ').replace(/<\/a>$/, '</a></b>') : bold(w.name)) + esc(' — ' + w.runs + ' lượt' + (w.error ? ' · ' + w.error + ' lỗi' : '') + (w.warn ? ' · ' + w.warn + ' cảnh báo' : '')));
			for (const n of w.nodes) {
				const m = Object.keys(n.metrics).filter((k) => n.metrics[k] > 0).map((k) => n.labels[k] + ' ' + n.metrics[k]);
				const q = n.extra && n.extra.queue && n.extra.queue.pages_total ? ' · bài ' + (n.extra.queue.label ? '"' + n.extra.queue.label + '" ' : '') + (n.extra.queue.pages_done || 0) + '/' + n.extra.queue.pages_total + ' Page' + (n.extra.queue.complete ? ' (hoàn tất)' : '') : '';
				L.push('• ' + esc(n.node_label + (n.op_label || n.dry ? ' (' + [n.op_label, n.dry ? 'chạy thử' : ''].filter(Boolean).join(', ') + ')' : '') + ': ' + n.runs + ' lượt' + (m.length ? ' · ' + m.join(' · ') : ' · không có việc mới') + q + (n.error ? ' · ' + n.error + ' lượt lỗi' : '') + (n.warn ? ' · ' + n.warn + ' lượt cảnh báo' : '')));
				if (n.who.length) L.push('   ↳ ' + esc(n.who.slice(0, 3).join(', ') + (n.who.length > 3 ? ', …' : '')));
			}
			for (const e of w.errors.slice(0, 3)) L.push('⚠️ ' + esc(e.count + '× ' + shortErr(e.msg)));
		}
	}
	for (const x of r.stale.slice(0, 5)) L.push('', '⏸ ' + esc('Không thấy chạy trong kỳ: ' + x.workflow + ' — ' + x.node + (x.op_label ? ' (' + x.op_label + ')' : '') + ' (lần cuối ' + hhmm(x.last) + ')'));

	const h = r.health;
	if (h) {
		const lines = [];
		if (h.accounts.length) {
			const alive = h.accounts.filter((a) => !a.dead && a.status === 'alive').length;
			const recent = h.accounts.map((a) => a.hours_since_check).filter((x) => x !== null && x !== undefined);
			const newest = recent.length ? Math.min(...recent) : null;
			lines.push('• ' + esc('Tài khoản đang chạy: ' + h.accounts.length + ' · còn sống ' + alive + '/' + h.accounts.length + (h.accounts.some((a) => a.dead) ? ' · hết hạn: ' + h.accounts.filter((a) => a.dead).map((a) => a.name || a.uid).join(', ') : '') + (newest !== null ? ' · kiểm tra gần nhất ' + (newest < 1 ? '<1' : Math.round(newest)) + ' giờ trước' : '')));
		}
		const fl = h.fleet;
		if (fl && fl.accounts.length) lines.push('• ' + esc('Tổng: ' + fl.pages_total + ' Page quản lý' + (fl.has_group_data ? ' · nhóm đang ở: nick ' + dot(fl.nick_groups_total) + ', Page ' + dot(fl.page_groups_total) : '') + ' · tool đã vào ' + dot(fl.joined_total) + ' nhóm' + (fl.pending_total ? ' (chờ duyệt ' + dot(fl.pending_total) + ')' : '')));
		if (h.page_sessions) lines.push('• ' + esc('Phiên Page đã lưu: ' + h.page_sessions));
		for (const p of h.paused.slice(0, 3)) lines.push('• ' + esc((p.kind === 'join' ? 'Tạm dừng tham gia nhóm (Facebook báo lỗi liên tiếp): ' : 'Tạm dừng (Facebook giới hạn): ') + (p.name ? p.name + ' (' + p.id + ')' : p.id) + ' đến ' + hhmm(p.until) + (p.strikes > 1 ? ' (lần ' + p.strikes + ', thời gian dừng đã tăng)' : '') + (p.reason ? ' — ' + shortErr(p.reason) : '')));
		if (h.paused.length > 3) lines.push('• ' + esc('… và ' + (h.paused.length - 3) + ' mục tạm dừng nữa'));
		if (h.group_blocks) lines.push('• ' + esc('Nhóm đang nghỉ dài vì Facebook không cho đăng: ' + h.group_blocks + ' (tự thử lại sau 30 ngày)'));
		if (h.no_access_pages) lines.push('• ' + esc('Page chỉ có quyền Meta Business Suite: ' + h.no_access_pages));
		if (h.daily.length) {
			const byAcc = new Map();
			for (const d of h.daily) { if (!byAcc.has(d.uid)) byAcc.set(d.uid, { name: d.name || d.uid, parts: [] }); byAcc.get(d.uid).parts.push((d.action === 'join' ? 'tham gia ' : 'đăng ') + d.used); }
			lines.push('• ' + esc('Đã dùng trong 24 giờ qua: ' + [...byAcc.values()].slice(0, 6).map((a) => a.name + ' ' + a.parts.join(', ')).join(' · ') + ' nhóm'));
		}
		for (const i of h.issues.slice(0, 6)) lines.push('⚠️ ' + esc(i));
		if (lines.length) L.push('', '🩺 ' + bold('Sức khỏe hiện tại'), ...lines);
		// Từng tài khoản: bao nhiêu Page quản lý, đang ở bao nhiêu nhóm, đã vào bao nhiêu nhóm qua tool
		if (fl && fl.accounts.length) {
			L.push('', '👥 ' + bold('Từng tài khoản') + ' ' + esc('(Page · nhóm đang ở · tool đã vào)'));
			for (const x of fl.accounts) {
				const grp = x.nick_groups === null && x.page_groups === null ? 'chưa có số liệu nhóm' : 'nhóm: nick ' + (x.nick_groups === null ? '?' : dot(x.nick_groups)) + ', Page ' + (x.page_groups === null ? '?' : dot(x.page_groups) + (x.pages_with_data < x.pages ? ' (mới quét ' + x.pages_with_data + '/' + x.pages + ' Page)' : ''));
				L.push('• ' + esc((x.dead ? '✖ ' : '') + (x.name || x.uid) + ' — ' + x.pages + ' Page · ' + grp + ' · tool: vào ' + dot(x.joined) + (x.pending ? ', chờ ' + dot(x.pending) : '')));
			}
		}
	}

	const notes = [];
	if (r.log_empty) notes.push('Các node Facebook ghi nhật ký từ lúc cập nhật bản này, nên báo cáo đầy đủ bắt đầu từ ngày kế tiếp');
	else if (r.partial) notes.push('Nhật ký chỉ có từ ' + hhmm(r.log_start) + ' nên số liệu trước thời điểm đó có thể thiếu');
	L.push('', '⏰ ' + bold('Thời gian:') + ' ' + esc(vnc(o.atMs === undefined ? Date.now() : o.atMs)));
	if (notes.length) L.push('📄 ' + bold('Ghi chú:') + ' ' + esc(notes.join(' · ')));
	L.push(versionLine({}));
	return splitByLines(L, titleLine, o.limit || 3800);
}

// Bản văn bản thuần (không thẻ HTML) để gửi lại nếu Telegram từ chối bản HTML
function stripHtml(html) {
	return String(html).replace(/<[^>]+>/g, '').replace(/\u200B/g, '').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&');
}

module.exports = { NODE_VERSION, EVENTS, VIA, esc, vnClock, vnDay, deviceLabel, versionLine, formatLoginNotice, formatPostNotice, formatJoinNotice, formatReportNotice, formatBioNotice, summarizeBio, formatReelsNotice, summarizeReels, summarizeJoin, mediaText, bold, link, stripHtml };
