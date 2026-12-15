const net = require('net');
function cleanId(id) {
  return String(id).replace(/_\d+$/, '');
}

// Bổ sung 2026-11: thêm dob/sdob + các field còn lại zca-js trả sẵn (status, cover, bgavatar,
// trạng thái hoạt động...) để node Lấy Danh Sách Bạn Bè / Lấy Thông Tin User không phải gọi
// thêm lần nào khác mới có đủ thông tin. sdob format đã xác nhận bằng dữ liệu thật: "DD/MM/YYYY".
function mapUserFields(u) {
  return {
    user_id: u.userId,
    display_name: u.displayName,
    zalo_name: u.zaloName,
    phone_number: u.phoneNumber,
    gender: u.gender,
    dob: u.dob,
    sdob: u.sdob,
    status: u.status,
    avatar: u.avatar,
    is_friend: u.isFr === 1,
    is_blocked: u.isBlocked === 1,
    chi_tiet: {
      username: u.username,
      global_id: u.globalId,
      cover: u.cover,
      bgavatar: u.bgavatar,
      is_active: u.isActive,
      is_active_pc: u.isActivePC,
      is_active_web: u.isActiveWeb,
      last_action_time: u.lastActionTime,
      last_update_time: u.lastUpdateTime,
      account_status: u.accountStatus,
      created_ts: u.createdTs,
      biz_pkg: u.bizPkg || null,
    },
  };
}

function sleep(ms) {
  return new Promise((r) => setTimeout(r, ms));
}

function splitList(raw) {
  return String(raw || '').split(/[\n,]+/).map((s) => s.trim()).filter(Boolean);
}

function withTimeout(promise, ms, message) {
  let timer;
  const timeout = new Promise((_, reject) => {
    timer = setTimeout(() => reject(new Error(message || 'Timed out after ' + ms + 'ms.')), ms);
  });
  return Promise.race([promise, timeout]).finally(() => clearTimeout(timer));
}

const TAG_STYLE_MAP = {
  b: 'b',
  i: 'i',
  u: 'u',
  s: 's',
  red: 'c_db342e',
  orange: 'c_f27806',
  yellow: 'c_f7b503',
  green: 'c_15a85f',
  small: 'f_13',
  big: 'f_18',
};

function parseStyledMessage(input) {
  const tagRegex = /<(\/?)(\w+)>/g;
  let plain = '';
  let lastIndex = 0;
  const stack = [];
  const styles = [];
  let match;
  while ((match = tagRegex.exec(input)) !== null) {
    plain += input.slice(lastIndex, match.index);
    const closing = match[1] === '/';
    const tagName = match[2].toLowerCase();
    if (TAG_STYLE_MAP[tagName]) {
      if (!closing) {
        stack.push({ tag: tagName, start: plain.length });
      } else {
        for (let i = stack.length - 1; i >= 0; i--) {
          if (stack[i].tag === tagName) {
            const opened = stack.splice(i, 1)[0];
            const len = plain.length - opened.start;
            if (len > 0) styles.push({ start: opened.start, len, st: TAG_STYLE_MAP[tagName] });
            break;
          }
        }
      }
    } else {
      plain += match[0];
    }
    lastIndex = tagRegex.lastIndex;
  }
  plain += input.slice(lastIndex);
  return { msg: plain, styles };
}

function buildMessageContent(rawMessage, attachment) {
  const { msg, styles } = parseStyledMessage(rawMessage || '');
  const content = { msg };
  if (styles.length) content.styles = styles;
  if (attachment) content.attachments = attachment;
  return content;
}

function guessExtFromContentType(ct) {
  if (!ct) return '';
  const map = {
    'image/jpeg': 'jpg',
    'image/jpg': 'jpg',
    'image/png': 'png',
    'image/webp': 'webp',
    'image/gif': 'gif',
    'video/mp4': 'mp4',
  };
  const base = String(ct).split(';')[0].trim().toLowerCase();
  return map[base] || '';
}

async function fetchUrlToAttachment(url, width, height, timeoutMs) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  let res;
  try {
    res = await fetch(url, { signal: controller.signal });
  } catch (e) {
    const reason = e.name === 'AbortError' ? 'timed out after ' + timeoutMs + 'ms' : e.message || e;
    throw new Error('Could not fetch URL (' + url + '): ' + reason);
  } finally {
    clearTimeout(timer);
  }
  if (!res.ok) throw new Error('Failed to fetch file from URL (HTTP ' + res.status + '): ' + url);
  const buf = Buffer.from(await res.arrayBuffer());

  let filename = '';
  const disposition = res.headers.get('content-disposition');
  if (disposition) {
    const match = /filename\*?=(?:UTF-8'')?"?([^";]+)"?/i.exec(disposition);
    if (match) {
      try {
        filename = decodeURIComponent(match[1]);
      } catch (e) {
        filename = match[1];
      }
    }
  }
  if (!filename) {
    try {
      filename = decodeURIComponent(new URL(url).pathname.split('/').pop() || '');
    } catch (e) {}
  }
  if (!filename || !filename.includes('.')) {
    const ext = guessExtFromContentType(res.headers.get('content-type')) || 'bin';
    filename = (filename || 'file') + '.' + ext;
  }

  return { data: buf, filename, metadata: { totalSize: buf.length, width, height } };
}

