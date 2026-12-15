'use strict';
const https = require('https');
const http = require('http');

function jazoest(dtsg) {
	let sum = 0;
	for (let i = 0; i < dtsg.length; i++) sum += dtsg.charCodeAt(i);
	return '2' + sum;
}

function randomUuid() {
	const b = require('crypto').randomBytes(16);
	b[6] = (b[6] & 0x0f) | 0x40;
	b[8] = (b[8] & 0x3f) | 0x80;
	const h = b.toString('hex');
	return `${h.slice(0,8)}-${h.slice(8,12)}-${h.slice(12,16)}-${h.slice(16,20)}-${h.slice(20)}`;
}

function buildComposedText(text) {
	const lines = text.split('\n');
	return {
		block_data: lines.map(() => '{}'),
		block_depths: lines.map(() => 0),
		block_types: lines.map(() => 0),
		blocks: lines,
		entities: lines.map(() => '[]'),
		entity_map: '{}',
		inline_styles: lines.map(() => '[]'),
	};
}

function buildGroupsXposting(groupIds) {
	return groupIds.map((id) => ({ xpost_audience: { to_id: String(id) } }));
}

function buildVariables({ text, mainGroupId, pageActorId, crosspostGroupIds, sessionId, photoIds = [] }) {
	const input = {
		composer_entry_point: 'hosted_inline_composer',
		composer_source_surface: 'group',
		composer_type: 'group',
		logging: { composer_session_id: sessionId },
		source: 'WWW',
		message: { ranges: [], text },
		with_tags_ids: null,
		inline_activities: [],
		text_format_preset_id: '0',
		groups_schedule_xposting: buildGroupsXposting(crosspostGroupIds),
		group_flair: { flair_id: null },
		attachments: photoIds.map((id) => ({ photo: { id: String(id) } })),
		composed_text: buildComposedText(text),
		navigation_data: { attribution_id_v2: '' },
		tracking: [null],
		event_share_metadata: { surface: 'newsfeed' },
		audience: { to_id: String(mainGroupId) },
		actor_id: String(pageActorId),
		client_mutation_id: '1',
	};
	return {
		input,
		feedLocation: 'GROUP',
		feedbackSource: 0,
		focusCommentID: null,
		gridMediaWidth: null,
		groupID: null,
		scale: 2,
		privacySelectorRenderLocation: 'COMET_STREAM',
		checkPhotosToReelsUpsellEligibility: false,
		referringStoryRenderLocation: null,
		renderLocation: 'group',
		useDefaultActor: false,
		inviteShortLinkKey: null,
		isFeed: false,
		isFundraiser: false,
		isFunFactPost: false,
		isGroup: true,
		isEvent: false,
		isTimeline: false,
		isSocialLearning: false,
		isPageNewsFeed: false,
		isProfileReviews: false,
		isWorkSharedDraft: false,
		// Relay provider variables — required by Facebook's GraphQL backend
		'__relay_internal__pv__CometUFIShareActionMigrationrelayprovider': true,
		'__relay_internal__pv__GHLShouldChangeSponsoredDataFieldNamerelayprovider': true,
		'__relay_internal__pv__GHLShouldChangeAdIdFieldNamerelayprovider': true,
		'__relay_internal__pv__CometUFI_dedicated_comment_routable_dialog_gkrelayprovider': true,
		'__relay_internal__pv__CometUFICommentAutoTranslationTyperelayprovider': 'AUTO_TRANSLATE',
		'__relay_internal__pv__IsWorkUserrelayprovider': false,
		'__relay_internal__pv__CometUFICommentAvatarStickerAnimatedImagerelayprovider': false,
		'__relay_internal__pv__CometUFICommentActionLinksRewriteEnabledrelayprovider': true,
		'__relay_internal__pv__CometUFIReactionsEnableShortNamerelayprovider': false,
		'__relay_internal__pv__CometUFISingleLineUFIrelayprovider': true,
		'__relay_internal__pv__CometFeedStory_enable_reactor_facepilerelayprovider': false,
		'__relay_internal__pv__CometFeedStory_enable_social_bubblesrelayprovider': false,
		'__relay_internal__pv__FBReels_deprecate_short_form_video_context_gkrelayprovider': true,
		'__relay_internal__pv__FBReels_enable_view_dubbed_audio_type_gkrelayprovider': true,
		'__relay_internal__pv__CometFeedShareMedia_shouldPrefetchShareImagerelayprovider': true,
		'__relay_internal__pv__CometImmersivePhotoCanUserDisable3DMotionrelayprovider': false,
		'__relay_internal__pv__WorkCometIsEmployeeGKProviderrelayprovider': false,
		'__relay_internal__pv__IsMergQAPollsrelayprovider': false,
		'__relay_internal__pv__FBReelsMediaFooter_comet_enable_reels_ads_gkrelayprovider': true,
		'__relay_internal__pv__relay_provider_comet_ufi_ssr_seo_deferrelayprovider': true,
		'__relay_internal__pv__FBReelsIFUTileContent_reelsIFUPlayOnHoverrelayprovider': true,
		'__relay_internal__pv__GroupsCometGYSJFeedItemHeightrelayprovider': 206,
		'__relay_internal__pv__StoriesShouldEnablePhotosensitiveContentWarningrelayprovider': false,
		'__relay_internal__pv__ShouldEnableBakedInTextStoriesrelayprovider': false,
		'__relay_internal__pv__StoriesShouldIncludeFbNotesrelayprovider': true,
		'__relay_internal__pv__groups_comet_use_glvrelayprovider': false,
		'__relay_internal__pv__GHLShouldChangeSponsoredAuctionDistanceFieldNamerelayprovider': true,
		'__relay_internal__pv__GHLShouldUseSponsoredAuctionLabelFieldNameV1relayprovider': true,
		'__relay_internal__pv__GHLShouldUseSponsoredAuctionLabelFieldNameV2relayprovider': false,
	};
}

