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

const GENDER_NAMES = { 0: 'Nam', 1: 'Nữ' };
const DAILY_LIMIT_NAMESPACE = 'accept_friend_request_daily_count';
const NODE_VERSION = '2.1.0';
const bold = (v) => '<b>' + esc(v) + '</b>';
const ACCEPT_EVENT_ICON = { ok: '✅', partial: '⚠️', fail: '❌', none: 'ℹ️' };
const ACCEPT_EVENT_TITLE = {
  ok: 'CHẤP NHẬN KẾT BẠN',
  partial: 'CHẤP NHẬN KẾT BẠN · CÓ LỖI',
  fail: 'CHẤP NHẬN KẾT BẠN · LỖI',
  none: 'CHẤP NHẬN KẾT BẠN · KHÔNG CÓ LỜI MỜI',
};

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

function buildAcceptNotice({ eventKey, sentCount, failCount, skippedLimitCount, accountsLabel, workflow, groupedEntries, note }) {
  const L = [bold(ACCEPT_EVENT_ICON[eventKey] + ' ZALO · ' + ACCEPT_EVENT_TITLE[eventKey]), ''];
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
  L.push('', '⏰ ' + bold('Thời gian:') + ' ' + esc(vnClock(Date.now())));
  if (note) L.push('📄 ' + bold('Ghi chú:') + ' ' + esc(note));
  L.push('🧩 ' + bold('Custom Node version:') + ' ' + esc(NODE_VERSION));
  return L.join('\n');
}

class ZaloGetReceivedFriendRequests {
  constructor() {
    this.description = {
      displayName: 'Zalo - Lời Mời Kết Bạn Đã Nhận',
      name: 'zaloGetReceivedFriendRequests',
      icon: 'file:zalo.svg',
      group: ['transform'],
      version: 1,
      description: 'Lấy danh sách lời mời kết bạn người khác gửi tới mình, qua zca-js. Có thể lọc theo từ khoá và tự động chấp nhận với giới hạn/ngày. Chạy được cho nhiều tài khoản cùng lúc.',
      defaults: { name: 'Zalo - Lời Mời Kết Bạn Đã Nhận' },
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
          displayName: 'Lọc Theo Từ Khoá',
          name: 'keywordFilter',
          type: 'string',
          default: '',
          placeholder: 'Để trống = lấy tất cả',
          description: 'Chỉ giữ lại lời mời có tên HOẶC lời nhắn kèm theo chứa từ khoá này (không phân biệt hoa/thường).',
        },
        {
          displayName: 'Tự Động Chấp Nhận Kết Bạn',
          name: 'autoAccept',
          type: 'boolean',
          default: false,
          description: 'Bật để tự động chấp nhận những lời mời khớp bộ lọc ở trên.',
        },
        {
          displayName: 'Giới Hạn Chấp Nhận / Ngày',
          name: 'dailyLimit',
          type: 'number',
          default: 20,
          displayOptions: { show: { autoAccept: [true] } },
          description: 'Tổng số lời mời tối đa/tài khoản/ngày được tự động chấp nhận, tính dồn qua mọi lần chạy trong ngày. Zalo không công bố ngưỡng chính thức - đây là mức khởi điểm thận trọng, tự tăng dần nếu chạy ổn.',
        },
        {
          displayName: 'Xáo Trộn Thứ Tự Chấp Nhận',
          name: 'shuffleOrder',
          type: 'boolean',
          default: true,
          displayOptions: { show: { autoAccept: [true] } },
          description: 'Chấp nhận theo thứ tự ngẫu nhiên mỗi lần chạy thay vì luôn theo 1 thứ tự cố định.',
        },
        {
          displayName: 'Nghỉ Tối Thiểu Giữa Mỗi Lần Chấp Nhận (ms)',
          name: 'delayMinMs',
          type: 'number',
          default: 3000,
          displayOptions: { show: { autoAccept: [true] } },
        },
        {
          displayName: 'Nghỉ Tối Đa Giữa Mỗi Lần Chấp Nhận (ms)',
          name: 'delayMaxMs',
          type: 'number',
          default: 8000,
          displayOptions: { show: { autoAccept: [true] } },
          description: 'Mỗi lần chấp nhận sẽ nghỉ 1 khoảng ngẫu nhiên trong [Tối Thiểu, Tối Đa] - không nghỉ cố định y hệt nhau mỗi lần.',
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

    const keywordFilterRaw = this.getNodeParameter('keywordFilter', 0) || '';
    const keywordFilter = String(keywordFilterRaw).trim().toLowerCase();
    const autoAccept = this.getNodeParameter('autoAccept', 0);
    const dailyLimit = this.getNodeParameter('dailyLimit', 0, 20) || 20;
    const shuffleOrder = this.getNodeParameter('shuffleOrder', 0, true);
    const delayMinMs = this.getNodeParameter('delayMinMs', 0, 3000) || 3000;
    const delayMaxMs = this.getNodeParameter('delayMaxMs', 0, 8000) || 8000;

    const accountDisplayMap = new Map();
    accountLabels.forEach((accLabel) => {
      const s = loadSessionFor(accLabel);
      accountDisplayMap.set(accLabel, (s && (s.displayName || s.label)) || accLabel);
    });

    const returnData = [];
    let totalRequests = 0;
    let acceptedCount = 0;
    let failCount = 0;
    let skippedLimitCount = 0;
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
      request_message: d.recommInfo ? d.recommInfo.message : '',
      request_time: d.recommTime,
      already_seen: d.isSeenFriendReq,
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
        returnData.push({ json: { status: 'error', account: accountLabel, error: 'Không lấy được danh sách: ' + (e.message || e) } });
        failCount++;
        systemErrorNotes.push(accountDisplayMap.get(accountLabel) + ': không lấy được danh sách');
        continue;
      }

      let items = (res.recommItems || []).filter((it) => it.dataInfo && it.dataInfo.recommType === 2);
      if (keywordFilter) {
        items = items.filter((it) => {
          const d = it.dataInfo;
          const requestMessage = d.recommInfo ? d.recommInfo.message : '';
          const haystack = [d.displayName, d.zaloName, requestMessage].filter(Boolean).join(' ').toLowerCase();
          return haystack.includes(keywordFilter);
        });
      }
      totalRequests += items.length;

      if (!autoAccept) {
        for (const it of items) {
          returnData.push({ json: Object.assign({ account: accountLabel }, buildRow(it.dataInfo)) });
        }
        continue;
      }

      const toProcess = shuffleOrder ? shuffle(items) : items;
      let acceptedTodayForAccount = getSentCountToday(DAILY_LIMIT_NAMESPACE, accountLabel);
      const accountItems = [];

      for (const it of toProcess) {
        const d = it.dataInfo;
        const row = Object.assign({ account: accountLabel }, buildRow(d));
        const name = d.displayName || d.zaloName || d.userId;

        if (acceptedTodayForAccount >= dailyLimit) {
          row.accept_status = 'skipped_daily_limit';
          returnData.push({ json: row });
          skippedLimitCount++;
          continue;
        }

        try {
          await api.acceptFriendRequest(d.userId);
          row.accept_status = 'accepted';
          acceptedTodayForAccount = incrementSentCountToday(DAILY_LIMIT_NAMESPACE, accountLabel, 1);
          acceptedCount++;
          accountItems.push({ name, outcomeLabel: 'đã chấp nhận' });
        } catch (e) {
          row.accept_status = 'error';
          row.accept_error = e.message || String(e);
          failCount++;
          accountItems.push({ name, outcomeLabel: 'lỗi: ' + (e.message || String(e)).slice(0, 80) });
          systemErrorNotes.push(accountDisplayMap.get(accountLabel) + ' - ' + name + ': lỗi chấp nhận');
        }

        returnData.push({ json: row });
        await sleep(randomDelay(delayMinMs, delayMaxMs));
      }

      if (accountItems.length) groupedEntries.push({ accountDisplay: accountDisplayMap.get(accountLabel), items: accountItems });
    }

