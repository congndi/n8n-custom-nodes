'use strict';
// NHẬT KÝ HOẠT ĐỘNG DÙNG CHUNG của mọi node Zalo - theo đúng cấu trúc bên Facebook
// (fbActivity.js). Mỗi lần 1 node chạy xong, nó tự gọi record(this, {...}) để ghi lại
// "workflow nào, node nào, làm được gì". Node "Báo Cáo" đọc nhật ký này để tổng hợp theo
// ngày - không cần biết trước workflow hay node nào: chỉ cần gọi record() là tự xuất hiện.
//
// CACH THEM VAO NODE MOI (vai dong o cuoi execute, ke ca khi loi):
//   const activity = require('../ZaloPersonal/zaloActivity');
//   activity.record(this, { node_label: 'Tên node', op: 'tenThaoTac', op_label: 'tên thao tác',
//     status: 'ok' | 'warn' | 'error', dry: false,
//     metrics: { daVao: 3, loi: 1 }, labels: { daVao: 'đã vào nhóm', loi: 'lỗi' },
//     errors: ['lý do lỗi ngắn'], who: ['Tên tài khoản đã chạy'] });
// record() KHONG BAO GIO nem loi va khong lam cham viec chinh.
const nodeStore = require('./nodeStore');

const NS = 'activity_log';
const RETAIN_DAYS = 14;
const MAX_ENTRIES = 4000;
const DAY = 86400000;

const str = (v, n) => String(v === null || v === undefined ? '' : v).replace(/\s+/g, ' ').trim().slice(0, n);
const num = (v) => { const x = Number(v); return Number.isFinite(x) ? x : 0; };

function clean(e) {
  const out = {
    node_label: str(e.node_label, 80), op: str(e.op, 60), op_label: str(e.op_label, 80),
    status: ['ok', 'warn', 'error'].includes(e.status) ? e.status : 'ok', dry: !!e.dry,
  };
  const metrics = {};
  const labels = {};
  for (const k of Object.keys(e.metrics || {}).slice(0, 20)) {
    const key = str(k, 40);
    if (!key) continue;
    metrics[key] = num(e.metrics[k]);
    labels[key] = str((e.labels || {})[k] || k, 60);
  }
  out.metrics = metrics;
  out.labels = labels;
  if (Array.isArray(e.errors) && e.errors.length) out.errors = e.errors.slice(0, 5).map((x) => str(x, 240)).filter(Boolean);
  if (Array.isArray(e.notes) && e.notes.length) out.notes = e.notes.slice(0, 5).map((x) => str(x, 200)).filter(Boolean);
  if (Array.isArray(e.who) && e.who.length) out.who = [...new Set(e.who.map((x) => str(x, 60)).filter(Boolean))].slice(0, 6);
  if (e.extra && typeof e.extra === 'object') { const j = JSON.stringify(e.extra); if (j.length <= 1000) out.extra = JSON.parse(j); }
  return out;
}

let seq = 0;
function record(ctx, e) {
  try {
    const call = (fn, fallback) => { try { return typeof ctx[fn] === 'function' ? ctx[fn]() : fallback; } catch (x) { return fallback; } };
    const wf = call('getWorkflow', {}) || {};
    const node = call('getNode', {}) || {};
    const now = Date.now();
    const entry = {
      t: now, wf_id: str(wf.id, 60), wf_name: str(wf.name, 120), node: str(node.name, 120), node_type: str(node.type, 80),
      exec: str(call('getExecutionId', ''), 40), mode: str(call('getMode', ''), 20), ...clean(e || {}),
    };
    nodeStore.updateNamespace(NS, (m) => {
      for (const k of Object.keys(m)) if (!m[k] || now - Number(m[k].t) > RETAIN_DAYS * DAY) delete m[k];
      m[now.toString(36) + '-' + (seq++).toString(36) + '-' + entry.exec] = entry;
      const keys = Object.keys(m);
      if (keys.length > MAX_ENTRIES) { keys.sort((a, b) => Number(m[a].t) - Number(m[b].t)); for (const k of keys.slice(0, keys.length - MAX_ENTRIES)) delete m[k]; }
      return m;
    });
  } catch (err) { /* khong ghi duoc nhat ky thi thoi, tuyet doi khong lam hong viec chinh */ }
}

