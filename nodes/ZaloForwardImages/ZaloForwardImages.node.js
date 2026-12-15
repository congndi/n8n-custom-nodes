const { loginFromSession } = require('../ZaloPersonal/zaloClient');
const {
  sleep,
  splitList,
  sendMessageSafely,
  accountLabelsMultiProperty,
  multiAccountLoadOptionsMethods,
  friendLoadOptionsMethods,
  groupLoadOptionsMethods,
  sendTelegramText,
  telegramState,
} = require('../ZaloPersonal/zaloHelpers');
const { esc, link, vnClock } = require('../ZaloPersonal/zaloNotice');
const activity = require('../ZaloPersonal/zaloActivity');
const cooldown = require('../ZaloPersonal/forwardCooldown');
const { pathToFileURL } = require('url');

const UTILS_ABS_PATH = '/home/node/.n8n/custom/node_modules/zca-js/dist/utils.js';
const NODE_VERSION = '2.1.0';
const bold = (v) => '<b>' + esc(v) + '</b>';
const FWD_EVENT_ICON = { ok: '✅', partial: '⏳', fail: '❌' };
const FWD_EVENT_TITLE = {
  ok: 'CHUYỂN TIẾP VÀO NHÓM',
  partial: 'CHUYỂN TIẾP VÀO NHÓM · ĐANG DỞ DANG',
  fail: 'CHUYỂN TIẾP VÀO NHÓM · LỖI',
};

async function loadZcaUtils() {
  return import(pathToFileURL(UTILS_ABS_PATH).href);
}

