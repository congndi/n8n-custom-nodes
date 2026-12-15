const { loginFromSession } = require('../ZaloPersonal/zaloClient');
const {
  accountLabelsMultiProperty,
  multiAccountLoadOptionsMethods,
  sleep,
  sendTelegramText,
  telegramState,
} = require('../ZaloPersonal/zaloHelpers');
const { esc, link, vnClock } = require('../ZaloPersonal/zaloNotice');
const { getSentCountToday, incrementSentCountToday } = require('../ZaloPersonal/dailyLimiter');
const { loadSentLog, saveSentLog, hasBeenSent, markSent } = require('../ZaloPersonal/friendRequestSentLog');

const GENDER_NAMES = { 0: 'Nam', 1: 'Nữ' };
const DAILY_LIMIT_NAMESPACE = 'friend_request_daily_count';
const NODE_VERSION = '2.1.0';
const bold = (v) => '<b>' + esc(v) + '</b>';
const FRIEND_EVENT_ICON = { ok: '✅', partial: '⚠️', fail: '❌', none: 'ℹ️' };
const FRIEND_EVENT_TITLE = {
  ok: 'GỢI Ý KẾT BẠN', partial: 'GỢI Ý KẾT BẠN · CÓ LỖI',
  fail: 'GỢI Ý KẾT BẠN · LỖI', none: 'GỢI Ý KẾT BẠN · KHÔNG CÓ GỢI Ý',
};

// Cac mau loi/tu choi DA XAC NHAN tu du lieu that cua Zalo - khong tinh la loi he thong
// (chi la ket qua binh thuong, khong phai moi nguoi deu nhan loi moi). Gap mau nao khac
// chua co trong day thi van tinh la loi he thong (⚠️/❌) cho toi khi duoc bo sung them.
const REJECTION_LABELS = [
  { pattern: /không thể nhận kết bạn/i, label: 'không thể nhận kết bạn' },
];
function classifyOutcome(errMsg) {
  const s = String(errMsg || '');
  const found = REJECTION_LABELS.find((r) => r.pattern.test(s));
  return found ? { rejected: true, label: found.label } : { rejected: false, label: s.slice(0, 120) || 'lỗi không rõ' };
}

function shuffle(arr) {
  const out = [...arr];
  for (let i = out.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [out[i], out[j]] = [out[j], out[i]];
  }
  return out;
}

function randomDelay(minMs, maxMs) {
  const lo = Math.min(minMs, maxMs);
  const hi = Math.max(minMs, maxMs);
  return lo + Math.floor(Math.random() * (hi - lo + 1));
}

function getWorkflowLink(executeFns) {
  try {
    const wf = executeFns.getWorkflow();
    const execId = executeFns.getExecutionId();
    const base = String(process.env.WEBHOOK_URL || process.env.N8N_WEBHOOK_URL || '').replace(/\/+$/, '').replace(/\/webhook.*$/, '');
    if (!wf || !wf.id || !execId || !base) return { name: (wf && wf.name) || 'Workflow', url: '' };
    return { name: wf.name || 'Workflow', url: base + '/workflow/' + wf.id + '/executions/' + execId };
  } catch (e) {
    return { name: 'Workflow', url: '' };
  }
}

function buildFriendNotice({ eventKey, sentCount, failCount, skippedLimitCount, skippedAlreadySentCount, accountsLabel, workflow, groupedEntries, note }) {
  const L = [bold(FRIEND_EVENT_ICON[eventKey] + ' ZALO · ' + FRIEND_EVENT_TITLE[eventKey]), ''];
  L.push('👤 ' + bold('Tài khoản:') + ' ' + esc(accountsLabel));
  L.push('🌐 ' + bold('Nền tảng:') + ' ' + esc('Zalo'));
  L.push('🔑 ' + bold('Workflow:') + ' ' + link(workflow.name, workflow.url));
  const statusParts = [sentCount + ' thành công', failCount + ' thất bại'];
  if (skippedLimitCount) statusParts.push(skippedLimitCount + ' bỏ qua (giới hạn ngày)');
  L.push('📌 ' + bold('Trạng thái:') + ' ' + esc(statusParts.join(' · ')));
  for (const grp of groupedEntries) {
    L.push('', '👥 ' + bold(grp.accountDisplay + ' (' + grp.items.length + ')') + ':');
    for (const e of grp.items) L.push('• ' + esc(e.name) + ' (' + esc(e.outcomeLabel) + ')');
  }
  if (skippedAlreadySentCount) L.push('', '⏭ ' + esc('Bỏ qua ' + skippedAlreadySentCount + ' người đã gửi trước đó (đang chờ xử lý ở nơi khác)'));
  L.push('', '⏰ ' + bold('Thời gian:') + ' ' + esc(vnClock(Date.now())));
  if (note) L.push('📄 ' + bold('Ghi chú:') + ' ' + esc(note));
  L.push('🧩 ' + bold('Custom Node version:') + ' ' + esc(NODE_VERSION));
  return L.join('\n');
}

