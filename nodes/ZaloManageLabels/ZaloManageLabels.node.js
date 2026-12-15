const { loginFromSession } = require('../ZaloPersonal/zaloClient');
const {
  splitList,
  accountLabelsMultiProperty,
  multiAccountLoadOptionsMethods,
  friendLoadOptionsMethods,
  groupLoadOptionsMethods,
  sendTelegramText,
  telegramState,
} = require('../ZaloPersonal/zaloHelpers');
const { esc, link, vnClock } = require('../ZaloPersonal/zaloNotice');

const EMOJI_PRESETS = ['⛳', '⭐', '🔥', '❤️', '💼', '🎯', '💰', '👨‍👩‍👧‍👦', '🏆', '📌', '✅', '⚠️', '🎉'];
const NODE_VERSION = '2.1.0';
const bold = (v) => '<b>' + esc(v) + '</b>';
const TAG_EVENT_ICON = { ok: '✅', partial: '⚠️', fail: '❌' };
const TAG_EVENT_TITLE = {
  ok: 'QUẢN LÝ TAG', partial: 'QUẢN LÝ TAG · CÓ LỖI', fail: 'QUẢN LÝ TAG · LỖI',
};

function emojiOptions() {
  return [
    { name: '(Không có emoji)', value: '' },
    ...EMOJI_PRESETS.map((e) => ({ name: e, value: e })),
    { name: 'Tuỳ Chỉnh (gõ tay)', value: 'custom' },
  ];
}

