'use strict';
// Gioi han chung "dung lam phien nguoi/nhom nay qua thuong xuyen" khi chuyen tiep - KHAC voi
// danh sach "da gui cho bai NAY" (dung de tiep tuc bai do dang, moi node tu quan ly rieng).
// Day la gioi han theo THOI GIAN, khong quan tam noi dung/bai nao - vd dat 3 ngay thi nguoi A
// chi nhan duoc 1 tin chuyen tiep moi 3 ngay, du la noi dung tu bai nao.
const nodeStore = require('./nodeStore');
const NS_PREFIX = 'forward_cooldown_';
const DAY_MS = 86400000;

function loadCooldown(nodeKind) {
  return nodeStore.getNamespace(NS_PREFIX + nodeKind) || {};
}
function saveCooldown(nodeKind, data) {
  nodeStore.setNamespace(NS_PREFIX + nodeKind, data);
}

// cooldownDays: so ngay toi thieu giua 2 lan gui cho cung 1 (accountLabel, targetId).
// Khong co gioi han (0, trong, hoac khong truyen) -> luon tra ve false (khong bi chan).
function isInCooldown(data, accountLabel, targetId, cooldownDays, now) {
  const days = Number(cooldownDays) || 0;
  if (!days) return false;
  const key = accountLabel + '|' + targetId;
  const last = data[key];
  if (!last) return false;
  const elapsedDays = (now - Date.parse(last)) / DAY_MS;
  return elapsedDays < days;
}

function markSent(data, accountLabel, targetId, now) {
  const key = accountLabel + '|' + targetId;
  data[key] = new Date(now).toISOString();
}

module.exports = { loadCooldown, saveCooldown, isInCooldown, markSent };
