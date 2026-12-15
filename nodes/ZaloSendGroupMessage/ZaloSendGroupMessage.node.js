const { loginFromSession } = require('../ZaloPersonal/zaloClient');
const {
  sendMessageSafely,
  buildAttachmentSource,
  sleep,
  splitList,
  accountLabelsMultiProperty,
  multiAccountLoadOptionsMethods,
  groupLoadOptionsMethods,
  friendLoadOptionsMethods,
  resolveGroupTargets,
} = require('../ZaloPersonal/zaloHelpers');

function randomInt(min, max) {
  return Math.floor(Math.random() * (max - min + 1)) + min;
}

function buildResultJson(threadId, result) {
  const json = {
    status: result.ok ? 'sent' : 'error',
    thread_id: threadId,
    message_msg_id: result.messageMsgId,
    attachment_msg_ids: result.attachmentMsgIds,
    chi_tiet: { raw_responses: result.rawResponses },
  };
  if (result.error) json.error = result.error;
  if (result.abortedBeforeText) json.aborted_before_text = true;
  return json;
}

// Loc danh sach group ID theo tu khoa ten nhom (bao gom/loai tru) - khong dung chung voi
// cac node khac, chi ap dung o day de khong anh huong resolveGroupTargets dung chung.
async function filterGroupsByName(api, groupIds, nameFilter, excludeFilter) {
  if (!nameFilter && !excludeFilter) return groupIds;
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
  const nf = (nameFilter || '').trim().toLowerCase();
  const ef = (excludeFilter || '').trim().toLowerCase();
  return groupIds.filter((gid) => {
    const name = ((info[gid] && info[gid].name) || '').toLowerCase();
    if (nf && !name.includes(nf)) return false;
    if (ef && name.includes(ef)) return false;
    return true;
  });
}