function readRange(startMs, endMs) {
  let m = {};
  try { m = nodeStore.getNamespace(NS) || {}; } catch (e) { return []; }
  return Object.values(m).filter((x) => x && Number(x.t) >= startMs && Number(x.t) < endMs).sort((a, b) => a.t - b.t);
}
function readAll() { return readRange(0, Infinity); }

// Dem so dong co auto_unfriended === true trong 1 mang rows loi gui tin ca nhan - dung chung
// cho ca fromBirthdayGreeting va fromSendUserMessage (tinh nang huy ket ban khi bi chan).
function countAutoUnfriended(rows) {
  return rows.filter((x) => x && x.auto_unfriended === true).length;
}

// ======================= HAM DUNG DONG NHAT KY CHO TUNG LOAI NODE ZALO =======================

// ZaloJoinGroupByLink - tham gia nhom qua link moi
function fromJoinGroupLink(rows, fatal) {
  const r = (rows || []).filter((x) => x && typeof x === 'object' && x.status);
  const joined = r.filter((x) => x.status === 'joined').length;
  const failed = r.filter((x) => x.status === 'error');
  const errors = failed.map((x) => (x.account ? x.account + ': ' : '') + (x.error || 'lỗi'));
  if (fatal) errors.push(fatal);
  const m = { joined, loi: failed.length };
  const labels = { joined: 'đã tham gia', loi: 'lỗi' };
  let status = 'ok';
  if (fatal || (failed.length && !joined)) status = 'error';
  else if (failed.length) status = 'warn';
  const who = r.map((x) => x.account).filter(Boolean);
  return { node_label: 'Tham gia nhóm qua link mời', op: 'joinGroupLink', op_label: 'tham gia nhóm', status, metrics: m, labels, errors, who };
}

// ZaloForwardImages - chuyen tiep anh+chu vao nhom (doc dong 'forward_summary' da tinh san)
function fromForwardImages(rows, fatal) {
  const r = (rows || []).filter((x) => x && typeof x === 'object');
  const summary = r.find((x) => x.status === 'forward_message_summary' || x.status === 'forward_summary');
  const accountErrors = r.filter((x) => x.status === 'error' && !x.group_id);
  const groupErrors = r.filter((x) => x.status === 'error' && x.group_id);
  const errors = accountErrors.map((x) => (x.account ? x.account + ': ' : '') + (x.error || 'lỗi'));
  for (const g of groupErrors.slice(0, 3)) errors.push((g.group_id || 'nhóm') + ': ' + (g.error || 'lỗi'));
  if (fatal) errors.push(fatal);
  const doneCount = summary ? (summary.done_group_ids || []).length : 0;
  const pendingCount = groupErrors.length;
  const m = { groups_done: doneCount, groups_pending: pendingCount, loi: accountErrors.length };
  const labels = { groups_done: 'nhóm đã xong', groups_pending: 'nhóm còn thiếu', loi: 'lỗi tài khoản' };
  let status = 'ok';
  if (fatal || (accountErrors.length && !doneCount)) status = 'error';
  else if (accountErrors.length || pendingCount) status = 'warn';
  const who = [...new Set(r.map((x) => x.account).filter(Boolean))];
  return { node_label: 'Chuyển tiếp vào nhóm', op: 'forwardImages', op_label: 'chuyển tiếp ảnh + chữ', status, metrics: m, labels, errors, who };
}