// maxBytes: trần dung lượng phản hồi (mặc định 3 MB). Trang Facebook đầy đủ có thể dài 3 đến 8 MB: đọc trang thì truyền trần lớn hơn, nếu không phần CUỐI trang (nơi có nhiều mã cần dùng) sẽ bị cắt mất.
function httpsRequest({ method, hostname, path, headers, body, timeoutMs, maxBytes }) {
	return new Promise((resolve, reject) => {
		const MAX = Number(maxBytes) > 0 ? Number(maxBytes) : 3000000;
		let done = false;
		const finish = (fn, val) => { if (!done) { done = true; fn(val); } };
		const req = https.request({ method, hostname, path, headers, timeout: timeoutMs }, (res) => {
			const chunks = [];
			let size = 0;
			res.on('data', (c) => { size += c.length; chunks.push(c); if (size > MAX) res.destroy(); });
			const end = () => finish(resolve, { status: res.statusCode, body: Buffer.concat(chunks).toString('utf8'), location: String(res.headers.location || ''), truncated: size > MAX });
			res.on('end', end);
			res.on('close', end);
			res.on('error', (e) => finish(reject, e));
		});
		req.on('timeout', () => { req.destroy(); finish(reject, new Error('Hết thời gian chờ')); });
		req.on('error', (e) => finish(reject, e));
		if (body) req.write(body);
		req.end();
	});
}