    if (!returnData.length) {
      returnData.push({ json: { note: 'Khong co loi moi ket ban nao dang cho duoc xu ly (hoac khong khop bo loc).' } });
    }

    // ---- Bao cao Telegram (Khuon B) ----
    const runSeconds = Math.round((Date.now() - startedAt) / 1000);
    const accountsLabel = accountLabels.map((a) => accountDisplayMap.get(a)).join(' · ');
    const realErrorCount = systemErrorNotes.length;

    let eventKey;
    if (realErrorCount > 0 && acceptedCount === 0 && autoAccept) {
      eventKey = 'fail';
    } else if (totalRequests === 0) {
      eventKey = realErrorCount > 0 ? 'fail' : 'none';
    } else if (realErrorCount > 0) {
      eventKey = 'partial';
    } else {
      eventKey = 'ok';
    }

    const status = !autoAccept
      ? (totalRequests === 0 ? 'Không có lời mời nào đang chờ' : 'Có ' + totalRequests + ' lời mời đang chờ (chưa bật Tự Động Chấp Nhận)')
      : null; // dung status rieng khi khong bat autoAccept; con lai dung buildAcceptNotice tinh tu sentCount/failCount

    const noteParts = [];
    noteParts.push('Quét ' + accountLabels.length + ' tài khoản');
    noteParts.push(totalRequests + ' lời mời');
    if (systemErrorNotes.length) noteParts.push(systemErrorNotes.slice(0, 5).join(' · '));
    noteParts.push('Chạy ' + runSeconds + ' giây');

    let text;
    if (!autoAccept) {
      text = [
        bold(ACCEPT_EVENT_ICON[eventKey] + ' ZALO · ' + ACCEPT_EVENT_TITLE[eventKey]), '',
        '👤 ' + bold('Tài khoản:') + ' ' + esc(accountsLabel),
        '🌐 ' + bold('Nền tảng:') + ' ' + esc('Zalo'),
        '🔑 ' + bold('Workflow:') + ' ' + link(workflow.name, workflow.url),
        '📌 ' + bold('Trạng thái:') + ' ' + esc(status),
        '',
        '⏰ ' + bold('Thời gian:') + ' ' + esc(vnClock(Date.now())),
        '📄 ' + bold('Ghi chú:') + ' ' + esc(noteParts.join(' · ')),
        '🧩 ' + bold('Custom Node version:') + ' ' + esc(NODE_VERSION),
      ].join('\n');
    } else {
      text = buildAcceptNotice({
        eventKey,
        sentCount: acceptedCount,
        failCount,
        skippedLimitCount,
        accountsLabel,
        workflow,
        groupedEntries,
        note: noteParts.join(' · '),
      });
    }
    await sendTelegramText(tgs.tg && tgs.tg.token, tgs.tg && tgs.tg.chatId, text);

    return [returnData];
  }
}

module.exports = { ZaloGetReceivedFriendRequests };
