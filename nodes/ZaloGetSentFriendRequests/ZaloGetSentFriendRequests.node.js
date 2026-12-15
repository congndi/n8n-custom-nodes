const { loginFromSession } = require('../ZaloPersonal/zaloClient');
const {
  accountLabelsMultiProperty,
  multiAccountLoadOptionsMethods,
  sleep,
  sendTelegramText,
  telegramState,
} = require('../ZaloPersonal/zaloHelpers');
const { esc, link, vnClock } = require('../ZaloPersonal/zaloNotice');
const { loadSentLog, saveSentLog, removeSent } = require('../ZaloPersonal/friendRequestSentLog');

const NODE_VERSION = '2.1.0';
const bold = (v) => '<b>' + esc(v) + '</b>';
const CANCEL_EVENT_ICON = { ok: '✅', partial: '⚠️', fail: '❌', none: 'ℹ️', trial: '🧪' };
const CANCEL_EVENT_TITLE = {
  ok: 'HUỶ LỜI MỜI KẾT BẠN',
  partial: 'HUỶ LỜI MỜI KẾT BẠN · CÓ LỖI',
  fail: 'HUỶ LỜI MỜI KẾT BẠN · LỖI',
  none: 'HUỶ LỜI MỜI KẾT BẠN · KHÔNG CÓ AI QUÁ HẠN',
  trial: 'HUỶ LỜI MỜI KẾT BẠN · CHẠY THỬ',
};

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

function buildCancelNotice({ eventKey, status, accountsLabel, workflow, groupedEntries, note }) {
  const L = [bold(CANCEL_EVENT_ICON[eventKey] + ' ZALO · ' + CANCEL_EVENT_TITLE[eventKey]), ''];
  L.push('👤 ' + bold('Tài khoản:') + ' ' + esc(accountsLabel));
  L.push('🌐 ' + bold('Nền tảng:') + ' ' + esc('Zalo'));
  L.push('🔑 ' + bold('Workflow:') + ' ' + link(workflow.name, workflow.url));
  L.push('📌 ' + bold('Trạng thái:') + ' ' + esc(status));
  for (const grp of groupedEntries) {
    L.push('', '👥 ' + bold(grp.accountDisplay + ' (' + grp.items.length + ')') + ':');
    for (const e of grp.items) L.push('• ' + esc(e.name) + ' (' + esc(e.outcomeLabel) + ')');
  }
  L.push('', '⏰ ' + bold('Thời gian:') + ' ' + esc(vnClock(Date.now())));
  if (note) L.push('📄 ' + bold('Ghi chú:') + ' ' + esc(note));
  L.push('🧩 ' + bold('Custom Node version:') + ' ' + esc(NODE_VERSION));
  return L.join('\n');
}

