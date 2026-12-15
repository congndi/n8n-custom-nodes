'use strict';
// TONG HOP BAO CAO tu nhat ky hoat dong (zaloActivity) - theo dung cau truc ben Facebook
// (fbReport.js). KHONG co ten workflow hay loai node nao viet cung o day - moi dong nhat ky
// tu co mat trong bao cao.
//
// KHAC VOI BEN FACEBOOK: Zalo chua co co che kiem tra phien song/chet (chua co node "Giu
// Phien" nhu FB) - nen phan "suc khoe" don gian hon nhieu, chi liet ke tai khoan da luu.
const DAY = 86400000;
const HOUR = 3600000;
const VN_OFFSET = 7 * HOUR;
const pad = (n) => String(n).padStart(2, '0');

function vnParts(ms) {
  const d = new Date(ms + VN_OFFSET);
  return { y: d.getUTCFullYear(), mo: pad(d.getUTCMonth() + 1), d: pad(d.getUTCDate()), h: pad(d.getUTCHours()), mi: pad(d.getUTCMinutes()) };
}
const vnDate = (ms) => { const p = vnParts(ms); return p.d + '/' + p.mo + '/' + p.y; };
const vnShort = (ms) => { const p = vnParts(ms); return p.h + ':' + p.mi + ' ' + p.d + '/' + p.mo; };
const vnMidnight = (ms) => Math.floor((ms + VN_OFFSET) / DAY) * DAY - VN_OFFSET;

function periodOf(kind, now, hours) {
  if (kind === 'yesterday') {
    const end = vnMidnight(now);
    const start = end - DAY;
    return { kind, start, end, title: 'BÁO CÁO NGÀY ' + vnDate(start), range: '00:00 ' + vnDate(start) + ' → 24:00 ' + vnDate(start) + ' (giờ Việt Nam)' };
  }
  if (kind === 'lastHours') {
    const h = Math.max(1, Math.min(168, Math.floor(Number(hours) || 24)));
    return { kind, start: now - h * HOUR, end: now, title: 'BÁO CÁO ' + h + ' GIỜ QUA', range: vnShort(now - h * HOUR) + ' → ' + vnShort(now) + ' (giờ Việt Nam)' };
  }
  return { kind: 'last24h', start: now - DAY, end: now, title: 'BÁO CÁO 24 GIỜ QUA', range: vnShort(now - DAY) + ' → ' + vnShort(now) + ' (giờ Việt Nam)' };
}

const words = (s) => String(s || '').split(/[,;\n]+/).map((x) => x.trim().toLowerCase()).filter(Boolean);
function passes(entry, include, exclude) {
  const name = String(entry.wf_name || '').toLowerCase();
  if (include.length && !include.some((w) => name.includes(w))) return false;
  if (exclude.length && exclude.some((w) => name.includes(w))) return false;
  return true;
}
const wfKey = (e) => e.wf_id || e.wf_name || '(không rõ workflow)';

function aggregate(entries, { include = '', exclude = '' } = {}) {
  const inc = words(include);
  const exc = words(exclude);
  const wfs = new Map();
  const totals = { runs: 0, ok: 0, warn: 0, error: 0, manual: 0, dryRuns: 0 };
  const overview = new Map();
  for (const e of entries) {
    if (!passes(e, inc, exc)) continue;
    const key = wfKey(e);
    if (!wfs.has(key)) wfs.set(key, { id: e.wf_id || '', name: e.wf_name || key, runs: 0, ok: 0, warn: 0, error: 0, manual: 0, first: e.t, last: e.t, nodes: new Map(), errors: new Map() });
    const w = wfs.get(key);
    if (e.wf_name) w.name = e.wf_name;
    w.runs++; w[e.status === 'error' ? 'error' : e.status === 'warn' ? 'warn' : 'ok']++;
    if (e.mode === 'manual') w.manual++;
    w.first = Math.min(w.first, e.t); w.last = Math.max(w.last, e.t);
    totals.runs++; totals[e.status === 'error' ? 'error' : e.status === 'warn' ? 'warn' : 'ok']++;
    if (e.mode === 'manual') totals.manual++;
    if (e.dry) totals.dryRuns++;
    const nk = [e.node, e.node_type, e.op, e.dry ? 'd' : 'r'].join('|');
    if (!w.nodes.has(nk)) w.nodes.set(nk, { node: e.node, node_label: e.node_label || e.node || 'Node Zalo', op_label: e.op_label || '', dry: !!e.dry, runs: 0, ok: 0, warn: 0, error: 0, metrics: {}, labels: {}, who: new Set(), extra: null, last: e.t });
    const n = w.nodes.get(nk);
    n.runs++; n[e.status === 'error' ? 'error' : e.status === 'warn' ? 'warn' : 'ok']++; n.last = Math.max(n.last, e.t);
    for (const k of Object.keys(e.metrics || {})) {
      n.metrics[k] = (n.metrics[k] || 0) + (Number(e.metrics[k]) || 0);
      n.labels[k] = (e.labels && e.labels[k]) || n.labels[k] || k;
      if (!e.dry && (Number(e.metrics[k]) || 0) > 0) overview.set(n.labels[k], (overview.get(n.labels[k]) || 0) + Number(e.metrics[k]));
    }
    if (e.status !== 'ok') for (const x of e.who || []) n.who.add(x);
    if (e.extra) n.extra = e.extra;
    for (const msg of e.errors || []) w.errors.set(msg, (w.errors.get(msg) || 0) + 1);
  }
  const workflows = [...wfs.values()].map((w) => ({
    ...w,
    nodes: [...w.nodes.values()].sort((a, b) => Number(a.dry) - Number(b.dry) || a.node_label.localeCompare(b.node_label, 'vi') || a.op_label.localeCompare(b.op_label, 'vi')).map((n) => ({ ...n, who: [...n.who] })),
    errors: [...w.errors.entries()].sort((a, b) => b[1] - a[1]).map(([msg, count]) => ({ msg, count })),
  })).sort((a, b) => a.name.localeCompare(b.name, 'vi'));
  return { totals, workflows, overview: [...overview.entries()].map(([label, sum]) => ({ label, sum })) };
}

