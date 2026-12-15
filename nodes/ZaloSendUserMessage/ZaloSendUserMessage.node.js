const { loginFromSession } = require('../ZaloPersonal/zaloClient');
const {
  sendMessageSafely,
  buildAttachmentSource,
  sleep,
  splitList,
  accountLabelProperty,
  accountLoadOptionsMethods,
  friendLoadOptionsMethods,
  resolveFriendTargets,
  looksLikeBlockedError,
  tryAutoUnfriendIfBlocked,
} = require('../ZaloPersonal/zaloHelpers');
const activity = require('../ZaloPersonal/zaloActivity');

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

// Bat tu 1 loi gui that (exception, khong phai ket qua {ok:false} binh thuong) + tu dong huy
// ket ban neu nghi ngo bi chan - dung chung cho ca 3 nhanh gui (uid / 1 ban be / lan luot).
async function buildErrorJsonWithUnfriendCheck(api, e, threadId, autoUnfriendIfBlocked) {
  const json = { status: 'error', thread_id: threadId, error: e.message || String(e) };
  if (autoUnfriendIfBlocked) {
    const bc = await tryAutoUnfriendIfBlocked(api, e, threadId);
    if (bc.matched) {
      json.looks_like_blocked = true;
      json.auto_unfriended = bc.unfriended;
      if (!bc.unfriended && bc.unfriendError) json.unfriend_error = bc.unfriendError;
    }
  }
  return json;
}

