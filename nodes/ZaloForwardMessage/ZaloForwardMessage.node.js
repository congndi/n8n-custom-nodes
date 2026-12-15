const { loginFromSession } = require('../ZaloPersonal/zaloClient');
const {
  withTimeout,
  sleep,
  splitList,
  accountLabelsMultiProperty,
  multiAccountLoadOptionsMethods,
  friendLoadOptionsMethods,
  groupLoadOptionsMethods,
  resolveFriendTargets,
  chunkArray,
  sendTelegramText,
  telegramState,
} = require('../ZaloPersonal/zaloHelpers');
const { esc, link, vnClock } = require('../ZaloPersonal/zaloNotice');
const activity = require('../ZaloPersonal/zaloActivity');
const cooldown = require('../ZaloPersonal/forwardCooldown');
const nodeStore = require('../ZaloPersonal/nodeStore');

const COOLDOWN_NS = 'forward_message_cooldown';
const DAY_MS = 86400000;

const MAX_PER_CALL = 100; // Xac nhan thuc te tu giao dien chinh thuc Zalo Web (hop thoai "Chia se" hien "Da chon: X/100").
const NODE_VERSION = '2.1.0';
const bold = (v) => '<b>' + esc(v) + '</b>';
const FWDMSG_EVENT_ICON = { ok: '✅', partial: '⚠️', fail: '❌', none: 'ℹ️' };
const FWDMSG_EVENT_TITLE = {
  ok: 'CHUYỂN TIẾP HÀNG LOẠT',
  partial: 'CHUYỂN TIẾP HÀNG LOẠT · CÓ LỖI',
  fail: 'CHUYỂN TIẾP HÀNG LOẠT · LỖI',
  none: 'CHUYỂN TIẾP HÀNG LOẠT · KHÔNG CÓ AI',
};

