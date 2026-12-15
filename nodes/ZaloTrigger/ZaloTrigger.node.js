const { Zalo } = require('zca-js');
const { loginFromSession } = require('../ZaloPersonal/zaloClient');
const { loadSessionFor } = require('../ZaloPersonal/session');
const { accountLabelProperty, accountLoadOptionsMethods, sendTelegramText } = require('../ZaloPersonal/zaloHelpers');

const RECONNECT_DELAY_MS = 30000;
const MAX_RECONNECT_ATTEMPTS = 20;

class ZaloPersonalTrigger {
  constructor() {
    this.description = {
      displayName: 'Zalo Personal Trigger',
      name: 'zaloPersonalTrigger',
      icon: 'file:zalo.svg',
      group: ['trigger'],
      version: 1,
      description: 'Lắng nghe tin nhắn Zalo cá nhân (user hoặc nhóm), qua zca-js. KHÔNG chạy đồng thời được với việc mở chat.zalo.me trên trình duyệt cùng tài khoản.',
      defaults: { name: 'Zalo Personal Trigger' },
      inputs: [],
      outputs: ['main'],
      credentials: [
        {
          name: 'telegramApi',
          required: false,
          displayOptions: { show: { notifyTelegram: [true] } },
        },
      ],
      properties: [
        accountLabelProperty(),
        {
          displayName: 'Loại Tin Nhắn',
          name: 'listenTo',
          type: 'options',
          noDataExpression: true,
          options: [
            { name: 'On User Messages', value: 'user', action: 'On user messages' },
            { name: 'On Group Messages', value: 'group', action: 'On group messages' },
            { name: 'Cả Hai', value: 'both', action: 'On user and group messages' },
          ],
          default: 'both',
        },
        {
          displayName: 'Tự Lấy Tên Nhóm',
          name: 'resolveGroupName',
          type: 'boolean',
          default: true,
          description: 'Bật: tự gọi lấy tên nhóm (chỉ 1 lần/nhóm, lưu vào bộ nhớ tạm, không gọi lại mỗi tin nhắn). Tắt: chỉ có Group ID thô.',
        },
        {
          displayName: 'Tự Kết Nối Lại Khi Bị Rớt',
          name: 'autoReconnect',
          type: 'boolean',
          default: true,
          description: 'Bật: khi mất kết nối (vd do mở chat.zalo.me trên trình duyệt), tự thử đăng nhập lại sau 30 giây, tối đa 20 lần. Tắt: chỉ báo lỗi, phải tự khởi động lại node.',
        },
        {
          displayName: 'Thông Báo Qua Telegram',
          name: 'notifyTelegram',
          type: 'boolean',
          default: true,
        },
        {
          displayName: 'Chat ID',
          name: 'telegramChatId',
          type: 'string',
          default: '',
          displayOptions: { show: { notifyTelegram: [true] } },
        },
        {
          displayName: '⚠️ Zalo chỉ cho phép 1 "web listener" hoạt động mỗi lúc cho mỗi tài khoản. Nếu bạn (hoặc bất kỳ ai) mở chat.zalo.me trên trình duyệt với CÙNG tài khoản này trong lúc Trigger đang chạy, Trigger sẽ tự ngắt ngay lập tức - không liên quan gì tới việc tài khoản này đăng nhập ban đầu bằng QR hay bằng phiên import, giới hạn áp dụng như nhau cho cả hai. Đóng tab trình duyệt đó lại, Trigger sẽ tự kết nối lại nếu "Tự Kết Nối Lại Khi Bị Rớt" đang bật.',
          name: 'noticeWebConflict',
          type: 'notice',
          default: '',
        },
      ],
    };
    this.methods = { loadOptions: accountLoadOptionsMethods() };
  }