// Neu node co khai bao useAttachmentLimit/maxAttachmentCount/randomizeAttachments, ap dung
// gioi han + xao tron TRUOC khi tai/xu ly dinh kem - tiet kiem bang thong, khong tai thua roi bo.
// Dung getNodeParameter co gia tri mac dinh de node nao CHUA khai bao cac field nay van chay
// binh thuong (tra ve false/khong gioi han), khong bi loi "Could not get parameter".
function applyAttachmentLimit(executeFns, itemIndex, list) {
  const useLimit = executeFns.getNodeParameter('useAttachmentLimit', itemIndex, false);
  if (!useLimit) return list;
  const maxCount = executeFns.getNodeParameter('maxAttachmentCount', itemIndex, 5) || 5;
  if (maxCount >= list.length) return list;
  const randomize = executeFns.getNodeParameter('randomizeAttachments', itemIndex, true);
  if (!randomize) return list.slice(0, maxCount);
  const shuffled = [...list];
  for (let i = shuffled.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [shuffled[i], shuffled[j]] = [shuffled[j], shuffled[i]];
  }
  return shuffled.slice(0, maxCount);
}

async function buildAttachmentSource(executeFns, itemIndex) {
  const attachmentType = executeFns.getNodeParameter('attachmentType', itemIndex);
  if (!attachmentType || attachmentType === 'none') return undefined;

  if (attachmentType === 'filePath') {
    let paths = splitList(executeFns.getNodeParameter('attachmentFilePath', itemIndex));
    if (paths.length === 0) throw new Error('Missing file path.');
    paths = applyAttachmentLimit(executeFns, itemIndex, paths);
    return paths.length === 1 ? paths[0] : paths;
  }

  if (attachmentType === 'url') {
    let urls = splitList(executeFns.getNodeParameter('attachmentUrl', itemIndex));
    if (urls.length === 0) throw new Error('Missing Attachment URL.');
    urls = applyAttachmentLimit(executeFns, itemIndex, urls);
    const width = executeFns.getNodeParameter('attachmentWidth', itemIndex, 0) || undefined;
    const height = executeFns.getNodeParameter('attachmentHeight', itemIndex, 0) || undefined;
    const sources = [];
    for (const u of urls) {
      sources.push(await fetchUrlToAttachment(u, width, height, 20000));
    }
    return sources.length === 1 ? sources[0] : sources;
  }

  if (attachmentType === 'binary') {
    let propNames = splitList(executeFns.getNodeParameter('attachmentBinaryProperty', itemIndex));
    if (propNames.length === 0) throw new Error('Missing binary property name.');
    propNames = applyAttachmentLimit(executeFns, itemIndex, propNames);
    const width = executeFns.getNodeParameter('attachmentWidth', itemIndex, 0) || undefined;
    const height = executeFns.getNodeParameter('attachmentHeight', itemIndex, 0) || undefined;
    const items = executeFns.getInputData();
    const sources = [];
    for (const propName of propNames) {
      const buf = await executeFns.helpers.getBinaryDataBuffer(itemIndex, propName);
      const binaryMeta = items[itemIndex] && items[itemIndex].binary ? items[itemIndex].binary[propName] : null;
      let filename = (binaryMeta && binaryMeta.fileName) || propName;
      if (!filename.includes('.')) filename += '.bin';
      sources.push({ data: buf, filename, metadata: { totalSize: buf.length, width, height } });
    }
    return sources.length === 1 ? sources[0] : sources;
  }

  return undefined;
}

function maskPhone(phone) {
  if (!phone) return '';
  let digits = String(phone).replace(/[^0-9]/g, '');
  if (digits.indexOf('84') === 0 && digits.length > 9) {
    digits = digits.slice(2);
  } else {
    digits = digits.replace(/^0+/, '');
  }
  if (digits.length <= 5) return digits;
  const first = digits.slice(0, 2);
  const last = digits.slice(-3);
  return first + 'xx' + last;
}

function formatSavedAt(iso) {
  if (!iso) return '';
  const d = new Date(iso);
  if (isNaN(d.getTime())) return '';
  const hh = String(d.getHours()).padStart(2, '0');
  const mm = String(d.getMinutes()).padStart(2, '0');
  const dd = String(d.getDate()).padStart(2, '0');
  const mo = String(d.getMonth() + 1).padStart(2, '0');
  return hh + ':' + mm + ' ' + dd + '/' + mo;
}

function buildAccountOptionLabel(key, info) {
  if (!info) return key;
  const parts = [];
  const maskedPhone = maskPhone(info.phoneNumber);
  if (maskedPhone) parts.push(maskedPhone);
  parts.push(info.displayName || info.label || key);
  const dateStr = formatSavedAt(info.savedAt);
  if (dateStr) parts.push(dateStr);
  return parts.join(' _ ');
}

function accountLabelProperty() {
  return {
    displayName: 'Tài Khoản',
    name: 'accountLabel',
    type: 'options',
    typeOptions: { loadOptionsMethod: 'getZaloAccounts' },
    default: '',
    required: true,
    description: 'Chọn tài khoản Zalo đã đăng nhập (xem node Zalo - Đăng Nhập).',
  };
}

function accountLoadOptionsMethods() {
  const { loadAllSessions } = require('./session');
  return {
    async getZaloAccounts() {
      const all = loadAllSessions();
      const keys = Object.keys(all);
      if (keys.length === 0) {
        return [{ name: '(Chưa có tài khoản nào - chạy node Zalo - Đăng Nhập trước)', value: '' }];
      }
      return keys.map((k) => {
        const info = all[k];
        const value = (info && info.userId) || k;
        return { name: buildAccountOptionLabel(k, info), value };
      });
    },
  };
}