function staleWorkflows(allEntries, start, end, { include = '', exclude = '' } = {}) {
  const inc = words(include);
  const exc = words(exclude);
  const before = new Map();
  const during = new Set();
  const STALE_LOOKBACK_DAYS = 7;
  for (const e of allEntries) {
    if (!passes(e, inc, exc) || e.mode === 'manual') continue;
    const k = wfKey(e) + '|' + e.node + '|' + e.op + '|' + (e.dry ? 'd' : 'r');
    if (e.t >= start && e.t < end) during.add(k);
    else if (e.t < start && e.t >= start - STALE_LOOKBACK_DAYS * DAY) {
      const cur = before.get(k) || { count: 0, last: 0, name: e.wf_name, node: e.node_label || e.node, op: e.op_label };
      cur.count++; cur.last = Math.max(cur.last, e.t); cur.name = e.wf_name || cur.name;
      before.set(k, cur);
    }
  }
  return [...before.entries()].filter(([k, v]) => v.count >= 2 && !during.has(k)).map(([, v]) => ({ workflow: v.name, node: v.node, op_label: v.op, last: v.last }));
}

// ----------------------- suc khoe HIEN TAI (don gian: chi co danh sach tai khoan da luu) -----------------------
const safe = (fn, fallback) => { try { return fn(); } catch (e) { return fallback; } };
function collectHealth(now = Date.now()) {
  const session = require('./session');
  const accounts = safe(() => {
    const all = session.loadAllSessions();
    return Object.entries(all).map(([key, info]) => {
      const savedAt = info && info.savedAt ? Date.parse(info.savedAt) : NaN;
      return {
        uid: String((info && info.userId) || key),
        name: (info && (info.displayName || info.label)) || '',
        saved_at: Number.isFinite(savedAt) ? savedAt : null,
        hours_since_saved: Number.isFinite(savedAt) ? Math.round(((now - savedAt) / HOUR) * 10) / 10 : null,
      };
    });
  }, []);
  const issues = [];
  if (!accounts.length) issues.push('Chưa lưu tài khoản Zalo nào');
  // Ghi chu: chua co "phien song/chet" vi Zalo chua co node "Giu Phien" nhu Facebook.
  return { accounts, issues };
}

function buildReport({ now = Date.now(), period, entries, include = '', exclude = '', health = true, baseUrl = '' }) {
  const inPeriod = entries.filter((e) => e.t >= period.start && e.t < period.end);
  const agg = aggregate(inPeriod, { include, exclude });
  const stale = staleWorkflows(entries, period.start, period.end, { include, exclude });
  const h = health ? collectHealth(now) : null;
  const logStart = entries.length ? entries.reduce((m, e) => Math.min(m, e.t), Infinity) : null;
  const base = String(baseUrl || '').replace(/\/+$/, '');
  for (const w of agg.workflows) w.url = base && w.id ? base + '/workflow/' + w.id : '';
  const t = agg.totals;
  let level = 'ok';
  if (!t.runs && !stale.length) level = 'none';
  else if (t.runs && t.error / t.runs >= 0.5) level = 'bad';
  else if (t.error || t.warn || stale.length || (h && h.issues.length)) level = 'warn';
  return { period, level, totals: t, overview: agg.overview, workflows: agg.workflows, stale, health: h, log_start: logStart, partial: logStart !== null && logStart > period.start, log_empty: logStart === null };
}

module.exports = { periodOf, aggregate, staleWorkflows, collectHealth, buildReport, vnDate, vnShort, vnMidnight };
