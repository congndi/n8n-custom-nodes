const { loginFromSession } = require('../ZaloPersonal/zaloClient');
const {
  cleanId,
  mapUserFields,
  accountLabelProperty,
  accountLoadOptionsMethods,
  recoverMissingGroupMembers,
} = require('../ZaloPersonal/zaloHelpers');
const activity = require('../ZaloPersonal/zaloActivity');

class ZaloGetGroupMembers {
  constructor() {
    this.description = {
      displayName: 'Zalo - Lấy Thành Viên Nhóm',
      name: 'zaloGetGroupMembers',
      icon: 'file:zalo.svg',
      group: ['transform'],
      version: 1,
      description: 'Lấy danh sách thành viên của một nhóm Zalo, qua zca-js',
      defaults: { name: 'Zalo - Lấy Thành Viên Nhóm' },
      inputs: ['main'],
      outputs: ['main'],
      properties: [
        accountLabelProperty(),
        {
          displayName: 'Group ID',
          name: 'groupId',
          type: 'string',
          default: '',
          required: true,
        },
        {
          displayName: 'Tự Động Dò Thêm Nếu Thiếu Thành Viên',
          name: 'autoRecoverMissing',
          type: 'boolean',
          default: true,
          description: 'Bật: nếu Zalo báo tổng số thành viên (totalMember) nhiều hơn số lấy được ở lần hỏi đầu, tự hỏi lại riêng nhóm này, rồi nếu vẫn thiếu thì dò tiếp qua link mời nhóm (phân trang) để gom thêm. Vẫn có thể còn thiếu một phần nhỏ nếu nhóm không bật link mời và tài khoản không phải admin.',
        },
        {
          displayName: 'Link Mời Nhóm (tuỳ chọn, chỉ dùng khi thiếu thành viên)',
          name: 'groupLink',
          type: 'string',
          default: '',
          placeholder: 'https://zalo.me/g/xxxxxxx',
          description: 'Chỉ cần nhập khi bật "Tự Động Dò Thêm" và nhóm KHÔNG tự bật link mời (nên node không tự đọc được link) - dán link mời do quản trị viên nhóm lấy, để node dùng link này dò thêm thành viên còn thiếu.',
          displayOptions: { show: { autoRecoverMissing: [true] } },
        },
      ],
    };
    this.methods = { loadOptions: accountLoadOptionsMethods() };
  }

  async execute() {
    const accountLabel = this.getNodeParameter('accountLabel', 0);
    if (!accountLabel) throw new Error('Missing Account.');
    const groupId = this.getNodeParameter('groupId', 0);
    if (!groupId) throw new Error('Missing Group ID.');
    const autoRecoverMissing = this.getNodeParameter('autoRecoverMissing', 0, true);
    const groupLink = String(this.getNodeParameter('groupLink', 0, '') || '').trim();
    const api = await loginFromSession(accountLabel);
    const returnData = [];

    const res = await api.getGroupInfo(groupId);
    const info = res.gridInfoMap[groupId];
    if (!info) throw new Error('Could not fetch group info (wrong ID or no permission).');

    const ids = new Set();
    const memberMeta = {};
    for (const id of info.memberIds || []) ids.add(cleanId(id));
    for (const id of info.memVerList || []) ids.add(cleanId(id));
    for (const m of info.currentMems || []) {
      if (m && m.id) {
        const cid = cleanId(m.id);
        ids.add(cid);
        memberMeta[cid] = m;
      }
    }

    // Bo sung: Zalo doi khi tra thieu ngay tu lan hoi dau (totalMember > so ID thuc nhan duoc) -
    // thu phuc hoi them qua: hoi lai rieng nhom, roi den do qua link moi (xem zaloHelpers.js).
    let recoverDiag = [];
    if (autoRecoverMissing) {
      recoverDiag = await recoverMissingGroupMembers(api, groupId, info, ids, memberMeta, groupLink);
    }

    const profiles = {};
    const idArr = [...ids];
    for (let i = 0; i < idArr.length; i += 50) {
      const batch = idArr.slice(i, i + 50);
      try {
        const u = await api.getUserInfo(batch);
        for (const [k, v] of Object.entries(u.changed_profiles || {})) {
          profiles[cleanId(k)] = v;
        }
      } catch (e) {}
    }

    const adminSet = new Set((info.adminIds || []).map(String));
    const total = info.totalMember || 0;
    const complete = idArr.length >= total && total > 0;
    const note = !complete && total > 0
      ? 'Zalo báo ' + total + ' thành viên nhưng chỉ lấy được ' + idArr.length + ' (' + (recoverDiag.length ? recoverDiag.join('; ') : 'chưa thử dò thêm') + '). Phần thiếu thường là người đã bị chặn/chờ duyệt, tài khoản đã xoá, hoặc nhóm không bật link mời để dò tiếp - Zalo không trả về cho các trường hợp này.'
      : '';

    for (const id of idArr) {
      const p = profiles[id];
      const cur = memberMeta[id];
      const base = p
        ? mapUserFields(p)
        : {
            user_id: id,
            display_name: (cur && (cur.dName || cur.zaloName)) || '',
            zalo_name: (cur && cur.zaloName) || '',
            phone_number: '',
            gender: null,
            dob: null,
            sdob: '',
            status: '',
            avatar: (cur && cur.avatar) || '',
            is_friend: false,
            is_blocked: false,
            chi_tiet: {},
          };
      returnData.push({
        json: {
          group_id: groupId,
          group_name: info.name,
          member_id: id,
          display_name: base.display_name,
          zalo_name: base.zalo_name,
          phone_number: base.phone_number,
          gender: base.gender,
          dob: base.dob,
          sdob: base.sdob,
          avatar: base.avatar,
          is_admin: adminSet.has(id),
          is_creator: String(info.creatorId) === id,
          chi_tiet: {
            ...base.chi_tiet,
            roster_complete: complete,
            total_member_reported: total,
            members_fetched: idArr.length,
            has_more_member: info.hasMoreMember || 0,
            recover_steps: recoverDiag,
          },
          note: note || undefined,
        },
      });
    }
    if (idArr.length === 0) {
      returnData.push({
        json: {
          group_id: groupId,
          group_name: info.name,
          member_id: '',
          display_name: '',
          zalo_name: '',
          phone_number: '',
          gender: null,
          dob: null,
          sdob: '',
          avatar: '',
          is_admin: false,
          is_creator: false,
          note: 'Could not fetch members (group has member-view locked, or account lacks permission).',
          chi_tiet: {
            roster_complete: false,
            total_member_reported: total,
            members_fetched: 0,
            has_more_member: info.hasMoreMember || 0,
            recover_steps: recoverDiag,
          },
        },
      });
    }

    // Ghi vao nhat ky hoat dong dung chung - theo dung quy tac chung cua goi node: moi node
    // Zalo deu phai goi activity.record() truoc khi tra ve.
    activity.record(this, activity.fromGetGroupMembers(returnData.map((r) => r.json), null));

    return [returnData];
  }
}

module.exports = { ZaloGetGroupMembers };
