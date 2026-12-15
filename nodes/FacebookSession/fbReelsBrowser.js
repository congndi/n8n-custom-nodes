'use strict';
// LẤY REEL BẰNG TRÌNH DUYỆT THẬT (Chromium không hiện cửa sổ) — KHÔNG cần doc_id / variables của Facebook.
// Mở tab Reels bằng phiên đăng nhập, TỰ CUỘN xuống, đọc dữ liệu Facebook tự trả về cho trình duyệt (và các liên kết /reel/ trên trang), dừng khi đủ số lượng,
// hết reel, tới phần đã có trong sheet, hoặc hết thời gian. Facebook đổi mã truy vấn cũng không ảnh hưởng vì trình duyệt tự gọi đúng truy vấn.
// Cần: thư viện puppeteer-core + Chromium trên máy chủ (xem fb_cai_trinh_duyet.sh). Thiếu thì node tự dùng cách HTTP nhẹ.
const fs = require('fs');
const S = require('./fbSearch');
const R = require('./fbReels');

const EXEC_CANDIDATES = ['/usr/bin/chromium-browser', '/usr/bin/chromium', '/usr/bin/google-chrome-stable', '/usr/bin/google-chrome'];
const ARGS = ['--no-sandbox', '--disable-setuid-sandbox', '--disable-dev-shm-usage', '--disable-gpu', '--no-first-run', '--no-zygote', '--lang=vi-VN', '--window-size=1280,900'];
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const rand = (a, b) => a + Math.random() * Math.max(0, b - a);

function loadPuppeteer() { try { return require('puppeteer-core'); } catch (e) { return null; } }
function findChrome(custom) {
	for (const p of [custom, process.env.FB_CHROMIUM_PATH, ...EXEC_CANDIDATES]) { if (!p) continue; try { if (fs.statSync(p).isFile()) return p; } catch (e) { /* thử đường dẫn kế */ } }
	return '';
}
function availability(custom) {
	const p = loadPuppeteer(); const exe = findChrome(custom);
	return { ok: !!(p && exe), executablePath: exe, reason: !p ? 'chưa cài thư viện puppeteer-core' : !exe ? 'không thấy Chromium trên máy chủ' : '' };
}
function parseCookies(str, domain, secure) {
	return String(str || '').split(';').map((s) => s.trim()).filter(Boolean).map((kv) => { const i = kv.indexOf('='); return i > 0 ? { name: kv.slice(0, i).trim(), value: kv.slice(i + 1).trim(), domain, path: '/', secure: !!secure } : null; }).filter(Boolean);
}
function parseJsonLoose(text) {
	const t = String(text || '').replace(/^for\s*\(;;\);/, '').trim(); const out = [];
	try { out.push(JSON.parse(t)); return out; } catch (e) { /* có thể là nhiều dòng JSON */ }
	for (const line of t.split('\n')) { const l = line.trim(); if (!l) continue; try { out.push(JSON.parse(l)); } catch (e) { /* bỏ dòng hỏng */ } }
	return out;
}
async function launchBrowser({ executablePath }) {
	const p = loadPuppeteer();
	if (!p) { const e = new Error('Chưa cài thư viện puppeteer-core (chạy fb_cai_trinh_duyet.sh)'); e.code = 'nobrowser'; throw e; }
	const exe = findChrome(executablePath);
	if (!exe) { const e = new Error('Không thấy Chromium trên máy chủ (chạy fb_cai_trinh_duyet.sh hoặc điền đường dẫn ở ô "Đường Dẫn Chromium")'); e.code = 'nobrowser'; throw e; }
	return p.launch({ executablePath: exe, headless: true, args: ARGS, protocolTimeout: 120000 });
}
async function setCookies(page, ctx, cookies) {
	if (typeof page.setCookie === 'function') { try { await page.setCookie(...cookies); return; } catch (e) { /* bản mới đổi chỗ đặt cookie */ } }
	if (ctx && typeof ctx.setCookie === 'function') { await ctx.setCookie(...cookies); return; }
	throw new Error('Phiên bản puppeteer-core không hỗ trợ đặt cookie');
}
const mergeRec = (a, b) => { for (const k of Object.keys(b)) if (a[k] === undefined || a[k] === '' || a[k] === null) a[k] = b[k]; return a; };

