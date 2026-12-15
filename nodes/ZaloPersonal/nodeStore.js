// Kho dữ liệu dùng chung cho mọi custom node (log, chống trùng, đếm số, v.v...).
// 1 file duy nhất, chia theo "namespace" - mỗi node/tính năng tự đặt tên namespace riêng
// và tự quyết định cấu trúc bên trong (object/array tuỳ ý) - không ép khuôn cột cố định,
// JSON tự nhiên cho phép thêm field mới bất cứ lúc nào mà không cần khai báo trước.
//
// Khi viết thêm node mới cần lưu gì đó: KHÔNG tạo file riêng. Chỉ cần:
//   const { getNamespace, setNamespace } = require('../ZaloPersonal/nodeStore');
//   setNamespace('ten_namespace_cua_ban', { ...du_lieu_tuy_y... });
const fs = require('fs');

const STORE_PATH = process.env.ZALO_NODE_STORE_PATH || '/home/node/.n8n/custom/zalo-node-data.json';

function readAll() {
  if (!fs.existsSync(STORE_PATH)) return {};
  try {
    return JSON.parse(fs.readFileSync(STORE_PATH, 'utf8'));
  } catch (e) {
    return {};
  }
}

function writeAll(data) {
  fs.writeFileSync(STORE_PATH, JSON.stringify(data, null, 2), 'utf8');
}

function getNamespace(namespace) {
  if (!namespace) throw new Error('Missing namespace.');
  const all = readAll();
  return Object.prototype.hasOwnProperty.call(all, namespace) ? all[namespace] : null;
}

function setNamespace(namespace, value) {
  if (!namespace) throw new Error('Missing namespace.');
  const all = readAll();
  all[namespace] = value;
  writeAll(all);
}

// Doc - sua - ghi AN TOAN trong 1 lan goi (tranh mat du lieu neu 2 node ghi gan nhau).
// updater(currentValue) phai tra ve gia tri MOI de luu lai; currentValue la {} neu chua co.
function updateNamespace(namespace, updater) {
  if (!namespace) throw new Error('Missing namespace.');
  const all = readAll();
  const cur = Object.prototype.hasOwnProperty.call(all, namespace) ? all[namespace] : {};
  const next = updater(cur);
  all[namespace] = next;
  writeAll(all);
  return next;
}

function deleteNamespace(namespace) {
  const all = readAll();
  if (!(namespace in all)) return false;
  delete all[namespace];
  writeAll(all);
  return true;
}

// Liệt kê toàn bộ namespace đang có trong file - để kiểm tra nhanh node nào đang lưu gì.
function listNamespaces() {
  return Object.keys(readAll());
}

// Tiện ích dùng chung: dọn bớt các khoá dạng ngày (YYYY-MM-DD) cũ hơn keepDays ngày gần nhất,
// để các namespace đếm/log theo ngày (vd birthday_greeted, friend_request_daily_count) không phình to mãi.
function pruneOldDateKeys(data, keepDays) {
  const keys = Object.keys(data).sort();
  if (keys.length > keepDays) {
    const toDrop = keys.slice(0, keys.length - keepDays);
    for (const k of toDrop) delete data[k];
  }
  return data;
}

module.exports = { readAll, writeAll, getNamespace, setNamespace, updateNamespace, deleteNamespace, listNamespaces, pruneOldDateKeys, STORE_PATH };
