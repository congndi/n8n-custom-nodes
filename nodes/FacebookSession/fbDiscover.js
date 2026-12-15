'use strict';
// Helper cho node "Nhóm Gợi Ý & Tham Gia": lấy nhóm gợi ý, lọc từ khóa, tham gia nhóm.
const { httpsRequest, fetchFreshTokens, jazoest } = require('./fbCompose');

// doc_id lấy từ capture thật (có thể đổi theo thời gian — nếu hỏng thì bắt lại request tương ứng)
const SUGGEST_DOC_ID = '39250157617932020'; // GroupsCometCategoriesSectionMoreSuggestionsRefetchQuery
const JOIN_DOC_ID = '28780558794969210'; // GroupCometJoinForumMutation
const ID_RE = /^\d{5,}$/;

// ---------- lọc từ khóa (không phân biệt hoa/thường và dấu tiếng Việt) ----------
function normalizeText(s) {
	return String(s || '')
		.toLowerCase()
		.normalize('NFD')
		.replace(/[\u0300-\u036f]/g, '')
		.replace(/đ/g, 'd')
		.replace(/[^a-z0-9]+/g, ' ')
		.trim();
}

function parseKeywords(raw) {
	const out = [];
	for (const part of String(raw || '').split(/[\n,;]+/)) {
		const k = normalizeText(part);
		if (k && !out.includes(k)) out.push(k);
	}
	return out;
}

function matchesKeywords(name, include, exclude, mode) {
	const n = ' ' + normalizeText(name) + ' ';
	if (exclude.some((k) => n.includes(k))) return false;
	if (!include.length) return true;
	return mode === 'all' ? include.every((k) => n.includes(k)) : include.some((k) => n.includes(k));
}

// ---------- đọc response GraphQL ----------
function parseGraphqlBody(body) {
	const out = [];
	for (const line of String(body || '').split('\n')) {
		const t = line.trim().replace(/^for\s*\(;;\);?\s*/, '');
		if (!t) continue;
		try { out.push(JSON.parse(t)); } catch (e) { /* bỏ qua dòng không phải JSON */ }
	}
	return out;
}

// Duyệt toàn bộ cây JSON theo thứ tự xuất hiện (không đệ quy, tránh tràn stack)
function walk(root, visit) {
	const stack = [root];
	let guard = 0;
	while (stack.length && guard++ < 3000000) {
		const cur = stack.pop();
		if (!cur || typeof cur !== 'object') continue;
		visit(cur);
		if (Array.isArray(cur)) {
			for (let i = cur.length - 1; i >= 0; i--) stack.push(cur[i]);
		} else {
			const keys = Object.keys(cur);
			for (let i = keys.length - 1; i >= 0; i--) stack.push(cur[keys[i]]);
		}
	}
}

// Cấu trúc thật của response gợi ý (đã xác nhận bằng capture):
//   GroupsTabGroupSuggestionRowUnit.group = { id, __typename:'Group', url, full_name,
//     join_action:{ group:{ id, name } }, group_snippets:{ edges:[{ node:{ title:{ text:'4,4K thành viên • 10+ bài viết/ngày' } } }] } }
function pickGroupName(o) {
	const n = o.name || o.full_name || (o.join_action && o.join_action.group && o.join_action.group.name);
	return typeof n === 'string' ? n.trim() : '';
}

function pickSnippet(o) {
	const e = o.group_snippets && Array.isArray(o.group_snippets.edges) ? o.group_snippets.edges[0] : null;
	const t = e && e.node && e.node.title && e.node.title.text;
	if (typeof t === 'string' && t) {
		const parts = t.split('•').map((x) => x.trim());
		return { members: parts[0] || '', activity: parts.slice(1).join(' • ') };
	}
	const m =
		(o.group_member_profiles && o.group_member_profiles.formatted_count_text) ||
		o.member_count_text ||
		o.formatted_count_text ||
		'';
	return { members: m, activity: '' };
}

