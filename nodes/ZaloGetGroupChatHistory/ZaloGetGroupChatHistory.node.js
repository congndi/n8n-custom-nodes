const { loginFromSession } = require('../ZaloPersonal/zaloClient');
const { accountLabelProperty, accountLoadOptionsMethods, groupLoadOptionsMethods, splitList } = require('../ZaloPersonal/zaloHelpers');
const { pathToFileURL } = require('url');

const UTILS_ABS_PATH = '/home/node/.n8n/custom/node_modules/zca-js/dist/utils.js';

async function loadZcaUtils() {
  return import(pathToFileURL(UTILS_ABS_PATH).href);
}

function parseMediaInfo(rawContent) {
  if (typeof rawContent !== 'object' || rawContent === null) return null;
  const href = rawContent.href || '';
  const thumb = rawContent.thumb || '';
  const title = rawContent.title || '';
  let groupLayoutId = null;
  let hdUrl = '';
  let hdSize = null;
  let idInGroup = null;
  let totalItemInGroup = null;
  if (typeof rawContent.params === 'string') {
    try {
      const p = JSON.parse(rawContent.params);
      if (p && p.is_group_layout === 1 && p.group_layout_id) {
        groupLayoutId = String(p.group_layout_id);
      }
      if (p) {
        hdUrl = p.hd || '';
        hdSize = typeof p.hdSize === 'number' ? p.hdSize : null;
        idInGroup = typeof p.id_in_group === 'number' ? p.id_in_group : null;
        totalItemInGroup = typeof p.total_item_in_group === 'number' ? p.total_item_in_group : null;
      }
    } catch (e) {}
  }
  return { href, thumb, title, groupLayoutId, hdUrl, hdSize, idInGroup, totalItemInGroup };
}

function isVisualMediaContent(msgType, mediaInfo) {
  if (!mediaInfo) return false;
  if (msgType === 'chat.photo') return true;
  if (mediaInfo.groupLayoutId) return true;
  return false;
}

function imageEntry(msg, mediaInfo) {
  return {
    msg_id: msg.msg_id,
    msg_type: msg.msg_type,
    href: mediaInfo.href,
    thumb: mediaInfo.thumb,
    hd_url: mediaInfo.hdUrl,
    hd_size: mediaInfo.hdSize,
    id_in_group: mediaInfo.idInGroup,
    total_item_in_group: mediaInfo.totalItemInGroup,
    ts: msg.ts,
  };
}