// Bổ sung 2026-11: property + loadOptions cho dropdown chọn NHIỀU tài khoản cùng lúc
// (dùng cho node Chúc Mừng Sinh Nhật), có tuỳ chọn "Tất Cả Tài Khoản" ở đầu danh sách.
function accountLabelsMultiProperty() {
  return {
    displayName: 'Tài Khoản',
    name: 'accountLabels',
    type: 'multiOptions',
    typeOptions: { loadOptionsMethod: 'getZaloAccountsWithAll' },
    default: [],
    required: true,
    description: 'Chọn 1 hoặc nhiều tài khoản. Chọn "★ Tất Cả Tài Khoản" để chạy cho mọi tài khoản đã lưu.',
  };
}

function multiAccountLoadOptionsMethods() {
  const { loadAllSessions } = require('./session');
  return {
    async getZaloAccountsWithAll() {
      const all = loadAllSessions();
      const keys = Object.keys(all);
      if (keys.length === 0) {
        return [{ name: '(Chưa có tài khoản nào - chạy node Zalo - Đăng Nhập trước)', value: '' }];
      }
      const options = [{ name: '★ Tất Cả Tài Khoản', value: '__ALL__' }];
      for (const k of keys) {
        const info = all[k];
        const value = (info && info.userId) || k;
        options.push({ name: buildAccountOptionLabel(k, info), value });
      }
      return options;
    },
  };
}

// Dùng chung cho mọi node có chọn bạn bè (Gửi Tin Nhắn Cá Nhân, Chuyển Tiếp Hàng Loạt).
// Cần module requiring loginFromSession được truyền vào để tránh phụ thuộc vòng (circular require).
// Doc tai khoan de tai dropdown (ban be/tag/nhom) - tuong thich ca node cu (1 tai khoan,
// tham so 'accountLabel') lan node moi (nhieu tai khoan, tham so 'accountLabels'). Voi node
// moi, lay tai khoan DAU TIEN duoc chon (hoac tai khoan dau tien da luu neu chon "Tat Ca")
// vi dropdown von chi hien thi duoc theo dung 1 tai khoan tai 1 thoi diem.
async function resolveAccountForDropdown(ctxFns) {
  let multi;
  try { multi = ctxFns.getCurrentNodeParameter('accountLabels'); } catch (e) { multi = undefined; }
  if (Array.isArray(multi) && multi.length) {
    if (multi.includes('__ALL__')) {
      const { loadAllSessions } = require('./session');
      const keys = Object.keys(loadAllSessions());
      return keys[0] || '';
    }
    return multi[0];
  }
  let single;
  try { single = ctxFns.getCurrentNodeParameter('accountLabel'); } catch (e) { single = undefined; }
  return single || '';
}

function friendLoadOptionsMethods(loginFromSession) {
  return {
    async getFriendsForAccount() {
      const accountLabel = await resolveAccountForDropdown(this);
      if (!accountLabel) return [{ name: '(Chọn Tài Khoản trước)', value: '' }];
      try {
        const api = await loginFromSession(accountLabel);
        const friends = await api.getAllFriends();
        if (!friends || friends.length === 0) return [{ name: '(Không có bạn bè)', value: '' }];
        return [
          { name: '★ Tất Cả Bạn Bè', value: '__ALL__' },
          ...friends.map((f) => ({
            name: (f.displayName || f.zaloName || f.userId) + (f.phoneNumber ? ' - ' + f.phoneNumber : ''),
            value: f.userId,
          })),
        ];
      } catch (e) {
        return [{ name: 'Lỗi tải danh sách bạn bè: ' + (e.message || e), value: '' }];
      }
    },
    async getLabelsForAccount() {
      const accountLabel = await resolveAccountForDropdown(this);
      if (!accountLabel) return [{ name: '(Chọn Tài Khoản trước)', value: '' }];
      try {
        const api = await loginFromSession(accountLabel);
        const res = await api.getLabels();
        const labels = res.labelData || [];
        if (!labels.length) return [{ name: '(Chưa có tag nào)', value: '' }];
        return [
          { name: '★ Tất Cả Tag', value: '__ALL__' },
          ...labels.map((l) => ({
            name: (l.emoji ? l.emoji + ' ' : '') + l.text + ' (' + (l.conversations || []).length + ')',
            value: String(l.id),
          })),
        ];
      } catch (e) {
        return [{ name: 'Lỗi tải danh sách tag: ' + (e.message || e), value: '' }];
      }
    },
  };
}

// Phân giải danh sách ID đích theo 3 kiểu: chỉ định tay (manual) / tất cả bạn bè (all) / theo tag (tag).
async function resolveFriendTargets(executeFns, api, mode, manualParamName, tagParamName) {
  if (mode === 'all') {
    const friends = await api.getAllFriends();
    return friends.map((f) => f.userId);
  }
  if (mode === 'tag') {
    const labelIds = executeFns.getNodeParameter(tagParamName, 0) || [];
    if (!labelIds.length) throw new Error('Missing selected tag.');
    const friends = await api.getAllFriends();
    if (labelIds.includes('__ALL__')) return friends.map((f) => f.userId);
    const labelsRes = await api.getLabels();
    const friendIds = new Set(friends.map((f) => f.userId));
    const unionIds = new Set();
    for (const labelId of labelIds) {
      const label = (labelsRes.labelData || []).find((l) => String(l.id) === String(labelId));
      if (!label) continue;
      for (const id of label.conversations || []) {
        if (friendIds.has(id)) unionIds.add(id);
      }
    }
    const targets = [...unionIds];
    if (!targets.length) throw new Error('No friends found with these tags.');
    return targets;
  }
  const targets = executeFns.getNodeParameter(manualParamName, 0) || [];
  if (!targets.length) throw new Error('No friends selected.');
  if (targets.includes('__ALL__')) {
    const friends = await api.getAllFriends();
    return friends.map((f) => f.userId);
  }
  return targets;
}