async function fetchFreshTokens(groupId, cookie, userAgent) {
	function extractTokens(body) {
		const dtsgMatch =
			body.match(/"DTSGInitialData"\s*,\s*\[\]\s*,\s*\{"token":"([^"]+)"/) ||
			body.match(/name="fb_dtsg"\s+value="([^"]+)"/) ||
			body.match(/"DTSGInitData".*?"token":"([^"]+)"/);
		const lsdMatch =
			body.match(/"LSD"\s*,\s*\[\]\s*,\s*\{"token":"([^"]+)"/) ||
			body.match(/name="lsd"\s+value="([^"]+)"/);
		if (!dtsgMatch || !lsdMatch) return null;
		// __s và __hsi là session fingerprint — cần thiết cho mutation requests
		const sMatch = body.match(/"__s"\s*:\s*"([a-z0-9:]+)"/) || body.match(/[?&]__s=([a-z0-9%:]+)/);
		const hsiMatch = body.match(/"__hsi"\s*:\s*"(\d+)"/);
		const revMatch = body.match(/"__rev"\s*:\s*(\d+)/);
		return {
			fbDtsg: dtsgMatch[1],
			lsd: lsdMatch[1],
			__s: sMatch ? decodeURIComponent(sMatch[1]) : '',
			__hsi: hsiMatch ? hsiMatch[1] : '',
			__rev: revMatch ? revMatch[1] : '',
		};
	}

	// Thử nhiều URL theo thứ tự — personal cookie có thể không vào được trang nhóm Page-only
	const paths = [
		'/groups/' + encodeURIComponent(groupId),   // trang nhóm (nếu cá nhân là thành viên)
		'/groups/joins/?nav_source=tab',              // trang nhóm đã tham gia (cá nhân)
		'/pages/?category=your_pages&__mmr=1&_rdr',  // trang pages quản lý
		'/',                                          // home page (follow redirect nếu cần)
	];
	for (const path of paths) {
		try {
			// Follow up to 2 redirects for each path
			let curPath = path;
			for (let hop = 0; hop <= 2; hop++) {
				const res = await httpsRequest({
					method: 'GET',
					hostname: 'www.facebook.com',
					path: curPath,
					headers: {
						'user-agent': userAgent,
						accept: 'text/html,application/xhtml+xml',
						'accept-language': 'vi-VN,vi;q=0.9',
						'accept-encoding': 'identity',
						'sec-fetch-dest': 'document',
						'sec-fetch-mode': 'navigate',
						'sec-fetch-site': 'none',
						'upgrade-insecure-requests': '1',
						cookie,
					},
					timeoutMs: 15000,
				});
				if (res.status === 200) {
					const tokens = extractTokens(res.body);
					if (tokens) return tokens;
					break; // 200 but no tokens, try next path
				}
				if ((res.status === 301 || res.status === 302 || res.status === 307) && res.location) {
					try {
						const url = new URL(res.location, 'https://www.facebook.com');
						if (url.hostname === 'www.facebook.com') { curPath = url.pathname + url.search; continue; }
					} catch (e) { /* ignore */ }
				}
				break; // non-200/redirect, try next path
			}
		} catch (e) { /* try next path */ }
	}
	throw new Error('Không lấy được fb_dtsg/lsd từ Facebook. Cookie có thể đã hết hạn — hãy chạy lại extension để lấy cookie mới.');
}

// Tải ảnh từ URL (hỗ trợ http/https, tối đa 3 redirect)
async function downloadFromUrl(imageUrl, hop = 0) {
	if (hop > 4) throw new Error('Quá nhiều redirect khi tải ảnh: ' + imageUrl);
	return new Promise((resolve, reject) => {
		const lib = imageUrl.startsWith('https') ? https : http;
		const req = lib.get(imageUrl, { timeout: 30000 }, (res) => {
			if (res.statusCode >= 300 && res.statusCode < 400 && res.headers.location) {
				const loc = res.headers.location.startsWith('http') ? res.headers.location : new URL(res.headers.location, imageUrl).href;
				resolve(downloadFromUrl(loc, hop + 1));
				return;
			}
			if (res.statusCode !== 200) { reject(new Error('HTTP ' + res.statusCode + ' khi tải: ' + imageUrl)); return; }
			const chunks = [];
			let size = 0;
			res.on('data', (c) => {
				size += c.length;
				if (size > 15 * 1024 * 1024) { res.destroy(); reject(new Error('Ảnh > 15 MB: ' + imageUrl)); return; }
				chunks.push(c);
			});
			res.on('end', () => resolve({ buffer: Buffer.concat(chunks), contentType: (res.headers['content-type'] || 'image/jpeg').split(';')[0].trim() }));
			res.on('error', reject);
		});
		req.on('error', reject);
		req.on('timeout', () => { req.destroy(); reject(new Error('Timeout tải ảnh: ' + imageUrl)); });
	});
}