// Lấy reel của MỘT Page. browser: trình duyệt đã mở (dùng chung cả lượt). Mỗi lần gọi dùng một "ngữ cảnh ẩn danh" riêng nên cookie không lẫn giữa các tài khoản.
async function fetchPageReelsBrowser({ browser, cookie, userAgent, target, limit, strictOwner, known, stopAfterKnown, deadlineMs, baseUrl, idleScrolls = 3, maxScrolls = 120, waitMin = Number(process.env.FB_REELS_WAIT_MIN) || 1300, waitMax = Number(process.env.FB_REELS_WAIT_MAX) || 2800, log }) {
	const base = String(baseUrl || process.env.FB_REELS_BASE_URL || 'https://www.facebook.com').replace(/\/+$/, '');
	const secure = base.startsWith('https');
	const host = new URL(base).hostname;
	const ctx = await (typeof browser.createBrowserContext === 'function' ? browser.createBrowserContext() : browser.createIncognitoBrowserContext());
	const deadline = Date.now() + (deadlineMs || 180000);
	try {
		const page = await ctx.newPage();
		await page.setUserAgent(userAgent || 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0 Safari/537.36');
		await page.setViewport({ width: 1280, height: 900 });
		await setCookies(page, ctx, parseCookies(cookie, host.endsWith('facebook.com') ? '.facebook.com' : host, secure));
		await page.setRequestInterception(true); // bỏ ảnh / video / phông chữ cho nhẹ và nhanh: chỉ cần dữ liệu và liên kết
		page.on('request', (rq) => { const t = rq.resourceType(); if (t === 'image' || t === 'media' || t === 'font') rq.abort().catch(() => {}); else rq.continue().catch(() => {}); });

		let pageId = /^\d{5,}$/.test(String(target)) ? String(target) : '';
		const map = new Map(); const counts = { ssr: 0, network: 0, dom: 0 };
		const pending = [];
		const accept = (x) => { if (!x.owner || !pageId) return true; return String(x.owner.id) === String(pageId); };
		const addRecs = (recs, src) => {
			let fresh = 0;
			for (const x of recs) {
				if (strictOwner && pageId && !(x.owner && String(x.owner.id) === String(pageId))) continue;
				if (!accept(x)) continue;
				const cur = map.get(x.reel_id);
				if (cur) { mergeRec(cur, x); continue; }
				map.set(x.reel_id, { ...x, source: src }); counts[src]++; fresh++;
			}
			return fresh;
		};
		page.on('response', (resp) => {
			try {
				if (resp.request().method() !== 'POST' || !/\/api\/graphql\/?/.test(resp.url())) return;
				pending.push(resp.text().then((txt) => { addRecs(R.extractReels(parseJsonLoose(txt), pageId), 'network'); }).catch(() => {}));
			} catch (e) { /* bỏ qua */ }
		});
		const harvestDom = async () => {
			let hrefs = [];
			try { hrefs = await page.evaluate(() => { const q = (s) => Array.from(document.querySelectorAll(s)).map((a) => a.href); const m = q('[role="main"] a[href*="/reel/"]'); return m.length ? m : q('a[href*="/reel/"]'); }); } catch (e) { hrefs = []; }
			const recs = []; for (const h of hrefs) { const m = /\/reel\/(\d{5,})/.exec(String(h)); if (m) recs.push({ reel_id: m[1], url: R.reelUrl(m[1]) }); } // nhận theo ĐƯỜNG DẪN /reel/<mã> (đã là liên kết trên trang Facebook)
			return addRecs(recs, 'dom');
		};
		const knownRun = () => { // đã gặp một dãy liên tiếp reel ĐÃ CÓ trong sheet chưa (nguồn cấp mới nhất trước, nên phần sau chắc chắn cũ)
			if (!stopAfterKnown || !known || !known.size) return false;
			let run = 0; for (const id of map.keys()) { if (known.has(id)) { run++; if (run >= stopAfterKnown) return true; } else run = 0; }
			return false;
		};

		const resp = await page.goto(base + R.reelsPath(target), { waitUntil: 'domcontentloaded', timeout: 45000 });
		const finalUrl = page.url();
		if (/\/login|checkpoint|two_step_verification|\/recover/i.test(finalUrl)) { const e = new Error('Facebook chuyển sang trang đăng nhập/xác minh: phiên có thể đã hết hạn hoặc bị checkpoint'); e.code = 'login'; throw e; }
		const status = resp ? resp.status() : 0;
		if (status === 404) { const e = new Error('Facebook trả về HTTP 404 khi mở trang Reels của "' + target + '"'); e.code = 'notfound'; throw e; }
		if (status >= 400) { const e = new Error('Facebook trả về HTTP ' + status + ' khi mở trang Reels của "' + target + '"'); e.code = 'http'; throw e; }
		await Promise.race([page.waitForNetworkIdle({ idleTime: 900, timeout: 7000 }).catch(() => {}), sleep(7000)]);
		const html = await page.content();
		const { blocks, total } = S.extractJsonBlocks(html);
		if (!pageId) pageId = (/"(?:pageID|page_id|userID|owner_id)"\s*:\s*"(\d{8,})"/.exec(html) || [])[1] || '';
		addRecs(R.extractReels(blocks, pageId), 'ssr');
		await harvestDom();
		const title = await page.title().catch(() => '');
		const firstBatch = map.size;

		let scrolls = 0, idle = 0, stopped = 'limit';
		while (map.size < limit) {
			if (knownRun()) { stopped = 'known'; break; }
			if (Date.now() >= deadline) { stopped = 'time'; break; }
			if (scrolls >= maxScrolls) { stopped = 'maxscroll'; break; }
			const before = map.size;
			try { await page.evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight)); } catch (e) { /* trang đang chuyển */ }
			await sleep(rand(waitMin, waitMax));
			await Promise.allSettled(pending.splice(0));
			await harvestDom();
			scrolls++;
			if (map.size === before) { idle++; if (idle >= idleScrolls) { stopped = 'end'; break; } } else idle = 0;
		}
		if (stopped === 'limit' && knownRun()) stopped = 'known';
		const list = [...map.values()];
		let pageName = ''; for (const x of list) if (x.owner && x.owner.name && (!pageId || String(x.owner.id) === String(pageId))) { pageName = x.owner.name; break; }
		if (!pageName) pageName = R.cleanTitle(title);
		const reels = list.slice(0, limit);
		const hasMore = stopped === 'limit' || (stopped === 'time') || stopped === 'maxscroll';
		return { reels, pageId, pageName, next: '', hasMore, canPaginate: true, pagesFetched: scrolls + 1, info: { via: 'browser', stopped, scrolls, first_page: firstBatch, from: { ...counts }, json_blocks: { parsed: blocks.length, total }, html_length: html.length, title: String(title).slice(0, 100), final_path: finalUrl.replace(base, ''), total: reels.length } };
	} finally {
		try { await ctx.close(); } catch (e) { /* đã đóng */ }
	}
}

module.exports = { availability, findChrome, loadPuppeteer, launchBrowser, parseCookies, parseJsonLoose, fetchPageReelsBrowser, EXEC_CANDIDATES };