// Dùng chung cho node chọn nhóm (vd Chuyển Tiếp Hàng Loạt): trả về danh sách nhóm kèm tên.
function groupLoadOptionsMethods(loginFromSession) {
  return {
    async getGroupsForAccount() {
      const accountLabel = await resolveAccountForDropdown(this);
      if (!accountLabel) return [{ name: '(Chọn Tài Khoản trước)', value: '' }];
      try {
        const api = await loginFromSession(accountLabel);
        const all = await api.getAllGroups();
        const groupIds = Object.keys(all.gridVerMap || {});
        if (!groupIds.length) return [{ name: '(Không có nhóm nào)', value: '' }];
        const mergedInfo = {};
        const chunkSize = 30;
        for (let i = 0; i < groupIds.length; i += chunkSize) {
          const chunk = groupIds.slice(i, i + chunkSize);
          try {
            const info = await api.getGroupInfo(chunk);
            Object.assign(mergedInfo, info.gridInfoMap || {});
          } catch (e) {}
          if (i + chunkSize < groupIds.length) await sleep(400);
        }
        return [
          { name: '★ Tất Cả Nhóm', value: '__ALL__' },
          ...groupIds.map((gid) => {
            const g = mergedInfo[gid];
            return { name: (g ? g.name : gid) + (g ? ' (' + (g.totalMember || 0) + ' thành viên)' : ''), value: gid };
          }),
        ];
      } catch (e) {
        return [{ name: 'Lỗi tải danh sách nhóm: ' + (e.message || e), value: '' }];
      }
    },
  };
}

// Phân giải danh sách ID nhóm đích theo 3 kiểu: chỉ định tay (manual) / tất cả nhóm (all) / theo tag (tag).
async function resolveGroupTargets(executeFns, api, mode, manualParamName, tagParamName) {
  if (mode === 'all') {
    const all = await api.getAllGroups();
    return Object.keys(all.gridVerMap || {});
  }
  if (mode === 'tag') {
    const labelIds = executeFns.getNodeParameter(tagParamName, 0) || [];
    if (!labelIds.length) throw new Error('Missing selected tag.');
    const groupsRes = await api.getAllGroups();
    const groupIdSet = new Set(Object.keys(groupsRes.gridVerMap || {}));
    if (labelIds.includes('__ALL__')) return [...groupIdSet];
    const labelsRes = await api.getLabels();
    const unionIds = new Set();
    for (const labelId of labelIds) {
      const label = (labelsRes.labelData || []).find((l) => String(l.id) === String(labelId));
      if (!label) continue;
      for (const id of label.conversations || []) {
        if (typeof id === 'string' && id.startsWith('g')) {
          const stripped = id.slice(1);
          if (groupIdSet.has(stripped)) unionIds.add(stripped);
        }
      }
    }
    const targets = [...unionIds];
    if (!targets.length) throw new Error('No groups found with these tags.');
    return targets;
  }
  const targets = executeFns.getNodeParameter(manualParamName, 0) || [];
  if (!targets.length) throw new Error('No groups selected.');
  if (targets.includes('__ALL__')) {
    const all = await api.getAllGroups();
    return Object.keys(all.gridVerMap || {});
  }
  return targets;
}

function escapeHtml(s) {
  return String(s == null ? '' : s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

// Bo cac the HTML dang dung (<b>, <code>) de co ban van ban thuan khi can gui du phong.
function stripHtml(s) {
  return String(s || '').replace(/<\/?(b|code)>/gi, '');
}

// Cau hinh Telegram cua node: cong tac notifyTelegram + (credential 'telegramApi' + Chat ID -
// hai thu nay phai di cung nhau). Tra ve { tg, state }: tg = null nghia la KHONG gui (tat,
// hoac thieu mot trong hai); state la cau mo ta de hien trong ket qua cua node.
async function telegramState(ctx, i) {
  if (!ctx.getNodeParameter('notifyTelegram', i, true)) return { tg: null, state: 'tắt' };
  const chatId = String(ctx.getNodeParameter('telegramChatId', i, '') || '').trim();
  let cred = null;
  try { cred = await ctx.getCredentials('telegramApi'); } catch (e) { cred = null; }
  const token = cred && String(cred.accessToken || '').trim();
  if (chatId && token) return { tg: { token, chatId }, state: 'bật' };
  if (!chatId && !token) return { tg: null, state: 'chưa cấu hình (chọn credential Telegram và nhập Chat ID, hoặc tắt "Notifications to Telegram")' };
  return { tg: null, state: (chatId ? 'thiếu credential Telegram' : 'thiếu Chat ID') + ' (Chat ID và credential phải đi cùng nhau) nên KHÔNG gửi' };
}

async function sendTelegramText(token, chatId, text) {
  if (!token || !chatId) return;
  try {
    const res = await fetch('https://api.telegram.org/bot' + token + '/sendMessage', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ chat_id: chatId, text, parse_mode: 'HTML' }),
    });
    // Telegram tu choi ban HTML (loi cu phap the, HTTP 400): gui lai ban van ban thuan de khong mat thong bao
    if (res && res.status === 400) {
      await fetch('https://api.telegram.org/bot' + token + '/sendMessage', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ chat_id: chatId, text: stripHtml(text) }),
      });
    }
  } catch (e) {}
}

