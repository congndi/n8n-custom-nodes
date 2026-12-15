const { loginFromSession } = require('../ZaloPersonal/zaloClient');
const {
  buildMessageContent,
  withTimeout,
  sleep,
  accountLabelsMultiProperty,
  multiAccountLoadOptionsMethods,
  sendTelegramText,
  telegramState,
  tryAutoUnfriendIfBlocked,
} = require('../ZaloPersonal/zaloHelpers');
const { esc, link, vnClock } = require('../ZaloPersonal/zaloNotice');
const { loadLog, saveLog, todayKey, pruneOldDates } = require('../ZaloPersonal/birthdayLog');
const activity = require('../ZaloPersonal/zaloActivity');

const NODE_VERSION = '2.1.0';
const bold = (v) => '<b>' + esc(v) + '</b>';
const BIRTHDAY_EVENTS = {
  ok: { icon: '✅', title: 'CHÚC SINH NHẬT' },
  trial: { icon: '🧪', title: 'CHÚC SINH NHẬT · CHẠY THỬ' },
  partial: { icon: '⚠️', title: 'CHÚC SINH NHẬT · CÓ LỖI' },
  fail: { icon: '❌', title: 'CHÚC SINH NHẬT · LỖI' },
  none: { icon: 'ℹ️', title: 'CHÚC SINH NHẬT · KHÔNG CÓ AI' },
  already: { icon: '🔁', title: 'CHÚC SINH NHẬT · ĐÃ CHÚC TRƯỚC ĐÓ' },
};

// Lay link workflow dang chay (den dung lan chay hien tai) tu chinh server n8n - khong can
// hoi dia chi, tu doc tu bien moi truong. Khong doc duoc thi tra url rong (chi hien chu).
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

function buildBirthdayNotice({ eventKey, status, accountsLabel, workflow, entries, note }) {
  const ev = BIRTHDAY_EVENTS[eventKey];
  const L = [bold(ev.icon + ' ZALO · ' + ev.title), ''];
  L.push('👤 ' + bold('Tài khoản:') + ' ' + esc(accountsLabel));
  L.push('🌐 ' + bold('Nền tảng:') + ' ' + esc('Zalo'));
  L.push('🔑 ' + bold('Workflow:') + ' ' + link(workflow.name, workflow.url));
  L.push('📌 ' + bold('Trạng thái:') + ' ' + esc(status));
  if (entries && entries.length) {
    L.push('', '👥 ' + bold('Đã chúc (' + entries.length + ')'));
    for (const e of entries) L.push('• ' + esc(e.name + ' (' + e.accountDisplay + ')'));
  }
  L.push('', '⏰ ' + bold('Thời gian:') + ' ' + esc(vnClock(Date.now())));
  if (note) L.push('📄 ' + bold('Ghi chú:') + ' ' + esc(note));
  L.push('🧩 ' + bold('Custom Node version:') + ' ' + esc(NODE_VERSION));
  return L.join('\n');
}

// Nhan dang ca "dd/mm" (khi ban be an nam sinh voi Zalo) lan "dd/mm/yyyy" (day du) - truoc day
// chi nhan dd/mm/yyyy nen bo sot het nhung ai an nam sinh, du dung ngay thang.
function parseDayMonthFromSdob(sdob) {
  if (!sdob) return null;
  const m = String(sdob).match(/^(\d{1,2})\/(\d{1,2})(?:\/\d{2,4})?$/);
  if (!m) return null;
  return { day: parseInt(m[1], 10), month: parseInt(m[2], 10) };
}

// Da xac nhan bang du lieu that: gender=1 la Nu -> gender=0 la Nam.
function genderWord(gender) {
  if (gender === 1 || gender === '1') return 'chị';
  if (gender === 0 || gender === '0') return 'anh';
  return 'bạn';
}