class ZaloSendUserMessage {
  constructor() {
    this.description = {
      displayName: 'Zalo - Gửi Tin Nhắn Cá Nhân',
      name: 'zaloSendUserMessage',
      icon: 'file:zalo.svg',
      group: ['transform'],
      version: 1,
      description: 'Gửi tin nhắn cá nhân mới (kèm ảnh/định dạng chữ nếu muốn) qua Zalo: theo UID, hoặc tới bạn bè (một người / lần lượt), qua zca-js',
      defaults: { name: 'Zalo - Gửi Tin Nhắn Cá Nhân' },
      inputs: ['main'],
      outputs: ['main'],
      properties: [
        accountLabelProperty(),
        {
          displayName: 'Chế Độ Gửi',
          name: 'sendMode',
          type: 'options',
          noDataExpression: true,
          options: [
            { name: 'Theo UID (người lạ hoặc bạn bè)', value: 'uid' },
            { name: 'Bạn Bè', value: 'friend' },
          ],
          default: 'uid',
        },
        {
          displayName: 'User ID',
          name: 'userId',
          type: 'string',
          default: '',
          description: 'Có thể nhập nhiều UID, mỗi UID một dòng hoặc cách nhau bằng dấu phẩy - sẽ gửi lần lượt.',
          displayOptions: { show: { sendMode: ['uid'] } },
        },
        {
          displayName: 'Kiểu Nghỉ Giữa Mỗi Tin',
          name: 'uidDelayMode',
          type: 'options',
          options: [
            { name: 'Cố Định (nhập số ms)', value: 'fixed' },
            { name: 'Ngẫu Nhiên (nhập khoảng giây)', value: 'random' },
          ],
          default: 'fixed',
          displayOptions: { show: { sendMode: ['uid'] } },
        },
        {
          displayName: 'Thời Gian Nghỉ (ms)',
          name: 'uidDelayMs',
          type: 'number',
          default: 1500,
          displayOptions: { show: { sendMode: ['uid'], uidDelayMode: ['fixed'] } },
        },
        {
          displayName: 'Nghỉ Tối Thiểu (giây)',
          name: 'uidDelayMinSec',
          type: 'number',
          default: 3,
          displayOptions: { show: { sendMode: ['uid'], uidDelayMode: ['random'] } },
        },
        {
          displayName: 'Nghỉ Tối Đa (giây)',
          name: 'uidDelayMaxSec',
          type: 'number',
          default: 10,
          displayOptions: { show: { sendMode: ['uid'], uidDelayMode: ['random'] } },
        },
        {
          displayName: 'Cách Gửi Cho Bạn Bè',
          name: 'friendMode',
          type: 'options',
          noDataExpression: true,
          options: [
            { name: 'Một Người', value: 'one' },
            { name: 'Lần Lượt (Nhiều Tin Nhắn)', value: 'sequential' },
          ],
          default: 'one',
          displayOptions: { show: { sendMode: ['friend'] } },
        },
        {
          displayName: 'Chọn Bạn Bè',
          name: 'friendOne',
          type: 'options',
          typeOptions: { loadOptionsMethod: 'getFriendsForAccount', loadOptionsDependsOn: ['accountLabel'] },
          default: '',
          displayOptions: { show: { sendMode: ['friend'], friendMode: ['one'] } },
        },
        {
          displayName: 'Gửi Cho',
          name: 'sequentialTargetMode',
          type: 'options',
          options: [
            { name: 'Chỉ Định Bạn Bè', value: 'manual' },
            { name: 'Tất Cả Bạn Bè', value: 'all' },
            { name: 'Theo Tag', value: 'tag' },
          ],
          default: 'manual',
          displayOptions: { show: { sendMode: ['friend'], friendMode: ['sequential'] } },
        },
        {
          displayName: 'Chọn Bạn Bè',
          name: 'friendsSequential',
          type: 'multiOptions',
          typeOptions: { loadOptionsMethod: 'getFriendsForAccount', loadOptionsDependsOn: ['accountLabel'] },
          default: [],
          displayOptions: { show: { sendMode: ['friend'], friendMode: ['sequential'], sequentialTargetMode: ['manual'] } },
        },
        {
          displayName: 'Chọn Tag (có thể chọn nhiều, hoặc chọn ★ Tất Cả Tag)',
          name: 'sequentialTag',
          type: 'multiOptions',
          typeOptions: { loadOptionsMethod: 'getLabelsForAccount', loadOptionsDependsOn: ['accountLabel'] },
          default: [],
          displayOptions: { show: { sendMode: ['friend'], friendMode: ['sequential'], sequentialTargetMode: ['tag'] } },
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
          displayOptions: { show: { sendMode: ['friend'], friendMode: ['sequential'] } },
        },
        {
          displayName: 'Thời Gian Nghỉ (ms)',
          name: 'sequentialDelayMs',
          type: 'number',
          default: 3000,
          displayOptions: { show: { sendMode: ['friend'], friendMode: ['sequential'], delayMode: ['fixed'] } },
        },
        {
          displayName: 'Nghỉ Tối Thiểu (giây)',
          name: 'delayMinSec',
          type: 'number',
          default: 3,
          displayOptions: { show: { sendMode: ['friend'], friendMode: ['sequential'], delayMode: ['random'] } },
        },
        {
          displayName: 'Nghỉ Tối Đa (giây)',
          name: 'delayMaxSec',
          type: 'number',
          default: 10,
          displayOptions: { show: { sendMode: ['friend'], friendMode: ['sequential'], delayMode: ['random'] } },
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
          displayName: 'Gửi An Toàn (Ảnh Trước, Xác Nhận Rồi Mới Gửi Chữ)',
          name: 'safeSendMode',
          type: 'boolean',
          default: true,
          displayOptions: { hide: { attachmentType: ['none'] } },
          description: 'Bật: gửi ảnh/file trước; chỉ gửi phần chữ nếu ảnh gửi thành công thật (tránh tin thiếu ảnh hoặc thiếu chữ do lỗi giữa chừng). Đổi lại: ảnh và chữ hiện thành 2 tin riêng thay vì gộp 1 khung - KHÔNG khác biệt nếu gửi nhiều ảnh (vốn dĩ Zalo cũng đã tách 2 tin), chỉ khác với trường hợp đúng 1 ảnh + chữ (bình thường gộp chung 1 khung có chú thích).',
        },
        {
          displayName: 'Giới Hạn Số Lượng Đính Kèm',
          name: 'useAttachmentLimit',
          type: 'boolean',
          default: false,
          displayOptions: { hide: { attachmentType: ['none'] } },
          description: 'Bật để chỉ gửi một số lượng ảnh/file nhất định thay vì toàn bộ danh sách đã nhập.',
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
          description: 'Bật: chọn ngẫu nhiên đúng số lượng ở trên trong toàn bộ danh sách đã nhập - tiết kiệm băng thông vì chỉ tải đúng số được chọn. Tắt: lấy theo đúng thứ tự từ đầu danh sách.',
        },
        {
          displayName: 'Tự Động Hủy Kết Bạn Nếu Bị Chặn',
          name: 'autoUnfriendIfBlocked',
          type: 'boolean',
          default: true,
          description: 'Bật: khi gửi thất bại và Zalo trả về đúng câu từ chối "...hiện tại tôi không muốn nhận tin nhắn" (dấu hiệu đã bị người đó chặn, xác nhận bằng dữ liệu thật), node tự gọi hủy kết bạn với người đó ngay, không cần chờ. Chỉ nhận diện được qua đúng câu chữ Zalo trả về lúc này - nếu sau này gặp thêm câu từ chối khác cũng là bị chặn, cần bổ sung thêm. CHƯA áp dụng được cho trường hợp lỗi xảy ra ở bước gửi CHỮ khi đang bật "Gửi An Toàn" kèm ảnh (lỗi đó được xử lý nội bộ, không lộ ra ngoài để kiểm tra).',
        },
        {
          displayName: 'User ID: có thể nhập nhiều UID, mỗi UID một dòng hoặc cách nhau dấu phẩy, sẽ gửi lần lượt.',
          name: 'noticeUserId',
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
          displayName: 'Muốn gửi hàng loạt kiểu Chuyển Tiếp (forward, giữ nguyên ảnh/chữ gốc, gửi cùng lúc nhiều người/nhóm) - dùng node riêng "Zalo - Chuyển Tiếp Hàng Loạt".',
          name: 'noticeForwardNode',
          type: 'notice',
          default: '',
        },
      ],
    };

    this.methods = {
      loadOptions: {
        ...accountLoadOptionsMethods(),
        ...friendLoadOptionsMethods(loginFromSession),
      },
    };
  }

