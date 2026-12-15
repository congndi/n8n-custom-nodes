const { deleteSessionFor } = require('../ZaloPersonal/session');
const {
  accountLoadOptionsMethods, sendTelegramText, buildLoginNotifyText, telegramState,
} = require('../ZaloPersonal/zaloHelpers');
const activity = require('../ZaloPersonal/zaloActivity');

// Tach rieng tu ZaloPersonal.node.js (2026-11): thao tac "Xoa Tai Khoan" von la 1 operation
// chung node voi "Login Zalo by QR" / "Nhap Phien Thu Cong". Panel tim-kiem cua n8n khi bam vao
// action "Xoa tai khoan" lai chen nham node voi operation mac dinh "Login Zalo by QR" (da xac
// nhan khong phai do cache - nguoi dung thu ca workflow moi lan tab an danh, van loi). Tach
// thanh node rieng de khong con phu thuoc vao co che "actions" nhieu-operation nay nua.
class ZaloDeleteAccount {
  constructor() {
    this.description = {
      displayName: 'Zalo - Xóa Tài Khoản',
      name: 'zaloDeleteAccount',
      icon: 'file:zalo.svg',
      group: ['transform'],
      version: 1,
      description: 'Xóa phiên đăng nhập Zalo đã lưu (một tài khoản) khỏi n8n. Mỗi tài khoản được nhận diện theo userId thật, không theo tên.',
      defaults: { name: 'Zalo - Xóa Tài Khoản' },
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
        {
          displayName: 'Tài Khoản Cần Xóa',
          name: 'accountToDelete',
          type: 'options',
          typeOptions: { loadOptionsMethod: 'getZaloAccounts' },
          default: '',
          required: true,
        },
        {
          displayName: 'Notifications to Telegram',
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
      ],
    };
    this.methods = { loadOptions: accountLoadOptionsMethods() };
  }

  async execute() {
    const returnData = [];
    const tgs = await telegramState(this, 0);
    const notify = (opts) =>
      sendTelegramText(tgs.tg && tgs.tg.token, tgs.tg && tgs.tg.chatId, buildLoginNotifyText(Object.assign({ platform: 'Zalo' }, opts)));

    const accountToDelete = this.getNodeParameter('accountToDelete', 0);
    if (!accountToDelete) throw new Error('Missing account to delete.');

    let removed = false;
    let fatal = null;
    try {
      removed = deleteSessionFor(accountToDelete);
    } catch (e) {
      fatal = e.message || String(e);
    }

    await notify({
      headline: 'deleted',
      method: 'Xoá Tài Khoản',
      account: accountToDelete,
      action: fatal ? 'Lỗi khi xóa' : (removed ? 'Đã xoá khỏi n8n' : 'Không tìm thấy (có thể đã xoá trước đó)'),
      note: fatal || undefined,
    });

    const row = {
      status: fatal ? 'error' : (removed ? 'deleted' : 'not_found'),
      accountKey: accountToDelete,
      message: fatal
        ? ('Lỗi khi xóa tài khoản "' + accountToDelete + '": ' + fatal)
        : removed
          ? 'Đã xóa phiên của tài khoản "' + accountToDelete + '".'
          : 'Không tìm thấy tài khoản "' + accountToDelete + '" để xóa.',
      telegram: tgs.state,
    };
    returnData.push({ json: row });

    activity.record(this, activity.fromDeleteAccount(returnData.map((r) => r.json), fatal));

    if (fatal) throw new Error(fatal);
    return [returnData];
  }
}

module.exports = { ZaloDeleteAccount };