// Luon lay thong tin nhom (ten + trang thai khoa) - dung chung cho ca viec loc nhom khoa
// (neu bat) lan viec hien ten nhom trong bao cao Telegram (neu bat).
async function fetchGroupsInfo(api, groupIds) {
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
  return info;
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

function buildForwardNotice({ eventKey, status, accountLabel, workflow, postId, groupItems, pendingCount, note }) {
  const L = [bold(FWD_EVENT_ICON[eventKey] + ' ZALO · ' + FWD_EVENT_TITLE[eventKey]), ''];
  L.push('👤 ' + bold('Tài khoản:') + ' ' + esc(accountLabel));
  L.push('🌐 ' + bold('Nền tảng:') + ' ' + esc('Zalo'));
  L.push('🔑 ' + bold('Workflow:') + ' ' + link(workflow.name, workflow.url));
  L.push('📌 ' + bold('Trạng thái:') + ' ' + esc(status));
  if (postId) {
    L.push('', '📝 ' + bold('Thông tin bài'));
    L.push('• ID bài (mongo): ' + esc(postId));
  }
  if (groupItems.length) {
    L.push('', '👥 ' + bold('Nhóm (' + groupItems.length + ')') + ':');
    for (const g of groupItems) L.push('• ' + esc(g.name) + ' (' + esc(g.outcome) + ')');
  }
  if (pendingCount > 0) L.push('', '⏭ ' + esc('Còn ' + pendingCount + ' nhóm chưa đăng (sẽ tiếp tục ở lần chạy sau)'));
  L.push('', '⏰ ' + bold('Thời gian:') + ' ' + esc(vnClock(Date.now())));
  if (note) L.push('📄 ' + bold('Ghi chú:') + ' ' + esc(note));
  L.push('🧩 ' + bold('Custom Node version:') + ' ' + esc(NODE_VERSION));
  return L.join('\n');
}

class ZaloForwardImages {
  constructor() {
    this.description = {
      displayName: 'Zalo - Chuyển Tiếp Ảnh Vào Nhóm',
      name: 'zaloForwardImages',
      icon: 'file:zalo.svg',
      group: ['transform'],
      version: 1,
      description: 'Chuyển tiếp 1 album ảnh (lấy từ node Lấy Lịch Sử Chat Nhóm) sang nhóm khác, giữ nguyên ảnh gốc (dùng lại link CDN có sẵn, không tải lại) - dựa trên API /api/group/forward chưa có trong zca-js, tự dựng request. Có thể gửi kèm 1 tin chữ ngay sau ảnh, cho từng nhóm riêng lẻ (không chờ nhóm khác). Có thể bỏ qua các nhóm đã gửi từ lần chạy trước (dùng cho bài đăng dở dang).',
      defaults: { name: 'Zalo - Chuyển Tiếp Ảnh Vào Nhóm' },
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
          displayName: 'Nguồn Ảnh: nhận trực tiếp từ node "Lấy Lịch Sử Chat Nhóm" phía trước (đọc field images + reference_ts của item hiện tại). Cần bản đã nâng cấp (có hd_url/hd_size trong mỗi ảnh).',
          name: 'noticeSource',
          type: 'notice',
          default: '',
        },
        {
          displayName: 'Gửi Cho Nhóm',
          name: 'groupTargetMode',
          type: 'options',
          options: [
            { name: 'Tất Cả Nhóm Đã Tham Gia (tự chia lô)', value: 'all' },
            { name: 'Chọn Trong Danh Sách', value: 'list' },
            { name: 'Theo ID (nhập tay, có thể nhiều)', value: 'manual' },
            { name: 'Theo Tag', value: 'tag' },
          ],
          default: 'manual',
        },
        {
          displayName: 'Chọn Nhóm',
          name: 'groupsList',
          type: 'multiOptions',
          typeOptions: { loadOptionsMethod: 'getGroupsForAccount', loadOptionsDependsOn: ['accountLabels'] },
          default: [],
          displayOptions: { show: { groupTargetMode: ['list'] } },
        },
        {
          displayName: 'Group ID (có thể nhập nhiều, mỗi ID một dòng hoặc cách nhau dấu phẩy)',
          name: 'groupIds',
          type: 'string',
          default: '',
          displayOptions: { show: { groupTargetMode: ['manual'] } },
        },
        {
          displayName: 'Chọn Tag (có thể chọn nhiều, hoặc chọn ★ Tất Cả Tag)',
          name: 'groupForwardTag',
          type: 'multiOptions',
          typeOptions: { loadOptionsMethod: 'getLabelsForAccount', loadOptionsDependsOn: ['accountLabels'] },
          default: [],
          displayOptions: { show: { groupTargetMode: ['tag'] } },
        },
        {
          displayName: 'Số Ngày Chờ Trước Khi Gửi Lại Cho Cùng 1 Nhóm (để trống = không giới hạn)',
          name: 'cooldownDays',
          type: 'number',
          default: '',
          typeOptions: { minValue: 0 },
          description: 'Vd đặt 3: đã chuyển tiếp (bất kỳ nội dung gì) cho nhóm này rồi thì 3 ngày sau mới chuyển tiếp lại được, bất kể từ bài nào. Để trống hoặc 0 = không giới hạn. Độc lập với "Bỏ Qua Nhóm Đã Gửi" ở dưới (đó là để tiếp tục đúng bài đang dở dang).',
        },
        {
          displayName: 'Bỏ Qua Nhóm Đã Gửi (ID, nhiều ID cách nhau dấu phẩy hoặc xuống dòng)',
          name: 'skipGroupIds',
          type: 'string',
          default: '',
          typeOptions: { rows: 2 },
          description: 'Dùng cho bài đăng dở dang: các nhóm trong danh sách này sẽ KHÔNG gửi lại (coi như đã xong từ lần chạy trước). Để trống nếu đây là lần gửi đầu tiên.',
        },
        {
          displayName: 'Bỏ Qua Nhóm Bị Khóa Gửi Tin',
          name: 'skipLockedGroups',
          type: 'boolean',
          default: true,
        },
        {
          displayName: 'Nghỉ Giữa Mỗi Ảnh/Nhóm (ms)',
          name: 'delayMs',
          type: 'number',
          default: 2000,
          description: 'Mỗi ảnh gửi vào mỗi nhóm là 1 lệnh gọi riêng - với N ảnh x M nhóm sẽ có N*M lệnh gọi. Nghỉ giữa mỗi lệnh để tránh gửi dồn dập.',
        },
        {
          displayName: 'Giới Hạn Số Ảnh',
          name: 'useImageLimit',
          type: 'boolean',
          default: false,
          description: 'Bật để chỉ gửi một số lượng ảnh nhất định thay vì toàn bộ ảnh trong album nguồn.',
        },
        {
          displayName: 'Số Lượng Ảnh Tối Đa',
          name: 'maxImageCount',
          type: 'number',
          default: 5,
          typeOptions: { minValue: 1 },
          displayOptions: { show: { useImageLimit: [true] } },
        },
        {
          displayName: 'Chọn Ngẫu Nhiên',
          name: 'randomizeImages',
          type: 'boolean',
          default: true,
          displayOptions: { show: { useImageLimit: [true] } },
          description: 'Bật: chọn ngẫu nhiên đúng số lượng ảnh ở trên trong toàn bộ album. Tắt: lấy theo đúng thứ tự từ đầu album (ảnh đầu tiên trở đi).',
        },
        {
          displayName: 'Chưa xác nhận chắc chắn: width/height trong dữ liệu gốc Zalo trả về luôn là 0 - node gửi tạm 0/0, chưa rõ server có chấp nhận hay cần đo kích thước ảnh thật. Tự kiểm tra kết quả thật.',
          name: 'noticeDims',
          type: 'notice',
          default: '',
        },
        {
          displayName: 'Thêm Văn Bản Sau Ảnh',
          name: 'addTextAfter',
          type: 'boolean',
          default: false,
          description: 'Bật để gửi thêm 1 tin nhắn chữ NGAY SAU KHI gửi xong ảnh CHO TỪNG NHÓM (không chờ các nhóm khác gửi xong). Chữ chỉ được gửi nếu toàn bộ ảnh của đúng nhóm đó đã gửi thành công - giống nguyên tắc "Gửi An Toàn" ở các node khác.',
        },
        {
          displayName: 'Nội Dung Văn Bản',
          name: 'textMessage',
          type: 'string',
          typeOptions: { rows: 3 },
          default: '',
          displayOptions: { show: { addTextAfter: [true] } },
        },
        {
          displayName: 'Nghỉ Trước Khi Gửi Chữ (ms)',
          name: 'textDelayMs',
          type: 'number',
          default: 1000,
          displayOptions: { show: { addTextAfter: [true] } },
          description: 'Khoảng nghỉ giữa ảnh cuối cùng và tin chữ của cùng 1 nhóm, trước khi chuyển sang nhóm tiếp theo.',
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
    const startedAt = Date.now();
    const { loadAllSessions, loadSessionFor } = require('../ZaloPersonal/session');

    const selectedAccounts = this.getNodeParameter('accountLabels', 0);
    if (!selectedAccounts || !selectedAccounts.length) throw new Error('Missing Account.');
    let accountLabels = selectedAccounts.includes('__ALL__')
      ? Object.keys(loadAllSessions())
      : selectedAccounts;
    accountLabels = [...new Set(accountLabels)].filter(Boolean);
    if (!accountLabels.length) throw new Error('No account to run (chưa có tài khoản nào đã lưu).');
    const accountDisplayMap = new Map();
    accountLabels.forEach((accLabel) => {
      const s = loadSessionFor(accLabel);
      accountDisplayMap.set(accLabel, (s && (s.displayName || s.label)) || accLabel);
    });

    const tgs = await telegramState(this, 0);
    const workflow = getWorkflowLink(this);
    const postIdForNotice = this.getNodeParameter('postIdForNotice', 0, '') || '';

    // Khong mac dinh lay item dau tien - input co the co nhieu item (vd lich su nhom co
    // nhieu tin tu-gui gan day khop bo loc), chi dung dung item NAO CO anh.
    const allInputItems = this.getInputData();
    const inputItem = allInputItems.find((it) => it.json && Array.isArray(it.json.images) && it.json.images.length) || allInputItems[0];
    let images = (inputItem && inputItem.json && inputItem.json.images) || [];
    const referenceTs = inputItem && inputItem.json && inputItem.json.reference_ts;
    if (!images.length) throw new Error('No images found in any input item (field "images" is empty or missing in all ' + allInputItems.length + ' item(s)).');
    if (!referenceTs) throw new Error('Missing "reference_ts" in input item.');

    const useImageLimit = this.getNodeParameter('useImageLimit', 0);
    if (useImageLimit) {
      const maxImageCount = this.getNodeParameter('maxImageCount', 0) || 5;
      const randomizeImages = this.getNodeParameter('randomizeImages', 0);
      if (maxImageCount < images.length) {
        if (randomizeImages) {
          const shuffled = [...images];
          for (let i = shuffled.length - 1; i > 0; i--) {
            const j = Math.floor(Math.random() * (i + 1));
            [shuffled[i], shuffled[j]] = [shuffled[j], shuffled[i]];
          }
          images = shuffled.slice(0, maxImageCount);
        } else {
          images = images.slice(0, maxImageCount);
        }
      }
    }

    const groupTargetMode = this.getNodeParameter('groupTargetMode', 0);
    const skipGroupIds = new Set(splitList(this.getNodeParameter('skipGroupIds', 0, '')));
    const skipLockedGroups = this.getNodeParameter('skipLockedGroups', 0);
    const delayMs = this.getNodeParameter('delayMs', 0) || 2000;
    const addTextAfter = this.getNodeParameter('addTextAfter', 0);
    const textMessage = addTextAfter ? this.getNodeParameter('textMessage', 0) : '';
    const textDelayMs = addTextAfter ? (this.getNodeParameter('textDelayMs', 0) || 1000) : 0;

    const returnData = [];
    const groupReportItems = [];

    const cooldownDays = Number(this.getNodeParameter('cooldownDays', 0, '')) || 0;
    const cooldownData = cooldownDays ? cooldown.loadCooldown('group') : null;
    const cooldownNow = Date.now();
    let skippedCooldownCount = 0;

    for (const accountLabel of accountLabels) {
    try {
    const api = await loginFromSession(accountLabel);
    const ctx = api.ctx || (api.listener && api.listener.ctx);
    if (!ctx || !ctx.secretKey) throw new Error('Could not access internal session context (ctx.secretKey).');
    const utils = await loadZcaUtils();

    const serviceHost = (ctx.zpwServiceMap && ctx.zpwServiceMap.file && ctx.zpwServiceMap.file[0])
      || (api.zpwServiceMap && api.zpwServiceMap.file && api.zpwServiceMap.file[0]);
    if (!serviceHost) throw new Error('Could not find "file" service host in zpwServiceMap.');

    let targets;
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

    // Bo qua cac nhom da gui tu lan chay truoc (bai dang do dang)
    if (skipGroupIds.size) targets = targets.filter((g) => !skipGroupIds.has(String(g)));

    if (cooldownDays) {
      const before = targets.length;
      targets = targets.filter((g) => !cooldown.isInCooldown(cooldownData, accountLabel, String(g), cooldownDays, cooldownNow));
      skippedCooldownCount += before - targets.length;
    }

    const needGroupInfo = skipLockedGroups || tgs.tg;
    const groupInfoMap = needGroupInfo ? await fetchGroupsInfo(api, targets) : {};

    if (skipLockedGroups) {
      const allowed = [];
      const skipped = [];
      for (const gid of targets) {
        const g = groupInfoMap[gid];
        const locked = g && g.setting && g.setting.lockSendMsg === 1;
        if (locked) skipped.push({ group_id: gid, group_name: g.name });
        else allowed.push(gid);
      }
      if (skipped.length) {
        returnData.push({
          json: {
            status: 'skipped_locked_groups',
            account: accountLabel,
            skipped_count: skipped.length,
            skipped_groups: skipped,
            note: 'Cac nhom nay dang khoa gui tin (lockSendMsg=1), da tu dong bo qua truoc khi gui.',
          },
        });
      }
      targets = allowed;
    }

    if (!targets.length) {
      returnData.push({ json: { status: 'ok', account: accountLabel, note: 'Khong con nhom nao can gui (da gui du tu lan chay truoc, hoac khong co nhom hop le).' } });
    } else {
      for (const groupId of targets) {
        const groupLayoutId = Date.now();
        let allImagesOk = true;

        for (let i = 0; i < images.length; i++) {
          const img = images[i];
          const clientId = String(Date.now());

          const reference = {
            id: String(img.msg_id),
            ts: Number(referenceTs),
            logSrcType: 2,
            fwLvl: 1,
            rootMsgRef: { id: String(img.msg_id), ts: Number(referenceTs), logSrcType: 2 },
          };

          const msgInfo = {
            title: '',
            oriUrl: img.href,
            thumbUrl: img.thumb,
            hdUrl: img.hd_url,
            width: 0,
            height: 0,
            properties: null,
            hdSize: img.hd_size,
            isGroupLayout: 1,
            groupLayoutId,
            totalItemInGroup: images.length,
            idInGroup: i,
            clientId,
            normalUrl: '',
            reference: JSON.stringify({ type: 3, data: JSON.stringify(reference) }),
          };

          const decorLog = {
            fw: {
              pmsg: { st: 2, ts: Number(referenceTs), id: String(img.msg_id) },
              rmsg: { st: 2, ts: Number(referenceTs), id: String(img.msg_id) },
              fwLvl: 1,
            },
          };

          const payload = {
            grid: groupId,
            visibility: 0,
            extMsgProp: JSON.stringify({ groupMediaMsg: { groupLayoutId } }),
            ttl: 0,
            zsource: 704,
            msgType: 2,
            clientId,
            msgInfo: JSON.stringify(msgInfo),
            decorLog: JSON.stringify(decorLog),
          };

          try {
            const url = utils.makeURL(ctx, serviceHost + '/api/group/forward', { nretry: 0 });
            const encryptedParams = utils.encodeAES(ctx.secretKey, JSON.stringify(payload));
            if (!encryptedParams) throw new Error('Failed to encrypt request params.');

            const response = await utils.request(ctx, url, {
              method: 'POST',
              body: new URLSearchParams({ params: encryptedParams }),
            });

            const rawJson = await response.json();
            let outer = rawJson.data;
            if (typeof outer === 'string') {
              const decoded = utils.decodeAES(ctx.secretKey, outer);
              if (!decoded) throw new Error('Failed to decrypt response.');
              outer = JSON.parse(decoded);
            }
            if (rawJson.error_code !== 0) {
              throw new Error('Zalo tu choi yeu cau: error_code=' + rawJson.error_code + ', error_message="' + rawJson.error_message + '".');
            }

            returnData.push({
              json: {
                status: 'forwarded',
                account: accountLabel,
                group_id: groupId,
                image_index: i,
                msg_id: outer && outer.msgId ? outer.msgId : null,
                source_msg_id: img.msg_id,
              },
            });
          } catch (e) {
            allImagesOk = false;
            returnData.push({
              json: {
                status: 'error',
                account: accountLabel,
                group_id: groupId,
                image_index: i,
                source_msg_id: img.msg_id,
                error: e.message || String(e),
              },
            });
          }

          await sleep(delayMs);
        }

        let groupFullyDone = allImagesOk;
        let groupOutcomeLabel = allImagesOk ? 'đã đăng' : 'lỗi: gửi ảnh thất bại';

        if (addTextAfter) {
          await sleep(textDelayMs);
          if (!allImagesOk) {
            returnData.push({
              json: {
                status: 'text_skipped',
                account: accountLabel,
                group_id: groupId,
                reason: 'Anh cua nhom nay co loi nen khong gui chu (giong nguyen tac Gui An Toan).',
              },
            });
          } else if (!textMessage) {
            returnData.push({ json: { status: 'text_skipped', account: accountLabel, group_id: groupId, reason: 'Noi dung van ban dang trong.' } });
          } else {
            try {
              const result = await sendMessageSafely(api, {
                message: textMessage,
                attachment: undefined,
                threadId: groupId,
                threadType: 1,
                safeSendMode: false,
              });
              returnData.push({
                json: {
                  status: result.ok ? 'text_sent' : 'text_error',
                  account: accountLabel,
                  group_id: groupId,
                  message_msg_id: result.messageMsgId,
                  chi_tiet: { raw_responses: result.rawResponses },
                  error: result.error,
                },
              });
              if (!result.ok) {
                groupFullyDone = false;
                groupOutcomeLabel = 'lỗi: gửi chữ thất bại';
              }
            } catch (e) {
              returnData.push({ json: { status: 'text_error', account: accountLabel, group_id: groupId, error: e.message || String(e) } });
              groupFullyDone = false;
              groupOutcomeLabel = 'lỗi: gửi chữ thất bại';
            }
          }
        }

        if (groupFullyDone && cooldownDays) cooldown.markSent(cooldownData, accountLabel, String(groupId), cooldownNow);
        const gName = (groupInfoMap[groupId] && groupInfoMap[groupId].name) || groupId;
        groupReportItems.push({ name: gName, outcome: groupOutcomeLabel, done: groupFullyDone, groupId, account: accountLabel });
      }
    }
    } catch (e) {
      returnData.push({ json: { status: 'error', account: accountLabel, error: e.message || String(e) } });
    }
    }

    // ---- Bao cao Telegram (Khuon B) ----
    const runSeconds = Math.round((Date.now() - startedAt) / 1000);
    const doneThisRun = groupReportItems.filter((g) => g.done);
    const pendingCount = groupReportItems.length - doneThisRun.length;

    let eventKey, status;
    if (!groupReportItems.length) {
      eventKey = 'ok';
      status = 'Không còn nhóm nào cần gửi (đã đăng đủ từ trước)';
    } else if (doneThisRun.length === 0) {
      eventKey = 'fail';
      status = 'Không đăng được nhóm nào · ' + pendingCount + ' lỗi';
    } else if (pendingCount === 0) {
      eventKey = 'ok';
      status = (skipGroupIds.size ? 'Đã đăng xong thêm ' : 'Đã đăng xong ') + doneThisRun.length + ' nhóm - bài hoàn tất';
    } else {
      eventKey = 'partial';
      status = (skipGroupIds.size ? 'Đã đăng thêm ' : 'Đã đăng ') + doneThisRun.length + ' nhóm · còn ' + pendingCount + ' nhóm - bài CHƯA xong';
    }

    const noteParts = [];
    if (eventKey === 'partial') noteParts.push('Dữ liệu tạm (ảnh/msg nguồn) vẫn giữ lại cho lần chạy sau');
    noteParts.push('Chạy ' + runSeconds + ' giây');

    if (tgs.tg) {
      const accountsLabel = accountLabels.map((a) => accountDisplayMap.get(a)).join(' · ');
      const text = buildForwardNotice({
        eventKey, status, accountLabel: accountsLabel, workflow, postId: postIdForNotice,
        groupItems: groupReportItems.map((g) => ({ name: g.name, outcome: g.outcome })),
        pendingCount, note: noteParts.join(' · '),
      });
      await sendTelegramText(tgs.tg.token, tgs.tg.chatId, text);
    }

    // Dong tong ket rieng de node sau (vd "Tong Hop") doc thang, khong phai tu tinh lai logic
    // "nhom nao da xong that su" (anh VA chu deu OK) tu cac dong rai rac o tren.
    returnData.push({
      json: {
        status: 'forward_summary',
        all_done: pendingCount === 0,
        done_group_ids: doneThisRun.map((g) => g.groupId),
        pending_group_ids: groupReportItems.filter((g) => !g.done).map((g) => g.groupId),
      },
    });

    if (cooldownDays) cooldown.saveCooldown('group', cooldownData);
    if (skippedCooldownCount) returnData.push({ json: { status: 'skipped_cooldown_summary', skipped_count: skippedCooldownCount, cooldown_days: cooldownDays } });

    activity.record(this, activity.fromForwardImages(returnData.map((r) => r.json)));

    return [returnData];
  }
}

module.exports = { ZaloForwardImages };