// ZaloForwardMessage - chuyen tiep hang loat (doc dong 'forward_message_summary')
function fromForwardMessageBatch(rows, fatal) {
  const r = (rows || []).filter((x) => x && typeof x === 'object');
  const summary = r.find((x) => x.status === 'forward_message_summary');
  const accountErrors = r.filter((x) => x.status === 'error');
  const sentRows = r.filter((x) => x.status === 'forwarded');
  const totalSuccess = sentRows.reduce((s, x) => s + num(x.success_count), 0);
  const totalFail = sentRows.reduce((s, x) => s + num(x.fail_count), 0);
  const errors = accountErrors.map((x) => (x.account ? x.account + ': ' : '') + (x.error || 'lỗi'));
  if (fatal) errors.push(fatal);
  const m = { da_chuyen: totalSuccess, that_bai: totalFail + accountErrors.length };
  const labels = { da_chuyen: 'đã chuyển tiếp', that_bai: 'thất bại' };
  let status = 'ok';
  if (fatal || (!totalSuccess && (totalFail || accountErrors.length))) status = 'error';
  else if (totalFail || accountErrors.length) status = 'warn';
  const who = [...new Set(r.map((x) => x.account).filter(Boolean))];
  return { node_label: 'Chuyển tiếp hàng loạt', op: 'forwardMessage', op_label: 'chuyển tiếp hàng loạt', status, metrics: m, labels, errors, who };
}

// ZaloBirthdayGreeting - chuc mung sinh nhat ban be (status moi dong: sent | error | skipped_duplicate | dry_run)
function fromBirthdayGreeting(rows, fatal) {
  const r = (rows || []).filter((x) => x && typeof x === 'object' && x.status);
  const sentRows = r.filter((x) => x.status === 'sent');
  const dryRows = r.filter((x) => x.status === 'dry_run');
  const skipRows = r.filter((x) => x.status === 'skipped_duplicate');
  const errorRows = r.filter((x) => x.status === 'error');
  const errors = errorRows.slice(0, 5).map((x) => (x.account ? x.account + ': ' : '') + (x.error || 'lỗi'));
  if (fatal) errors.push(fatal);
  const m = { da_chuc: sentRows.length, trung_bo_qua: skipRows.length, loi: errorRows.length };
  const labels = { da_chuc: 'đã chúc', trung_bo_qua: 'trùng (bỏ qua)', loi: 'lỗi' };
  // Bo sung 2026-11: dem so nguoi bi tu dong huy ket ban vi phat hien da chan minh.
  const unfriendedCount = countAutoUnfriended(errorRows);
  if (unfriendedCount > 0) { m.da_huy_kb = unfriendedCount; labels.da_huy_kb = 'đã tự hủy kết bạn (bị chặn)'; }
  const isDryRun = dryRows.length > 0 && sentRows.length === 0 && errorRows.length === 0 && skipRows.length === 0;
  if (isDryRun) { m.se_chuc = dryRows.length; labels.se_chuc = 'sẽ chúc (chạy thử)'; }
  let status = 'ok';
  if (fatal || (errorRows.length && !sentRows.length && !isDryRun)) status = 'error';
  else if (errorRows.length) status = 'warn';
  const who = [...new Set(r.map((x) => x.account).filter(Boolean))];
  return { node_label: 'Chúc mừng sinh nhật bạn bè', op: 'birthdayGreeting', op_label: 'chúc sinh nhật', status, dry: isDryRun, metrics: m, labels, errors, who };
}

