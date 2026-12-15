'use strict';
// Node "Facebook - Lấy Danh Sách Reel (Page)": lấy danh sách reel của một hoặc nhiều Page / trang cá nhân bằng phiên đăng nhập (cookie),
// THAY cho node cộng đồng gọi API trả phí. Kết quả mặc định có CÙNG CẤU TRÚC node cộng đồng (posts.data[].attachments.data[].target.url...)
// nên Code lọc reel đang dùng chạy nguyên. Tự đổi tài khoản khi phiên lỗi, gửi Telegram theo mẫu chung, ghi nhật ký cho báo cáo ngày.
const { NodeOperationError } = require('n8n-workflow');
const { loadSessionFor, listAccounts } = require('./session');
const { fetchFreshTokens, personalCookie } = require('./fbCompose');
const { ALL_ACCOUNTS, personalAccountIds, accountUsable, parseAccountList } = require('./fbAccounts');
const { vnTime } = require('./fbLists');
const { readCursor, writeCursor, sortIds, pickRotation } = require('./fbRotation');
const { TELEGRAM_CREDENTIAL, telegramState, sendTelegramParts, workflowMeta } = require('./fbTelegram');
const { formatReelsNotice, summarizeReels } = require('./fbNotice');
const activity = require('./fbActivity');
const reels = require('./fbReels');
const RB = require('./fbReelsBrowser');
const { FacebookGroupDiscover } = require('./FacebookGroupDiscover.node.js');

const OP = 'getPageReels';
const TG_TOGGLE = 'Gửi Tin Telegram (Mẫu Chung)';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const clamp = (v, lo, hi, d) => { const n = Number(v); return Number.isFinite(n) ? Math.min(hi, Math.max(lo, n)) : d; };
const clone = (x) => JSON.parse(JSON.stringify(x));
const baseDesc = new FacebookGroupDiscover().description;
const baseMethods = new FacebookGroupDiscover().methods.loadOptions;
const tgProp = (name) => { const p = clone(baseDesc.properties.find((x) => x.name === name)); if (p.displayOptions && p.displayOptions.show) p.displayOptions.show.operation = [OP]; return p; };

