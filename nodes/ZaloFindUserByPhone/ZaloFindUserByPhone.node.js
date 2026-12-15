const { loginFromSession } = require('../ZaloPersonal/zaloClient');
const { splitList, sleep, accountLabelProperty, accountLoadOptionsMethods } = require('../ZaloPersonal/zaloHelpers');

const GENDER_NAMES = { 0: 'Nam', 1: 'Nữ' };

function mapUserBasic(phone, u) {
  const found = !!(u && u.uid);
  return {
    phone_number: phone,
    found,
    uid: found ? u.uid : '',
    display_name: found ? u.display_name : '',
    zalo_name: found ? u.zalo_name : '',
    avatar: found ? u.avatar : '',
    gender: found ? (GENDER_NAMES[u.gender] || u.gender) : '',
    dob: found ? u.dob : null,
    sdob: found ? u.sdob : '',
    status: found ? u.status : '',
    note: found ? '' : 'Khong tim thay (co the SDT khong dung Zalo, hoac nguoi dung da an thong tin tim kiem qua SDT).',
    chi_tiet: found ? { cover: u.cover, global_id: u.globalId, biz_pkg: u.bizPkg || null } : {},
  };
}

async function resolveGroupNames(api, groupIds) {
  const mergedInfo = {};
  const chunkSize = 30;
  for (let i = 0; i < groupIds.length; i += chunkSize) {
    const chunk = groupIds.slice(i, i + chunkSize);
    try {
      const info = await api.getGroupInfo(chunk);
      Object.assign(mergedInfo, info.gridInfoMap || {});
    } catch (e) {}
    if (i + chunkSize < groupIds.length) await sleep(400);
  }
  return mergedInfo;
}

class ZaloFindUserByPhone {
  constructor() {
    this.description = {
      displayName: 'Zalo - Tìm Theo SĐT',
      name: 'zaloFindUserByPhone',
      icon: 'file:zalo.svg',
      group: ['transform'],
      version: 1,
      description: 'Tìm tài khoản Zalo theo số điện thoại (một hoặc nhiều), kèm nhóm chung nếu cần, qua zca-js',
      defaults: { name: 'Zalo - Tìm Theo SĐT' },
      inputs: ['main'],
      outputs: ['main'],
      properties: [
        accountLabelProperty(),
        {
          displayName: 'Số Điện Thoại (có thể nhập nhiều, mỗi số một dòng hoặc cách nhau dấu phẩy)',
          name: 'phoneNumbers',
          type: 'string',
          default: '',
          required: true,
        },
        {
          displayName: 'Lấy Danh Sách Nhóm Chung',
          name: 'fetchMutualGroups',
          type: 'boolean',
          default: false,
          description: 'Gọi thêm 1 API riêng cho mỗi người tìm thấy để lấy số lượng và ID các nhóm chung. Đã kiểm chứng số liệu khớp đúng với Zalo Web - API hoạt động tốt với tài khoản cá nhân, dù ghi chú gốc trong thư viện mô tả là dành cho zBusiness.',
        },
        {
          displayName: 'Lấy Luôn Tên Nhóm Chung (tốn thêm lệnh gọi)',
          name: 'resolveGroupNames',
          type: 'boolean',
          default: false,
          displayOptions: { show: { fetchMutualGroups: [true] } },
        },
        {
          displayName: 'SĐT không trả về trong kết quả tìm kiếm - API Zalo không cung cấp lại số đã dùng để tìm, chỉ trả thông tin tài khoản (tên, avatar, uid...).',
          name: 'noticeNoPhone',
          type: 'notice',
          default: '',
        },
      ],
    };
    this.methods = { loadOptions: accountLoadOptionsMethods() };
  }

  async execute() {
    const accountLabel = this.getNodeParameter('accountLabel', 0);
    if (!accountLabel) throw new Error('Missing Account.');
    const phones = splitList(this.getNodeParameter('phoneNumbers', 0));
    if (!phones.length) throw new Error('Missing phone number(s).');
    const fetchMutualGroups = this.getNodeParameter('fetchMutualGroups', 0);
    const resolveNames = fetchMutualGroups ? this.getNodeParameter('resolveGroupNames', 0) : false;
    const api = await loginFromSession(accountLabel);
    const returnData = [];
    const results = [];

    if (phones.length === 1) {
      try {
        const u = await api.findUser(phones[0]);
        results.push(mapUserBasic(phones[0], u));
      } catch (e) {
        results.push({ phone_number: phones[0], found: false, error: e.message || String(e) });
      }
    } else {
      try {
        const res = await api.getMultiUsersByPhones(phones);
        for (const phone of phones) {
          results.push(mapUserBasic(phone, res[phone]));
        }
      } catch (e) {
        for (const phone of phones) {
          results.push({ phone_number: phone, found: false, error: e.message || String(e) });
        }
      }
    }

    if (fetchMutualGroups) {
      const foundUids = results.filter((r) => r.found).map((r) => r.uid);
      let groupRelateds = {};
      if (foundUids.length) {
        try {
          const res = await api.getRelatedFriendGroup(foundUids);
          groupRelateds = res.groupRelateds || {};
        } catch (e) {
          for (const r of results) {
            if (r.found) r.mutual_group_error = e.message || String(e);
          }
        }
      }

      let allGroupNames = {};
      if (resolveNames) {
        const allIds = [...new Set(Object.values(groupRelateds).flat())];
        if (allIds.length) allGroupNames = await resolveGroupNames(api, allIds);
      }

      for (const r of results) {
        if (!r.found) continue;
        const ids = groupRelateds[r.uid] || [];
        r.mutual_group_count = ids.length;
        r.mutual_group_ids = ids;
        if (resolveNames) {
          r.mutual_group_names = ids.map((gid) => (allGroupNames[gid] && allGroupNames[gid].name) || gid);
        }
      }
    }

    for (const r of results) returnData.push({ json: r });
    return [returnData];
  }
}

module.exports = { ZaloFindUserByPhone };
