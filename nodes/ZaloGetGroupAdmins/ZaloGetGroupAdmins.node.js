const { loginFromSession } = require('../ZaloPersonal/zaloClient');
const { accountLabelProperty, accountLoadOptionsMethods, groupLoadOptionsMethods, friendLoadOptionsMethods } = require('../ZaloPersonal/zaloHelpers');

class ZaloGetGroupAdmins {
  constructor() {
    this.description = {
      displayName: 'Zalo - Danh Sách Quản Trị Viên',
      name: 'zaloGetGroupAdmins',
      icon: 'file:zalo.svg',
      group: ['transform'],
      version: 1,
      description: 'Lấy danh sách quản trị viên (và trưởng nhóm) của một nhóm Zalo, kèm tên hiển thị, qua zca-js',
      defaults: { name: 'Zalo - Danh Sách Quản Trị Viên' },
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
          description: 'Có thể để trống và dùng ô Group ID bên dưới thay thế.',
        },
        {
          displayName: 'Hoặc Nhập Group ID',
          name: 'groupIdManual',
          type: 'string',
          default: '',
        },
      ],
    };
    this.methods = {
      loadOptions: {
        ...accountLoadOptionsMethods(),
        ...groupLoadOptionsMethods(loginFromSession),
        ...friendLoadOptionsMethods(loginFromSession),
      },
    };
  }

  async execute() {
    const accountLabel = this.getNodeParameter('accountLabel', 0);
    if (!accountLabel) throw new Error('Missing Account.');
    const groupId = this.getNodeParameter('groupIdList', 0) || this.getNodeParameter('groupIdManual', 0);
    if (!groupId) throw new Error('Missing Group ID - choose from list or enter manually.');

    const api = await loginFromSession(accountLabel);
    const res = await api.getGroupInfo(groupId);
    const info = res.gridInfoMap[groupId];
    if (!info) throw new Error('Could not fetch group info (wrong ID or no permission).');

    const adminIds = info.adminIds || [];
    const creatorId = info.creatorId;
    const allIds = [...new Set([creatorId, ...adminIds].filter(Boolean))];

    const returnData = [];
    if (allIds.length === 0) {
      returnData.push({ json: { group_id: groupId, group_name: info.name, note: 'No admins or creator found.' } });
      return [returnData];
    }

    let profiles = {};
    try {
      const membersInfo = await api.getGroupMembersInfo(allIds);
      profiles = membersInfo.profiles || {};
    } catch (e) {}

    for (const id of allIds) {
      const p = profiles[id] || {};
      returnData.push({
        json: {
          group_id: groupId,
          group_name: info.name,
          member_id: id,
          display_name: p.displayName || '',
          zalo_name: p.zaloName || '',
          is_creator: id === creatorId,
          is_admin: adminIds.includes(id),
        },
      });
    }

    return [returnData];
  }
}

module.exports = { ZaloGetGroupAdmins };