class ZaloSendGroupMessage {
  constructor() {
    this.description = {
      displayName: 'Zalo - Gửi Tin Nhắn Nhóm',
      name: 'zaloSendGroupMessage',
      icon: 'file:zalo.svg',
      group: ['transform'],
      version: 1,
      description: 'Gửi tin nhắn mới (kèm ảnh/định dạng chữ nếu muốn) vào nhóm Zalo: theo Group ID, hoặc tới nhóm đã tham gia (một nhóm / lần lượt), qua zca-js',
      defaults: { name: 'Zalo - Gửi Tin Nhắn Nhóm' },
      inputs: ['main'],
      outputs: ['main'],
      properties: [
        accountLabelsMultiProperty(),
        {
          displayName: 'Chế Độ Gửi',
          name: 'sendMode',
          type: 'options',
          noDataExpression: true,
          options: [
            { name: 'Theo Group ID', value: 'groupId' },
            { name: 'Nhóm Đã Tham Gia', value: 'joinedGroup' },
          ],
          default: 'groupId',
        },
        {
          displayName: 'Group ID',
          name: 'groupId',
          type: 'string',
          default: '',
          description: 'Có thể nhập nhiều Group ID, mỗi ID một dòng hoặc cách nhau bằng dấu phẩy - sẽ gửi lần lượt, cách nhau 1.5 giây.',
          displayOptions: { show: { sendMode: ['groupId'] } },
        },
        {
          displayName: 'Cách Gửi Cho Nhóm',
          name: 'groupMode',
          type: 'options',
          noDataExpression: true,
          options: [
            { name: 'Một Nhóm', value: 'one' },
            { name: 'Lần Lượt (Nhiều Tin Nhắn)', value: 'sequential' },
          ],
          default: 'one',
          displayOptions: { show: { sendMode: ['joinedGroup'] } },
        },
        {
          displayName: 'Chọn Nhóm',
          name: 'groupOne',
          type: 'options',
          typeOptions: { loadOptionsMethod: 'getGroupsForAccount', loadOptionsDependsOn: ['accountLabels'] },
          default: '',
          displayOptions: { show: { sendMode: ['joinedGroup'], groupMode: ['one'] } },
        },
        {
          displayName: 'Gửi Cho',
          name: 'sequentialTargetMode',
          type: 'options',
          options: [
            { name: 'Chỉ Định Nhóm', value: 'manual' },
            { name: 'Tất Cả Nhóm Đã Tham Gia', value: 'all' },
            { name: 'Theo Tag', value: 'tag' },
          ],
          default: 'manual',
          displayOptions: { show: { sendMode: ['joinedGroup'], groupMode: ['sequential'] } },
        },
        {
          displayName: 'Chọn Nhóm',
          name: 'groupsSequential',
          type: 'multiOptions',
          typeOptions: { loadOptionsMethod: 'getGroupsForAccount', loadOptionsDependsOn: ['accountLabels'] },
          default: [],
          displayOptions: { show: { sendMode: ['joinedGroup'], groupMode: ['sequential'], sequentialTargetMode: ['manual'] } },
        },
        {
          displayName: 'Chọn Tag (có thể chọn nhiều, hoặc chọn ★ Tất Cả Tag)',
          name: 'sequentialTag',
          type: 'multiOptions',
          typeOptions: { loadOptionsMethod: 'getLabelsForAccount', loadOptionsDependsOn: ['accountLabels'] },
          default: [],
          displayOptions: { show: { sendMode: ['joinedGroup'], groupMode: ['sequential'], sequentialTargetMode: ['tag'] } },
        },
        {
          displayName: 'Từ Khoá Lọc Tên Nhóm (chỉ giữ nhóm có tên chứa từ khoá này)',
          name: 'groupNameFilter',
          type: 'string',
          default: '',
          placeholder: 'Để trống = không lọc',
          displayOptions: { show: { sendMode: ['joinedGroup'], groupMode: ['sequential'] } },
        },
        {
          displayName: 'Từ Khoá Loại Trừ (bỏ qua nhóm có tên chứa từ khoá này)',
          name: 'groupNameExclude',
          type: 'string',
          default: '',
          placeholder: 'Để trống = không loại trừ',
          displayOptions: { show: { sendMode: ['joinedGroup'], groupMode: ['sequential'] } },
        },
        {
          displayName: 'Kiểu Nghỉ Giữa Mỗi Tin',
          name: 'delayMode',
          type: 'options',
          options: [
            { name: 'Cố Định (nhập số ms)', value: 'fixed' },
            { name: 'Ngẫu Nhiên (nhập khoảng giây)', value: 'random' },
          ],
          default: 'fixed',
          displayOptions: { show: { sendMode: ['joinedGroup'], groupMode: ['sequential'] } },
        },
        {
          displayName: 'Thời Gian Nghỉ (ms)',
          name: 'sequentialDelayMs',
          type: 'number',
          default: 3000,
          displayOptions: { show: { sendMode: ['joinedGroup'], groupMode: ['sequential'], delayMode: ['fixed'] } },
        },
        {
          displayName: 'Nghỉ Tối Thiểu (giây)',
          name: 'delayMinSec',
          type: 'number',
          default: 3,
          displayOptions: { show: { sendMode: ['joinedGroup'], groupMode: ['sequential'], delayMode: ['random'] } },
        },
        {
          displayName: 'Nghỉ Tối Đa (giây)',
          name: 'delayMaxSec',
          type: 'number',
          default: 10,
          displayOptions: { show: { sendMode: ['joinedGroup'], groupMode: ['sequential'], delayMode: ['random'] } },
        },
        {
          displayName: 'Nội Dung Tin Nhắn',
          name: 'message',
          type: 'string',
          typeOptions: { rows: 3 },
          default: '',
        },
        {
          displayName: 'Loại Đính Kèm',
          name: 'attachmentType',
          type: 'options',
          options: [
            { name: 'Không', value: 'none' },
            { name: 'Từ URL', value: 'url' },
            { name: 'Đường Dẫn File Trên Server n8n', value: 'filePath' },
            { name: 'Binary (từ Node Trước)', value: 'binary' },
          ],
          default: 'none',
        },
        {
          displayName: 'Attachment URL',
          name: 'attachmentUrl',
          type: 'string',
          default: '',
          displayOptions: { show: { attachmentType: ['url'] } },
        },
        {
          displayName: 'Đường Dẫn File (trên server n8n)',
          name: 'attachmentFilePath',
          type: 'string',
          default: '',
          displayOptions: { show: { attachmentType: ['filePath'] } },
        },
        {
          displayName: 'Tên Trường Binary',
          name: 'attachmentBinaryProperty',
          type: 'string',
          default: 'data',
          displayOptions: { show: { attachmentType: ['binary'] } },
        },
        {
          displayName: 'Width (chỉ dùng cho ảnh, tuỳ chọn)',
          name: 'attachmentWidth',
          type: 'number',
          default: 0,
          displayOptions: { show: { attachmentType: ['url', 'binary'] } },
        },
        {
          displayName: 'Height (chỉ dùng cho ảnh, tuỳ chọn)',
          name: 'attachmentHeight',
          type: 'number',
          default: 0,
          displayOptions: { show: { attachmentType: ['url', 'binary'] } },
        },
        {
          displayName: 'Giới Hạn Số Ảnh/Media',
          name: 'useAttachmentLimit',
          type: 'boolean',
          default: false,
          displayOptions: { hide: { attachmentType: ['none'] } },
          description: 'Bật để chỉ gửi một số lượng ảnh/media nhất định thay vì toàn bộ danh sách đính kèm.',
        },
        {
          displayName: 'Số Lượng Tối Đa',
          name: 'maxAttachmentCount',
          type: 'number',
          default: 5,
          typeOptions: { minValue: 1 },
          displayOptions: { show: { useAttachmentLimit: [true] } },
        },
        {
          displayName: 'Chọn Ngẫu Nhiên',
          name: 'randomizeAttachments',
          type: 'boolean',
          default: true,
          displayOptions: { show: { useAttachmentLimit: [true] } },
          description: 'Bật: chọn ngẫu nhiên đúng số lượng ở trên trong toàn bộ danh sách đính kèm. Tắt: lấy theo đúng thứ tự từ đầu danh sách.',
        },
        {
          displayName: 'Gửi An Toàn (Ảnh Trước, Xác Nhận Rồi Mới Gửi Chữ)',
          name: 'safeSendMode',
          type: 'boolean',
          default: true,
          displayOptions: { hide: { attachmentType: ['none'] } },
          description: 'Bật: gửi ảnh/file trước; chỉ gửi phần chữ nếu ảnh gửi thành công thật (tránh tin thiếu ảnh hoặc thiếu chữ do lỗi giữa chừng, vd nhóm khoá gửi tin). Đổi lại: ảnh và chữ hiện thành 2 tin riêng thay vì gộp 1 khung - KHÔNG khác biệt nếu gửi nhiều ảnh (vốn dĩ Zalo cũng đã tách 2 tin), chỉ khác với trường hợp đúng 1 ảnh + chữ (bình thường gộp chung 1 khung có chú thích).',
        },
        {
          displayName: 'Group ID: có thể nhập nhiều ID, mỗi ID một dòng hoặc cách nhau dấu phẩy, sẽ gửi lần lượt.',
          name: 'noticeGroupId',
          type: 'notice',
          default: '',
        },
        {
          displayName: 'Đính kèm: có thể nhập nhiều URL ảnh (mỗi dòng một link), đường dẫn file trên server, hoặc binary từ node trước. Tên file/định dạng được tự nhận theo máy chủ trả về, kể cả khi URL không có đuôi file (vd link Google Drive dạng xem ảnh).',
          name: 'noticeAttachment',
          type: 'notice',
          default: '',
        },
        {
          displayName: 'Định dạng chữ - gõ đúng cú pháp sau trong Nội Dung Tin Nhắn:',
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
          displayName: 'Muốn gửi hàng loạt kiểu Chuyển Tiếp (forward, giữ nguyên ảnh/chữ gốc, gửi cùng lúc nhiều nhóm) - dùng node riêng "Zalo - Chuyển Tiếp Hàng Loạt".',
          name: 'noticeForwardNode',
          type: 'notice',
          default: '',
        },
      ],
    };

    this.methods = {
      loadOptions: {
        ...multiAccountLoadOptionsMethods(),
        ...groupLoadOptionsMethods(loginFromSession),
        ...friendLoadOptionsMethods(loginFromSession),
      },
    };
  }