class ZaloGetFriendRecommendations {
  constructor() {
    this.description = {
      displayName: 'Zalo - Gợi Ý Kết Bạn',
      name: 'zaloGetFriendRecommendations',
      icon: 'file:zalo.svg',
      group: ['transform'],
      version: 1,
      description: 'Lấy danh sách gợi ý kết bạn từ Zalo, qua zca-js. Có thể lọc theo tên và tự động gửi lời mời kết bạn với giới hạn/ngày. Chạy được cho nhiều tài khoản cùng lúc, tự nhớ người đã gửi để không gửi trùng.',
      defaults: { name: 'Zalo - Gợi Ý Kết Bạn' },
      inputs: ['main'],
      outputs: ['main'],
      credentials: [
        {
          name: 'telegramApi',
          required: false,
          displayOptions: {
            show: {
              notifyTelegram: [true],
              telegramChatId: [{ _cnd: { not: '__khong_the_trung_voi_chat_id__' } }],
            },
          },
        },
      ],
      properties: [
        accountLabelsMultiProperty(),
        {
          displayName: 'Lọc Theo Tên',
          name: 'nameFilter',
          type: 'string',
          default: '',
          placeholder: 'Để trống = lấy tất cả',
          description: 'Chỉ giữ lại gợi ý có tên chứa chuỗi này (không phân biệt hoa/thường).',
        },
        {
          displayName: 'Tự Động Gửi Lời Mời Kết Bạn',
          name: 'autoAddFriend',
          type: 'boolean',
          default: false,
          description: 'Bật để tự động gửi lời mời kết bạn cho những gợi ý khớp bộ lọc ở trên (sau khi lọc theo tên nếu có). Tự nhớ người đã gửi (không tự hết hạn) để không gửi trùng - nơi khác xoá khỏi danh sách này khi huỷ lời mời cũ thì mới gửi lại được.',
        },
        {
          displayName: 'Lời Nhắn Kết Bạn',
          name: 'friendRequestMessage',
          type: 'string',
          default: 'Xin chào, mình muốn kết bạn với bạn!',
          displayOptions: { show: { autoAddFriend: [true] } },
        },
        {
          displayName: 'Giới Hạn Gửi / Ngày',
          name: 'dailyLimit',
          type: 'number',
          default: 15,
          displayOptions: { show: { autoAddFriend: [true] } },
          description: 'Tổng số lời mời tối đa/tài khoản/ngày, tính dồn qua mọi lần chạy trong ngày. Zalo không công bố ngưỡng chính thức - đây là mức khởi điểm thận trọng, tự tăng dần nếu chạy ổn.',
        },
        {
          displayName: 'Xáo Trộn Thứ Tự Gửi',
          name: 'shuffleOrder',
          type: 'boolean',
          default: true,
          displayOptions: { show: { autoAddFriend: [true] } },
          description: 'Gửi theo thứ tự ngẫu nhiên mỗi lần chạy thay vì luôn theo 1 thứ tự cố định.',
        },
        {
          displayName: 'Nghỉ Tối Thiểu Giữa Mỗi Lời Mời (ms)',
          name: 'delayMinMs',
          type: 'number',
          default: 3000,
          displayOptions: { show: { autoAddFriend: [true] } },
        },
        {
          displayName: 'Nghỉ Tối Đa Giữa Mỗi Lời Mời (ms)',
          name: 'delayMaxMs',
          type: 'number',
          default: 8000,
          displayOptions: { show: { autoAddFriend: [true] } },
          description: 'Mỗi lần gửi sẽ nghỉ 1 khoảng ngẫu nhiên trong [Tối Thiểu, Tối Đa] - không nghỉ cố định y hệt nhau mỗi lần.',
        },
        {
          displayName: 'Notifications to Telegram',
          name: 'notifyTelegram',
          type: 'boolean',
          default: true,
          description: 'Gửi 1 tin tổng kết qua Telegram sau khi chạy xong.',
        },
        {
          displayName: 'Chat ID',
          name: 'telegramChatId',
          type: 'string',
          default: '',
          displayOptions: { show: { notifyTelegram: [true] } },
        },
      ],
    };
    this.methods = { loadOptions: multiAccountLoadOptionsMethods() };
  }