async function sendTelegramPhoto(token, chatId, base64, caption) {
  if (!token || !chatId) return;
  try {
    const buf = Buffer.from(base64, 'base64');
    const form = new FormData();
    form.append('chat_id', String(chatId));
    form.append('caption', caption);
    form.append('parse_mode', 'HTML');
    form.append('photo', new Blob([buf], { type: 'image/png' }), 'zalo-qr.png');
    await fetch('https://api.telegram.org/bot' + token + '/sendPhoto', { method: 'POST', body: form });
  } catch (e) {}
}

// Tach ten trinh duyet + he dieu hanh tu User-Agent. Chrome "dong bang" chuoi nay nen phien
// ban he dieu hanh khong dang tin: chi lay ten.
function parseUserAgentOsAndBrowser(ua) {
  const s = String(ua || '');
  let m;
  let browser = '';
  if ((m = s.match(/Edg(?:e|A|iOS)?\/(\d+)/))) browser = 'Edge ' + m[1];
  else if ((m = s.match(/OPR\/(\d+)/))) browser = 'Opera ' + m[1];
  else if ((m = s.match(/(?:Firefox|FxiOS)\/(\d+)/))) browser = 'Firefox ' + m[1];
  else if ((m = s.match(/(?:Chrome|CriOS)\/(\d+)/))) browser = 'Chrome ' + m[1];
  else if ((m = s.match(/Version\/(\d+)[^ ]* .*Safari/))) browser = 'Safari ' + m[1];
  let os = '';
  if (/Windows NT/.test(s)) os = 'Máy tính Windows';
  else if (/iPhone|iPad|iPod/.test(s)) os = 'iPhone/iPad (iOS)';
  else if (/Android/.test(s)) os = 'Điện thoại Android';
  else if (/Mac OS X|Macintosh/.test(s)) os = 'Máy tính macOS';
  else if (/CrOS/.test(s)) os = 'Máy tính ChromeOS';
  else if (/Linux/.test(s)) os = 'Máy tính Linux';
  return { browser, os };
}

// Tim han som nhat trong mang cookie (moi cookie co expirationDate dang unix timestamp giay).
function findEarliestCookieExpiry(cookies) {
  if (!Array.isArray(cookies) || !cookies.length) return null;
  let min = null;
  for (const c of cookies) {
    const e = Number(c && c.expirationDate);
    if (Number.isFinite(e) && e > 0 && (min === null || e < min)) min = e;
  }
  return min ? new Date(min * 1000).toISOString() : null;
}

function vnDateShort(iso) {
  const d = new Date(new Date(iso).getTime() + 7 * 3600 * 1000);
  const p = (n) => String(n).padStart(2, '0');
  return p(d.getUTCDate()) + '/' + p(d.getUTCMonth() + 1) + '/' + d.getUTCFullYear();
}

// Mau thong bao Telegram chuan hoa dung chung cho cac thao tac dang nhap (QR/Webhook) -
// dong bo cau truc voi mau Facebook: tieu de headline, Nen tang/Phuong thuc tach dong rieng,
// khoi thiet bi, Ghi chu gop (cookie + so lieu khac), han cookie, phien ban.
// Chen 1 ky tu khong do rong (U+200B) sau moi dau cham cua IP - pha vo dung mau
// IP/domain ma Telegram tu nhan dien thanh link, nhung mat thuong khong thay gi khac.
function deLinkifyIp(s) {
  return String(s || '').split('.').join('.​').split(':').join(':​');
}

// Dang chuan cua 1 dia chi IP de so sanh (IPv6 viet gon khac nhau, hoa/thuong, hoac dang
// ::ffff:1.2.3.4, van la mot dia chi - tranh bao "khac IP VPS" sai do viet khac dang).
function canonIp(ip) {
  const v = String(ip || '').trim().toLowerCase().replace(/^::ffff:(?=\d+\.\d+\.\d+\.\d+$)/, '');
  if (net.isIPv6(v)) { try { return new URL('http://[' + v + ']/').hostname; } catch (e) { return v; } }
  return v;
}

// Han THAT cua phien dang nhap Zalo = han cua DUNG cookie zpw_sek (tren .chat.zalo.me) -
// day la cookie ma chinh zca-js dung lam secretKey de ky moi request (da xac nhan qua code
// server). KHONG lay "han som nhat trong toan bo mang" nua - cach do tung bi an nham cookie
// phu (vd _zlang - luu ngon ngu) hoan toan khong lien quan toi dang nhap, cho ra ket qua sai.
function findZpwSekExpiry(cookies) {
  if (!Array.isArray(cookies) || !cookies.length) return null;
  const c = cookies.find((x) => x && x.key === 'zpw_sek' && String((x && x.domain) || '').includes('chat.zalo.me'))
    || cookies.find((x) => x && x.key === 'zpw_sek');
  const e = c && Number(c.expirationDate);
  return Number.isFinite(e) && e > 0 ? new Date(e * 1000).toISOString() : null;
}

