const { loginFromSession } = require('../ZaloPersonal/zaloClient');
const {
  sleep,
  accountLabelsMultiProperty,
  multiAccountLoadOptionsMethods,
  sendTelegramText,
  telegramState,
} = require('../ZaloPersonal/zaloHelpers');
const { esc, link, vnClock } = require('../ZaloPersonal/zaloNotice');
const activity = require('../ZaloPersonal/zaloActivity');

const NODE_VERSION = '2.1.0';
const bold = (v) => '<b>' + esc(v) + '</b>';
const JOIN_EVENT_ICON = { ok: '✅', partial: '⚠️', fail: '❌' };
const JOIN_EVENT_TITLE = {
  ok: 'THAM GIA NHÓM QUA LINK', partial: 'THAM GIA NHÓM QUA LINK · CÓ LỖI', fail: 'THAM GIA NHÓM QUA LINK · LỖI',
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

function buildJoinNotice({ eventKey, status, accountsLabel, workflow, entries, note }) {
  const L = [bold(JOIN_EVENT_ICON[eventKey] + ' ZALO · ' + JOIN_EVENT_TITLE[eventKey]), ''];
  L.push('👤 ' + bold('Tài khoản:') + ' ' + esc(accountsLabel));
  L.push('🌐 ' + bold('Nền tảng:') + ' ' + esc('Zalo'));
  L.push('🔑 ' + bold('Workflow:') + ' ' + link(workflow.name, workflow.url));
  L.push('📌 ' + bold('Trạng thái:') + ' ' + esc(status));
  if (entries && entries.length) {
    L.push('', '👥 ' + bold('Chi tiết (' + entries.length + ')') + ':');
    for (const e of entries) L.push('• ' + esc(e));
  }
  L.push('', '⏰ ' + bold('Thời gian:') + ' ' + esc(vnClock(Date.now())));
  if (note) L.push('📄 ' + bold('Ghi chú:') + ' ' + esc(note));
  L.push('🧩 ' + bold('Custom Node version:') + ' ' + esc(NODE_VERSION));
  return L.join('\n');
}

class ZaloJoinGroupByLink {
  constructor() {
    this.description = {
      displayName: 'Zalo - Tham Gia Nhóm Qua Link Mời',
      name: 'zaloJoinGroupByLink',
      icon: 'file:zalo.svg',
      group: ['transform'],
      version: 1,
      description: 'Tham gia 1 nhóm Zalo qua link mời (dạng https://zalo.me/g/...), qua zca-js. Chạy được cho nhiều tài khoản cùng lúc (mỗi tài khoản tự tham gia nhóm đó).',
      defaults: { name: 'Zalo - Tham Gia Nhóm Qua Link Mời' },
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
          displayName: 'Link Mời Vào Nhóm',
          name: 'inviteLink',
          type: 'string',
          default: '',
          required: true,
          placeholder: 'https://zalo.me/g/xxxxxxxxx',
        },
        {
          displayName: 'Nghỉ Giữa Mỗi Tài Khoản (ms)',
          name: 'delayMs',
          type: 'number',
          default: 2000,
        },
        {
          displayName: 'Chưa có tài liệu xác nhận đầy đủ cấu trúc phản hồi thật của API này (zca-js) - node chỉ phân biệt được thành công/lỗi (dựa trên có ném lỗi hay không), không đọc được chi tiết lý do nếu Zalo từ chối âm thầm. Tự kiểm tra kết quả thật trên app sau khi chạy.',
          name: 'noticeUnconfirmed',
          type: 'notice',
          default: '',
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
    const { loadAllSessions, loadSessionFor } = require('../ZaloPersonal/session');

    const selectedAccounts = this.getNodeParameter('accountLabels', 0);
    if (!selectedAccounts || !selectedAccounts.length) throw new Error('Missing Account.');
    let accountLabels = selectedAccounts.includes('__ALL__')
      ? Object.keys(loadAllSessions())
      : selectedAccounts;
    accountLabels = [...new Set(accountLabels)].filter(Boolean);
    if (!accountLabels.length) throw new Error('No account to run (chưa có tài khoản nào đã lưu).');

    const inviteLink = this.getNodeParameter('inviteLink', 0);
    if (!inviteLink) throw new Error('Missing Link Mời Vào Nhóm.');
    const delayMs = this.getNodeParameter('delayMs', 0, 2000) || 2000;

    const accountDisplayMap = new Map();
    accountLabels.forEach((accLabel) => {
      const s = loadSessionFor(accLabel);
      accountDisplayMap.set(accLabel, (s && (s.displayName || s.label)) || accLabel);
    });

    const returnData = [];
    const entries = [];
    let errorCount = 0;

    for (let i = 0; i < accountLabels.length; i++) {
      const accountLabel = accountLabels[i];
      const accName = accountDisplayMap.get(accountLabel);
      try {
        const api = await loginFromSession(accountLabel);
        const res = await api.joinGroupLink(inviteLink);
        returnData.push({ json: { account: accountLabel, status: 'joined', invite_link: inviteLink, chi_tiet: { raw_response: res } } });
        entries.push(accName + ': đã tham gia');
      } catch (e) {
        errorCount++;
        returnData.push({ json: { account: accountLabel, status: 'error', invite_link: inviteLink, error: e.message || String(e) } });
        entries.push(accName + ': lỗi - ' + (e.message || String(e)));
      }
      if (i < accountLabels.length - 1) await sleep(delayMs);
    }

    const tgs = await telegramState(this, 0);
    if (tgs.tg) {
      const workflow = getWorkflowLink(this);
      const accountsLabel = accountLabels.map((a) => accountDisplayMap.get(a)).join(' · ');
      let eventKey, status;
      if (errorCount === accountLabels.length) {
        eventKey = 'fail';
        status = 'Không tham gia được nhóm nào · ' + errorCount + ' lỗi';
      } else if (errorCount > 0) {
        eventKey = 'partial';
        status = 'Đã tham gia ' + (accountLabels.length - errorCount) + ' tài khoản · ' + errorCount + ' lỗi';
      } else {
        eventKey = 'ok';
        status = 'Đã tham gia ' + accountLabels.length + ' tài khoản';
      }
      const text = buildJoinNotice({ eventKey, status, accountsLabel, workflow, entries, note: 'Link: ' + inviteLink });
      await sendTelegramText(tgs.tg.token, tgs.tg.chatId, text);
    }

    activity.record(this, activity.fromJoinGroupLink(returnData.map((r) => r.json)));

    return [returnData];
  }
}

module.exports = { ZaloJoinGroupByLink };