// Upload ảnh lên Facebook — dùng upload.facebook.com với auth params trong URL query
async function uploadPhotoToFacebook({ cookie, userAgent, pageActorId, fbDtsg, lsd, imageBuffer, contentType }) {
	const boundary = '----WebKitFormBoundary' + require('crypto').randomBytes(8).toString('hex').toUpperCase();
	const ext = { 'image/jpeg': 'jpg', 'image/png': 'png', 'image/gif': 'gif', 'image/webp': 'webp' }[contentType] || 'jpg';
	const uploadId = 'jsc_c_' + require('crypto').randomBytes(3).toString('hex');
	
	const textPart = (name, value) => Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="${name}"\r\n\r\n${value}\r\n`);
	const body = Buffer.concat([
		textPart('source', '8'),
		textPart('profile_id', String(pageActorId)),
		textPart('waterfallxapp', 'comet'),
		Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="farr"; filename="photo.${ext}"\r\nContent-Type: ${contentType}\r\n\r\n`),
		imageBuffer,
		Buffer.from(`\r\n`),
		textPart('upload_id', uploadId),
		Buffer.from(`--${boundary}--\r\n`),
	]);

	// Auth params đặt trong URL query string (theo đúng browser behavior)
	const params = new URLSearchParams({
		av: String(pageActorId),
		__aaid: '0',
		__user: String(pageActorId),
		__a: '1',
		__ccg: 'GOOD',
		__comet_req: '15',
		fb_dtsg: fbDtsg,
		jazoest: jazoest(fbDtsg),
		lsd,
	});

	const res = await httpsRequest({
		method: 'POST',
		hostname: 'upload.facebook.com',
		path: '/ajax/react_composer/attachments/photo/upload?' + params.toString(),
		headers: {
			'user-agent': userAgent,
			'content-type': 'multipart/form-data; boundary=' + boundary,
			'content-length': String(body.length),
			accept: '*/*',
			'accept-language': 'vi-VN,vi;q=0.9',
			origin: 'https://www.facebook.com',
			referer: 'https://www.facebook.com/',
			'sec-fetch-site': 'same-site',
			'sec-fetch-mode': 'cors',
			'sec-fetch-dest': 'empty',
			'x-asbd-id': '359341',
			cookie,
		},
		body,
		timeoutMs: 60000,
	});

	const text = res.body.replace(/^for\s*\(;;\);?\s*/, '');
	let data;
	try { data = JSON.parse(text); } catch (e) { throw new Error('Upload response không phải JSON: ' + text.slice(0, 200)); }
	if (data.error) throw new Error('Upload lỗi ' + data.error + ': ' + (data.errorSummary || data.errorDescription || '') + ' | raw: ' + text.slice(0, 150));
	const photoId = data.payload?.fbid || data.payload?.photoID || data.payload?.originalPhotoID || data.payload?.photo_id || data.payload?.id;
	if (!photoId) throw new Error('Không có photo ID. Keys: ' + Object.keys(data.payload || {}).join(',') + ' | raw: ' + text.slice(0, 200));
	return String(photoId);
}

