const fs = require('fs');
const path = require('path');
const FILE = path.join(__dirname, 'friendRequestSentLog.json');

// Luu { [accountLabel]: { [userId]: isoTimestamp } } - KHONG tu het han, KHONG tu xoa.
// Mot noi khac (co che huy loi moi cua ban) chiu trach nhiem xoa dung UID khoi day khi
// loi moi cu da huy xong - luc do UID se duoc coi la "chua gui", xu ly lai binh thuong.
function loadSentLog() {
  try {
    return JSON.parse(fs.readFileSync(FILE, 'utf8'));
  } catch (e) {
    return {};
  }
}

function saveSentLog(data) {
  try {
    fs.writeFileSync(FILE, JSON.stringify(data), 'utf8');
  } catch (e) {}
}

function hasBeenSent(data, accountLabel, userId) {
  return !!(data[accountLabel] && data[accountLabel][userId]);
}

function markSent(data, accountLabel, userId) {
  if (!data[accountLabel]) data[accountLabel] = {};
  data[accountLabel][userId] = new Date().toISOString();
}

// Xoa dung 1 nguoi khoi danh sach "da gui" - dung khi loi moi cu bi huy (qua han), de
// nguoi do duoc coi la "chua gui" tro lai, cho phep goi y/gui lai neu can. KHONG xoa het.
function removeSent(data, accountLabel, userId) {
  if (data[accountLabel]) delete data[accountLabel][userId];
}

module.exports = { loadSentLog, saveSentLog, hasBeenSent, markSent, removeSent };