function buildPackages(rawMsgs, opts) {
  const sorted = rawMsgs
    .map((m) => ({
      msg_id: m.msgId,
      from_id: m.uidFrom,
      sender_name: m.dName,
      msg_type: m.msgType,
      ts: Number(m.ts),
      status: m.status,
      mentions: m.mentions || [],
      quote: m.quote || null,
      raw_content: m.content,
    }))
    .sort((a, b) => a.ts - b.ts);

  const stage1 = [];
  const albumIndexByKey = new Map();

  for (const msg of sorted) {
    const mediaInfo = typeof msg.raw_content === 'object' ? parseMediaInfo(msg.raw_content) : null;
    const isMedia = isVisualMediaContent(msg.msg_type, mediaInfo);

    if (isMedia && mediaInfo.groupLayoutId && opts.mediaDebounce) {
      const key = mediaInfo.groupLayoutId + '|' + msg.from_id;
      if (albumIndexByKey.has(key)) {
        const pkg = stage1[albumIndexByKey.get(key)];
        pkg.images.push(imageEntry(msg, mediaInfo));
        pkg.msg_ids.push(msg.msg_id);
        pkg.msg_types.add(msg.msg_type);
        pkg.ts_end = msg.ts;
        if (mediaInfo.title && !pkg.content) pkg.content = mediaInfo.title;
        pkg._locked = pkg.images.length > 0 && !!pkg.content;
        continue;
      }
      const newAlbumContent = mediaInfo.title || '';
      albumIndexByKey.set(key, stage1.length);
      stage1.push({
        from_id: msg.from_id,
        sender_name: msg.sender_name,
        ts_start: msg.ts,
        ts_end: msg.ts,
        content: newAlbumContent,
        images: [imageEntry(msg, mediaInfo)],
        msg_ids: [msg.msg_id],
        msg_types: new Set([msg.msg_type]),
        _locked: !!newAlbumContent,
      });
      continue;
    }

    if (isMedia) {
      const soloContent = mediaInfo.title || '';
      stage1.push({
        from_id: msg.from_id,
        sender_name: msg.sender_name,
        ts_start: msg.ts,
        ts_end: msg.ts,
        content: soloContent,
        images: [imageEntry(msg, mediaInfo)],
        msg_ids: [msg.msg_id],
        msg_types: new Set([msg.msg_type]),
        _locked: !!soloContent,
      });
      continue;
    }

    const textContent = typeof msg.raw_content === 'string' ? msg.raw_content : JSON.stringify(msg.raw_content);
    stage1.push({
      from_id: msg.from_id,
      sender_name: msg.sender_name,
      ts_start: msg.ts,
      ts_end: msg.ts,
      content: textContent,
      images: [],
      msg_ids: [msg.msg_id],
      msg_types: new Set([msg.msg_type]),
      _locked: false,
    });
  }

  let merged = stage1;
  if (opts.timeDebounceEnabled && opts.debounceSeconds > 0) {
    merged = [];
    for (const pkg of stage1) {
      const last = merged[merged.length - 1];
      const withinStepGap = last && pkg.ts_start - last.ts_end <= opts.debounceSeconds * 1000;
      const withinTotalSpan = last && pkg.ts_end - last.ts_start_of_chain <= opts.maxTotalSpanSeconds * 1000;
      if (last && !last._locked && last.from_id === pkg.from_id && withinStepGap && withinTotalSpan) {
        last.images = last.images.concat(pkg.images);
        last.msg_ids = last.msg_ids.concat(pkg.msg_ids);
        last.msg_types = new Set([...last.msg_types, ...pkg.msg_types]);
        last.ts_end = pkg.ts_end;
        if (pkg.content && pkg.content !== last.content) {
          last.content = last.content ? last.content + '\n' + pkg.content : pkg.content;
        }
        last._locked = last.images.length > 0 && !!last.content;
        continue;
      }
      merged.push(Object.assign({}, pkg, { ts_start_of_chain: pkg.ts_start }));
    }
  }

  let results = merged.map((p) => {
    const hasImages = p.images.length > 0;
    const hasText = !!p.content;
    const packageType = hasImages && hasText ? 'media_with_text' : hasImages ? 'media' : 'text';
    return {
      package_type: packageType,
      from_id: p.from_id,
      sender_name: p.sender_name,
      content: p.content,
      image_count: p.images.length,
      images: p.images,
      msg_types: Array.from(p.msg_types),
      reference_msg_id: hasImages ? p.images[0].msg_id : null,
      reference_ts: hasImages ? p.images[0].ts : null,
      msg_ids: p.msg_ids,
      ts_start: p.ts_start,
      ts_end: p.ts_end,
      message_time_start: new Date(p.ts_start).toISOString(),
      message_time_end: new Date(p.ts_end).toISOString(),
    };
  });

  if (opts.filterSenderIds && opts.filterSenderIds.length) {
    const allowed = new Set(opts.filterSenderIds);
    results = results.filter((r) => allowed.has(r.from_id));
  }

  if (opts.filterKeywords && opts.filterKeywords.length) {
    const lowerKeywords = opts.filterKeywords.map((k) => k.toLowerCase());
    results = results.filter((r) => lowerKeywords.some((k) => (r.content || '').toLowerCase().includes(k)));
  }

  results.sort((a, b) => (opts.newestFirst ? b.ts_start - a.ts_start : a.ts_start - b.ts_start));

  return results;
}