// ZaloSendUserMessage - gui tin nhan ca nhan (status moi dong: sent | error, khong phan biet
// theo tai khoan nen khong co truong 'account' tren tung dong - chi co 1 tai khoan dang nhap
// moi lan chay node nay, lay tu who duoc truyen ngoai).
function fromSendUserMessage(rows, fatal) {
  const r = (rows || []).filter((x) => x && typeof x === 'object' && x.status);
  const sentRows = r.filter((x) => x.status === 'sent');
  const errorRows = r.filter((x) => x.status === 'error');
  const errors = errorRows.slice(0, 5).map((x) => (x.thread_id ? x.thread_id + ': ' : '') + (x.error || 'lỗi'));
  if (fatal) errors.push(fatal);
  const m = { da_gui: sentRows.length, loi: errorRows.length };
  const labels = { da_gui: 'đã gửi', loi: 'lỗi' };
  const unfriendedCount = countAutoUnfriended(errorRows);
  if (unfriendedCount > 0) { m.da_huy_kb = unfriendedCount; labels.da_huy_kb = 'đã tự hủy kết bạn (bị chặn)'; }
  let status = 'ok';
  if (fatal || (errorRows.length && !sentRows.length)) status = 'error';
  else if (errorRows.length) status = 'warn';
  return { node_label: 'Gửi tin nhắn cá nhân', op: 'sendUserMessage', op_label: 'gửi tin cá nhân', status, metrics: m, labels, errors };
}

// ZaloGetGroupMembers - lay thanh vien 1 nhom (co the goi phuc hoi thanh vien thieu). Moi lan
// chay la 1 nhom nen cac dong ket qua (tru dong bao "khong lay duoc ai") deu dung chung 1
// chi_tiet.total_member_reported / members_fetched / roster_complete - lay tu dong dau tien.
function fromGetGroupMembers(rows, fatal) {
  const r = (rows || []).filter((x) => x && typeof x === 'object');
  const sample = r[0] || {};
  const ct = sample.chi_tiet || {};
  const realRows = r.filter((x) => x.member_id);
  const fetched = num(ct.members_fetched != null ? ct.members_fetched : realRows.length);
  const totalReported = num(ct.total_member_reported);
  const complete = !!ct.roster_complete;
  const m = { thanh_vien: fetched };
  const labels = { thanh_vien: 'thành viên lấy được' };
  if (totalReported) { m.zalo_bao = totalReported; labels.zalo_bao = 'Zalo báo tổng'; }
  const errors = [];
  if (fatal) errors.push(fatal);
  if (!complete && totalReported && totalReported > fetched) {
    errors.push((sample.group_name || sample.group_id || 'nhóm') + ': còn thiếu ' + (totalReported - fetched) + ' thành viên' + (sample.note ? ' - ' + sample.note : ''));
  }
  let status = 'ok';
  if (fatal) status = 'error';
  else if (!complete && totalReported && totalReported > fetched) status = 'warn';
  const who = sample.group_name ? [sample.group_name] : [];
  return { node_label: 'Lấy thành viên nhóm', op: 'getGroupMembers', op_label: 'lấy thành viên nhóm', status, metrics: m, labels, errors, who };
}

// ZaloDeleteAccount - xoa 1 phien da luu. Node nay tach rieng tu ZaloPersonal (2026-11) nen
// moi lan chay chi co dung 1 dong ket qua (1 tai khoan).
function fromDeleteAccount(rows, fatal) {
  const r = (rows || []).filter((x) => x && typeof x === 'object');
  const sample = r[0] || {};
  const deleted = sample.status === 'deleted';
  const notFound = sample.status === 'not_found';
  const m = {};
  const labels = {};
  if (deleted) { m.da_xoa = 1; labels.da_xoa = 'đã xóa'; }
  if (notFound) { m.khong_thay = 1; labels.khong_thay = 'không tìm thấy (có thể đã xóa trước đó)'; }
  const errors = [];
  if (fatal) errors.push(fatal);
  let status = 'ok';
  if (fatal) status = 'error';
  else if (notFound) status = 'warn';
  const who = sample.accountKey ? [String(sample.accountKey)] : [];
  return { node_label: 'Xóa tài khoản', op: 'deleteAccount', op_label: 'xóa tài khoản', status, metrics: m, labels, errors, who };
}

module.exports = {
  NS, RETAIN_DAYS, MAX_ENTRIES, record, readRange, readAll,
  fromJoinGroupLink, fromForwardImages, fromForwardMessageBatch, fromBirthdayGreeting, fromSendUserMessage, fromGetGroupMembers, fromDeleteAccount, clean,
};
