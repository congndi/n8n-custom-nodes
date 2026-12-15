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

const NODE_VERSION = '2.1.0'; // phiên bản gói node tùy chỉnh (tăng mỗi lần có thay đổi lớn)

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
const SKIP_LABEL = { cooldown: 'đang nghỉ', filtered: 'không khớp từ khóa', already_posted: 'đã đăng bài này', posted_by_other: 'Page/nick khác đã đăng bài này', in_progress: 'lượt khác đang đăng', recent_error: 'vừa lỗi (chờ 6 giờ)' };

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
	else if (complete) { icon = '🏁'; title = 'BÀI ĐÃ HOÀN TẤT'; status = 'Hoàn tất · ' + (queue.complete_reason === 'max_active_days' ? 'đã quá ' + queue.active_days + ' ngày' : 'mọi Page đã hết nhóm'); }
	else if (!act.length && (errs.length || failures.length)) { icon = '❌'; title = 'ĐĂNG BÀI NHÓM · LỖI'; status = 'Không đăng được'; }
	else if (errs.length) { icon = '⚠️'; title = 'ĐĂNG BÀI NHÓM · CÓ PAGE LỖI'; status = (okStatus || 'Chưa đăng được') + ' · ' + errs.length + ' Page lỗi'; }
	else if (act.length && !postedG && pendingG) { icon = '⏳'; title = 'ĐĂNG BÀI NHÓM · CHỜ DUYỆT'; status = okStatus; }
	else if (act.length) { icon = '✅'; title = 'ĐĂNG BÀI NHÓM'; status = okStatus || 'Đã đăng'; }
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
			L.push('', '🏢 ' + bold(r.page_name || r.page_id) + (r.page_name ? ' · ' + esc(r.page_id) : '') + (r.account_name ? ' · nick ' + esc(r.account_name) : ''));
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
		const lines = idle.slice(0, 5).map((r) => 'ℹ️ Page bỏ qua: ' + esc(r.page_name || r.page_id) + ' · ' + esc(rs(r)));
		if (idle.length > 5) lines.push('ℹ️ ' + esc('… và ' + (idle.length - 5) + ' Page nữa cũng bỏ qua'));
		if (blocks.length || failures.length) L.push(...lines); else L.push('', ...lines);
	}

	// ----- thời gian + ghi chú + phiên bản -----
	const sk0 = (rot && rot.skipped_pages) || [];
	const noFb = sk0.filter((x) => /Meta Business Suite/.test(x.reason || ''));
	const dead = sk0.filter((x) => !/Meta Business Suite/.test(x.reason || '') && x.account_uid);
	const notes = [];
	if (dry) notes.push('Chạy thử nên không đăng và không ghi trạng thái');
	else if (queue && queue.pages_total !== undefined) {
		notes.push('Tiến độ bài ' + queue.pages_exhausted + '/' + queue.pages_total + ' Page đã hết nhóm');
		if (queue.groups_posted) notes.push(queue.groups_posted + ' nhóm đã nhận bài');
	}
	if (rot && rot.total_pages !== undefined) notes.push('Vòng xoay ' + rot.total_pages + ' Page' + (rot.accounts > 1 ? ' / ' + rot.accounts + ' tài khoản' : ''));
	if (noFb.length) notes.push('Loại ' + noFb.length + ' Page chỉ có Meta Business Suite');
	if (dead.length) notes.push('Bỏ qua ' + dead.length + ' tài khoản không dùng được');
	if (complete) notes.push('Bài chuyển sang trạng thái hoàn tất');
	if (o.durationMs) notes.push('Chạy ' + Math.max(1, Math.round(o.durationMs / 1000)) + ' giây');
	L.push('', '⏰ ' + bold('Thời gian:') + ' ' + esc(vnClock(o.atMs === undefined ? Date.now() : o.atMs)));
	if (notes.length) L.push('📄 ' + bold('Ghi chú:') + ' ' + esc(notes.join(' · ')));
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

// Bản văn bản thuần (không thẻ HTML) để gửi lại nếu Telegram từ chối bản HTML
function stripHtml(html) {
	return String(html).replace(/<[^>]+>/g, '').replace(/\u200B/g, '').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&');
}