// Đăng bài vào nhóm (kèm ảnh nếu có)
// requireAllPhotos=true: nếu có ảnh upload lỗi thì KHÔNG đăng (tránh đăng bài bán hàng mất ảnh). Mặc định tắt để giữ hành vi cũ.
// actAsPersonal=true: đăng bằng NICK CÁ NHÂN. Khi đó pageActorId phải là c_user của nick và cookie được dùng không có i_user.
async function createGroupPost({ cookie, userAgent, mainGroupId, pageActorId, text, crosspostGroupIds, imageUrls = [], requireAllPhotos = false, actAsPersonal = false }) {
	// Đăng bằng Page: cookie có i_user=<id Page> dùng cho MỌI request (cookie cá nhân thiếu header/i_user bị FB trả 400)
	const pageCookie = actAsPersonal
		? personalCookie(cookie)
		: cookie.replace(/(?:^|;\s*)i_user=[^;]*/g, '').replace(/;\s*;/g, ';').replace(/^;\s*/g, '').trim() + '; i_user=' + String(pageActorId);
	const tokens = await fetchFreshTokens(mainGroupId, pageCookie, userAgent);
	const { fbDtsg, lsd } = tokens;

	// Upload ảnh (nếu có) — dùng pageCookie
	const photoIds = [];
	const photoErrors = [];
	for (const rawUrl of imageUrls.slice(0, 10)) {
		const url = rawUrl.trim();
		if (!url) continue;
		try {
			const { buffer, contentType } = await downloadFromUrl(url);
			const photoId = await uploadPhotoToFacebook({ cookie: pageCookie, userAgent, pageActorId, fbDtsg, lsd, imageBuffer: buffer, contentType });
			photoIds.push(photoId);
		} catch (e) {
			photoErrors.push(e.message);
		}
	}

	if (requireAllPhotos && photoErrors.length) {
		return {
			httpStatus: 0, hasErrors: true, postId: null, photoIds, photoErrors, raw: '',
			errors: [{ message: 'Có ' + photoErrors.length + ' ảnh upload lỗi nên CHƯA đăng bài: ' + photoErrors[0], severity: 'ERROR' }],
		};
	}

	const variables = buildVariables({ text, mainGroupId, pageActorId, crosspostGroupIds, sessionId: randomUuid(), photoIds });
	const form = new URLSearchParams();
	form.set('av', String(pageActorId));
	form.set('__aaid', '0');
	form.set('__user', String(pageActorId));
	form.set('__a', '1');
	if (tokens.__s) form.set('__s', tokens.__s);
	if (tokens.__hsi) form.set('__hsi', tokens.__hsi);
	if (tokens.__rev) form.set('__rev', tokens.__rev);
	form.set('fb_api_caller_class', 'RelayModern');
	form.set('fb_api_req_friendly_name', 'ComposerStoryCreateMutation');
	form.set('server_timestamps', 'true');
	form.set('doc_id', '29018239674498415');
	form.set('variables', JSON.stringify(variables));
	form.set('fb_dtsg', fbDtsg);
	form.set('jazoest', jazoest(fbDtsg));
	form.set('lsd', lsd);

	const res = await httpsRequest({
		method: 'POST',
		hostname: 'www.facebook.com',
		path: '/api/graphql/',
		headers: {
			'user-agent': userAgent,
			accept: '*/*',
			'accept-language': 'vi-VN,vi;q=0.9',
			'content-type': 'application/x-www-form-urlencoded',
			origin: 'https://www.facebook.com',
			referer: 'https://www.facebook.com/groups/' + encodeURIComponent(mainGroupId),
			'sec-fetch-site': 'same-origin',
			'sec-fetch-mode': 'cors',
			'sec-fetch-dest': 'empty',
			'x-asbd-id': '359341',
			'x-fb-friendly-name': 'ComposerStoryCreateMutation',
			'x-fb-lsd': lsd,
			cookie: pageCookie,
		},
		body: form.toString(),
		timeoutMs: 30000,
	});

	const parsed = [];
	for (const line of res.body.split('\n')) {
		const t = line.trim().replace(/^for\s*\(;;\);?\s*/, '');
		if (!t) continue;
		try { parsed.push(JSON.parse(t)); } catch (e) { /* bỏ qua dòng không phải JSON */ }
	}
	// Kiểm tra top-level error (for(;;);{"error":1357054,...})
	const topErrors = parsed.filter(p => p?.error).map(p => ({
		code: p.error, message: p.errorSummary || p.errorDescription || ('FB error ' + p.error),
	}));
	const errors = [...topErrors, ...parsed.flatMap((p) => p.errors || [])];
	const postId =
		parsed
			.map((p) => p?.data?.story_create?.story?.post_id || p?.data?.story_create?.story?.legacy_story_hideable_id)
			.find(Boolean) || null;

	// SUCCESS nếu có post_id, dù có WARNING
	const hasRealError = !postId && errors.some(e => !e.severity || e.severity === 'ERROR' || e.severity === 'CRITICAL');
	return { httpStatus: res.status, hasErrors: hasRealError, errors, postId, photoIds, photoErrors, raw: res.body.slice(0, 4000) };
}