class ZaloGetGroupChatHistory {
  constructor() {
    this.description = {
      displayName: 'Zalo - Lấy Lịch Sử Chat Nhóm',
      name: 'zaloGetGroupChatHistory',
      icon: 'file:zalo.svg',
      group: ['transform'],
      version: 1,
      description: 'Lấy lịch sử tin nhắn gần đây của một nhóm Zalo, tự sắp xếp theo thời gian và gộp ảnh/video/caption thành gói tin, qua zca-js',
      defaults: { name: 'Zalo - Lấy Lịch Sử Chat Nhóm' },
      inputs: ['main'],
      outputs: ['main'],
      properties: [
        accountLabelProperty(),
        {
          displayName: 'Chọn Nhóm',
          name: 'groupIdList',
          type: 'options',
          typeOptions: { loadOptionsMethod: 'getGroupsForAccount', loadOptionsDependsOn: ['accountLabel'] },
          default: '',
          description: 'Có thể để trống và dùng ô Group ID bên dưới thay thế. Danh sách sẽ tự tải lại khi đổi Tài Khoản.',
        },
        {
          displayName: 'Hoặc Nhập Group ID',
          name: 'groupIdManual',
          type: 'string',
          default: '',
        },
        {
          displayName: 'Số Lượng Tin Nhắn Muốn Lấy (tự động phân trang nếu > 50 - mỗi lần gọi Zalo chỉ nhận tối đa 50, đã xác nhận qua test thật)',
          name: 'count',
          type: 'number',
          default: 50,
          typeOptions: { minValue: 1 },
        },
        {
          displayName: 'Thực tế lấy được bao nhiêu tin KHÔNG cố định - bị chặn bởi đúng thời điểm tài khoản đăng nhập qua zca-js (khác nhau mỗi lần đăng nhập lại), không phải do số lượng tin trong nhóm. Node tự dừng phân trang khi 1 trang trả về 0 tin (dấu hiệu đáng tin hơn cờ hasMore, cờ này có thể vẫn báo true dù không lấy thêm được nữa).',
          name: 'noticePaging',
          type: 'notice',
          default: '',
        },
        {
          displayName: 'Media Debounce',
          name: 'mediaDebounce',
          type: 'boolean',
          default: true,
          description: 'Gom các ảnh/video cùng 1 album (Zalo tự đánh dấu group_layout_id, áp dụng cho cả ảnh lẫn video trộn chung) thành 1 gói tin duy nhất.',
        },
        {
          displayName: 'Debounce Theo Thời Gian',
          name: 'timeDebounceEnabled',
          type: 'boolean',
          default: true,
          description: 'Gộp các gói tin liên tiếp của CÙNG người gửi nếu cách nhau trong khoảng thời gian dưới đây (vd: album ảnh + tin chữ caption gửi cách nhau vài giây).',
        },
        {
          displayName: 'Số Giây Debounce (mặc định 300s/5 phút - an toàn hơn trước nhờ cơ chế khóa gói đã đủ ảnh+chữ, không còn dễ ghép nhầm sang bài khác như trước)',
          name: 'debounceSeconds',
          type: 'number',
          default: 300,
          displayOptions: { show: { timeDebounceEnabled: [true] } },
        },
        {
          displayName: 'Tổng Thời Gian Tối Đa Cho 1 Gói (giây) - chặn việc gộp kéo dài mãi dù từng bước vẫn trong hạn debounce',
          name: 'maxTotalSpanSeconds',
          type: 'number',
          default: 300,
          displayOptions: { show: { timeDebounceEnabled: [true] } },
        },
        {
          displayName: 'Use Filtered Output',
          name: 'useFilteredOutput',
          type: 'boolean',
          default: false,
          description: 'Chỉ trả về các gói tin từ đúng (các) UID người gửi chỉ định bên dưới.',
        },
        {
          displayName: 'UID Người Gửi Cần Lọc (có thể nhập nhiều, cách nhau dấu phẩy hoặc xuống dòng)',
          name: 'filterSenderIds',
          type: 'string',
          default: '',
          displayOptions: { show: { useFilteredOutput: [true] } },
        },
        {
          displayName: 'Filtering Keyword',
          name: 'useKeywordFilter',
          type: 'boolean',
          default: false,
          description: 'Chỉ trả về các gói tin có nội dung chứa đúng (các) từ khóa bên dưới (không phân biệt hoa/thường).',
        },
        {
          displayName: 'Từ Khóa Cần Lọc (có thể nhập nhiều, cách nhau dấu phẩy hoặc xuống dòng - khớp 1 trong các từ là được)',
          name: 'filterKeywords',
          type: 'string',
          default: '',
          displayOptions: { show: { useKeywordFilter: [true] } },
        },
        {
          displayName: 'Thứ Tự Sắp Xếp',
          name: 'sortOrder',
          type: 'options',
          options: [
            { name: 'Mới Nhất Trước', value: 'newest' },
            { name: 'Cũ Nhất Trước', value: 'oldest' },
          ],
          default: 'newest',
        },
        {
          displayName: 'Mỗi gói tin có "msg_types" liệt kê đúng kiểu dữ liệu gốc bên trong (anh, video, file...) để tiện kiểm tra. Nhan dien album anh/video gop chung dua vao co group_layout_id cua Zalo, khong dua vao ten kieu tin nhan. Moi anh trong "images" co du hd_url/hd_size/id_in_group/total_item_in_group de dung truc tiep voi node Chuyen Tiep Anh Vao Nhom. Moi goi kem reference_msg_id/reference_ts (lay tu muc dau tien trong goi). GIOI HAN: chi lay duoc tin nhan gui SAU khi tai khoan dang nhap qua zca-js.',
          name: 'noticeHistory',
          type: 'notice',
          default: '',
        },
      ],
    };
    this.methods = {
      loadOptions: {
        ...accountLoadOptionsMethods(),
        ...groupLoadOptionsMethods(loginFromSession),
      },
    };
  }