  async trigger() {
    const accountLabel = this.getNodeParameter('accountLabel');
    const listenTo = this.getNodeParameter('listenTo');
    const resolveGroupName = this.getNodeParameter('resolveGroupName');
    const autoReconnect = this.getNodeParameter('autoReconnect');
    const notifyTelegram = this.getNodeParameter('notifyTelegram');
    let telegramBotToken = '';
    if (notifyTelegram) {
      try {
        const creds = await this.getCredentials('telegramApi');
        telegramBotToken = (creds && creds.accessToken) || '';
      } catch (e) {
        telegramBotToken = '';
      }
    }
    const telegramChatId = notifyTelegram ? this.getNodeParameter('telegramChatId') : '';

    if (!accountLabel) throw new Error('Missing Account.');

    const groupNameCache = new Map();
    let currentListener = null;
    let reconnectTimer = null;
    let reconnectAttempts = 0;
    let stopped = false;

    const notify = (text) => sendTelegramText(telegramBotToken, telegramChatId, text);

    async function resolveNameForGroup(api, groupId) {
      if (groupNameCache.has(groupId)) return groupNameCache.get(groupId);
      try {
        const res = await api.getGroupInfo(groupId);
        const info = res.gridInfoMap && res.gridInfoMap[groupId];
        const name = (info && info.name) || '';
        groupNameCache.set(groupId, name);
        return name;
      } catch (e) {
        groupNameCache.set(groupId, '');
        return '';
      }
    }

    const attachListener = (api) => {
      const listener = api.listener;
      currentListener = listener;

      const messageHandler = async (message) => {
        const isGroup = message.type === 1;
        if (listenTo === 'user' && isGroup) return;
        if (listenTo === 'group' && !isGroup) return;

        const d = message.data || {};
        let groupName = '';
        if (isGroup && resolveGroupName) {
          groupName = await resolveNameForGroup(api, message.threadId);
        }

        this.emit([
          this.helpers.returnJsonArray([
            {
              account_label: accountLabel,
              thread_type: isGroup ? 'group' : 'user',
              thread_id: message.threadId,
              group_name: groupName,
              is_self: message.isSelf,
              from_id: d.uidFrom,
              to_id: d.idTo,
              sender_name: d.dName,
              content: typeof d.content === 'string' ? d.content : JSON.stringify(d.content),
              msg_id: d.msgId,
              ts: d.ts,
            },
          ]),
        ]);
      };

      const scheduleReconnect = (reasonText) => {
        if (stopped) return;
        if (!autoReconnect) {
          notify('Zalo Trigger DUNG (tai khoan: ' + accountLabel + '). ' + reasonText + ' Tu Ket Noi Lai dang TAT - can khoi dong lai node thu cong.');
          return;
        }
        reconnectAttempts++;
        if (reconnectAttempts > MAX_RECONNECT_ATTEMPTS) {
          notify('Zalo Trigger DA DUNG HAN (tai khoan: ' + accountLabel + ') sau ' + MAX_RECONNECT_ATTEMPTS + ' lan thu ket noi lai khong thanh cong. Can kiem tra phien va khoi dong lai node thu cong.');
          return;
        }
        notify(reasonText + ' Dang thu ket noi lai (lan ' + reconnectAttempts + '/' + MAX_RECONNECT_ATTEMPTS + '), se thu lai sau ' + (RECONNECT_DELAY_MS / 1000) + 's neu that bai.');
        reconnectTimer = setTimeout(async () => {
          try {
            const session = loadSessionFor(accountLabel);
            if (!session) throw new Error('Khong tim thay phien da luu.');
            const zalo = new Zalo({ selfListen: false, checkUpdate: false });
            const newApi = await zalo.login(session);
            reconnectAttempts = 0;
            attachListener(newApi);
            notify('Zalo Trigger DA KET NOI LAI THANH CONG (tai khoan: ' + accountLabel + ').');
          } catch (e) {
            scheduleReconnect('Thu ket noi lai THAT BAI: ' + (e.message || e) + '.');
          }
        }, RECONNECT_DELAY_MS);
      };

      listener.on('message', messageHandler);
      listener.on('disconnected', (code, reason) => {
        scheduleReconnect('Zalo Trigger BI MAT KET NOI (tai khoan: ' + accountLabel + '). Ma: ' + code + ', ly do: ' + reason + '.');
      });
      listener.on('closed', (code, reason) => {
        scheduleReconnect('Zalo Trigger DA DONG KET NOI (tai khoan: ' + accountLabel + '). Ma: ' + code + ', ly do: ' + reason + '. Co the do mo chat.zalo.me tren trinh duyet (chi 1 web listener/tai khoan), hoac Zalo da bi dang xuat.');
      });
      listener.on('error', (err) => {
        notify('Zalo Trigger LOI (tai khoan: ' + accountLabel + '): ' + (err && err.message ? err.message : JSON.stringify(err)));
      });

      listener.start();
    };

    let initialApi;
    try {
      initialApi = await loginFromSession(accountLabel);
    } catch (e) {
      await notify('Zalo Trigger KHONG the dang nhap (tai khoan: ' + accountLabel + '). Co the phien da het han hoac bi dang xuat. Loi: ' + (e.message || e));
      throw e;
    }
    attachListener(initialApi);

    const closeFunction = async () => {
      stopped = true;
      if (reconnectTimer) clearTimeout(reconnectTimer);
      if (currentListener) {
        currentListener.removeAllListeners('message');
        currentListener.removeAllListeners('disconnected');
        currentListener.removeAllListeners('closed');
        currentListener.removeAllListeners('error');
        currentListener.stop();
      }
    };

    return { closeFunction };
  }
}

module.exports = { ZaloTrigger: ZaloPersonalTrigger };