module.exports = { jazoest, buildComposedText, buildGroupsXposting, buildVariables, createGroupPost, downloadFromUrl, uploadPhotoToFacebook, _test: { randomUuid } };

// --- Parse HTML helpers ---

function parseManagedPagesHtml(html) {
	const seen = new Map();
	const re = /"(\d{10,})","name":"((?:[^"\\]|\\.)*)"/g;
	let m;
	while ((m = re.exec(html))) {
		const id = m[1];
		const name = m[2]
			.replace(/\\u([0-9a-fA-F]{4})/g, (_, h) => String.fromCharCode(parseInt(h, 16)))
			.replace(/\\n/g, ' ').replace(/\\t/g, ' ').replace(/\\\\/g, '\\').replace(/\\"/g, '"')
			.trim();
		if (!name || /^\d+$/.test(name) || name.length > 150) continue;
		if (!seen.has(id)) seen.set(id, name);
	}
	return [...seen].map(([id, name]) => ({ id, name }));
}

async function fetchManagedPages(cookie, userAgent) {
	const res = await httpsRequest({
		method: 'GET',
		hostname: 'www.facebook.com',
		path: '/pages/?category=your_pages&__mmr=1&_rdr',
		headers: {
			'user-agent': userAgent,
			accept: 'text/html,application/xhtml+xml',
			'accept-language': 'vi-VN,vi;q=0.9',
			'accept-encoding': 'identity',
			'sec-fetch-dest': 'document',
			'sec-fetch-mode': 'navigate',
			'upgrade-insecure-requests': '1',
			cookie,
		},
		timeoutMs: 20000,
	});
	if (res.status !== 200) throw new Error('Không tải được danh sách Page (HTTP ' + res.status + ').');
	const rawPages = parseManagedPagesHtml(res.body);
	// Deduplicate by ID
	const seen = new Set();
	const pages = rawPages.filter(p => seen.has(p.id) ? false : seen.add(p.id));
	if (!pages.length) throw new Error('Không tìm thấy Page nào — tài khoản chưa quản lý Page hoặc cookie đã hết hạn.');
	return pages;
}

module.exports.fetchManagedPages = fetchManagedPages;
module.exports.parseManagedPagesHtml = parseManagedPagesHtml;

// --- Nhóm của Page ---

// Thêm i_user vào cookie để Facebook biết đang act as Page
// Cookie ở chế độ cá nhân: bỏ i_user để Facebook coi request là của nick cá nhân (c_user)
function personalCookie(baseCookie) {
	return String(baseCookie || '').replace(/(?:^|;\s*)i_user=[^;]*/g, '').replace(/;\s*;/g, ';').replace(/^;\s*/g, '').trim();
}

function buildPageCookie(baseCookie, pageActorId) {
	const cleaned = baseCookie.replace(/(?:^|;\s*)i_user=[^;]*/g, '').replace(/;\s*;/g, ';').replace(/^;\s*/g, '').trim();
	return (cleaned ? cleaned + '; ' : '') + 'i_user=' + String(pageActorId);
}