// ================== BAO CAO & SUC KHOE (dung chung cho ZaloReport) ==================
// Dung dung esc/link/vnClock da co san o tren. Tach thanh nhieu phan khi qua dai (gioi han
// mem ~3800 ky tu/phan) - dung quy tac da chot: cat theo DONG, tieu de ghi "(i/n)".
function formatReportNotice(report, opts) {
  opts = opts || {};
  const atMs = opts.atMs;
  const bold = (v) => '<b>' + esc(v) + '</b>';
  const icon = { ok: '\u2705', warn: '\u26a0\ufe0f', bad: '\u274c', none: '\u2139\ufe0f' }[report.level] || '\u2139\ufe0f';
  const lines = [];
  lines.push(bold(icon + ' ZALO \u00b7 ' + report.period.title));
  lines.push('');
  lines.push('\ud83c\udf10 ' + bold('N\u1ec1n t\u1ea3ng:') + ' Zalo');
  lines.push('\ud83d\udcc5 ' + bold('K\u1ef3:') + ' ' + esc(report.period.range));
  if (report.log_empty) {
    lines.push('\ud83d\udccc ' + bold('Tr\u1ea1ng th\u00e1i:') + ' Ch\u01b0a c\u00f3 d\u1eef li\u1ec7u nh\u1eadt k\u00fd n\u00e0o (node m\u1edbi c\u1eadp nh\u1eadt, \u0111\u1ee3i l\u01b0\u1ee3t ch\u1ea1y ti\u1ebfp theo)');
  } else {
    const t = report.totals;
    lines.push('\ud83d\udccc ' + bold('T\u1ed5ng quan:') + ' ' + t.runs + ' l\u01b0\u1ee3t ch\u1ea1y \u00b7 ' + t.ok + ' \u1ed5n \u00b7 ' + t.warn + ' c\u1ea3nh b\u00e1o \u00b7 ' + t.error + ' l\u1ed7i' + (report.partial ? ' (nh\u1eadt k\u00fd b\u1eaft \u0111\u1ea7u gi\u1eefa k\u1ef3)' : ''));
  }

  if (report.overview && report.overview.length) {
    lines.push('', '\ud83d\udcca ' + bold('T\u1ed5ng h\u1ee3p (to\u00e0n h\u1ec7 th\u1ed1ng):'));
    for (const o of report.overview) lines.push('\u2022 ' + esc(o.label) + ': ' + o.sum);
  }

  if (report.workflows && report.workflows.length) {
    lines.push('', '\ud83d\udc65 ' + bold('Theo t\u1eebng workflow:'));
    for (const w of report.workflows) {
      lines.push(w.url ? link(w.name, w.url) : esc(w.name));
      for (const n of w.nodes) {
        const metricStr = Object.keys(n.metrics).map((k) => n.labels[k] + ': ' + n.metrics[k]).join(' \u00b7 ');
        lines.push('  \u2022 ' + esc(n.node_label) + (n.op_label ? ' (' + esc(n.op_label) + ')' : '') + (n.dry ? ' [ch\u1ea1y th\u1eed]' : '') + ': ' + metricStr);
      }
      for (const e of w.errors.slice(0, 3)) lines.push('  \u26a0\ufe0f ' + esc(e.msg) + (e.count > 1 ? ' (x' + e.count + ')' : ''));
    }
  }

  if (report.stale && report.stale.length) {
    lines.push('', '\u23ed ' + bold('C\u00f3 v\u1ebb \u0111\u00e3 ng\u1eebng ch\u1ea1y theo l\u1ecbch:'));
    for (const s of report.stale.slice(0, 5)) lines.push('\u2022 ' + esc(s.workflow) + ' - ' + esc(s.node) + (s.op_label ? ' (' + esc(s.op_label) + ')' : ''));
  }

  if (report.health) {
    lines.push('', '\ud83c\udfe5 ' + bold('S\u1ee9c kh\u1ecfe hi\u1ec7n t\u1ea1i:'));
    lines.push('\u2022 ' + report.health.accounts.length + ' t\u00e0i kho\u1ea3n \u0111\u00e3 l\u01b0u');
    for (const iss of report.health.issues) lines.push('\u26a0\ufe0f ' + esc(iss));
  }

  lines.push('', '\u23f0 ' + bold('Th\u1eddi gian t\u1ea1o b\u00e1o c\u00e1o:') + ' ' + esc(vnClock(atMs || Date.now())));

  const LIMIT = 3800;
  const parts = [];
  let cur = [];
  let curLen = 0;
  for (const line of lines) {
    const lineLen = line.length + 1;
    if (curLen + lineLen > LIMIT && cur.length) {
      parts.push(cur.join('\n'));
      cur = [];
      curLen = 0;
    }
    cur.push(line);
    curLen += lineLen;
  }
  if (cur.length) parts.push(cur.join('\n'));

  if (parts.length > 1) {
    const titleLine = bold(icon + ' ZALO \u00b7 ' + report.period.title);
    return parts.map((p, i) => p.replace(titleLine, bold(icon + ' ZALO \u00b7 ' + report.period.title + ' (' + (i + 1) + '/' + parts.length + ')')));
  }
  return parts;
}

module.exports = {
  formatReportNotice, NODE_VERSION, EVENTS, VIA, esc, vnClock, vnDay, deviceLabel, versionLine, formatLoginNotice, formatPostNotice, mediaText, link, stripHtml };