// Nhóm cần gửi yêu cầu/được duyệt (đã thấy trong dữ liệu thật):
//   GroupJoinForumAction  => nút "Tham gia" vào thẳng (kiểu duy nhất đã kiểm chứng với mutation tham gia)
//   GroupJoinGroupAction + viewer_join_state=CAN_REQUEST + has_membership_questions=true => cần gửi yêu cầu / trả lời câu hỏi
function needsApproval(g) {
	return (
		g.join_type === 'GroupJoinGroupAction' ||
		(typeof g.viewer_join_state === 'string' && /^CAN_REQUEST/i.test(g.viewer_join_state)) ||
		g.has_membership_questions === true
	);
}

// Tìm mọi đối tượng Group có id + tên trong response (không phụ thuộc vị trí cụ thể)
function extractGroups(parsed) {
	const seen = new Map();
	for (const root of parsed) {
		walk(root, (o) => {
			if (o.__typename === 'Group' && typeof o.id === 'string' && ID_RE.test(o.id)) {
				const name = pickGroupName(o);
				if (name && !seen.has(o.id)) {
					const snip = pickSnippet(o);
					const ja = o.join_action && typeof o.join_action === 'object' ? o.join_action : null;
					const jg = ja && ja.group && typeof ja.group === 'object' ? ja.group : null;
					seen.set(o.id, {
						id: o.id,
						name,
						url: typeof o.url === 'string' ? o.url : typeof o.profile_url === 'string' ? o.profile_url : '',
						members: snip.members,
						activity: snip.activity,
						privacy: (o.privacy_info && o.privacy_info.title && o.privacy_info.title.text) || '',
						viewer_join_state: typeof o.viewer_join_state === 'string' ? o.viewer_join_state : (jg && typeof jg.viewer_join_state === 'string' ? jg.viewer_join_state : null),
						has_membership_questions: typeof o.has_membership_questions === 'boolean' ? o.has_membership_questions : (jg && typeof jg.has_membership_questions === 'boolean' ? jg.has_membership_questions : null),
						join_type: ja && typeof ja.__typename === 'string' ? ja.__typename : '',
					});
				}
			}
		});
	}
	return [...seen.values()];
}

function extractPageInfo(parsed) {
	let info = null;
	let lastEdgeCursor = null;
	for (const root of parsed) {
		walk(root, (o) => {
			if (!info && o.page_info && typeof o.page_info === 'object' && 'end_cursor' in o.page_info) {
				info = { endCursor: o.page_info.end_cursor || null, hasNextPage: !!o.page_info.has_next_page };
			}
			if (typeof o.cursor === 'string' && o.cursor && o.node) lastEdgeCursor = o.cursor;
		});
	}
	// Không thấy page_info thì dùng cursor của edge cuối (nếu có) để thử sang trang kế
	if (!info && lastEdgeCursor) info = { endCursor: lastEdgeCursor, hasNextPage: true, fallback: true };
	return info;
}