// Parse group ID + name từ HTML của trang /groups/joins/
// Với mỗi /groups/NUMERIC_ID URL tìm được, search "id":"THAT_ID" trong HTML
// rồi lấy "name" trong cùng JSON block (window nhỏ ±150 chars)
function parseGroupsFromHtml(html) {
	const seen = new Map();
	const decodeStr = (s) => s
		.replace(/\\u([0-9a-fA-F]{4})/g, (_, h) => String.fromCharCode(parseInt(h, 16)))
		.replace(/\\n/g, ' ').replace(/\\t/g, ' ').replace(/\\\\/g, '\\').replace(/\\"/g, '"')
		.replace(/\\\//g, '/') // JSON thoát dấu gạch chéo (\/) -> /
		.trim();

	// Bước 1: Thu thập tất cả group IDs từ /groups/NUMERIC_ID URLs
	const groupIds = new Set();
	const urlRe = /\/groups\/(\d{10,})(?:[\/\"\\?])/g;
	let m;
	while ((m = urlRe.exec(html))) groupIds.add(m[1]);
	if (!groupIds.size) return [];

	// Bước 2: Với mỗi group ID, tìm "id":"ID" trong HTML rồi lấy name gần đó
	for (const groupId of groupIds) {
		const needle = '"' + groupId + '"';
		let pos = 0;
		let found = false;
		while (!found) {
			const idx = html.indexOf(needle, pos);
			if (idx === -1) break;
			pos = idx + 1;
			// Window nhỏ ±150 chars quanh ID để tránh cross-contamination
			const ctx = html.slice(Math.max(0, idx - 400), Math.min(html.length, idx + 400));
			// Phải là "id":"GROUPID" hoặc "entityID":"GROUPID" - không phải 1 phần số lớn hơn
			if (!ctx.match(new RegExp('[\\"\/](' + groupId + ')["\\/?]'))) continue;
			const nm = ctx.match(/"name":"((?:[^"\\]|\\.)*)"/);
			if (!nm) continue;
			const name = decodeStr(nm[1]);
			if (!name || /^\d+$/.test(name) || name.length > 150) continue;
			seen.set(groupId, name);
			found = true;
		}
		// Fallback: hiện ID nếu không tìm được tên
		if (!seen.has(groupId)) seen.set(groupId, '[ID: ' + groupId + ']');
	}

	return [...seen].map(([id, name]) => ({ id, name }));
}

// Lỗi mạng tạm thời (kết nối bị ngắt giữa chừng, quá thời gian chờ...). Chỉ thử lại các yêu cầu ĐỌC (GET), tuyệt đối không thử lại thao tác đăng (tránh đăng trùng).
const TRANSIENT_NET_RE = /socket hang up|ECONNRESET|ETIMEDOUT|EPIPE|ECONNABORTED|EAI_AGAIN|ENOTFOUND|Hết thời gian chờ/i;
async function requestWithRetry(opts, retries = 1) {
	const delay = Number(process.env.FB_RETRY_DELAY_MS !== undefined ? process.env.FB_RETRY_DELAY_MS : 1500);
	for (let attempt = 0; ; attempt++) {
		try { return await httpsRequest(opts); } catch (e) {
			if (attempt >= retries || !TRANSIENT_NET_RE.test(String((e && (e.code || '')) + ' ' + (e && e.message)))) throw e;
			await new Promise((r) => setTimeout(r, delay));
		}
	}
}

// Lấy danh sách nhóm Page đã tham gia — không có thêm API calls để tránh timeout
async function fetchPageGroups(cookie, userAgent, pageActorId) {
	// pageActorId có giá trị: duyệt với danh nghĩa Page; để trống/null: quyền cá nhân
	const pageCookie = pageActorId ? buildPageCookie(cookie, pageActorId) : personalCookie(cookie);
	let path = '/groups/joins/?nav_source=tab';
	let html = '';

	for (let hop = 0; hop < 5; hop++) {
		const res = await requestWithRetry({
			method: 'GET',
			hostname: 'www.facebook.com',
			path,
			headers: {
				'user-agent': userAgent,
				accept: 'text/html,application/xhtml+xml',
				'accept-language': 'vi-VN,vi;q=0.9',
				'accept-encoding': 'identity',
				'sec-fetch-dest': 'document',
				'sec-fetch-mode': 'navigate',
				'upgrade-insecure-requests': '1',
				cookie: pageCookie,
			},
			timeoutMs: 20000,
		});
		if (res.status === 200) { html = res.body; break; }
		if (res.status >= 300 && res.status < 400 && res.location) {
			const url = new URL(res.location, 'https://www.facebook.com');
			if (url.pathname.includes('/login') || url.pathname.includes('/checkpoint')) {
				throw new Error('Cookie hết hạn hoặc bị checkpoint — cần chạy lại extension');
			}
			path = url.pathname + url.search;
			continue;
		}
		throw new Error('HTTP ' + res.status + ' khi lấy trang nhóm của Page');
	}
	if (!html) throw new Error('Quá nhiều redirect');

	const groups = parseGroupsFromHtml(html);
	if (groups.length) return groups;

	// Không thấy nhóm nào. Chưa chắc là lỗi: một Page/nick CHƯA tham gia nhóm nào cũng ra trang trống.
	// Phân biệt bằng "ai đang đăng nhập" trong chính trang Facebook vừa trả về (cùng cách module kiểm tra quyền Page đọc danh tính).
	const id = require('./fbPageAccess').parseIdentity(html);
	const ids = [id.account, id.user, id.actor].filter((x) => x && x !== '0'); // "0" = chưa đăng nhập
	const short = (e, snippet) => { e.snippet = snippet; return e; }; // đoạn HTML chỉ giữ để chẩn đoán, KHÔNG đưa vào thông báo
	const snip = html.slice(0, 200).replace(/\n/g, ' ');
	if (!ids.length) {
		throw short(new Error('Không đọc được trang nhóm của Facebook (không thấy nhóm và không nhận ra tài khoản đang đăng nhập): có thể cookie hết hạn hoặc Facebook chặn tạm thời.'), snip);
	}
	if (!pageActorId) return []; // quyền cá nhân: đã đăng nhập đúng nick, nick chưa tham gia nhóm nào
	if (ids.includes(String(pageActorId))) return []; // đang hành động đúng là Page này, Page chưa tham gia nhóm nào
	throw short(new Error('Facebook không cho hành động như Page này ở trang nhóm (vẫn là tài khoản cá nhân): nick chỉ có quyền Meta Business Suite với Page, hoặc không còn quản lý Page.'), snip);
}

module.exports.fetchPageGroups = fetchPageGroups;
module.exports.buildPageCookie = buildPageCookie;

// --- Nhóm phụ (crosspost) ---

async function searchCrosspostGroups({ cookie, userAgent, pageActorId, sourceGroupId, query }) {
	const pageCookie = cookie.replace(/(?:^|;\s*)i_user=[^;]*/g, '').replace(/;\s*;/g, ';').replace(/^;\s*/g, '').trim() + '; i_user=' + String(pageActorId);
	const { fbDtsg, lsd } = await fetchFreshTokens(sourceGroupId, pageCookie, userAgent);
	const form = new URLSearchParams();
	form.set('__user', String(pageActorId));
	form.set('__a', '1');
	form.set('fb_api_caller_class', 'RelayModern');
	form.set('fb_api_req_friendly_name', 'GroupsCometCrosspostSearchDataSourceQuery');
	form.set('server_timestamps', 'true');
	form.set('doc_id', '9823556391095109');
	form.set('variables', JSON.stringify({ query: query || '', first: 20, group_id: String(sourceGroupId), scale: 2 }));
	form.set('fb_dtsg', fbDtsg);
	form.set('jazoest', jazoest(fbDtsg));
	form.set('lsd', lsd);

	const res = await httpsRequest({
		method: 'POST',
		hostname: 'www.facebook.com',
		path: '/api/graphql/',
		headers: {
			'user-agent': userAgent,
			accept: '*/*',
			'accept-language': 'vi-VN,vi;q=0.9',
			'content-type': 'application/x-www-form-urlencoded',
			origin: 'https://www.facebook.com',
			referer: 'https://www.facebook.com/groups/' + encodeURIComponent(sourceGroupId),
			'x-fb-friendly-name': 'GroupsCometCrosspostSearchDataSourceQuery',
			'x-fb-lsd': lsd,
			cookie: pageCookie,
		},
		body: form.toString(),
		timeoutMs: 20000,
	});

	const groups = [];
	for (const line of res.body.split('\n')) {
		const t = line.trim();
		if (!t) continue;
		let p;
		try { p = JSON.parse(t); } catch (e) { continue; }
		const nodes = p?.data?.me?.groups_eligible_for_group_composer_crossposting?.nodes;
		if (Array.isArray(nodes)) {
			for (const n of nodes) if (n?.id && n?.name) groups.push({ id: String(n.id), name: n.name });
		}
	}
	return groups;
}

module.exports.searchCrosspostGroups = searchCrosspostGroups;

module.exports.httpsRequest = httpsRequest;
module.exports.fetchFreshTokens = fetchFreshTokens;

module.exports.personalCookie = personalCookie;

module.exports.parseGroupsFromHtml = parseGroupsFromHtml;