function formatNowVn() {
  const vn = new Date(Date.now() + 7 * 3600 * 1000);
  const p = (n) => String(n).padStart(2, '0');
  return p(vn.getUTCHours()) + ':' + p(vn.getUTCMinutes()) + ' - ' + p(vn.getUTCDate()) + '/' + p(vn.getUTCMonth() + 1) + '/' + vn.getUTCFullYear();
}
function formatDateVn() {
  const vn = new Date(Date.now() + 7 * 3600 * 1000);
  const p = (n) => String(n).padStart(2, '0');
  return p(vn.getUTCDate()) + '/' + p(vn.getUTCMonth() + 1) + '/' + vn.getUTCFullYear();
}

function resolveAccountLabels(selected) {
  const { loadAllSessions } = require('../ZaloPersonal/session');
  if (!selected || !selected.length) return [];
  const labels = selected.includes('__ALL__') ? Object.keys(loadAllSessions()) : selected;
  return [...new Set(labels)].filter(Boolean);
}

function exclusionLoadOptionsMethods() {
  return {
    async getFriendsForSelectedAccounts() {
      const selected = this.getCurrentNodeParameter('accountLabels') || [];
      const accountLabels = resolveAccountLabels(selected);
      if (!accountLabels.length) return [{ name: '(Chọn Tài Khoản trước)', value: '' }];
      const seen = new Map();
      for (const accountLabel of accountLabels) {
        try {
          const api = await loginFromSession(accountLabel);
          const friends = await api.getAllFriends();
          for (const f of friends) {
            if (!seen.has(f.userId)) {
              seen.set(f.userId, (f.displayName || f.zaloName || f.userId) + (f.phoneNumber ? ' - ' + f.phoneNumber : ''));
            }
          }
        } catch (e) {}
      }
      if (!seen.size) return [{ name: '(Không có bạn bè)', value: '' }];
      return [...seen.entries()].map(([value, name]) => ({ name, value }));
    },
    async getTagsForSelectedAccounts() {
      const selected = this.getCurrentNodeParameter('accountLabels') || [];
      const accountLabels = resolveAccountLabels(selected);
      if (!accountLabels.length) return [{ name: '(Chọn Tài Khoản trước)', value: '' }];
      const options = [];
      for (const accountLabel of accountLabels) {
        try {
          const api = await loginFromSession(accountLabel);
          const res = await api.getLabels();
          const labels = res.labelData || [];
          const suffix = accountLabel.length >= 4 ? accountLabel.slice(-4) : accountLabel;
          for (const l of labels) {
            options.push({
              name:
                (l.emoji ? l.emoji + ' ' : '') +
                l.text +
                ' (' + (l.conversations || []).length + ' người - TK ...' + suffix + ')',
              value: accountLabel + '::' + l.id,
            });
          }
        } catch (e) {}
      }
      if (!options.length) return [{ name: '(Chưa có tag nào)', value: '' }];
      return options;
    },
  };
}