function collectErrors(parsed) {
	const out = [];
	for (const root of parsed) {
		if (!root || typeof root !== 'object') continue;
		if (root.error) {
			out.push({ code: root.error, message: root.errorSummary || root.errorDescription || 'FB error ' + root.error, severity: 'ERROR' });
		}
		if (Array.isArray(root.errors)) {
			for (const e of root.errors) {
				out.push({ code: e.code || null, message: e.message || e.summary || '', severity: e.severity || 'ERROR' });
			}
		}
	}
	return out;
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// Chặn trần thời gian cho một bước bất đồng bộ (request vẫn có timeout socket riêng, đây là trần tổng)
function withTimeout(promise, ms, label) {
	let t;
	const guard = new Promise((_, reject) => {
		t = setTimeout(() => reject(new Error(label + ' quá ' + Math.round(ms / 1000) + ' giây')), ms);
	});
	return Promise.race([promise, guard]).finally(() => clearTimeout(t));
}

const randomBetween = (min, max) => (max <= min ? min : min + Math.random() * (max - min));

// ---------- gọi GraphQL ----------
async function postGraphql({ tokens, cookie, userAgent, pageActorId, friendlyName, docId, variables, referer, crn }) {
	const form = new URLSearchParams();
	form.set('av', String(pageActorId));
	form.set('__aaid', '0');
	form.set('__user', String(pageActorId));
	form.set('__a', '1');
	if (tokens.__s) form.set('__s', tokens.__s);
	if (tokens.__hsi) form.set('__hsi', tokens.__hsi);
	if (tokens.__rev) form.set('__rev', tokens.__rev);
	form.set('__comet_req', '15');
	form.set('fb_dtsg', tokens.fbDtsg);
	form.set('jazoest', jazoest(tokens.fbDtsg));
	form.set('lsd', tokens.lsd);
	form.set('__crn', crn || 'comet.fbweb.CometGroupsDiscoverRoute'); // tuyến trang đang mở (mặc định: trang khám phá nhóm; node khác có thể truyền tuyến của trang tương ứng)
	form.set('fb_api_caller_class', 'RelayModern');
	form.set('fb_api_req_friendly_name', friendlyName);
	form.set('server_timestamps', 'true');
	form.set('variables', JSON.stringify(variables));
	form.set('doc_id', docId);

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
			referer: referer || 'https://www.facebook.com/groups/discover',
			'sec-fetch-site': 'same-origin',
			'sec-fetch-mode': 'cors',
			'sec-fetch-dest': 'empty',
			'x-asbd-id': '359341',
			'x-fb-friendly-name': friendlyName,
			'x-fb-lsd': tokens.lsd,
			cookie,
		},
		body: form.toString(),
		timeoutMs: 30000,
	});
	return { status: res.status, parsed: parseGraphqlBody(res.body), raw: res.body };
}

async function fetchSuggestedGroupsPage({ tokens, cookie, userAgent, pageActorId, count, cursor }) {
	const r = await postGraphql({
		tokens, cookie, userAgent, pageActorId,
		friendlyName: 'GroupsCometCategoriesSectionMoreSuggestionsRefetchQuery',
		docId: SUGGEST_DOC_ID,
		variables: { count: count || 10, cursor: cursor || null, promotion_theme: null, scale: 2, source: null },
	});
	return {
		status: r.status,
		raw: r.raw,
		groups: extractGroups(r.parsed),
		pageInfo: extractPageInfo(r.parsed),
		errors: collectErrors(r.parsed).filter((e) => e.severity === 'ERROR' || e.severity === 'CRITICAL'),
	};
}

// Quét nhiều trang gợi ý cho tới khi đủ số lượng hoặc hết trang
async function collectSuggestions({ tokens, cookie, userAgent, pageActorId, maxScan, pageFn, sleepFn, deadline, log }) {
	const fetchPage = pageFn || fetchSuggestedGroupsPage;
	const wait = sleepFn || sleep;
	const all = new Map();
	let cursor = null;
	let pages = 0;
	let firstRaw = '';
	let firstStatus = null;
	let error = '';
	let pageInfoSeen = null;
	let timedOut = false;

	while (all.size < maxScan && pages < 12) {
		if (deadline && Date.now() > deadline) { timedOut = true; break; }
		const tPage = Date.now();
		const r = await fetchPage({ tokens, cookie, userAgent, pageActorId, count: 10, cursor });
		pages++;
		if (log) log('trang ' + pages + ': HTTP ' + r.status + ', ' + (r.groups ? r.groups.length : 0) + ' nhóm, ' + (Date.now() - tPage) + 'ms, ' + String(r.raw || '').length + ' ký tự');
		if (pages === 1) { firstRaw = String(r.raw || '').slice(0, 3000); firstStatus = r.status; }
		if (r.errors && r.errors.length && !r.groups.length) { error = r.errors[0].message || 'Lỗi từ Facebook'; break; }

		let added = 0;
		for (const g of r.groups) {
			if (g.viewer_join_state === 'MEMBER') continue; // đã là thành viên
			if (!all.has(g.id)) { all.set(g.id, g); added++; }
		}
		const pi = r.pageInfo;
		if (pages === 1) pageInfoSeen = pi ? (pi.fallback ? 'edge_cursor' : 'page_info') : 'none';
		if (!added || !pi || !pi.hasNextPage || !pi.endCursor || pi.endCursor === cursor) break;
		cursor = pi.endCursor;
		await wait(600 + Math.random() * 800);
	}
	return { groups: [...all.values()].slice(0, maxScan), pages, firstRaw, firstStatus, error, pageInfoSeen, timedOut };
}