class ZaloGetSentFriendRequests {
  constructor() {
    this.description = {
      displayName: 'Zalo - Lời Mời Kết Bạn Đã Gửi',
      name: 'zaloGetSentFriendRequests',
      icon: 'file:zalo.svg',
      group: ['transform'],
      version: 1,
      description: 'Lấy danh sách lời mời kết bạn đã gửi, chưa được chấp nhận, qua zca-js. Có thể lọc theo từ khoá và tự động huỷ lời mời quá hạn. Chạy được cho nhiều tài khoản cùng lúc. Khi huỷ thành công sẽ tự xoá người đó khỏi danh sách "đã gửi" dùng chung với node Gợi Ý Kết Bạn, để có thể gửi lại nếu cần.',
      defaults: { name: 'Zalo - Lời Mời Kết Bạn Đã Gửi' },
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
          displayName: 'Tự Động Huỷ Lời Mời Quá Hạn',
          name: 'autoCancel',
          type: 'boolean',
          default: false,
          description: 'Bật để tự động huỷ (undo) những lời mời đã gửi quá lâu mà chưa được chấp nhận, khớp bộ lọc ở trên nếu có.',
        },
        {
          displayName: 'Huỷ Nếu Đã Gửi Quá (Ngày)',
          name: 'cancelAfterDays',
          type: 'number',
          default: 7,
          displayOptions: { show: { autoCancel: [true] } },
          description: 'Số ngày đếm từ lúc gửi. Dựa trên field thời gian Zalo trả về - chưa có dữ liệu thật để xác nhận 100% đơn vị, nên luôn kiểm tra cột "days_since_sent" trong kết quả so với 1 lời mời bạn nhớ rõ ngày gửi trước khi tin tưởng hoàn toàn.',
        },
        {
          displayName: 'Chỉ Liệt Kê (Dry Run - Không Huỷ Thật)',
          name: 'dryRun',
          type: 'boolean',
          default: true,
          displayOptions: { show: { autoCancel: [true] } },
          description: 'Mặc định BẬT vì đây là hành động huỷ dữ liệu thật. Chỉ tắt sau khi đã kiểm tra "days_since_sent" ra đúng như mong đợi.',
        },
        {
          displayName: 'Nghỉ Giữa Mỗi Lần Huỷ (ms)',
          name: 'delayMs',
          type: 'number',
          default: 2000,
          displayOptions: { show: { autoCancel: [true], dryRun: [false] } },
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
    const autoCancel = this.getNodeParameter('autoCancel', 0);
    const cancelAfterDays = this.getNodeParameter('cancelAfterDays', 0, 7) || 7;
    const dryRun = this.getNodeParameter('dryRun', 0, true);
    const delayMs = this.getNodeParameter('delayMs', 0, 2000) || 2000;

    const accountDisplayMap = new Map();
    accountLabels.forEach((accLabel) => {
      const s = loadSessionFor(accLabel);
      accountDisplayMap.set(accLabel, (s && (s.displayName || s.label)) || accLabel);
    });

    const sentLog = autoCancel && !dryRun ? loadSentLog() : null;

    const returnData = [];
    let totalPending = 0;
    let totalOverdue = 0;
    let cancelledCount = 0;
    let errorCount = 0;
    const groupedEntries = [];
    const systemErrorNotes = [];

    const nowSec = Math.floor(Date.now() / 1000);

    for (const accountLabel of accountLabels) {
      let api;
      try {
        api = await loginFromSession(accountLabel);
      } catch (e) {
        returnData.push({ json: { status: 'error', account: accountLabel, error: 'Không đăng nhập được: ' + (e.message || e) } });
        errorCount++;
        systemErrorNotes.push(accountDisplayMap.get(accountLabel) + ': không đăng nhập được');
        continue;
      }

      let res;
      try {
        res = await api.getSentFriendRequest();
      } catch (e) {
        returnData.push({ json: { status: 'error', account: accountLabel, error: 'Không lấy được danh sách: ' + (e.message || e) } });
        errorCount++;
        systemErrorNotes.push(accountDisplayMap.get(accountLabel) + ': không lấy được danh sách');
        continue;
      }

      let entries = Object.entries(res || {});
      if (keywordFilter) {
        entries = entries.filter(([, info]) => {
          const requestMessage = info.fReqInfo ? info.fReqInfo.message : '';
          const haystack = [info.displayName, info.zaloName, requestMessage].filter(Boolean).join(' ').toLowerCase();
          return haystack.includes(keywordFilter);
        });
      }
      totalPending += entries.length;

      const accountItems = [];

      for (const [userId, info] of entries) {
        const sentTimeSec = info.fReqInfo ? info.fReqInfo.time : null;
        const daysSinceSent = sentTimeSec ? Math.floor((nowSec - sentTimeSec) / 86400) : null;
        const name = info.displayName || info.zaloName || userId;

        const row = {
          account: accountLabel,
          user_id: userId,
          display_name: info.displayName,
          zalo_name: info.zaloName,
          avatar: info.avatar,
          request_message: info.fReqInfo ? info.fReqInfo.message : '',
          request_time: sentTimeSec,
          request_source: info.fReqInfo ? info.fReqInfo.src : null,
          days_since_sent: daysSinceSent,
        };

        const isOverdue = autoCancel && daysSinceSent !== null && daysSinceSent >= cancelAfterDays;
        if (isOverdue) {
          totalOverdue++;
          if (dryRun) {
            row.cancel_status = 'dry_run_would_cancel';
            accountItems.push({ name, outcomeLabel: 'sẽ huỷ' });
          } else {
            try {
              await api.undoFriendRequest(userId);
              row.cancel_status = 'cancelled';
              cancelledCount++;
              accountItems.push({ name, outcomeLabel: 'đã huỷ' });
              if (sentLog) removeSent(sentLog, accountLabel, userId);
            } catch (e) {
              row.cancel_status = 'error';
              row.cancel_error = e.message || String(e);
              errorCount++;
              accountItems.push({ name, outcomeLabel: 'lỗi: ' + (e.message || String(e)).slice(0, 80) });
              systemErrorNotes.push(accountDisplayMap.get(accountLabel) + ' - ' + name + ': lỗi huỷ');
            }
            await sleep(delayMs);
          }
        }

        returnData.push({ json: row });
      }

      if (accountItems.length) groupedEntries.push({ accountDisplay: accountDisplayMap.get(accountLabel), items: accountItems });
    }

    if (sentLog) saveSentLog(sentLog);

    if (!returnData.length) {
      returnData.push({ json: { note: 'Khong co loi moi ket ban nao dang cho (da gui het duoc chap nhan, hoac chua gui loi moi nao, hoac khong khop bo loc).' } });
    }

    // ---- Bao cao Telegram (Khuon B) ----
    const runSeconds = Math.round((Date.now() - startedAt) / 1000);
    const accountsLabel = accountLabels.map((a) => accountDisplayMap.get(a)).join(' · ');
    const stillWaiting = totalPending - totalOverdue;

    let eventKey, status;
    if (!autoCancel) {
      eventKey = totalPending === 0 ? 'none' : 'ok';
      status = totalPending === 0
        ? 'Không có lời mời nào đang chờ'
        : 'Có ' + totalPending + ' lời mời đang chờ (chưa bật Tự Động Huỷ)';
    } else if (dryRun) {
      eventKey = 'trial';
      status = totalOverdue === 0
        ? 'Không có ai quá hạn (còn ' + stillWaiting + ' người đang chờ, chưa quá ' + cancelAfterDays + ' ngày)'
        : 'Sẽ huỷ ' + totalOverdue + ' lời mời (chưa huỷ thật)';
    } else if (errorCount > 0 && cancelledCount === 0 && totalOverdue > 0) {
      eventKey = 'fail';
      status = 'Không huỷ được lời mời nào · ' + errorCount + ' lỗi';
    } else if (totalOverdue === 0) {
      eventKey = errorCount > 0 ? 'fail' : 'none';
      status = errorCount > 0
        ? 'Không lấy được dữ liệu ở ' + errorCount + ' tài khoản'
        : 'Không có ai quá hạn (còn ' + stillWaiting + ' người đang chờ, chưa quá ' + cancelAfterDays + ' ngày)';
    } else if (errorCount > 0) {
      eventKey = 'partial';
      status = 'Đã huỷ ' + cancelledCount + ' lời mời · ' + errorCount + ' lỗi';
    } else {
      eventKey = 'ok';
      status = 'Đã huỷ ' + cancelledCount + ' lời mời';
    }

    const noteParts = [];
    if (autoCancel && stillWaiting > 0) noteParts.push('Còn ' + stillWaiting + ' người đang chờ (chưa quá ' + cancelAfterDays + ' ngày)');
    if (systemErrorNotes.length) noteParts.push(systemErrorNotes.slice(0, 5).join(' · '));
    noteParts.push('Chạy ' + runSeconds + ' giây');

    const text = buildCancelNotice({
      eventKey,
      status,
      accountsLabel,
      workflow,
      groupedEntries,
      note: noteParts.join(' · '),
    });
    await sendTelegramText(tgs.tg && tgs.tg.token, tgs.tg && tgs.tg.chatId, text);

    return [returnData];
  }
}

module.exports = { ZaloGetSentFriendRequests };