class ZaloBirthdayGreeting {
  constructor() {
    this.description = {
      displayName: 'Zalo - Chúc Mừng Sinh Nhật Bạn Bè',
      name: 'zaloBirthdayGreeting',
      icon: 'file:zalo.svg',
      group: ['transform'],
      version: 1,
      description: 'Quét bạn bè có sinh nhật hôm nay (theo sdob) và gửi lời chúc, qua zca-js. Nối sau node Schedule Trigger.',
      defaults: { name: 'Zalo - Chúc Mừng Sinh Nhật Bạn Bè' },
      inputs: ['main'],
      outputs: ['main'],
      // Thu tu trong panel: credential neo ngay truoc tham so cuoi cung ma displayOptions cua
      // no nhac toi (telegramChatId, dieu kien "not" luon dung) - roi dung vao giua cong tac
      // va Chat ID: [Notifications to Telegram] -> [Credential] -> [Chat ID].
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
          displayName: 'Nội Dung Lời Chúc',
          name: 'messageTemplate',
          type: 'string',
          typeOptions: { rows: 6 },
          default: '<red>Chúc mừng sinh nhật</red> <b><green>{ten}</green></b>!\n🎂 Chúc bạn một tuổi mới thật nhiều sức khoẻ, niềm vui và thành công!',
          required: true,
          description: 'Biến có thể dùng: {ten} = tên Zalo. {gender} = "anh" (nam) hoặc "chị" (nữ), tự nhận theo giới tính lưu trên Zalo (nếu Zalo không có dữ liệu thì để "bạn"). {now} = giờ:phút - ngày/tháng/năm hiện tại (vd 18:59 - 11/11/2026). {date} = ngày/tháng/năm hiện tại (vd 11/11/2026). Mỗi MẪU có thể xuống dòng thoải mái bên trong - để CÁCH NHAU BẰNG 1 DÒNG TRỐNG nếu muốn nhiều mẫu (mỗi lần gửi random 1 mẫu). Chỉ 1 mẫu (không có dòng trống) thì luôn dùng mẫu đó.',
        },
        {
          displayName: 'Định dạng chữ - gõ đúng cú pháp sau trong Nội Dung Lời Chúc:',
          name: 'noticeStyleIntro',
          type: 'notice',
          default: '',
        },
        {
          displayName: '&lt;b&gt;chữ đậm&lt;/b&gt;    &lt;i&gt;chữ nghiêng&lt;/i&gt;    &lt;u&gt;gạch chân&lt;/u&gt;    &lt;s&gt;gạch ngang&lt;/s&gt;',
          name: 'noticeStyle1',
          type: 'notice',
          default: '',
        },
        {
          displayName: '&lt;red&gt;chữ đỏ&lt;/red&gt;    &lt;orange&gt;chữ cam&lt;/orange&gt;    &lt;yellow&gt;chữ vàng&lt;/yellow&gt;    &lt;green&gt;chữ xanh lá&lt;/green&gt;',
          name: 'noticeStyle2',
          type: 'notice',
          default: '',
        },
        {
          displayName: '&lt;small&gt;chữ nhỏ&lt;/small&gt;    &lt;big&gt;chữ to&lt;/big&gt;    (có thể lồng nhau, vd &lt;b&gt;&lt;red&gt;vừa đậm vừa đỏ&lt;/red&gt;&lt;/b&gt;)',
          name: 'noticeStyle3',
          type: 'notice',
          default: '',
        },
        {
          displayName: 'Loại Trừ',
          name: 'excludeMode',
          type: 'options',
          noDataExpression: true,
          options: [
            { name: 'Không Loại Trừ Ai', value: 'none' },
            { name: 'Theo Bạn Bè Cụ Thể', value: 'byFriend' },
            { name: 'Theo Tag', value: 'byTag' },
          ],
          default: 'none',
          description: 'Những bạn bè bị loại trừ sẽ không bao giờ được chúc, kể cả khi đúng ngày sinh.',
        },
        {
          displayName: 'Chọn Bạn Bè Cần Loại Trừ',
          name: 'excludeFriends',
          type: 'multiOptions',
          typeOptions: { loadOptionsMethod: 'getFriendsForSelectedAccounts', loadOptionsDependsOn: ['accountLabels'] },
          default: [],
          displayOptions: { show: { excludeMode: ['byFriend'] } },
        },
        {
          displayName: 'Chọn Tag Cần Loại Trừ',
          name: 'excludeTags',
          type: 'multiOptions',
          typeOptions: { loadOptionsMethod: 'getTagsForSelectedAccounts', loadOptionsDependsOn: ['accountLabels'] },
          default: [],
          displayOptions: { show: { excludeMode: ['byTag'] } },
          description: 'Tag hiển thị kèm tài khoản sở hữu (4 số cuối UID) vì tag là riêng theo từng tài khoản.',
        },
        {
          displayName: 'Chống Gửi Trùng Trong Ngày',
          name: 'preventDuplicate',
          type: 'boolean',
          default: true,
          description: 'Lưu log ai đã được chúc hôm nay (chung 1 file dữ liệu, tự đi theo khi copy sang n8n khác) để không gửi lại nếu workflow chạy nhiều lần trong ngày.',
        },
        {
          displayName: 'Tự Động Hủy Kết Bạn Nếu Bị Chặn',
          name: 'autoUnfriendIfBlocked',
          type: 'boolean',
          default: true,
          description: 'Bật: khi gửi lời chúc thất bại và Zalo trả về đúng câu từ chối "...hiện tại tôi không muốn nhận tin nhắn" (dấu hiệu đã bị người đó chặn, xác nhận bằng dữ liệu thật), node tự hủy kết bạn với người đó ngay. Chỉ nhận diện được qua đúng câu chữ Zalo trả về lúc này.',
        },
        {
          displayName: 'Chỉ Liệt Kê (Dry Run - Không Gửi Thật)',
          name: 'dryRun',
          type: 'boolean',
          default: false,
          description: 'Bật để xem trước danh sách sẽ được chúc và nội dung tin nhắn, mà không thực sự gửi và không ghi log. Không gửi báo cáo Telegram khi đang bật.',
        },
        {
          displayName: 'Ngày Test (dd/mm)',
          name: 'testDate',
          type: 'string',
          default: '',
          placeholder: 'Để trống = dùng ngày hôm nay',
          description: 'Dùng để test node (vd nhập 25/12 để giả lập hôm nay là 25/12) mà không cần đợi đúng ngày sinh nhật ai đó.',
        },
        {
          displayName: 'Nghỉ Giữa Mỗi Tin (ms)',
          name: 'delayMs',
          type: 'number',
          default: 2000,
          displayOptions: { show: { dryRun: [false] } },
        },
        {
          displayName: 'Notifications to Telegram',
          name: 'notifyTelegram',
          type: 'boolean',
          default: true,
          description: 'Gửi 1 tin tổng kết qua Telegram sau khi chạy xong (số người đã chúc, lỗi, trùng/bỏ qua) - không gửi riêng từng người để tránh spam.',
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
    this.methods = {
      loadOptions: {
        ...multiAccountLoadOptionsMethods(),
        ...exclusionLoadOptionsMethods(),
      },
    };
  }

  async execute() {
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

    const messageTemplateRaw = this.getNodeParameter('messageTemplate', 0) || '';
    // Dong TRONG moi la ranh gioi giua cac mau (random); xuong dong thuong giu nguyen trong 1 mau.
    const templates = String(messageTemplateRaw).split(/\n\s*\n+/).map((s) => s.trim()).filter(Boolean);
    if (!templates.length) throw new Error('Missing Nội Dung Lời Chúc.');

    const excludeMode = this.getNodeParameter('excludeMode', 0);
    const excludedUserIds = new Set();
    if (excludeMode === 'byFriend') {
      const picked = this.getNodeParameter('excludeFriends', 0) || [];
      for (const uid of picked) if (uid) excludedUserIds.add(uid);
    } else if (excludeMode === 'byTag') {
      const pickedTags = this.getNodeParameter('excludeTags', 0) || [];
      for (const entry of pickedTags) {
        const parts = String(entry).split('::');
        const accLabel = parts[0];
        const labelId = parts[1];
        if (!accLabel || !labelId) continue;
        try {
          const api = await loginFromSession(accLabel);
          const res = await api.getLabels();
          const label = (res.labelData || []).find((l) => String(l.id) === String(labelId));
          if (label) {
            for (const uid of label.conversations || []) excludedUserIds.add(uid);
          }
        } catch (e) {}
      }
    }

    const preventDuplicate = this.getNodeParameter('preventDuplicate', 0);
    const autoUnfriendIfBlocked = this.getNodeParameter('autoUnfriendIfBlocked', 0, true);
    const dryRun = this.getNodeParameter('dryRun', 0);
    const delayMs = this.getNodeParameter('delayMs', 0, 2000) || 2000;
    const testDateRaw = this.getNodeParameter('testDate', 0);

    let checkDay, checkMonth;
    if (testDateRaw) {
      const m = String(testDateRaw).trim().match(/^(\d{1,2})\/(\d{1,2})$/);
      if (!m) throw new Error('Ngày Test phải theo dạng dd/mm, ví dụ 25/12.');
      checkDay = parseInt(m[1], 10);
      checkMonth = parseInt(m[2], 10);
    } else {
      const now = new Date();
      checkDay = now.getDate();
      checkMonth = now.getMonth() + 1;
    }

    const dayKey = todayKey();
    const logData = preventDuplicate && !dryRun ? loadLog() : null;

    const returnData = [];
    let sentCount = 0;
    let errorCount = 0;
    let skippedCount = 0;
    let dryRunCount = 0;
    const sentEntries = [];
    const dryRunEntries = [];
    const accountDisplayMap = new Map();
    accountLabels.forEach((accLabel) => {
      const s = loadSessionFor(accLabel);
      accountDisplayMap.set(accLabel, (s && (s.displayName || s.label)) || accLabel);
    });

    for (const accountLabel of accountLabels) {
      let api;
      try {
        api = await loginFromSession(accountLabel);
      } catch (e) {
        returnData.push({ json: { status: 'error', account: accountLabel, error: 'Không đăng nhập được: ' + (e.message || e) } });
        errorCount++;
        continue;
      }

      let friends;
      try {
        friends = await api.getAllFriends();
      } catch (e) {
        returnData.push({ json: { status: 'error', account: accountLabel, error: 'Không lấy được danh sách bạn bè: ' + (e.message || e) } });
        errorCount++;
        continue;
      }

      const birthdayFriends = friends.filter((f) => {
        if (excludedUserIds.has(f.userId)) return false;
        const dm = parseDayMonthFromSdob(f.sdob);
        return dm && dm.day === checkDay && dm.month === checkMonth;
      });

      for (const f of birthdayFriends) {
        const alreadyGreeted =
          preventDuplicate &&
          !dryRun &&
          logData[dayKey] &&
          logData[dayKey][accountLabel] &&
          logData[dayKey][accountLabel].includes(f.userId);

        if (alreadyGreeted) {
          returnData.push({
            json: { status: 'skipped_duplicate', account: accountLabel, user_id: f.userId, display_name: f.displayName, sdob: f.sdob },
          });
          skippedCount++;
          continue;
        }

        const template = templates[Math.floor(Math.random() * templates.length)];
        const text = template
          .replace(/\{ten\}/gi, f.displayName || f.zaloName || '')
          .replace(/\{gender\}/gi, genderWord(f.gender))
          .replace(/\{now\}/gi, formatNowVn())
          .replace(/\{date\}/gi, formatDateVn());

        if (dryRun) {
          returnData.push({
            json: { status: 'dry_run', account: accountLabel, user_id: f.userId, display_name: f.displayName, sdob: f.sdob, message: text },
          });
          dryRunCount++;
          dryRunEntries.push({ name: f.displayName || f.zaloName || f.userId, accountDisplay: accountDisplayMap.get(accountLabel) });
          continue;
        }

        try {
          const content = buildMessageContent(text, undefined);
          const res = await withTimeout(api.sendMessage(content, f.userId, 0), 45000, 'Send message timed out after 45s.');
          returnData.push({
            json: {
              status: 'sent',
              account: accountLabel,
              user_id: f.userId,
              display_name: f.displayName,
              sdob: f.sdob,
              message: text,
              message_msg_id: res.message ? res.message.msgId : null,
            },
          });
          sentCount++;
          sentEntries.push({ name: f.displayName || f.zaloName || f.userId, accountDisplay: accountDisplayMap.get(accountLabel) });

          // CHI ghi log chong trung khi gui THAT SU thanh cong - truoc day doan nay nam SAU
          // ca try/catch nen chay vo dieu kien, khien 1 lan gui LOI cung bi danh dau "da chuc
          // hom nay" va khong bao gio duoc thu lai o lan chay sau. Chuyen vao day de khop dung
          // voi nhanh thanh cong.
          if (preventDuplicate) {
            if (!logData[dayKey]) logData[dayKey] = {};
            if (!logData[dayKey][accountLabel]) logData[dayKey][accountLabel] = [];
            logData[dayKey][accountLabel].push(f.userId);
          }
        } catch (e) {
          const errJson = { status: 'error', account: accountLabel, user_id: f.userId, display_name: f.displayName, error: e.message || String(e) };
          // Bo sung: neu loi khop voi "bi chan" thi tu dong huy ket ban ngay (theo yeu cau -
          // khong cho phai tiep tuc nam trong danh sach ban be / khong doi ho huy truoc).
          if (autoUnfriendIfBlocked) {
            const bc = await tryAutoUnfriendIfBlocked(api, e, f.userId);
            if (bc.matched) {
              errJson.looks_like_blocked = true;
              errJson.auto_unfriended = bc.unfriended;
              if (!bc.unfriended && bc.unfriendError) errJson.unfriend_error = bc.unfriendError;
            }
          }
          returnData.push({ json: errJson });
          errorCount++;
          // KHONG ghi log chong trung o day - gui that bai thi lan chay sau phai duoc thu lai.
        }

        await sleep(delayMs);
      }
    }

    if (preventDuplicate && !dryRun) {
      pruneOldDates(logData, 3);
      saveLog(logData);
    }

    // Ghi vao nhat ky hoat dong dung chung (de xuat hien trong node Bao Cao & Suc Khoe) -
    // theo dung quy tac chung: moi node Zalo deu phai goi activity.record() truoc khi tra ve.
    activity.record(this, activity.fromBirthdayGreeting(returnData.map((r) => r.json), null));

    // Theo dung nguyen tac "1 luot chay khong bao gio im lang" - luon bao qua Telegram, ke ca Dry Run.
    const SHOW = 25;
    const totalBirthdayFound = sentCount + errorCount + skippedCount + dryRunCount;
    let eventKey, status;
    if (dryRun) {
      eventKey = 'trial';
      status = 'Sẽ chúc ' + dryRunCount + ' người (chưa gửi thật)';
    } else if (totalBirthdayFound === 0) {
      eventKey = 'none';
      status = 'Không có bạn bè sinh nhật hôm nay';
    } else if (sentCount === 0 && errorCount === 0 && skippedCount > 0) {
      eventKey = 'already';
      status = skippedCount + ' người đã được chúc trước đó hôm nay, không gửi gì mới';
    } else if (sentCount === 0 && errorCount > 0) {
      eventKey = 'fail';
      status = 'Không chúc được ai · ' + errorCount + ' lỗi';
    } else if (errorCount > 0) {
      eventKey = 'partial';
      status = 'Đã chúc ' + sentCount + ' người · ' + errorCount + ' lỗi' + (skippedCount ? ' · ' + skippedCount + ' trùng (bỏ qua)' : '');
    } else {
      eventKey = 'ok';
      status = 'Đã chúc ' + sentCount + ' người' + (skippedCount ? ' · ' + skippedCount + ' trùng (bỏ qua)' : '');
    }

    const entriesForDetail = (dryRun ? dryRunEntries : sentEntries).slice(0, SHOW);
    const accountsLabel = accountLabels.map((a) => accountDisplayMap.get(a)).join(' · ');

    const text = buildBirthdayNotice({
      eventKey,
      status,
      accountsLabel,
      workflow,
      entries: entriesForDetail,
    });
    await sendTelegramText(tgs.tg && tgs.tg.token, tgs.tg && tgs.tg.chatId, text);

    return [returnData];
  }
}

module.exports = { ZaloBirthdayGreeting };