function buildLoginNotifyText({
  headline, platform, method, account, action, detail,
  ip, ipNote, device, browser, locale, timezone, location,
  cookieExpiresAtIso, note,
  versionLabel, versionValue,
}) {
  const now = new Date();
  const vn = new Date(now.getTime() + 7 * 3600 * 1000);
  const p = (n) => String(n).padStart(2, '0');
  const timeStr = p(vn.getUTCHours()) + ':' + p(vn.getUTCMinutes()) + ' - ' + p(vn.getUTCDate()) + '/' + p(vn.getUTCMonth() + 1) + '/' + vn.getUTCFullYear();

  const headlineIcon = {
    new: '✅', update: '📨', error: '⚠️', pending: '⏳', deleted: '🗑️', report: '📊',
    ok: '✅', trial: '🧪', partial: '⚠️', fail: '❌', none: 'ℹ️', already: '🔁',
  }[headline] || '🔐';
  const headlineText = {
    new: 'ĐĂNG NHẬP MỚI', update: 'GỬI LẠI PHIÊN', error: 'LỖI ĐĂNG NHẬP', pending: 'ĐANG XỬ LÝ', deleted: 'XOÁ TÀI KHOẢN', report: 'BÁO CÁO',
    ok: 'HOÀN TẤT', trial: 'CHẠY THỬ', partial: 'CÓ LỖI', fail: 'LỖI', none: 'KHÔNG CÓ AI', already: 'ĐÃ CHÚC TRƯỚC ĐÓ',
  }[headline] || '';

  const lines = [
    headlineIcon + ' <b>' + escapeHtml((platform || '').toUpperCase()) + (headlineText ? ' · ' + headlineText : '') + '</b>',
    '',
    '👤 <b>Tài khoản:</b> ' + escapeHtml(account || '(chưa xác định)'),
    '🌐 <b>Nền tảng:</b> ' + escapeHtml(platform || ''),
    '🔑 <b>Phương thức:</b> ' + escapeHtml(method || ''),
    '📌 <b>Trạng thái:</b> ' + escapeHtml(action || ''),
  ];
  if (detail) lines.push('🔍 <b>Chi tiết:</b> ' + escapeHtml(detail));

  const deviceLines = [];
  if (device) deviceLines.push('• Thiết bị: ' + escapeHtml(device));
  if (browser) deviceLines.push('• Trình duyệt: ' + escapeHtml(browser));
  if (ip) deviceLines.push('• IP: ' + escapeHtml(deLinkifyIp(ip)) + (ipNote ? ' (' + escapeHtml(deLinkifyIp(ipNote)) + ')' : ''));
  if (location) deviceLines.push('• Vị trí: ' + escapeHtml(location));
  if (locale || timezone) deviceLines.push('• Ngôn ngữ / múi giờ: ' + [locale, timezone].filter(Boolean).map(escapeHtml).join(' · '));
  if (deviceLines.length) {
    lines.push('');
    lines.push('📱 <b>Thông tin thiết bị</b>');
    lines.push(...deviceLines);
  }

  lines.push('');
  lines.push('⏰ <b>Thời gian:</b> ' + timeStr);
  if (note) lines.push('📝 <b>Ghi chú:</b> ' + escapeHtml(note));
  if (cookieExpiresAtIso) {
    const d = new Date(new Date(cookieExpiresAtIso).getTime() + 7 * 3600 * 1000);
    const days = Math.floor((Date.parse(cookieExpiresAtIso) - Date.now()) / 86400000);
    const dateStr = p(d.getUTCDate()) + '/' + p(d.getUTCMonth() + 1) + '/' + d.getUTCFullYear();
    lines.push('⏳ <b>Cookie đăng nhập hạn:</b> ' + dateStr + (days >= 0 ? ' (còn ' + days + ' ngày)' : ' (ĐÃ QUÁ HẠN)'));
  }
  if (versionLabel && versionValue) lines.push('🧩 <b>' + escapeHtml(versionLabel) + ':</b> ' + escapeHtml(versionValue));

  return lines.join('\n');
}

// IP ma VPS dung de goi ra ngoai (dung cho luong QR - zca-js chay thang tren server, khong
// qua trinh duyet, nen khong co "thiet bi" nguoi dung that - chi co IP cua chinh VPS nay).
async function lookupServerIp() {
  try {
    const res = await fetch('https://api.ipify.org', { headers: { accept: 'text/plain' } });
    const ip = String(await res.text() || '').trim();
    return /^[0-9.]+$|^[0-9a-fA-F:]+$/.test(ip) ? ip : '';
  } catch (e) {
    return '';
  }
}

// Tra vi tri tu IP that cua nguoi dung (dung cho luong Webhook - IP khac nhau tung lan, co y
// nghia canh bao that, khac voi IP VPS co dinh o luong QR). Mien phi, khong can API key.
async function lookupIpLocation(ip) {
  if (!ip) return '';
  try {
    const res = await fetch('http://ip-api.com/json/' + encodeURIComponent(ip) + '?lang=vi&fields=status,country,regionName,city');
    const data = await res.json();
    if (data && data.status === 'success') {
      return [data.city, data.regionName, data.country].filter(Boolean).join(', ');
    }
  } catch (e) {}
  return '';
}

async function sendTelegramPhoto(token, chatId, base64, caption) {
  if (!token || !chatId) return;
  try {
    const buf = Buffer.from(base64, 'base64');
    const form = new FormData();
    form.append('chat_id', String(chatId));
    form.append('caption', caption);
    form.append('photo', new Blob([buf], { type: 'image/png' }), 'zalo-qr.png');
    await fetch('https://api.telegram.org/bot' + token + '/sendPhoto', { method: 'POST', body: form });
  } catch (e) {}
}