  async execute() {
    const startedAt = Date.now();
    const { loadAllSessions, loadSessionFor } = require('../ZaloPersonal/session');

    const tgs = await telegramState(this, 0);
    const workflow = getWorkflowLink(this);

    const selectedAccounts = this.getNodeParameter('accountLabels', 0);
    if (!selectedAccounts || !selectedAccounts.length) throw new Error('Missing Account.');
    let accountLabels = selectedAccounts.includes('__ALL__')
      ? Object.keys(loadAllSessions())
      : selectedAccounts;
    accountLabels = [...new Set(accountLabels)].filter(Boolean);
    if (!accountLabels.length) throw new Error('No account to run (chưa có tài khoản nào đã lưu).');

    const nameFilterRaw = this.getNodeParameter('nameFilter', 0) || '';
    const nameFilter = String(nameFilterRaw).trim().toLowerCase();
    const autoAddFriend = this.getNodeParameter('autoAddFriend', 0);
    const friendRequestMessage = this.getNodeParameter('friendRequestMessage', 0, '');
    const dailyLimit = this.getNodeParameter('dailyLimit', 0, 15) || 15;
    const shuffleOrder = this.getNodeParameter('shuffleOrder', 0, true);
    const delayMinMs = this.getNodeParameter('delayMinMs', 0, 3000) || 3000;
    const delayMaxMs = this.getNodeParameter('delayMaxMs', 0, 8000) || 8000;

    const accountDisplayMap = new Map();
    accountLabels.forEach((accLabel) => {
      const s = loadSessionFor(accLabel);
      accountDisplayMap.set(accLabel, (s && (s.displayName || s.label)) || accLabel);
    });

    const sentLog = autoAddFriend ? loadSentLog() : null;

    const returnData = [];
    let totalRecommendations = 0;
    let sentCount = 0;
    let failCount = 0;
    let skippedLimitCount = 0;
    let skippedAlreadySentCount = 0;
    const groupedEntries = [];
    const systemErrorNotes = [];

    const buildRow = (d) => ({
      user_id: d.userId,
      display_name: d.displayName,
      zalo_name: d.zaloName,
      avatar: d.avatar,
      phone_number: d.phoneNumber,
      gender: GENDER_NAMES[d.gender] || d.gender,
      status: d.status,
      suggest_reason: d.recommInfo ? d.recommInfo.message : '',
      suggest_time: d.recommTime,
    });

    for (const accountLabel of accountLabels) {
      let api;
      try {
        api = await loginFromSession(accountLabel);
      } catch (e) {
        returnData.push({ json: { status: 'error', account: accountLabel, error: 'Không đăng nhập được: ' + (e.message || e) } });
        failCount++;
        systemErrorNotes.push(accountDisplayMap.get(accountLabel) + ': không đăng nhập được');
        continue;
      }

      let res;
      try {
        res = await api.getFriendRecommendations();
      } catch (e) {
        returnData.push({ json: { status: 'error', account: accountLabel, error: 'Không lấy được gợi ý: ' + (e.message || e) } });
        failCount++;
        systemErrorNotes.push(accountDisplayMap.get(accountLabel) + ': không lấy được gợi ý');
        continue;
      }

      let items = (res.recommItems || []).filter((it) => it.dataInfo && it.dataInfo.recommType === 1);
      if (nameFilter) {
        items = items.filter((it) => {
          const d = it.dataInfo;
          const name = (d.displayName || d.zaloName || '').toLowerCase();
          return name.includes(nameFilter);
        });
      }
      totalRecommendations += items.length;

      if (!autoAddFriend) {
        for (const it of items) {
          returnData.push({ json: Object.assign({ account: accountLabel }, buildRow(it.dataInfo)) });
        }
        continue;
      }

      // Bo qua nguoi da gui truoc do (con trong danh sach) - khong goi API, khong tinh la lam gi ca.
      const notYetSent = [];
      for (const it of items) {
        if (hasBeenSent(sentLog, accountLabel, it.dataInfo.userId)) {
          skippedAlreadySentCount++;
        } else {
          notYetSent.push(it);
        }
      }

      const toProcess = shuffleOrder ? shuffle(notYetSent) : notYetSent;
      let sentTodayForAccount = getSentCountToday(DAILY_LIMIT_NAMESPACE, accountLabel);
      const accountItems = [];

      for (const it of toProcess) {
        const d = it.dataInfo;
        const row = Object.assign({ account: accountLabel }, buildRow(d));

        if (sentTodayForAccount >= dailyLimit) {
          row.friend_request_status = 'skipped_daily_limit';
          returnData.push({ json: row });
          skippedLimitCount++;
          continue;
        }

        const name = d.displayName || d.zaloName || d.userId;
        try {
          await api.sendFriendRequest(friendRequestMessage, d.userId);
          row.friend_request_status = 'sent';
          sentTodayForAccount = incrementSentCountToday(DAILY_LIMIT_NAMESPACE, accountLabel, 1);
          sentCount++;
          markSent(sentLog, accountLabel, d.userId);
          accountItems.push({ name, outcomeLabel: 'đã kết bạn' });
        } catch (e) {
          const outcome = classifyOutcome(e.message || String(e));
          row.friend_request_status = outcome.rejected ? 'rejected' : 'error';
          row.friend_request_error = e.message || String(e);
          failCount++;
          accountItems.push({ name, outcomeLabel: outcome.label });
          if (!outcome.rejected) systemErrorNotes.push(accountDisplayMap.get(accountLabel) + ' - ' + name + ': ' + outcome.label);
        }

        returnData.push({ json: row });
        await sleep(randomDelay(delayMinMs, delayMaxMs));
      }

      if (accountItems.length) groupedEntries.push({ accountDisplay: accountDisplayMap.get(accountLabel), items: accountItems });
    }

    if (autoAddFriend) saveSentLog(sentLog);

    if (!returnData.length) {
      returnData.push({ json: { note: 'Khong co goi y ket ban nao vao luc nay (hoac khong khop bo loc ten).' } });
    }

    // ---- Bao cao Telegram (Khuon B) ----
    const runSeconds = Math.round((Date.now() - startedAt) / 1000);
    const accountsLabel = accountLabels.map((a) => accountDisplayMap.get(a)).join(' · ');
    let eventKey;

    const realErrorCount = systemErrorNotes.length;
    if (realErrorCount > 0 && sentCount === 0) {
      eventKey = 'fail';
    } else if (totalRecommendations === 0) {
      eventKey = 'none';
    } else if (realErrorCount > 0) {
      eventKey = 'partial';
    } else {
      eventKey = 'ok';
    }

    const noteParts = [];
    noteParts.push('Quét ' + accountLabels.length + ' tài khoản');
    noteParts.push(totalRecommendations + ' gợi ý');
    if (systemErrorNotes.length) noteParts.push(systemErrorNotes.slice(0, 5).join(' · '));
    noteParts.push('Chạy ' + runSeconds + ' giây');

    const text = buildFriendNotice({
      eventKey,
      sentCount,
      failCount,
      skippedLimitCount,
      skippedAlreadySentCount,
      accountsLabel,
      workflow,
      groupedEntries,
      note: noteParts.join(' · '),
    });
    await sendTelegramText(tgs.tg && tgs.tg.token, tgs.tg && tgs.tg.chatId, text);

    return [returnData];
  }
}

module.exports = { ZaloGetFriendRecommendations };
