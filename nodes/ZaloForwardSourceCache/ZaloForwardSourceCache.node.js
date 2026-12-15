const fs = require('fs');
const path = require('path');
const FILE = path.join(__dirname, '../ZaloPersonal/forwardSourceCache.json');

function loadCache() {
  try {
    return JSON.parse(fs.readFileSync(FILE, 'utf8'));
  } catch (e) {
    return {};
  }
}

function saveCache(data) {
  try {
    fs.writeFileSync(FILE, JSON.stringify(data), 'utf8');
  } catch (e) {}
}

class ZaloForwardSourceCache {
  constructor() {
    this.description = {
      displayName: 'Zalo - Cache Nguồn Chuyển Tiếp',
      name: 'zaloForwardSourceCache',
      icon: 'file:zalo.svg',
      group: ['transform'],
      version: 1,
      description: 'Lưu tạm trên VPS thông tin ảnh/msgId đã đăng vào nhóm nội bộ (để tái sử dụng khi 1 bài bị dở dang, không phải đăng lại nhóm nội bộ mỗi lần retry). Lấy theo ID bài, tự xoá khi bài đã đăng xong hết.',
      defaults: { name: 'Zalo - Cache Nguồn Chuyển Tiếp' },
      inputs: ['main'],
      outputs: ['main'],
      properties: [
        {
          displayName: 'Thao Tác',
          name: 'operation',
          type: 'options',
          noDataExpression: true,
          default: 'get',
          options: [
            { name: 'Lấy', value: 'get', description: 'Lấy lại dữ liệu đã lưu cho 1 ID bài (nếu có)' },
            { name: 'Lưu', value: 'save', description: 'Lưu/ghi đè dữ liệu cho 1 ID bài' },
            { name: 'Xoá', value: 'delete', description: 'Xoá dữ liệu của 1 ID bài (khi bài đã đăng xong hết, không cần giữ nữa)' },
          ],
        },
        {
          displayName: 'ID Bài',
          name: 'postId',
          type: 'string',
          default: '',
          required: true,
        },
        {
          displayName: 'Group ID (nhóm nội bộ vừa đăng)',
          name: 'groupId',
          type: 'string',
          default: '',
          displayOptions: { show: { operation: ['save'] } },
        },
        {
          displayName: 'Message ID (tin vừa đăng vào nhóm nội bộ)',
          name: 'msgId',
          type: 'string',
          default: '',
          displayOptions: { show: { operation: ['save'] } },
        },
        {
          displayName: 'Dữ Liệu Ảnh (JSON array, từ node Lấy Lịch Sử Chat Nhóm)',
          name: 'images',
          type: 'json',
          default: '={{ $json.images }}',
          displayOptions: { show: { operation: ['save'] } },
        },
        {
          displayName: 'Reference Timestamp (từ node Lấy Lịch Sử Chat Nhóm)',
          name: 'referenceTs',
          type: 'string',
          default: '={{ $json.reference_ts }}',
          displayOptions: { show: { operation: ['save'] } },
        },
      ],
    };
  }

  async execute() {
    const operation = this.getNodeParameter('operation', 0);
    const postId = this.getNodeParameter('postId', 0);
    if (!postId) throw new Error('Missing ID Bài.');

    const cache = loadCache();
    const returnData = [];

    if (operation === 'get') {
      // Dat "images" va "reference_ts" dung ten/dang de noi thang vao node Chuyen Tiep ma
      // khong can them buoc chuan hoa nao - giong het dang ma node "Cao Lai Lich Su" tra ve.
      const entry = cache[postId];
      returnData.push({
        json: entry
          ? { found: true, post_id: postId, group_id: entry.groupId, msg_id: entry.msgId, images: entry.images, reference_ts: entry.referenceTs, saved_at: entry.savedAt }
          : { found: false, post_id: postId, images: [], reference_ts: null },
      });
    } else if (operation === 'save') {
      const groupId = this.getNodeParameter('groupId', 0);
      const msgId = this.getNodeParameter('msgId', 0);
      const images = this.getNodeParameter('images', 0);
      const referenceTs = this.getNodeParameter('referenceTs', 0);
      cache[postId] = { groupId, msgId, images, referenceTs, savedAt: new Date().toISOString() };
      saveCache(cache);
      // Tra lai luon images/reference_ts da nhan vao (khong chi bao "da luu") - de node
      // ngay sau (Chuyen Tiep) van dung duoc binh thuong, giong het dang thao tac "Lay".
      returnData.push({ json: { saved: true, post_id: postId, images, reference_ts: referenceTs } });
    } else if (operation === 'delete') {
      const existed = !!cache[postId];
      delete cache[postId];
      saveCache(cache);
      returnData.push({ json: { deleted: existed, post_id: postId } });
    }

    return [returnData];
  }
}

module.exports = { ZaloForwardSourceCache };