function chunkArray(arr, size) {
  const out = [];
  for (let i = 0; i < arr.length; i += size) out.push(arr.slice(i, i + size));
  return out;
}

// Gui an toan: neu co dinh kem, gui ANH/FILE TRUOC rieng, xac nhan thanh cong that (khong
// bi dinh "msgId=0") moi gui phan CHU rieng sau. Neu anh loi thi DUNG LAI, khong gui chu -
// tranh tinh trang tin nhan bi thieu anh hoac thieu chu do 1 trong 2 phan loi giua chung.
async function sendMessageSafely(api, { message, attachment, threadId, threadType, safeSendMode }) {
  const hasAttachment = !!attachment;

  if (!safeSendMode || !hasAttachment) {
    const content = buildMessageContent(message, attachment);
    const res = await withTimeout(api.sendMessage(content, threadId, threadType), 45000, 'Send message timed out after 45s.');
    const ev = evaluateSendResult(res);
    return {
      ok: !ev.suspiciousZero,
      messageMsgId: ev.messageMsgId,
      attachmentMsgIds: ev.attachmentMsgIds,
      abortedBeforeText: false,
      error: ev.suspiciousZero ? 'Zalo chap nhan yeu cau nhung msgId tra ve la "0" - tin KHONG thuc su duoc gui (thuong do nhom dang khoa gui tin, chi admin duoc gui, hoac bi chan).' : undefined,
      rawResponses: [res],
    };
  }

  const attachOnlyContent = buildMessageContent('', attachment);
  const attachRes = await withTimeout(api.sendMessage(attachOnlyContent, threadId, threadType), 120000, 'Send attachment timed out after 120s.');
  const attachEval = evaluateSendResult(attachRes);
  if (attachEval.suspiciousZero || !attachEval.attachmentMsgIds.length) {
    return {
      ok: false,
      messageMsgId: null,
      attachmentMsgIds: attachEval.attachmentMsgIds,
      abortedBeforeText: true,
      error: 'Gui anh khong thanh cong (msgId = "0" hoac khong co) - DA HUY, khong gui phan chu de tranh tin nhan bi thieu anh.',
      rawResponses: [attachRes],
    };
  }

  if (!message || !message.length) {
    return { ok: true, messageMsgId: null, attachmentMsgIds: attachEval.attachmentMsgIds, abortedBeforeText: false, rawResponses: [attachRes] };
  }

  try {
    const textContent = buildMessageContent(message, undefined);
    const textRes = await withTimeout(api.sendMessage(textContent, threadId, threadType), 45000, 'Send message timed out after 45s.');
    const textEval = evaluateSendResult(textRes);
    return {
      ok: !textEval.suspiciousZero,
      messageMsgId: textEval.messageMsgId,
      attachmentMsgIds: attachEval.attachmentMsgIds,
      abortedBeforeText: false,
      error: textEval.suspiciousZero ? 'Anh da gui thanh cong nhung phan chu gui rieng sau do bi loi (msgId = "0").' : undefined,
      rawResponses: [attachRes, textRes],
    };
  } catch (e) {
    // Anh da chac chan gui thanh cong (attachEval o tren), nhung buoc gui chu rieng sau do
    // gap loi mang/crash that (vd "fetch failed") - giu lai thong tin anh, khong de mat trang.
    return {
      ok: false,
      messageMsgId: null,
      attachmentMsgIds: attachEval.attachmentMsgIds,
      abortedBeforeText: false,
      error: 'Anh da gui thanh cong nhung phan chu gui rieng sau do bi loi mang: ' + (e.message || String(e)),
      rawResponses: [attachRes],
    };
  }
}

// Zalo co the "nhan" mot yeu cau gui tin (khong nem loi) nhung thuc te KHONG gui duoc,
// tra ve msgId = "0" thay vi mot ID that - da xac nhan bang du lieu that (vd nhom khoa gui tin).
function hasZeroMsgId(id) {
  return id === '0' || id === 0;
}

function evaluateSendResult(res) {
  const messageMsgId = res.message ? res.message.msgId : null;
  const attachmentMsgIds = (res.attachment || []).map((a) => a.msgId);
  const suspiciousZero = hasZeroMsgId(messageMsgId) || attachmentMsgIds.some(hasZeroMsgId);
  return { messageMsgId, attachmentMsgIds, suspiciousZero };
}

// Bo sung 2026-11: nhan dang 1 loi gui tin CA NHAN la do nguoi nhan da CHAN minh, va neu dung
// thi tu dong huy ket ban nguoi do luon (theo yeu cau: bi chan thi huy ket ban ngay, khong can
// doi). Cau nhan dang DA XAC NHAN BANG DU LIEU THAT (gui that cho 1 nguoi, Zalo tra ve dung
// cau nay o error_message) - neu sau nay gap them cau khac cung la "bi chan", bo sung vao mang.
const BLOCKED_SEND_MESSAGE_PATTERNS = [
  'hiện tại tôi không muốn nhận tin nhắn',
];

function looksLikeBlockedError(err) {
  const msg = String((err && err.message) || err || '').toLowerCase();
  return BLOCKED_SEND_MESSAGE_PATTERNS.some((p) => msg.includes(p));
}