async function getCurrentLabels(api) {
  const res = await api.getLabels();
  return { labelData: res.labelData || [], version: res.version };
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

function buildTagNotice({ eventKey, status, accountsLabel, workflow, entries, note }) {
  const L = [bold(TAG_EVENT_ICON[eventKey] + ' ZALO · ' + TAG_EVENT_TITLE[eventKey]), ''];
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

class ZaloManageLabels {
  constructor() {
    this.description = {
      displayName: 'Zalo - Quản Lý Tag',
      name: 'zaloManageLabels',
      icon: 'file:zalo.svg',
      group: ['transform'],
      version: 1,
      description: 'Quản lý tag (nhãn) Zalo: xem, tạo, sửa, thêm/gỡ người-nhóm khỏi tag, qua zca-js. Chạy được cho nhiều tài khoản cùng lúc.',
      defaults: { name: 'Zalo - Quản Lý Tag' },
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
          displayName: 'Operation',
          name: 'operation',
          type: 'options',
          noDataExpression: true,
          options: [
            { name: 'Lấy Danh Sách Tag', value: 'list', action: 'Lấy danh sách tag' },
            { name: 'Tạo Tag Mới', value: 'create', action: 'Tạo tag mới' },
            { name: 'Đổi Tên/Màu/Emoji Tag', value: 'update', action: 'Đổi tên, màu, emoji tag' },
            { name: 'Thêm Người/Nhóm Vào Tag', value: 'addMember', action: 'Thêm vào tag' },
            { name: 'Gỡ Người/Nhóm Khỏi Tag', value: 'removeMember', action: 'Gỡ khỏi tag' },
          ],
          default: 'list',
        },
        {
          displayName: 'Tên Tag Mới',
          name: 'newText',
          type: 'string',
          default: '',
          required: true,
          displayOptions: { show: { operation: ['create'] } },
        },
        {
          displayName: 'Màu',
          name: 'newColor',
          type: 'color',
          default: '#0068FF',
          displayOptions: { show: { operation: ['create'] } },
        },
        {
          displayName: 'Emoji (bộ gợi ý thông dụng, không phải danh sách chính thức từ Zalo)',
          name: 'newEmoji',
          type: 'options',
          options: emojiOptions(),
          default: '',
          displayOptions: { show: { operation: ['create'] } },
        },
        {
          displayName: 'Emoji Tuỳ Chỉnh',
          name: 'newEmojiCustom',
          type: 'string',
          default: '',
          displayOptions: { show: { operation: ['create'], newEmoji: ['custom'] } },
        },
        {
          displayName: 'Chọn Tag Cần Sửa/Thao Tác',
          name: 'targetLabelId',
          type: 'options',
          typeOptions: { loadOptionsMethod: 'getLabelsForAccount', loadOptionsDependsOn: ['accountLabels'] },
          default: '',
          required: true,
          displayOptions: { show: { operation: ['update', 'addMember', 'removeMember'] } },
        },
        {
          displayName: 'Tên Mới (để trống nếu không đổi)',
          name: 'updateText',
          type: 'string',
          default: '',
          displayOptions: { show: { operation: ['update'] } },
        },
        {
          displayName: 'Đổi Màu',
          name: 'updateChangeColor',
          type: 'boolean',
          default: false,
          displayOptions: { show: { operation: ['update'] } },
        },
        {
          displayName: 'Màu Mới',
          name: 'updateColor',
          type: 'color',
          default: '#0068FF',
          displayOptions: { show: { operation: ['update'], updateChangeColor: [true] } },
        },
        {
          displayName: 'Đổi Emoji',
          name: 'updateChangeEmoji',
          type: 'boolean',
          default: false,
          displayOptions: { show: { operation: ['update'] } },
        },
        {
          displayName: 'Emoji Mới (bộ gợi ý thông dụng, không phải danh sách chính thức từ Zalo)',
          name: 'updateEmoji',
          type: 'options',
          options: emojiOptions(),
          default: '',
          displayOptions: { show: { operation: ['update'], updateChangeEmoji: [true] } },
        },
        {
          displayName: 'Emoji Tuỳ Chỉnh',
          name: 'updateEmojiCustom',
          type: 'string',
          default: '',
          displayOptions: { show: { operation: ['update'], updateChangeEmoji: [true], updateEmoji: ['custom'] } },
        },
        {
          displayName: 'Chọn Bạn Bè Để Thêm',
          name: 'addFriends',
          type: 'multiOptions',
          typeOptions: { loadOptionsMethod: 'getFriendsForAccount', loadOptionsDependsOn: ['accountLabels'] },
          default: [],
          displayOptions: { show: { operation: ['addMember'] } },
        },
        {
          displayName: 'Hoặc Nhập ID Bạn Bè Thủ Công Để Thêm (nhiều ID cách nhau dấu phẩy)',
          name: 'addFriendIdsManual',
          type: 'string',
          default: '',
          displayOptions: { show: { operation: ['addMember'] } },
          description: 'DA XAC NHAN BANG DU LIEU THAT: ID nhom can tien to "g" khi luu vao tag, ID ban be thi khong - vi vay tach rieng 2 o nay thay vi gop chung truoc day (ly do tag truoc do them vao khong hien len thuc te).',
        },
        {
          displayName: 'Chọn Nhóm Để Thêm',
          name: 'addGroups',
          type: 'multiOptions',
          typeOptions: { loadOptionsMethod: 'getGroupsForAccount', loadOptionsDependsOn: ['accountLabels'] },
          default: [],
          displayOptions: { show: { operation: ['addMember'] } },
        },
        {
          displayName: 'Hoặc Nhập ID Nhóm Thủ Công Để Thêm (nhiều ID cách nhau dấu phẩy)',
          name: 'addGroupIdsManual',
          type: 'string',
          default: '',
          displayOptions: { show: { operation: ['addMember'] } },
        },
        {
          displayName: 'Chọn Bạn Bè Để Gỡ',
          name: 'removeFriends',
          type: 'multiOptions',
          typeOptions: { loadOptionsMethod: 'getFriendsForAccount', loadOptionsDependsOn: ['accountLabels'] },
          default: [],
          displayOptions: { show: { operation: ['removeMember'] } },
        },
        {
          displayName: 'Hoặc Nhập ID Bạn Bè Thủ Công Để Gỡ (nhiều ID cách nhau dấu phẩy)',
          name: 'removeFriendIdsManual',
          type: 'string',
          default: '',
          displayOptions: { show: { operation: ['removeMember'] } },
        },
        {
          displayName: 'Chọn Nhóm Để Gỡ',
          name: 'removeGroups',
          type: 'multiOptions',
          typeOptions: { loadOptionsMethod: 'getGroupsForAccount', loadOptionsDependsOn: ['accountLabels'] },
          default: [],
          displayOptions: { show: { operation: ['removeMember'] } },
        },
        {
          displayName: 'Hoặc Nhập ID Nhóm Thủ Công Để Gỡ (nhiều ID cách nhau dấu phẩy)',
          name: 'removeGroupIdsManual',
          type: 'string',
          default: '',
          displayOptions: { show: { operation: ['removeMember'] } },
        },
        {
          displayName: 'Tạo Tag Mới: id/textKey/offset được tự sinh vì chưa có tài liệu xác nhận chuẩn chính xác từ Zalo - hãy tự kiểm tra trên app sau khi tạo để chắc chắn tag hiển thị đúng.',
          name: 'noticeCreate',
          type: 'notice',
          default: '',
          displayOptions: { show: { operation: ['create'] } },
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

    const operation = this.getNodeParameter('operation', 0);
    const accountDisplayMap = new Map();
    accountLabels.forEach((accLabel) => {
      const s = loadSessionFor(accLabel);
      accountDisplayMap.set(accLabel, (s && (s.displayName || s.label)) || accLabel);
    });

    const returnData = [];
    const entries = [];
    let errorCount = 0;

    for (const accountLabel of accountLabels) {
      try {
        const api = await loginFromSession(accountLabel);
        const accName = accountDisplayMap.get(accountLabel);

        if (operation === 'list') {
          const { labelData } = await getCurrentLabels(api);
          for (const l of labelData) {
            returnData.push({
              json: {
                account: accountLabel,
                id: l.id, text: l.text, color: l.color, emoji: l.emoji,
                member_count: (l.conversations || []).length, create_time: l.createTime,
                chi_tiet: { conversations: l.conversations || [] },
              },
            });
          }
          entries.push(accName + ': lấy ' + labelData.length + ' tag');
          continue;
        }

        const { labelData, version } = await getCurrentLabels(api);

        if (operation === 'create') {
          const newText = this.getNodeParameter('newText', 0);
          if (!newText) throw new Error('Missing new tag name.');
          const newColor = this.getNodeParameter('newColor', 0);
          let newEmoji = this.getNodeParameter('newEmoji', 0);
          if (newEmoji === 'custom') newEmoji = this.getNodeParameter('newEmojiCustom', 0);
          const newId = Date.now();
          const newLabel = {
            id: newId, text: newText, textKey: String(newId), conversations: [],
            color: newColor || '#000000', offset: labelData.length, emoji: newEmoji || '', createTime: Date.now(),
          };
          const updated = [...labelData, newLabel];
          const res = await api.updateLabels({ labelData: updated, version });
          returnData.push({ json: { account: accountLabel, status: 'created', new_label: newLabel, chi_tiet: { server_response_version: res.version } } });
          entries.push(accName + ': tạo tag "' + newText + '"');
          continue;
        }

        const targetLabelId = this.getNodeParameter('targetLabelId', 0);
        if (!targetLabelId) throw new Error('Missing target tag.');
        const idx = labelData.findIndex((l) => String(l.id) === String(targetLabelId));
        if (idx === -1) throw new Error('Tag not found (it may have been deleted).');

        if (operation === 'update') {
          const updateText = this.getNodeParameter('updateText', 0);
          const updateChangeColor = this.getNodeParameter('updateChangeColor', 0);
          const updateChangeEmoji = this.getNodeParameter('updateChangeEmoji', 0);
          const updatedLabel = { ...labelData[idx] };
          if (updateText) updatedLabel.text = updateText;
          if (updateChangeColor) updatedLabel.color = this.getNodeParameter('updateColor', 0);
          if (updateChangeEmoji) {
            let updateEmoji = this.getNodeParameter('updateEmoji', 0);
            if (updateEmoji === 'custom') updateEmoji = this.getNodeParameter('updateEmojiCustom', 0);
            updatedLabel.emoji = updateEmoji || '';
          }
          const updated = [...labelData];
          updated[idx] = updatedLabel;
          const res = await api.updateLabels({ labelData: updated, version });
          returnData.push({ json: { account: accountLabel, status: 'updated', updated_label: updatedLabel, chi_tiet: { server_response_version: res.version } } });
          entries.push(accName + ': đổi tag "' + updatedLabel.text + '"');
          continue;
        }

        if (operation === 'addMember' || operation === 'removeMember') {
          const isAdd = operation === 'addMember';
          const friends = this.getNodeParameter(isAdd ? 'addFriends' : 'removeFriends', 0) || [];
          const groups = this.getNodeParameter(isAdd ? 'addGroups' : 'removeGroups', 0) || [];
          const manualGroups = splitList(this.getNodeParameter(isAdd ? 'addGroupIdsManual' : 'removeGroupIdsManual', 0));
          const manualFriends = splitList(this.getNodeParameter(isAdd ? 'addFriendIdsManual' : 'removeFriendIdsManual', 0));
          const allGroupIds = [...new Set([...groups, ...manualGroups])].filter(Boolean);
          const allFriendIds = [...new Set([...friends, ...manualFriends])].filter(Boolean);
          const prefixedGroupIds = allGroupIds.map((id) => (String(id).startsWith('g') ? id : 'g' + id));
          const targetIds = [...new Set([...prefixedGroupIds, ...allFriendIds])].filter(Boolean);
          if (!targetIds.length) throw new Error('No members/groups specified.');

          const current = new Set(labelData[idx].conversations || []);
          if (isAdd) {
            for (const id of targetIds) current.add(id);
          } else {
            for (const id of targetIds) current.delete(id);
          }
          const updatedLabel = { ...labelData[idx], conversations: [...current] };
          const updated = [...labelData];
          updated[idx] = updatedLabel;
          const res = await api.updateLabels({ labelData: updated, version });
          returnData.push({
            json: {
              account: accountLabel, status: isAdd ? 'added' : 'removed', target_ids: targetIds,
              updated_label: updatedLabel, chi_tiet: { server_response_version: res.version },
            },
          });
          entries.push(accName + ': ' + (isAdd ? 'thêm' : 'gỡ') + ' ' + targetIds.length + ' mục khỏi tag "' + updatedLabel.text + '"');
          continue;
        }

        throw new Error('Unknown operation.');
      } catch (e) {
        returnData.push({ json: { account: accountLabel, status: 'error', error: e.message || String(e) } });
        errorCount++;
        entries.push(accountDisplayMap.get(accountLabel) + ': lỗi - ' + (e.message || String(e)));
      }
    }

    const tgs = await telegramState(this, 0);
    if (tgs.tg) {
      const workflow = getWorkflowLink(this);
      const accountsLabel = accountLabels.map((a) => accountDisplayMap.get(a)).join(' · ');
      let eventKey, status;
      if (errorCount === accountLabels.length) {
        eventKey = 'fail';
        status = 'Lỗi hết ' + errorCount + ' tài khoản';
      } else if (errorCount > 0) {
        eventKey = 'partial';
        status = 'Hoàn tất ' + (accountLabels.length - errorCount) + ' tài khoản · ' + errorCount + ' lỗi';
      } else {
        eventKey = 'ok';
        status = 'Hoàn tất ' + accountLabels.length + ' tài khoản';
      }
      const text = buildTagNotice({ eventKey, status, accountsLabel, workflow, entries, note: null });
      await sendTelegramText(tgs.tg.token, tgs.tg.chatId, text);
    }

    return [returnData];
  }
}

module.exports = { ZaloManageLabels };