  async execute() {
    const accountLabel = this.getNodeParameter('accountLabel', 0);
    if (!accountLabel) throw new Error('Missing Account.');
    const sendMode = this.getNodeParameter('sendMode', 0);
    const message = this.getNodeParameter('message', 0);
    const safeSendMode = this.getNodeParameter('safeSendMode', 0, true);
    const autoUnfriendIfBlocked = this.getNodeParameter('autoUnfriendIfBlocked', 0, true);
    const api = await loginFromSession(accountLabel);
    const returnData = [];

    if (sendMode === 'uid') {
      const uids = splitList(this.getNodeParameter('userId', 0));
      if (uids.length === 0) throw new Error('Missing User ID.');
      const uidDelayMode = this.getNodeParameter('uidDelayMode', 0);
      const attachment = await buildAttachmentSource(this, 0);
      for (let i = 0; i < uids.length; i++) {
        try {
          const result = await sendMessageSafely(api, { message, attachment, threadId: uids[i], threadType: 0, safeSendMode });
          returnData.push({ json: buildResultJson(uids[i], result) });
        } catch (e) {
          returnData.push({ json: await buildErrorJsonWithUnfriendCheck(api, e, uids[i], autoUnfriendIfBlocked) });
        }
        if (i < uids.length - 1) {
          let uidWaitMs;
          if (uidDelayMode === 'random') {
            const uidDelayMinSec = this.getNodeParameter('uidDelayMinSec', 0) || 3;
            const uidDelayMaxSec = this.getNodeParameter('uidDelayMaxSec', 0) || 10;
            uidWaitMs = randomInt(uidDelayMinSec, uidDelayMaxSec) * 1000;
          } else {
            uidWaitMs = this.getNodeParameter('uidDelayMs', 0) || 1500;
          }
          await sleep(uidWaitMs);
        }
      }
    } else if (sendMode === 'friend') {
      const friendMode = this.getNodeParameter('friendMode', 0);

      if (friendMode === 'one') {
        const friendId = this.getNodeParameter('friendOne', 0);
        if (!friendId) throw new Error('Missing selected friend.');
        const attachment = await buildAttachmentSource(this, 0);
        // Bo sung: truoc day nhanh nay KHONG co try/catch - 1 loi that (vd bi chan) se lam
        // crash ca node thay vi duoc ghi nhan nhu 1 dong ket qua loi binh thuong.
        try {
          const result = await sendMessageSafely(api, { message, attachment, threadId: friendId, threadType: 0, safeSendMode });
          returnData.push({ json: buildResultJson(friendId, result) });
        } catch (e) {
          returnData.push({ json: await buildErrorJsonWithUnfriendCheck(api, e, friendId, autoUnfriendIfBlocked) });
        }
      } else if (friendMode === 'sequential') {
        const targetMode = this.getNodeParameter('sequentialTargetMode', 0);
        const delayMode = this.getNodeParameter('delayMode', 0);
        const targets = await resolveFriendTargets(this, api, targetMode, 'friendsSequential', 'sequentialTag');
        const attachment = await buildAttachmentSource(this, 0);
        for (let i = 0; i < targets.length; i++) {
          try {
            const result = await sendMessageSafely(api, { message, attachment, threadId: targets[i], threadType: 0, safeSendMode });
            returnData.push({ json: buildResultJson(targets[i], result) });
          } catch (e) {
            returnData.push({ json: await buildErrorJsonWithUnfriendCheck(api, e, targets[i], autoUnfriendIfBlocked) });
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

    // Ghi vao nhat ky hoat dong dung chung - de xuat hien trong node Zalo - Bao Cao & Suc Khoe.
    activity.record(this, activity.fromSendUserMessage(returnData.map((r) => r.json), null));

    return [returnData];
  }
}

module.exports = { ZaloSendUserMessage };