  async execute() {
    const { loadAllSessions } = require('../ZaloPersonal/session');

    const selectedAccounts = this.getNodeParameter('accountLabels', 0);
    if (!selectedAccounts || !selectedAccounts.length) throw new Error('Missing Account.');
    let accountLabels = selectedAccounts.includes('__ALL__')
      ? Object.keys(loadAllSessions())
      : selectedAccounts;
    accountLabels = [...new Set(accountLabels)].filter(Boolean);
    if (!accountLabels.length) throw new Error('No account to run (chưa có tài khoản nào đã lưu).');

    const sendMode = this.getNodeParameter('sendMode', 0);
    const message = this.getNodeParameter('message', 0);
    const safeSendMode = this.getNodeParameter('safeSendMode', 0, true);
    const attachment = await buildAttachmentSource(this, 0); // giong het cho moi tai khoan, dung lai khong can xay lai
    const returnData = [];

    for (const accountLabel of accountLabels) {
      let api;
      try {
        api = await loginFromSession(accountLabel);
      } catch (e) {
        returnData.push({ json: { status: 'error', account: accountLabel, error: 'Không đăng nhập được: ' + (e.message || e) } });
        continue;
      }

      if (sendMode === 'groupId') {
        const groupIds = splitList(this.getNodeParameter('groupId', 0));
        if (groupIds.length === 0) throw new Error('Missing Group ID.');
        for (let i = 0; i < groupIds.length; i++) {
          try {
            const result = await sendMessageSafely(api, { message, attachment, threadId: groupIds[i], threadType: 1, safeSendMode });
            returnData.push({ json: Object.assign({ account: accountLabel }, buildResultJson(groupIds[i], result)) });
          } catch (e) {
            returnData.push({ json: { status: 'error', account: accountLabel, thread_id: groupIds[i], error: e.message || String(e) } });
          }
          if (i < groupIds.length - 1) await sleep(1500);
        }
      } else if (sendMode === 'joinedGroup') {
        const groupMode = this.getNodeParameter('groupMode', 0);

        if (groupMode === 'one') {
          const groupId = this.getNodeParameter('groupOne', 0);
          if (!groupId) throw new Error('Missing selected group.');
          const result = await sendMessageSafely(api, { message, attachment, threadId: groupId, threadType: 1, safeSendMode });
          returnData.push({ json: Object.assign({ account: accountLabel }, buildResultJson(groupId, result)) });
        } else if (groupMode === 'sequential') {
          const targetMode = this.getNodeParameter('sequentialTargetMode', 0);
          const delayMode = this.getNodeParameter('delayMode', 0);
          let targets = await resolveGroupTargets(this, api, targetMode, 'groupsSequential', 'sequentialTag');

          const groupNameFilter = this.getNodeParameter('groupNameFilter', 0, '') || '';
          const groupNameExclude = this.getNodeParameter('groupNameExclude', 0, '') || '';
          targets = await filterGroupsByName(api, targets, groupNameFilter, groupNameExclude);
          if (!targets.length) throw new Error('No groups left after name filter/exclude (tài khoản ' + accountLabel + ').');

          for (let i = 0; i < targets.length; i++) {
            try {
              const result = await sendMessageSafely(api, { message, attachment, threadId: targets[i], threadType: 1, safeSendMode });
              returnData.push({ json: Object.assign({ account: accountLabel }, buildResultJson(targets[i], result)) });
            } catch (e) {
              returnData.push({ json: { status: 'error', account: accountLabel, thread_id: targets[i], error: e.message || String(e) } });
            }
            if (i < targets.length - 1) {
              let waitMs;
              if (delayMode === 'random') {
                const minSec = this.getNodeParameter('delayMinSec', 0) || 3;
                const maxSec = this.getNodeParameter('delayMaxSec', 0) || 10;
                waitMs = randomInt(minSec, maxSec) * 1000;
              } else {
                waitMs = this.getNodeParameter('sequentialDelayMs', 0) || 3000;
              }
              await sleep(waitMs);
            }
          }
        }
      }
    }

    return [returnData];
  }
}

module.exports = { ZaloSendGroupMessage };
