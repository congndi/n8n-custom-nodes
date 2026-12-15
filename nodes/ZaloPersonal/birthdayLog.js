// Log chống gửi trùng cho node Chúc Mừng Sinh Nhật Bạn Bè.
// Lưu qua nodeStore.js (kho dữ liệu dùng chung 1 file cho mọi node) thay vì tự có file riêng.
// Namespace riêng: 'birthday_greeted'. Chữ ký các hàm export giữ nguyên như bản trước, nên
// ZaloBirthdayGreeting.node.js không cần sửa gì cả.
const { getNamespace, setNamespace } = require('./nodeStore');

const NAMESPACE = 'birthday_greeted';
const KEEP_DAYS = 3; // chỉ giữ log vài ngày gần nhất, tự dọn ngày cũ, namespace không phình to mãi

function todayKey(dateOverride) {
  const d = dateOverride || new Date();
  const yyyy = d.getFullYear();
  const mm = String(d.getMonth() + 1).padStart(2, '0');
  const dd = String(d.getDate()).padStart(2, '0');
  return yyyy + '-' + mm + '-' + dd;
}

function loadLog() {
  return getNamespace(NAMESPACE) || {};
}

function saveLog(data) {
  setNamespace(NAMESPACE, data);
}

// Chuỗi ngày dạng YYYY-MM-DD nên sort theo thứ tự chữ cũng chính là thứ tự thời gian.
function pruneOldDates(data, keepDays) {
  const keys = Object.keys(data).sort();
  if (keys.length > keepDays) {
    const toDrop = keys.slice(0, keys.length - keepDays);
    for (const k of toDrop) delete data[k];
  }
  return data;
}

module.exports = { loadLog, saveLog, todayKey, pruneOldDates };