class FacebookPageReels {
	constructor() {
		this.description = {
			displayName: 'Facebook - Lấy Danh Sách Reel (Page)',
			name: 'facebookPageReels',
			icon: 'file:facebook.svg',
			group: ['transform'],
			version: 1,
			description: 'Lấy danh sách reel của Page / trang cá nhân bằng phiên đăng nhập (không cần API trả phí). Kết quả giống node cộng đồng "Facebook Page: Get User Posts", tự đổi tài khoản khi phiên lỗi, tự gửi Telegram',
			defaults: { name: 'Facebook - Lấy Danh Sách Reel (Page)' },
			inputs: ['main'],
			outputs: ['main'],
			credentials: [clone(TELEGRAM_CREDENTIAL)],
			properties: [
				{ displayName: 'Thao Tác', name: 'operation', type: 'options', noDataExpression: true, default: OP, options: [{ name: 'Lấy Danh Sách Reel Của Page / Trang', value: OP, description: 'Đọc tab Reels của Page hoặc trang cá nhân, trả về danh sách reel mới nhất trước', action: 'Lấy danh sách reel' }] },
				{ displayName: 'Tài Khoản Dùng Để Đọc', name: 'account', type: 'options', typeOptions: { loadOptionsMethod: 'getAccounts' }, default: '', required: true, description: 'Tài khoản cá nhân đã đăng nhập dùng để mở trang. Chọn "Tất cả" để mỗi lượt dùng một tài khoản (xoay vòng, tự bỏ tài khoản đã chết, lỗi thì thử tài khoản kế)' },
				{ displayName: 'Ngoại Trừ Các Tài Khoản', name: 'excludeAccounts', type: 'multiOptions', typeOptions: { loadOptionsMethod: 'getExcludableAccounts' }, default: [], displayOptions: { show: { account: [ALL_ACCOUNTS] } } },
				{ displayName: 'Page / Trang Cần Lấy', name: 'userId', type: 'string', default: '', required: true, placeholder: '={{ $json.target_id }}', description: 'Mã số Page (ví dụ 272280255964361), tên rút gọn (ví dụ saramwinter) hoặc đường link. Có thể nhiều mục, ngăn bằng dấu phẩy hoặc xuống dòng. Dùng biểu thức nếu lấy từ node trước (mỗi dòng đầu vào xử lý riêng)' },
				{ displayName: 'Cách Lấy', name: 'fetchMode', type: 'options', default: 'auto', options: [
					{ name: 'Tự Động (Ưu Tiên Trình Duyệt Thật Nếu Máy Có)', value: 'auto', description: 'Có Chromium + puppeteer-core trên máy chủ thì dùng trình duyệt thật TỰ CUỘN lấy hết reel (không cần doc_id/variables); thiếu hoặc lỗi thì tự lùi về cách HTTP nhẹ (chỉ trang đầu)' },
					{ name: 'Chỉ Trình Duyệt Thật (Tự Cuộn, Lấy Được Nhiều Reel)', value: 'browser', description: 'Bắt buộc có Chromium + puppeteer-core (chạy fb_cai_trinh_duyet.sh một lần); thiếu thì báo lỗi rõ' },
					{ name: 'Chỉ HTTP Nhẹ (Trang Đầu, Hoặc Phân Trang Nếu Đã Dán Doc ID)', value: 'http' },
				] },
				{ displayName: 'Số Reel Tối Đa Mỗi Page', name: 'limit', type: 'number', typeOptions: { minValue: 1, maxValue: 500 }, default: 50, description: 'Cách HTTP chỉ lấy được trang đầu (vài chục reel); trình duyệt thật tự cuộn nên lấy được tới con số này' },
				{ displayName: 'Dừng Cuộn Khi Gặp Bấy Nhiêu Reel Liên Tiếp Đã Có (0 = Tắt)', name: 'stopAfterKnown', type: 'number', typeOptions: { minValue: 0, maxValue: 50 }, default: 5, displayOptions: { show: { fetchMode: ['auto', 'browser'] } }, description: 'Chỉ dùng với trình duyệt thật. Nguồn cấp xếp mới nhất trước, nên gặp một dãy reel ĐÃ CÓ trong sheet là phần sau đã cũ: dừng cuộn để nhanh và nhẹ. Cần điền ô "Danh Sách Link Đã Có" bên dưới' },
				{ displayName: 'Danh Sách Link Đã Có (Từ Sheet)', name: 'knownLinks', type: 'string', typeOptions: { rows: 2 }, default: '', displayOptions: { show: { fetchMode: ['auto', 'browser'] } }, placeholder: "={{ $('Đọc Sheet2').all().map(i => i.json['Link Gốc']).join('\n') }}", description: 'Các link reel đã lưu (mỗi dòng một link, hoặc JSON). Để trống = không dừng sớm' },
				{ displayName: 'Thời Gian Tối Đa Cho Mỗi Page Khi Cuộn (Giây)', name: 'browserTimeout', type: 'number', typeOptions: { minValue: 30, maxValue: 900 }, default: 180, displayOptions: { show: { fetchMode: ['auto', 'browser'] } } },
				{ displayName: 'Đường Dẫn Chromium (Để Trống = Tự Tìm)', name: 'chromiumPath', type: 'string', default: '', displayOptions: { show: { fetchMode: ['auto', 'browser'] } }, description: 'Chỉ điền nếu Chromium nằm chỗ lạ, ví dụ /usr/bin/chromium-browser' },
				{ displayName: 'Kiểu Kết Quả', name: 'outputMode', type: 'options', default: 'compat', options: [{ name: 'Giống Node Cộng Đồng (posts.data, Mỗi Page Một Dòng)', value: 'compat', description: 'Giữ nguyên cấu trúc node cộng đồng: Code lọc reel dùng item.json.posts.data[].attachments.data[0].target.url chạy không cần sửa' }, { name: 'Mỗi Reel Một Dòng (Gọn)', value: 'rows', description: 'Mỗi reel một dòng với reel_id, reel_url, created_time, message, thumbnail, video_url' }] },
				{ displayName: 'Chỉ Nhận Reel Có Xác Nhận Đúng Chủ', name: 'strictOwner', type: 'boolean', default: false, description: 'Bật: bỏ reel không có thông tin chủ sở hữu khớp với Page (an toàn hơn nhưng có thể mất reel nếu Facebook không kèm thông tin chủ). Tắt: bỏ reel biết chắc là của Page khác, giữ reel chưa rõ chủ' },
				{ displayName: 'Chờ Giữa Hai Page: Tối Thiểu (Giây)', name: 'pageDelayMin', type: 'number', default: 3, description: 'Khi quét nhiều Page trong một lượt, chờ ngẫu nhiên giữa hai Page cho nhẹ và ít bị Facebook để ý' },
				{ displayName: 'Chờ Giữa Hai Page: Tối Đa (Giây)', name: 'pageDelayMax', type: 'number', default: 8 },
				{ displayName: 'Ngân Sách Thời Gian (Giây)', name: 'timeBudget', type: 'number', default: 600, description: 'Hết thời gian thì dừng, các Page còn lại báo chưa lấy. Quét nhiều Page thì tăng lên (ví dụ 900)' },
				{ displayName: 'Khóa Xoay Vòng Tài Khoản', name: 'rotationKey', type: 'string', default: 'default', displayOptions: { show: { account: [ALL_ACCOUNTS] } } },
				{ displayName: 'Doc ID Truy Vấn Phân Trang Reels', name: 'gqlDocId', type: 'string', default: '', description: 'TÙY CHỌN, để lấy hơn trang đầu. Cách lấy: mở tab Reels của một Page, F12 > Network, lọc graphql, kéo xuống cuối để tải thêm reel, bấm vào yêu cầu mới, chép doc_id vào đây, fb_api_req_friendly_name vào ô Tên, variables vào ô Variables Mẫu (đổi con trỏ thành {{cursor}}, mã Page thành {{pageId}}, số lượng thành {{count}}, mã collection của tab Reels thành {{collectionToken}}). Dùng trang "trich-tham-so-phan-trang.html" để tự tách và thay các chỗ này' },
				{ displayName: 'Tên Truy Vấn Phân Trang', name: 'gqlFriendlyName', type: 'string', default: '' },
				{ displayName: 'Variables Mẫu Phân Trang', name: 'gqlVariables', type: 'string', typeOptions: { rows: 6 }, default: '', description: 'JSON đã bắt, thay giá trị con trỏ bằng {{cursor}}, mã Page bằng {{pageId}}, mã collection (chuỗi bắt đầu YXBwX2NvbGxlY3Rpb24...) bằng {{collectionToken}}, số lượng bằng {{count}} (không để trong ngoặc kép nếu là số)' },
				{ displayName: 'Tuyến Trang Phân Trang (__crn)', name: 'gqlRoute', type: 'string', default: 'comet.fbweb.CometProfileReelsTabRoute', description: 'Giá trị __crn của yêu cầu đã bắt (nếu khác)' },
				tgProp('sendTelegram'),
				tgProp('telegramChatId'),
				tgProp('quietWhenNothing'),
				tgProp('buildNotice'),
				{ displayName: 'Gỡ Lỗi (Kèm Chẩn Đoán Đọc Trang)', name: 'debug', type: 'boolean', default: false, description: 'Thêm vào kết quả bản chẩn đoán việc đọc trang (số khối JSON, số reel tách được theo từng cách, con trỏ...)' },
			],
		};
		this.methods = {
			loadOptions: {
				getExcludableAccounts: baseMethods.getExcludableAccounts,
				async getAccounts() {
					const list = listAccounts().filter((x) => !x.pageActorId).sort((a, b) => String(b.savedAt).localeCompare(String(a.savedAt)));
					if (!list.length) return [{ name: '(Chưa có phiên — chạy node Đăng Nhập trước)', value: '' }];
					const items = list.map((x) => ({ name: (x.name || '(không tên)') + ' _ ' + x.uid + ' _ ' + vnTime(x.savedAt), value: x.uid }));
					items.unshift({ name: '⭐ Tất cả tài khoản cá nhân đã lưu (' + list.length + ')', value: ALL_ACCOUNTS, description: 'Mỗi lượt dùng một tài khoản (xoay vòng); phiên lỗi thì tự thử tài khoản kế' });
					return items;
				},
			},
		};
	}