async function filterOutLockedGroups(api, groupIds) {
  const info = {};
  const chunkSize = 30;
  for (let i = 0; i < groupIds.length; i += chunkSize) {
    const chunk = groupIds.slice(i, i + chunkSize);
    try {
      const res = await api.getGroupInfo(chunk);
      Object.assign(info, res.gridInfoMap || {});
    } catch (e) {}
    if (i + chunkSize < groupIds.length) await sleep(400);
  }
  const allowed = [];
  const skipped = [];
  for (const gid of groupIds) {
    const g = info[gid];
    const locked = g && g.setting && g.setting.lockSendMsg === 1;
    if (locked) {
      skipped.push({ group_id: gid, group_name: g.name });
    } else {
      allowed.push(gid);
    }
  }
  return { allowed, skipped };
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

function buildFwdMsgNotice({ eventKey, status, accountsLabel, workflow, postId, note }) {
  const L = [bold(FWDMSG_EVENT_ICON[eventKey] + ' ZALO · ' + FWDMSG_EVENT_TITLE[eventKey]), ''];
  L.push('👤 ' + bold('Tài khoản:') + ' ' + esc(accountsLabel));
  L.push('🌐 ' + bold('Nền tảng:') + ' ' + esc('Zalo'));
  L.push('🔑 ' + bold('Workflow:') + ' ' + link(workflow.name, workflow.url));
  L.push('📌 ' + bold('Trạng thái:') + ' ' + esc(status));
  if (postId) {
    L.push('', '📝 ' + bold('Thông tin bài'));
    L.push('• ID bài (mongo): ' + esc(postId));
  }
  L.push('', '⏰ ' + bold('Thời gian:') + ' ' + esc(vnClock(Date.now())));
  if (note) L.push('📄 ' + bold('Ghi chú:') + ' ' + esc(note));
  L.push('🧩 ' + bold('Custom Node version:') + ' ' + esc(NODE_VERSION));
  return L.join('\n');
}

class ZaloForwardMessage {
  constructor() {
    this.description = {
      displayName: 'Zalo - Chuyển Tiếp Hàng Loạt',
      name: 'zaloForwardMessage',
      icon: 'file:zalo.svg',
      group: ['transform'],
      version: 1,
      description: 'Chuyển tiếp (forward) 1 tin nhắn tới nhiều cá nhân hoặc nhóm cùng lúc, tối đa 100/lần, qua zca-js. Chạy được cho nhiều tài khoản cùng lúc.',
      defaults: { name: 'Zalo - Chuyển Tiếp Hàng Loạt' },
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
          displayName: 'Gửi Tới',
          name: 'targetType',
          type: 'options',
          noDataExpression: true,
          options: [
            { name: 'Cá Nhân (Bạn Bè)', value: 'user' },
            { name: 'Nhóm', value: 'group' },
          ],
          default: 'user',
        },
        {
          displayName: 'Gửi Cho',
          name: 'userTargetMode',
          type: 'options',
          options: [
            { name: 'Chỉ Định Bạn Bè (tối đa 100)', value: 'manual' },
            { name: 'Tất Cả Bạn Bè (tự chia lô 100/lần)', value: 'all' },
            { name: 'Theo Tag (tự chia lô 100/lần)', value: 'tag' },
          ],
          default: 'manual',
          displayOptions: { show: { targetType: ['user'] } },
        },
        {
          displayName: 'Chọn Bạn Bè (tối đa 100)',
          name: 'friendsForward',
          type: 'multiOptions',
          typeOptions: { loadOptionsMethod: 'getFriendsForAccount', loadOptionsDependsOn: ['accountLabels'] },
          default: [],
          displayOptions: { show: { targetType: ['user'], userTargetMode: ['manual'] } },
        },
        {
          displayName: 'Chọn Tag (có thể chọn nhiều, hoặc chọn ★ Tất Cả Tag)',
          name: 'forwardTag',
          type: 'multiOptions',
          typeOptions: { loadOptionsMethod: 'getLabelsForAccount', loadOptionsDependsOn: ['accountLabels'] },
          default: [],
          displayOptions: { show: { targetType: ['user'], userTargetMode: ['tag'] } },
        },
        {
          displayName: 'Chờ Tối Thiểu Giữa 2 Lần Gửi Cho Cùng 1 Người (ngày, 0 = không giới hạn)',
          name: 'cooldownDays',
          type: 'number',
          default: 0,
          typeOptions: { minValue: 0 },
          displayOptions: { show: { targetType: ['user'] } },
          description: 'Nếu người đó đã nhận 1 tin chuyển tiếp (từ node này) trong vòng số ngày này, sẽ tự bỏ qua, không gửi lại. Tự nhớ theo từng tài khoản gửi (tài khoản khác gửi cho cùng người đó không bị ảnh hưởng). Để 0 = không giới hạn (gửi mỗi lần chạy, như trước).',
        },
        {
          displayName: 'Gửi Cho Nhóm',
          name: 'groupTargetMode',
          type: 'options',
          options: [
            { name: 'Tất Cả Nhóm Đã Tham Gia (tự chia lô 100/lần)', value: 'all' },
            { name: 'Chọn Trong Danh Sách (tối đa 100)', value: 'list' },
            { name: 'Theo ID (nhập tay, có thể nhiều ID)', value: 'manual' },
            { name: 'Theo Tag (tự chia lô 100/lần)', value: 'tag' },
          ],
          default: 'manual',
          displayOptions: { show: { targetType: ['group'] } },
        },
        {
          displayName: 'Chọn Nhóm (tối đa 100)',
          name: 'groupsList',
          type: 'multiOptions',
          typeOptions: { loadOptionsMethod: 'getGroupsForAccount', loadOptionsDependsOn: ['accountLabels'] },
          default: [],
          displayOptions: { show: { targetType: ['group'], groupTargetMode: ['list'] } },
        },
        {
          displayName: 'Group ID (có thể nhập nhiều, mỗi ID một dòng hoặc cách nhau dấu phẩy - tự chia lô 100/lần)',
          name: 'groupIds',
          type: 'string',
          default: '',
          displayOptions: { show: { targetType: ['group'], groupTargetMode: ['manual'] } },
        },
        {
          displayName: 'Chọn Tag (có thể chọn nhiều, hoặc chọn ★ Tất Cả Tag)',
          name: 'groupForwardTag',
          type: 'multiOptions',
          typeOptions: { loadOptionsMethod: 'getLabelsForAccount', loadOptionsDependsOn: ['accountLabels'] },
          default: [],
          displayOptions: { show: { targetType: ['group'], groupTargetMode: ['tag'] } },
        },
        {
          displayName: 'Bỏ Qua Nhóm Bị Khóa Gửi Tin',
          name: 'skipLockedGroups',
          type: 'boolean',
          default: true,
          description: 'Tự kiểm tra cờ "lockSendMsg" của từng nhóm, loại bỏ nhóm đang khóa gửi tin trước khi gửi. Đây là giả thuyết hợp lý (chưa xác nhận 100% khớp với cách Zalo Web tự ẩn vài nhóm trong hộp thoại Chia Sẻ) - tự đối chiếu kết quả thật để kiểm chứng.',
          displayOptions: { show: { targetType: ['group'] } },
        },
        {
          displayName: 'Nghỉ Giữa Mỗi Lô 100 Người/Nhóm (giây)',
          name: 'batchDelaySec',
          type: 'number',
          default: 5,
          description: 'Chỉ áp dụng khi gửi nhiều hơn 1 lô 100. Hiện luôn (kể cả khi không dùng tới) để tránh lỗi "Could not get parameter" do n8n ghép nhiều điều kiện trong displayOptions.hide theo OR thay vì AND.',
        },
        {
          displayName: 'Nội Dung Tin Nhắn (bắt buộc, chỉ text thuần)',
          name: 'message',
          type: 'string',
          typeOptions: { rows: 3 },
          default: '',
        },
        {
          displayName: 'Chuyển Tiếp Kèm Tin Nhắn Gốc (giữ nguyên ảnh/đính kèm gốc)',
          name: 'useReference',
          type: 'boolean',
          default: false,
          description: 'Bật nếu muốn chuyển tiếp đúng một tin nhắn đã có sẵn (kể cả ảnh) thay vì chỉ gửi chữ mới. Lấy msgId/ts từ node Trigger khi tin nhắn đó tới.',
        },
        {
          displayName: 'Message ID Gốc (msgId)',
          name: 'referenceId',
          type: 'string',
          default: '',
          displayOptions: { show: { useReference: [true] } },
        },
        {
          displayName: 'Timestamp Gốc (ts)',
          name: 'referenceTs',
          type: 'string',
          default: '',
          displayOptions: { show: { useReference: [true] } },
        },
        {
          displayName: 'fwLvl (chưa xác nhận - thử 1, tự kiểm tra kết quả thật)',
          name: 'referenceFwLvl',
          type: 'number',
          default: 1,
          displayOptions: { show: { useReference: [true] } },
        },
        {
          displayName: 'logSrcType (gia tri that bat tu chat.zalo.me khi tin goc tu nhom la 2 - tu kiem tra neu nguon khac)',
          name: 'referenceLogSrcType',
          type: 'number',
          default: 2,
          displayOptions: { show: { useReference: [true] } },
        },
        {
          displayName: 'Chuyển tiếp chỉ gửi được text thuần qua tham số message - KHÔNG hỗ trợ styles hay đính kèm mới. Muốn giữ nguyên ảnh gốc, bật "Chuyển Tiếp Kèm Tin Nhắn Gốc" và điền đúng msgId/ts lấy từ Trigger.',
          name: 'noticeLimit',
          type: 'notice',
          default: '',
        },
        {
          displayName: 'Số Ngày Chờ Trước Khi Gửi Lại Cho Cùng 1 Người/Nhóm (để trống = không giới hạn)',
          name: 'cooldownDays',
          type: 'number',
          default: '',
          typeOptions: { minValue: 0 },
          description: 'Vd đặt 3: đã chuyển tiếp (bất kỳ nội dung gì) cho người/nhóm này rồi thì 3 ngày sau mới chuyển tiếp lại được, bất kể từ bài nào. Để trống hoặc 0 = không giới hạn. Độc lập với "Bỏ Qua UID Đã Gửi" ở dưới (đó là để tiếp tục đúng bài đang dở dang).',
        },
        {
          displayName: 'Bỏ Qua UID Đã Gửi (nhiều UID cách nhau dấu phẩy hoặc xuống dòng)',
          name: 'skipTargetIds',
          type: 'string',
          default: '',
          typeOptions: { rows: 2 },
          description: 'Dùng cho bài đăng dở dang: các UID/Group ID trong danh sách này sẽ KHÔNG gửi lại. Chỉ đánh dấu "đã gửi" cho những lô KHÔNG có ai thất bại (chưa xác định được đúng ai thất bại trong 1 lô có lỗi 1 phần) - để trống nếu đây là lần gửi đầu tiên.',
        },
        {
          displayName: 'ID Bài (hiển thị trong thông báo Telegram, để trống nếu không cần)',
          name: 'postIdForNotice',
          type: 'string',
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

    this.methods = {
      loadOptions: {
        ...multiAccountLoadOptionsMethods(),
        ...friendLoadOptionsMethods(loginFromSession),
        ...groupLoadOptionsMethods(loginFromSession),
      },
    };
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

    const targetType = this.getNodeParameter('targetType', 0);
    const message = this.getNodeParameter('message', 0);
    if (!message) throw new Error('Missing message content (required even when forwarding an attachment).');

    const useReference = this.getNodeParameter('useReference', 0);
    let reference;
    if (useReference) {
      const referenceId = this.getNodeParameter('referenceId', 0);
      const referenceTs = this.getNodeParameter('referenceTs', 0);
      if (!referenceId || !referenceTs) throw new Error('Missing original Message ID or Timestamp for reference-based forward.');
      const refLogSrcType = this.getNodeParameter('referenceLogSrcType', 0);
      reference = {
        id: String(referenceId),
        ts: Number(referenceTs),
        logSrcType: refLogSrcType,
        fwLvl: this.getNodeParameter('referenceFwLvl', 0),
        rootMsgRef: {
          id: String(referenceId),
          ts: Number(referenceTs),
          logSrcType: refLogSrcType,
        },
      };
    }
    const payload = { message, reference };
    const postIdForNotice = this.getNodeParameter('postIdForNotice', 0, '') || '';
    const batchDelaySec = this.getNodeParameter('batchDelaySec', 0) || 5;

    const accountDisplayMap = new Map();
    accountLabels.forEach((accLabel) => {
      const s = loadSessionFor(accLabel);
      accountDisplayMap.set(accLabel, (s && (s.displayName || s.label)) || accLabel);
    });

    const skipTargetIds = new Set(splitList(this.getNodeParameter('skipTargetIds', 0, '')));
    const cooldownDays = Number(this.getNodeParameter('cooldownDays', 0, '')) || 0;
    const cooldownData = cooldownDays ? cooldown.loadCooldown('personal') : null;
    const now = Date.now();
    const returnData = [];
    let totalTargets = 0;
    let totalSuccess = 0;
    let totalFail = 0;
    let anyError = false;
    let skippedCooldownCount = 0;
    const systemErrorNotes = [];
    const doneTargetIds = [];

    for (const accountLabel of accountLabels) {
      let api;
      try {
        api = await loginFromSession(accountLabel);
      } catch (e) {
        returnData.push({ json: { status: 'error', account: accountLabel, error: 'Không đăng nhập được: ' + (e.message || e) } });
        anyError = true;
        systemErrorNotes.push(accountDisplayMap.get(accountLabel) + ': không đăng nhập được');
        continue;
      }

      let targets;
      let zaloType;

      try {
        if (targetType === 'user') {
          const userTargetMode = this.getNodeParameter('userTargetMode', 0);
          zaloType = 0;
          if (userTargetMode === 'manual') {
            targets = this.getNodeParameter('friendsForward', 0) || [];
            if (!targets.length) throw new Error('No friends selected to forward to.');
            if (targets.length > MAX_PER_CALL) throw new Error('Forward supports at most ' + MAX_PER_CALL + ' recipients at a time.');
          } else {
            targets = await resolveFriendTargets(this, api, userTargetMode, null, 'forwardTag');
          }
        } else {
          zaloType = 1;
          const groupTargetMode = this.getNodeParameter('groupTargetMode', 0);
          const skipLockedGroups = this.getNodeParameter('skipLockedGroups', 0);

          if (groupTargetMode === 'list') {
            targets = this.getNodeParameter('groupsList', 0) || [];
          } else if (groupTargetMode === 'all') {
            const all = await api.getAllGroups();
            targets = Object.keys(all.gridVerMap || {});
          } else if (groupTargetMode === 'tag') {
            const labelIds = this.getNodeParameter('groupForwardTag', 0) || [];
            if (!labelIds.length) throw new Error('Missing selected tag.');
            const groupsRes = await api.getAllGroups();
            const groupIdSet = new Set(Object.keys(groupsRes.gridVerMap || {}));
            if (labelIds.includes('__ALL__')) {
              targets = [...groupIdSet];
            } else {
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
              targets = [...unionIds];
            }
            if (!targets.length) throw new Error('No groups found with this tag.');
          } else {
            targets = splitList(this.getNodeParameter('groupIds', 0));
            if (!targets.length) throw new Error('Missing Group ID.');
          }

          if (skipLockedGroups) {
            const { allowed, skipped } = await filterOutLockedGroups(api, targets);
            if (skipped.length) {
              returnData.push({
                json: {
                  status: 'skipped_locked_groups', account: accountLabel,
                  skipped_count: skipped.length, skipped_groups: skipped,
                  note: 'Cac nhom nay dang khoa gui tin (lockSendMsg=1), da tu dong bo qua truoc khi gui.',
                },
              });
            }
            targets = allowed;
            if (!targets.length) throw new Error('All candidate groups are locked for sending (lockSendMsg) - nothing to forward to.');
          }
        }
      } catch (e) {
        returnData.push({ json: { status: 'error', account: accountLabel, error: e.message || String(e) } });
        anyError = true;
        systemErrorNotes.push(accountDisplayMap.get(accountLabel) + ': ' + (e.message || String(e)));
        continue;
      }

      if (skipTargetIds.size) targets = targets.filter((t) => !skipTargetIds.has(String(t)));
      if (cooldownDays) {
        const before = targets.length;
        targets = targets.filter((t) => !cooldown.isInCooldown(cooldownData, accountLabel, String(t), cooldownDays, now));
        skippedCooldownCount += before - targets.length;
      }
      totalTargets += targets.length;
      if (!targets.length) continue;
      const batches = chunkArray(targets, MAX_PER_CALL);
      for (let i = 0; i < batches.length; i++) {
        try {
          const res = await withTimeout(api.forwardMessage(payload, batches[i], zaloType), 45000, 'Forward timed out after 45s.');
          // success/fail cua forwardMessage() KHONG phai danh sach tung nguoi - da xac nhan
          // bang du lieu that: chi co 1 phan tu trong success du gui cho 7 nguoi (gui ca lo
          // thanh 1 tin). So nguoi thanh cong = so nguoi trong lo TRU so nguoi that bai that su.
          const failCount = (res.fail || []).length;
          const successCount = batches[i].length - failCount;
          totalSuccess += successCount;
          totalFail += failCount;
          // Chi danh dau "da gui" (dung cho chong trung lan sau) khi CA LO khong co ai that
          // bai - chua biet chac chan DUNG ai trong so nguoi that bai (chua co du lieu that
          // cho truong hop nay), nen khi co fail > 0 tam thoi KHONG danh dau ai trong lo do.
          if (failCount === 0) {
            doneTargetIds.push(...batches[i]);
            if (cooldownDays) for (const t of batches[i]) cooldown.markSent(cooldownData, accountLabel, String(t), now);
          }
          returnData.push({
            json: {
              status: 'forwarded', account: accountLabel,
              targets_count: batches[i].length, success_count: successCount, fail_count: failCount,
              chi_tiet: { batch_index: i + 1, total_batches: batches.length, raw_response: res },
            },
          });
        } catch (e) {
          anyError = true;
          totalFail += batches[i].length;
          systemErrorNotes.push(accountDisplayMap.get(accountLabel) + ': lỗi lô ' + (i + 1) + '/' + batches.length);
          returnData.push({
            json: {
              status: 'error', account: accountLabel,
              batch_index: i + 1, total_batches: batches.length,
              error: e.message || String(e),
              error_code: (e && typeof e.code !== 'undefined') ? e.code : null,
            },
          });
        }
        if (i < batches.length - 1) await sleep(batchDelaySec * 1000);
      }
    }

    if (!returnData.length) {
      returnData.push({ json: { status: 'ok', note: 'Khong co nguoi/nhom nao de chuyen tiep.' } });
    }

    const tgs = await telegramState(this, 0);
    if (tgs.tg) {
      const workflow = getWorkflowLink(this);
      const accountsLabel = accountLabels.map((a) => accountDisplayMap.get(a)).join(' · ');
      let eventKey, status;
      if (totalTargets === 0 && !anyError) {
        eventKey = 'none';
        status = 'Không có ai để chuyển tiếp';
      } else if (totalSuccess === 0 && (anyError || totalFail > 0)) {
        eventKey = 'fail';
        status = 'Không chuyển tiếp được ai' + (totalFail ? ' · ' + totalFail + ' thất bại' : '');
      } else if (anyError || totalFail > 0) {
        eventKey = 'partial';
        status = 'Đã chuyển tiếp ' + totalSuccess + ' · ' + totalFail + ' thất bại';
      } else {
        eventKey = 'ok';
        status = 'Đã chuyển tiếp ' + totalSuccess + ' người/nhóm';
      }
      const text = buildFwdMsgNotice({
        eventKey, status, accountsLabel, workflow, postId: postIdForNotice,
        note: systemErrorNotes.length ? systemErrorNotes.slice(0, 5).join(' · ') : null,
      });
      await sendTelegramText(tgs.tg.token, tgs.tg.chatId, text);
    }

    // Dong tong ket rieng de node sau (vd "Tong Hop") doc thang danh sach da gui chac chan
    // (chi gom cac lo KHONG co ai that bai).
    returnData.push({
      json: {
        status: 'forward_message_summary',
        all_done: totalFail === 0 && !anyError,
        done_target_ids: [...new Set(doneTargetIds)],
      },
    });

    if (cooldownDays) cooldown.saveCooldown('personal', cooldownData);

    if (skippedCooldownCount) returnData.push({ json: { status: 'skipped_cooldown_summary', skipped_count: skippedCooldownCount, cooldown_days: cooldownDays } });

    activity.record(this, activity.fromForwardMessageBatch(returnData.map((r) => r.json)));

    return [returnData];
  }
}

module.exports = { ZaloForwardMessage };