// ---------- tham gia nhóm ----------
function interpretJoin(parsed) {
	const errors = collectErrors(parsed);
	const critical = errors.filter((e) => e.severity === 'CRITICAL' || e.severity === 'ERROR');
	let state = null;
	let hasQuestions = null;
	let restriction = null;
	let gotMutation = false;

	for (const root of parsed) {
		if (root && root.data && root.data.group_request_to_join !== undefined) gotMutation = true;
		walk(root, (o) => {
			if (state === null && typeof o.viewer_join_state === 'string') state = o.viewer_join_state;
			if (hasQuestions === null && typeof o.has_membership_questions === 'boolean') hasQuestions = o.has_membership_questions;
			if (restriction === null && o.join_restriction_reason) {
				restriction = typeof o.join_restriction_reason === 'string' ? o.join_restriction_reason : JSON.stringify(o.join_restriction_reason).slice(0, 200);
			}
		});
	}

	// Tên trạng thái ngoài 'MEMBER' chưa được xác nhận bằng capture thật: các nhánh dưới đây là phỏng đoán,
	// nên luôn trả kèm state gốc (join_state_raw) để đối chiếu.
	const notJoinedYet = state && /^(CAN_|NOT_|NON_)/i.test(state);
	let status;
	if (state === 'MEMBER') status = 'joined';
	else if (critical.length) status = 'error';
	else if (notJoinedYet) status = hasQuestions === true ? 'needs_answers' : 'not_joined';
	else if (state && /REQUESTED|PENDING|AWAIT/i.test(state)) status = 'pending';
	else if (hasQuestions === true) status = 'needs_answers';
	else if (state) status = 'unknown';
	else if (gotMutation) status = 'submitted';
	else status = 'error';

	return { status, state, hasQuestions, restriction, errors: critical };
}

async function joinGroup({ tokens, cookie, userAgent, pageActorId, groupId }) {
	const gid = String(groupId);
	const variables = {
		feedType: 'DISCUSSION',
		groupID: gid,
		input: {
			action_source: 'GROUPS_DISCOVER_TAB',
			attribution_id_v2: 'GroupsCometDiscoverRoot.react,comet.groups.discover,via_cold_start,' + Date.now() + ',' + Math.floor(10000 + Math.random() * 89999) + ',,,',
			group_id: gid,
			group_share_tracking_params: null,
			actor_id: String(pageActorId),
			client_mutation_id: '1',
		},
		inviteShortLinkKey: null,
		isChainingRecommendationUnit: false,
		scale: 2,
		source: 'GROUPS_DISCOVER_TAB',
		renderLocation: 'group_mall',
		'__relay_internal__pv__groups_comet_use_glvrelayprovider': true,
		'__relay_internal__pv__GroupsCometGYSJUnifiedUnitCardImageHeightrelayprovider': 150,
		'__relay_internal__pv__GroupsCometGroupChatLazyLoadLastMessageSnippetrelayprovider': false,
	};
	const r = await postGraphql({
		tokens, cookie, userAgent, pageActorId,
		friendlyName: 'GroupCometJoinForumMutation',
		docId: JOIN_DOC_ID,
		variables,
	});
	const verdict = interpretJoin(r.parsed);
	return { ...verdict, httpStatus: r.status, raw: String(r.raw || '').slice(0, 1500) };
}