// Goi tu trong catch khi gui tin ca nhan that bai: neu loi khop voi "bi chan" (looksLikeBlockedError),
// tu dong goi api.removeFriend(friendId) de huy ket ban ngay, khong cho ho tiep tuc nam trong
// danh sach ban be (va vi vay se khong con bi chon trong cac lan gui hang loat sau nay).
// KHONG BAO GIO nem loi ra ngoai - that bai o buoc huy ket ban chi duoc ghi lai trong ket qua tra ve,
// khong duoc lam hong ket qua chinh (gui tin) cua node.
async function tryAutoUnfriendIfBlocked(api, err, friendId) {
  if (!looksLikeBlockedError(err)) return { matched: false, attempted: false };
  try {
    await api.removeFriend(friendId);
    return { matched: true, attempted: true, unfriended: true };
  } catch (e2) {
    return { matched: true, attempted: true, unfriended: false, unfriendError: e2.message || String(e2) };
  }
}

// Bo sung 2026-11: Zalo doi khi tra THIEU danh sach thanh vien ngay tu lan goi getGroupInfo dau
// tien (totalMember Zalo bao > so ID thuc nhan duoc trong memberIds/memVerList/currentMems) -
// ky thuat phuc hoi hoc tu du an rieng cua nguoi dung (ZoZo), chi chay khi con thieu:
//   B1) hoi lai getGroupInfo RIENG LE (khong gop nhieu nhom trong 1 lan goi) - doi khi tu
//       nhien day du hon so voi luc hoi gop.
//   B2) neu van con thieu: lay LINK MOI NHOM (uu tien link nguoi dung tu dan vao qua tham so
//       groupLink; neu khong co thi tu doc qua getGroupLinkDetail - chi duoc neu nhom da BAT
//       tinh nang link), roi goi getGroupLinkInfo({link, memberPage}) phan trang tang dan
//       (page = 1, 2, 3... toi khi hasMoreMember = false, toi da 200 trang de tranh vong lap
//       vo han) - route nay tra ve thanh vien theo co che KHAC voi getGroupInfo nen thuong
//       day du hon.
// KHONG BAO GIO nem loi ra ngoai - buoc nao that bai chi ghi vao mang diag (de hien trong ket
// qua/nhat ky), van tra ve nhung gi da gom duoc tu cac buoc truoc do.
async function recoverMissingGroupMembers(api, groupId, info, idSet, memberMetaMap, groupLinkOverride) {
  const diag = [];
  const total = Number(info.totalMember) || 0;
  if (total <= idSet.size) return diag;

  const addFromInfo = (i) => {
    for (const id of i.memberIds || []) idSet.add(cleanId(id));
    for (const id of i.memVerList || []) idSet.add(cleanId(id));
    for (const m of i.currentMems || []) {
      if (m && m.id) {
        const id = cleanId(m.id);
        idSet.add(id);
        if (!memberMetaMap[id]) memberMetaMap[id] = m;
      }
    }
  };

  const before1 = idSet.size;
  try {
    await sleep(600);
    const r = await api.getGroupInfo(String(groupId));
    const i2 = r.gridInfoMap && r.gridInfoMap[String(groupId)];
    if (i2) addFromInfo(i2);
    diag.push('hỏi lại riêng nhóm: +' + (idSet.size - before1));
  } catch (e) {
    diag.push('hỏi lại riêng nhóm lỗi: ' + (e.message || e));
  }
  if (total <= idSet.size) return diag;

  let link = groupLinkOverride || '';
  if (!link) {
    try {
      const d = await api.getGroupLinkDetail(String(groupId));
      if (d && d.enabled && d.link) link = d.link;
      else diag.push('nhóm không bật link mời hoặc tài khoản không đọc được link');
    } catch (e) {
      diag.push('không đọc được link mời nhóm: ' + (e.message || e));
    }
  }
  if (link) {
    const before2 = idSet.size;
    try {
      for (let page = 1; page <= 200; page++) {
        const r = await api.getGroupLinkInfo({ link, memberPage: page });
        if (page === 1 && r.groupId && String(r.groupId) !== String(groupId)) {
          throw new Error('Link này không phải của nhóm đang quét.');
        }
        for (const m of r.currentMems || []) {
          if (m && m.id) {
            const id = cleanId(m.id);
            idSet.add(id);
            if (!memberMetaMap[id]) memberMetaMap[id] = m;
          }
        }
        if (!r.hasMoreMember) break;
        await sleep(300);
      }
      diag.push('dò qua link mời nhóm: +' + (idSet.size - before2));
    } catch (e) {
      diag.push('dò qua link mời không được: ' + (e.message || e));
    }
  }
  return diag;
}

module.exports = {
  evaluateSendResult,
  sendMessageSafely,
  cleanId,
  mapUserFields,
  sleep,
  splitList,
  withTimeout,
  buildMessageContent,
  buildAttachmentSource,
  accountLabelProperty,
  accountLoadOptionsMethods,
  accountLabelsMultiProperty,
  multiAccountLoadOptionsMethods,
  friendLoadOptionsMethods,
  groupLoadOptionsMethods,
  resolveGroupTargets,
  sendTelegramText,
  sendTelegramPhoto,
  buildLoginNotifyText,
  lookupServerIp,
  lookupIpLocation,
  parseUserAgentOsAndBrowser,
  findEarliestCookieExpiry,
  findZpwSekExpiry,
  escapeHtml,
  canonIp,
  stripHtml,
  telegramState,
  sendTelegramPhoto,
  resolveFriendTargets,
  chunkArray,
  maskPhone,
  formatSavedAt,
  buildAccountOptionLabel,
  looksLikeBlockedError,
  tryAutoUnfriendIfBlocked,
  recoverMissingGroupMembers,
};