  async execute() {
    const accountLabel = this.getNodeParameter('accountLabel', 0);
    if (!accountLabel) throw new Error('Missing Account.');
    const groupId = this.getNodeParameter('groupIdList', 0) || this.getNodeParameter('groupIdManual', 0);
    if (!groupId) throw new Error('Missing Group ID - choose from list or enter manually.');
    const count = this.getNodeParameter('count', 0) || 20;
    const mediaDebounce = this.getNodeParameter('mediaDebounce', 0);
    const timeDebounceEnabled = this.getNodeParameter('timeDebounceEnabled', 0);
    const debounceSeconds = timeDebounceEnabled ? this.getNodeParameter('debounceSeconds', 0) : 0;
    const maxTotalSpanSeconds = timeDebounceEnabled ? this.getNodeParameter('maxTotalSpanSeconds', 0) : 0;
    const useFilteredOutput = this.getNodeParameter('useFilteredOutput', 0);
    let filterSenderIds = useFilteredOutput ? splitList(this.getNodeParameter('filterSenderIds', 0)) : [];
    // DA XAC NHAN BANG DU LIEU THAT: khi chinh tai khoan dang dang nhap tu gui tin vao nhom,
    // Zalo tra ve from_id la "0" (khong phai UID that cua tai khoan do) o API lich su nay.
    // Neu nguoi dung dang loc theo dung UID cua chinh tai khoan dang dung, tu dong them "0"
    // vao danh sach loc de khong bi bo sot tin cua chinh minh.
    if (filterSenderIds.includes(accountLabel) && !filterSenderIds.includes('0')) {
      filterSenderIds.push('0');
    }
    const useKeywordFilter = this.getNodeParameter('useKeywordFilter', 0);
    const filterKeywords = useKeywordFilter ? splitList(this.getNodeParameter('filterKeywords', 0)) : [];
    const sortOrder = this.getNodeParameter('sortOrder', 0);
    const newestFirst = sortOrder === 'newest';

    const api = await loginFromSession(accountLabel);
    const ctx = api.ctx || (api.listener && api.listener.ctx);
    if (!ctx || !ctx.secretKey) throw new Error('Could not access internal session context (ctx.secretKey).');

    const utils = await loadZcaUtils();

    const serviceHost = (ctx.zpwServiceMap && ctx.zpwServiceMap.group_cloud_message && ctx.zpwServiceMap.group_cloud_message[0])
      || (api.zpwServiceMap && api.zpwServiceMap.group_cloud_message && api.zpwServiceMap.group_cloud_message[0]);
    if (!serviceHost) throw new Error('Could not find group_cloud_message service host in zpwServiceMap.');

    const PAGE_SIZE = 50; // gioi han cung tu Zalo, xac nhan qua test that (error_code 114 khi > 50)
    const MAX_PAGES = 20; // an toan, tranh vong lap vo han
    let globalMsgId = '0';
    let groupMsgs = [];
    let lastHasMore = 0;
    let lastMsgIdSeen = null;
    let stoppedReason = 'hoan tat';

    for (let page = 1; page <= MAX_PAGES && groupMsgs.length < count; page++) {
      const thisPageCount = Math.min(PAGE_SIZE, count - groupMsgs.length);
      const url = utils.makeURL(ctx, serviceHost + '/api/cm/getrecentv2', { nretry: 0 });
      const payload = { groupId, globalMsgId, count: thisPageCount, msgIds: [], imei: ctx.imei, src: -1 };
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
      if (outer && outer.error_code !== 0) {
        if (page === 1) {
          throw new Error('Zalo tu choi yeu cau: error_code=' + outer.error_code + ', error_message="' + outer.error_message + '".');
        }
        stoppedReason = 'loi o trang ' + page + ': error_code=' + outer.error_code + ' "' + outer.error_message + '"';
        break;
      }
      let pageData = outer;
      if (outer && typeof outer.data === 'string') {
        pageData = JSON.parse(outer.data);
      } else if (outer && outer.data && typeof outer.data === 'object') {
        pageData = outer.data;
      }

      const pageMsgs = pageData.groupMsgs || [];
      groupMsgs = groupMsgs.concat(pageMsgs);
      lastHasMore = pageData.hasMore || 0;

      if (pageMsgs.length === 0) {
        stoppedReason = 'trang ' + page + ' tra ve 0 tin - da cham ranh gioi (thoi diem dang nhap qua zca-js), khong phai het lich su that';
        break;
      }
      if (!pageData.minMsgId || pageData.minMsgId === lastMsgIdSeen) {
        stoppedReason = 'trang ' + page + ' khong tien them duoc (minMsgId khong doi)';
        break;
      }
      lastMsgIdSeen = pageData.minMsgId;
      globalMsgId = pageData.minMsgId;

      if (!lastHasMore) {
        stoppedReason = 'het lich su that cua nhom (hasMore=0)';
        break;
      }
    }

    const data = { groupMsgs, hasMore: lastHasMore, lastMsgId: lastMsgIdSeen, _stoppedReason: stoppedReason };
    const packages = buildPackages(groupMsgs, {
      mediaDebounce,
      timeDebounceEnabled,
      debounceSeconds,
      maxTotalSpanSeconds,
      filterSenderIds,
      filterKeywords,
      newestFirst,
    });

    const returnData = packages.map((p) => ({ json: { group_id: groupId, _stopped_reason: data._stoppedReason, ...p } }));

    if (!returnData.length) {
      returnData.push({
        json: {
          group_id: groupId,
          note: 'Khong co tin nhan nao (sau khi loc/gop). Co the nhom chi co tin truoc khi tai khoan dang nhap qua zca-js, hoac bo loc UID/tu khoa khong khop.',
          has_more: data.hasMore || 0,
          last_msg_id: data.lastMsgId || null,
          stopped_reason: data._stoppedReason,
        },
      });
    }

    return [returnData];
  }
}

module.exports = { ZaloGetGroupChatHistory };