	async execute() {
		const items = this.getInputData();
		const node = this.getNode();
		const t0 = Date.now();
		const P = (k, d, i = 0) => this.getNodeParameter(k, i, d);
		const log = (m) => console.log('[FB-Reels] +' + (Date.now() - t0) + 'ms ' + m);
		const out = [];
		const results = []; // mỗi Page một dòng tóm tắt (cho tin Telegram / nhật ký)
		const debug = !!P('debug', false);
		const limit = Math.floor(clamp(P('limit', 50), 1, 500, 50));
		const outputMode = String(P('outputMode', 'compat'));
		const strictOwner = !!P('strictOwner', false);
		const timeBudget = clamp(P('timeBudget', 600), 20, 7200, 600);
		const fetchMode = String(P('fetchMode', 'auto'));
		const chromiumPath = String(P('chromiumPath', '') || '').trim();
		const browserTimeout = clamp(P('browserTimeout', 180), 30, 900, 180) * 1000;
		const stopAfterKnown = Math.floor(clamp(P('stopAfterKnown', 5), 0, 50, 5));
		const dMin = clamp(P('pageDelayMin', 3), 0, 120, 3), dMax = clamp(P('pageDelayMax', 8), 0, 120, 8);
		const gql = { docId: String(P('gqlDocId', '') || '').trim(), friendlyName: String(P('gqlFriendlyName', '') || '').trim(), variables: String(P('gqlVariables', '') || ''), crn: String(P('gqlRoute', '') || '').trim() || undefined };
		const tgs = await telegramState(this, 0, true, TG_TOGGLE);
		const buildNotice = !!P('buildNotice', true);
		const wantNotice = buildNotice || !!tgs.tg;
		const info = { outputMode, limit, workflow: workflowMeta(this), accountName: '', accountUid: '', accountTries: 1, fetchVia: '', browserNote: '' };
		let browser = null;
		const act = (extra) => activity.record(this, activity.fromReels({ results, op: OP, ...extra }));
		try {
			// ---------- tài khoản dùng để đọc (danh sách ứng viên theo thứ tự thử) ----------
			const uid = String(P('account', '') || '').trim();
			const allAccounts = uid === ALL_ACCOUNTS;
			const excluded = allAccounts ? parseAccountList(P('excludeAccounts', [])) : [];
			const queue = [];
			let rotKey = null;
			if (allAccounts) {
				const ids = personalAccountIds().filter((a) => !excluded.includes(a) && accountUsable(a).ok);
				if (!ids.length) throw new NodeOperationError(node, 'Không có tài khoản cá nhân nào dùng được (đều đã chết hoặc bị loại trừ).');
				rotKey = String(P('rotationKey', 'default') || 'default') + '#reels';
				const cur = readCursor(rotKey);
				queue.push(...pickRotation(sortIds(ids), cur && cur.lastPageId, Math.min(3, ids.length)));
			} else {
				if (!uid || !loadSessionFor(uid)) throw new NodeOperationError(node, 'Chưa có phiên cho tài khoản đã chọn. Chạy node Đăng Nhập trước.');
				queue.push(uid);
			}
			// ---------- cách lấy: trình duyệt thật hay HTTP ----------
			const av = RB.availability(chromiumPath);
			if (fetchMode === 'browser' && !av.ok) throw new NodeOperationError(node, 'Chọn "Chỉ Trình Duyệt Thật" nhưng ' + av.reason + '. Chạy fb_cai_trinh_duyet.sh trên máy chủ một lần, hoặc đổi "Cách Lấy" sang Tự Động / HTTP.');
			let useBrowser = fetchMode === 'browser' || (fetchMode === 'auto' && av.ok && !gql.docId);
			if (fetchMode === 'auto' && !av.ok) info.browserNote = av.reason;
			const getBrowser = async () => { if (!browser) browser = await RB.launchBrowser({ executablePath: chromiumPath }); return browser; };
			let qi = 0;
			let ctx = null; // { uid, ps, cookie, tokens }
			const useAccount = (idx) => { const a = queue[idx]; const ps = loadSessionFor(a); if (!ps) return false; ctx = { uid: a, ps, cookie: personalCookie(ps.cookie), tokens: null }; info.accountUid = a; info.accountName = ps.name || ''; return true; };
			if (!useAccount(0)) throw new NodeOperationError(node, 'Tài khoản đã chọn không còn phiên.');
			const getTokens = async () => { if (!ctx.tokens) ctx.tokens = await fetchFreshTokens('discover', ctx.cookie, ctx.ps.userAgent); return ctx.tokens; };

			const total = Math.max(items.length, 1);
			let stopped = false; let fetched = 0;
			for (let i = 0; i < total && !stopped; i++) {
				const targets = reels.parseTargets(P('userId', '', i));
				if (!targets.length) { results.push({ success: false, target: '', error: 'Không có Page/trang hợp lệ để lấy (mục "Page / Trang Cần Lấy" trống hoặc sai dạng)' }); out.push({ json: { success: false, error: 'Không có Page/trang hợp lệ để lấy' } }); continue; }
				for (const target of targets) {
					if (fetched > 0 && dMax > 0) { await sleep((Math.min(dMin, dMax) + Math.random() * (Math.max(dMin, dMax) - Math.min(dMin, dMax))) * 1000); } // giãn cách giữa các Page
					if ((Date.now() - t0) / 1000 > timeBudget) { results.push({ success: false, target, error: 'Hết ngân sách thời gian ' + timeBudget + ' giây, chưa lấy' }); out.push({ json: { success: false, id: target, error: 'Hết ngân sách thời gian' } }); stopped = true; continue; }
					let res = null; let lastErr = null; let forceHttp = false;
					const known = new Set(); { const kt = String(P('knownLinks', '', i) || ''); const re = /\/reel\/(\d{5,})/g; let km; while ((km = re.exec(kt))) known.add(km[1]); }
					for (;;) {
						try {
							if (useBrowser && !forceHttp) {
								const br = await getBrowser();
								res = await RB.fetchPageReelsBrowser({ browser: br, cookie: ctx.cookie, userAgent: ctx.ps.userAgent, target, limit, strictOwner, known, stopAfterKnown, deadlineMs: Math.min(browserTimeout, Math.max(20000, timeBudget * 1000 - (Date.now() - t0))), log });
								info.fetchVia = info.fetchVia && info.fetchVia !== 'browser' ? 'mixed' : 'browser';
								break;
							}
							let tk = null;
							if (gql.docId) tk = await getTokens();
							info.fetchVia = info.fetchVia && info.fetchVia !== 'http' ? 'mixed' : 'http';
							res = await reels.fetchPageReels({ cookie: ctx.cookie, userAgent: ctx.ps.userAgent, actorId: ctx.uid, target, limit, strictOwner, gql: gql.docId ? gql : null, tokens: tk, sleepFn: sleep, pageDelayMs: 1000 + Math.random() * 2000 });
							break;
						} catch (err) {
							lastErr = err;
							// Tự động: trình duyệt hỏng (thiếu Chromium, treo, sập...) thì lùi về cách HTTP nhẹ cho Page này, trừ khi lỗi là của tài khoản / Page
							if (fetchMode === 'auto' && useBrowser && !forceHttp && !['login', 'redirect', 'notfound'].includes(err.code)) { forceHttp = true; info.browserNote = String(err.message || err).slice(0, 160); if (err.code === 'nobrowser') useBrowser = false; log('trình duyệt lỗi, lùi về HTTP: ' + info.browserNote); continue; }
							log('LỖI ' + target + ' (tài khoản ' + ctx.uid + '): ' + err.message);
							if ((err.code === 'login' || err.code === 'redirect') && qi + 1 < queue.length && useAccount(qi + 1)) { qi++; info.accountTries++; continue; }
							break;
						}
					}
					if (!res) {
						results.push({ success: false, target, error: lastErr ? lastErr.message : 'lỗi' });
						out.push({ json: { success: false, id: target, error: lastErr ? lastErr.message : 'lỗi', account_uid: ctx.uid } });
						continue;
					}
					fetched++;
					if (rotKey) writeCursor(rotKey, ctx.uid);
					const row = { success: true, target, page_id: res.pageId || target, page_name: res.pageName, count: res.reels.length, has_more: res.hasMore, can_paginate: res.canPaginate, via: res.info.via, pages_fetched: res.pagesFetched, fetch_via: res.info.via === 'browser' ? 'browser' : 'http', ...(res.info.graphql_error ? { graphql_error: res.info.graphql_error } : {}) };
					results.push(row);
					const dbg = debug ? { debug: res.info } : {};
					if (outputMode === 'rows') {
						if (!res.reels.length) out.push({ json: { success: true, count: 0, page_id: row.page_id, page_name: res.pageName, fetch_via: row.fetch_via, note: 'Không thấy reel nào ở trang này', ...dbg } });
						for (const r of res.reels) out.push({ json: { ...reels.toFlatRow(r, row.page_id, res.pageName), fetch_via: row.fetch_via, ...(debug && out.length === 0 ? dbg : {}) } });
					} else {
						out.push({ json: { success: true, id: row.page_id, ...(res.pageName ? { page_name: res.pageName } : {}), posts: { data: res.reels.map((r) => reels.toCommunityPost(r, row.page_id, res.pageName)), next: res.next || '' }, count: res.reels.length, has_more: res.hasMore, fetch_via: row.fetch_via, ...(res.hasMore && !res.canPaginate ? { note: 'Còn reel nhưng chưa có truy vấn phân trang nên chỉ lấy trang đầu (' + res.reels.length + ' reel)' } : {}), account_uid: ctx.uid, ...(res.info.graphql_error ? { graphql_error: res.info.graphql_error } : {}), ...dbg } });
					}
				}
			}
			if (wantNotice) {
				const parts = formatReelsNotice({ ...info, results, atMs: Date.now(), durationMs: Date.now() - t0 });
				if (buildNotice) parts.forEach((text, i) => out.push({ json: { notice: true, parse_mode: 'HTML', part: i + 1, parts: parts.length, text } }));
				if (tgs.tg) {
					const sm = summarizeReels(results);
					const quiet = !!P('quietWhenNothing', false) && !sm.active && !sm.failures;
					out.push({ json: quiet ? { telegram: true, state: tgs.state, sent: 0, quiet: 'lượt này không lấy được reel nào và không lỗi nên không gửi (đang bật "Chỉ Báo Khi Có Gì Đáng Chú Ý")' } : { telegram: true, state: tgs.state, ...(await sendTelegramParts(tgs.tg, parts)) } });
				}
			}
			if (tgs.state !== 'tắt' && !tgs.tg) out.push({ json: { telegram: true, sent: 0, state: tgs.state } });
			act({});
			return [out];
		} catch (error) {
			log('LỖI: ' + error.message);
			act({ fatal: error.message });
			const keepGoing = this.continueOnFail();
			let errTg = null;
			try {
				if (wantNotice) {
					const parts = formatReelsNotice({ ...info, results: [...results, { success: false, target: '', error: error.message }], atMs: Date.now(), durationMs: Date.now() - t0 });
					if (buildNotice && keepGoing) parts.forEach((text, i) => out.push({ json: { notice: true, parse_mode: 'HTML', part: i + 1, parts: parts.length, text } }));
					if (tgs.tg) errTg = { telegram: true, state: tgs.state, ...(await sendTelegramParts(tgs.tg, parts)) };
				}
				if (!errTg && tgs.state !== 'tắt' && !tgs.tg) errTg = { telegram: true, sent: 0, state: tgs.state };
			} catch (e) { /* không dựng/gửi được tin thì giữ nguyên mục lỗi */ }
			if (keepGoing) { out.push({ json: { success: false, error: error.message } }); if (errTg) out.push({ json: errTg }); return [out]; }
			if (error instanceof NodeOperationError) throw error;
			throw new NodeOperationError(node, error.message);
		} finally {
			if (browser) { try { await browser.close(); } catch (e) { /* đã đóng */ } } // luôn đóng Chromium, kể cả khi lỗi: không để lại tiến trình ngốn bộ nhớ
		}
	}
}

module.exports = { FacebookPageReels };