// Chạy danh sách tham gia một cách an toàn: giới hạn số nhóm, chờ ngẫu nhiên, ngân sách thời gian,
// dừng khi lỗi liên tiếp. Ghi kết quả thẳng vào từng entry (join_status...).
async function runJoins(entries, opts, deps) {
	const joinFn = (deps && deps.joinFn) || joinGroup;
	const wait = (deps && deps.sleepFn) || sleep;
	const start = Date.now();
	let plannedWait = 0;
	let attempted = 0;
	let consecutiveErrors = 0;
	let stopReason = '';

	const guard = deps && deps.guard; // { precheck(e), claim(e), record(e) } — chống gửi trùng (xem fbJoinGuard.js)

	for (const e of entries) {
		if (opts.skipNeedsApproval && needsApproval(e)) { e.join_status = 'skipped_needs_approval'; continue; }
		// Đã gửi cho nhóm này rồi: bỏ qua, không tốn lượt/thời gian chờ
		if (guard) { const why = guard.precheck(e); if (why) { e.join_status = why; continue; } }
		if (stopReason) { e.join_status = stopReason; continue; }
		if (attempted >= opts.maxJoin) { e.join_status = 'skipped_limit'; continue; }

		if (opts.dryRun) {
			e.join_status = 'dry_run';
			attempted++;
			continue;
		}

		if (attempted > 0 && opts.randomDelay) {
			const d = randomBetween(opts.delayMin, opts.delayMax);
			const used = Math.max((Date.now() - start) / 1000, plannedWait);
			if (used + d + 15 > opts.timeBudget) {
				stopReason = 'skipped_time_budget';
				e.join_status = stopReason;
				continue;
			}
			plannedWait += d;
			await wait(d * 1000);
			e.delay_s = Math.round(d);
		}

		// Đặt dấu "đang gửi" ngay trước khi gửi (nguyên tử): lượt chạy khác chạy trùng sẽ thấy và bỏ qua
		if (guard) { const why = guard.claim(e); if (why) { e.join_status = why; continue; } }
		attempted++;
		try {
			const r = await joinFn({ ...deps.ctx, groupId: e.id });
			e.join_status = r.status;
			e.join_state_raw = r.state;
			e.has_membership_questions = r.hasQuestions;
			if (r.restriction) e.join_restriction = r.restriction;
			if (r.errors && r.errors.length) e.error = r.errors.map((x) => x.message).join(' | ').slice(0, 300);
			if (['unknown', 'error', 'submitted', 'not_joined', 'needs_answers'].includes(r.status)) e.raw_response_snippet = r.raw;
		} catch (err) {
			e.join_status = 'error';
			e.error = err.message;
		}

		if (guard) {
			try { guard.record(e); } catch (err) { e.store_warning = 'Đã gửi nhưng không ghi được lịch sử: ' + err.message; }
		}

		if (e.join_status === 'error') {
			consecutiveErrors++;
			if (consecutiveErrors >= 2) stopReason = 'skipped_after_errors';
		} else {
			consecutiveErrors = 0;
		}
	}
	return { attempted, stopReason };
}

module.exports = {
	walk,
	pickGroupName,
	pickSnippet,
	postGraphql,
	normalizeText,
	parseKeywords,
	matchesKeywords,
	parseGraphqlBody,
	extractGroups,
	extractPageInfo,
	collectErrors,
	fetchSuggestedGroupsPage,
	collectSuggestions,
	interpretJoin,
	joinGroup,
	runJoins,
	needsApproval,
	fetchFreshTokens,
	withTimeout,
};
