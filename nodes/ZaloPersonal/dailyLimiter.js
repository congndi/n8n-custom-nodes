// Bộ đếm "đã gửi bao nhiêu lần hôm nay" theo từng tài khoản, dùng chung cho mọi node cần giới hạn
// tần suất gửi (vd gửi lời mời kết bạn) để tránh bị Zalo nghi ngờ chạy tự động.
// Mỗi node dùng 1 namespace riêng (vd 'friend_request_daily_count') để không lẫn với node khác.
const { getNamespace, setNamespace, pruneOldDateKeys } = require('./nodeStore');

function todayKey(dateOverride) {
  const d = dateOverride || new Date();
  const yyyy = d.getFullYear();
  const mm = String(d.getMonth() + 1).padStart(2, '0');
  const dd = String(d.getDate()).padStart(2, '0');
  return yyyy + '-' + mm + '-' + dd;
}

function getSentCountToday(namespace, accountLabel) {
  const data = getNamespace(namespace) || {};
  const day = todayKey();
  return (data[day] && data[day][accountLabel]) || 0;
}

function incrementSentCountToday(namespace, accountLabel, by) {
  const data = getNamespace(namespace) || {};
  const day = todayKey();
  if (!data[day]) data[day] = {};
  data[day][accountLabel] = (data[day][accountLabel] || 0) + (by || 1);
  pruneOldDateKeys(data, 3);
  setNamespace(namespace, data);
  return data[day][accountLabel];
}

module.exports = { todayKey, getSentCountToday, incrementSentCountToday };
