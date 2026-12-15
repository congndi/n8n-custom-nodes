const { loginFromSession } = require('../ZaloPersonal/zaloClient');
const {
  sleep,
  splitList,
  accountLabelProperty,
  accountLoadOptionsMethods,
  friendLoadOptionsMethods,
  groupLoadOptionsMethods,
  chunkArray,
} = require('../ZaloPersonal/zaloHelpers');

async function resolveMemberIds(executeFns, api, mode) {
  if (mode === 'uid') {
    const ids = splitList(executeFns.getNodeParameter('memberUid', 0));
    if (!ids.length) throw new Error('Missing User ID.');
    return ids;
  }
  if (mode === 'list') {
    const ids = executeFns.getNodeParameter('memberFriendsList', 0) || [];
    if (!ids.length) throw new Error('No friends selected.');
    return ids;
  }
  if (mode === 'all') {
    const friends = await api.getAllFriends();
    return friends.map((f) => f.userId);
  }
  if (mode === 'tag') {
    const labelId = executeFns.getNodeParameter('memberTag', 0);
    if (!labelId) throw new Error('Missing selected tag.');
    const [labelsRes, friends] = await Promise.all([api.getLabels(), api.getAllFriends()]);
    const label = (labelsRes.labelData || []).find((l) => String(l.id) === String(labelId));
    if (!label) throw new Error('Tag not found (it may have been deleted).');
    const friendIds = new Set(friends.map((f) => f.userId));
    const ids = (label.conversations || []).filter((id) => friendIds.has(id));
    if (!ids.length) throw new Error('No friends found with this tag.');
    return ids;
  }
  throw new Error('Unknown member mode.');
}

async function resolveTargetGroupIds(executeFns, api, mode) {
  if (mode === 'manual') {
    const ids = splitList(executeFns.getNodeParameter('groupIdsManual', 0));
    if (!ids.length) throw new Error('Missing Group ID.');
    return ids;
  }
  if (mode === 'list') {
    const ids = executeFns.getNodeParameter('groupsList', 0) || [];
    if (!ids.length) throw new Error('No groups selected.');
    return ids;
  }
  if (mode === 'all') {
    const all = await api.getAllGroups();
    return Object.keys(all.gridVerMap || {});
  }
  if (mode === 'tag') {
    const labelId = executeFns.getNodeParameter('groupTag', 0);
    if (!labelId) throw new Error('Missing selected tag.');
    const [labelsRes, groupsRes] = await Promise.all([api.getLabels(), api.getAllGroups()]);
    const label = (labelsRes.labelData || []).find((l) => String(l.id) === String(labelId));
    if (!label) throw new Error('Tag not found (it may have been deleted).');
    const groupIdSet = new Set(Object.keys(groupsRes.gridVerMap || {}));
    const ids = (label.conversations || []).filter((id) => groupIdSet.has(id));
    if (!ids.length) throw new Error('No groups found with this tag.');
    return ids;
  }
  throw new Error('Unknown group mode.');
}

class ZaloAddUserToGroup {
  constructor() {
    this.description = {
      displayName: 'Zalo - Thêm Thành Viên Vào Nhóm',
      name: 'zaloAddUserToGroup',
      icon: 'file:zalo.svg',
      group: ['transform'],
      version: 1,
      description: 'Thêm một hoặc nhiều người vào một hoặc nhiều nhóm Zalo, qua zca-js',
      defaults: { name: 'Zalo - Thêm Thành Viên Vào Nhóm' },
      inputs: ['main'],
      outputs: ['main'],
      properties: [
        accountLabelProperty(),
        {
          displayName: 'Thêm Ai',
          name: 'memberMode',
          type: 'options',
          options: [
            { name: 'Theo UID (nhập tay, có thể nhiều)', value: 'uid' },
            { name: 'Chọn Bạn Bè (một hoặc nhiều)', value: 'list' },
            { name: 'Tất Cả Bạn Bè', value: 'all' },
            { name: 'Theo Tag', value: 'tag' },
          ],
          default: 'uid',
        },
        {
          displayName: 'User ID (nhiều ID cách nhau dấu phẩy hoặc xuống dòng)',
          name: 'memberUid',
          type: 'string',
          default: '',
          displayOptions: { show: { memberMode: ['uid'] } },
        },
        {
          displayName: 'Chọn Bạn Bè',
          name: 'memberFriendsList',
          type: 'multiOptions',
          typeOptions: { loadOptionsMethod: 'getFriendsForAccount', loadOptionsDependsOn: ['accountLabel'] },
          default: [],
          displayOptions: { show: { memberMode: ['list'] } },
        },
        {
          displayName: 'Chọn Tag',
          name: 'memberTag',
          type: 'options',
          typeOptions: { loadOptionsMethod: 'getLabelsForAccount', loadOptionsDependsOn: ['accountLabel'] },
          default: '',
          displayOptions: { show: { memberMode: ['tag'] } },
        },
        {
          displayName: 'Thêm Vào Nhóm Nào',
          name: 'groupMode',
          type: 'options',
          options: [
            { name: 'Theo Group ID (nhập tay, có thể nhiều)', value: 'manual' },
            { name: 'Chọn Nhóm (một hoặc nhiều)', value: 'list' },
            { name: 'Tất Cả Nhóm Đã Tham Gia', value: 'all' },
            { name: 'Theo Tag Nhóm', value: 'tag' },
          ],
          default: 'manual',
        },
        {
          displayName: 'Group ID (nhiều ID cách nhau dấu phẩy hoặc xuống dòng)',
          name: 'groupIdsManual',
          type: 'string',
          default: '',
          displayOptions: { show: { groupMode: ['manual'] } },
        },
        {
          displayName: 'Chọn Nhóm',
          name: 'groupsList',
          type: 'multiOptions',
          typeOptions: { loadOptionsMethod: 'getGroupsForAccount', loadOptionsDependsOn: ['accountLabel'] },
          default: [],
          displayOptions: { show: { groupMode: ['list'] } },
        },
        {
          displayName: 'Chọn Tag Nhóm',
          name: 'groupTag',
          type: 'options',
          typeOptions: { loadOptionsMethod: 'getLabelsForAccount', loadOptionsDependsOn: ['accountLabel'] },
          default: '',
          displayOptions: { show: { groupMode: ['tag'] } },
        },
        {
          displayName: 'Số Người Mỗi Lô (chưa xác nhận giới hạn thật từ Zalo - mặc định an toàn, có thể chỉnh)',
          name: 'memberBatchSize',
          type: 'number',
          default: 50,
        },
        {
          displayName: 'Nghỉ Giữa Mỗi Lần Gọi (giây)',
          name: 'delaySec',
          type: 'number',
          default: 3,
        },
      ],
    };
    this.methods = {
      loadOptions: {
        ...accountLoadOptionsMethods(),
        ...friendLoadOptionsMethods(loginFromSession),
        ...groupLoadOptionsMethods(loginFromSession),
      },
    };
  }

  async execute() {
    const accountLabel = this.getNodeParameter('accountLabel', 0);
    if (!accountLabel) throw new Error('Missing Account.');
    const memberMode = this.getNodeParameter('memberMode', 0);
    const groupMode = this.getNodeParameter('groupMode', 0);
    const batchSize = this.getNodeParameter('memberBatchSize', 0) || 50;
    const delaySec = this.getNodeParameter('delaySec', 0) || 3;

    const api = await loginFromSession(accountLabel);
    const memberIds = await resolveMemberIds(this, api, memberMode);
    const groupIds = await resolveTargetGroupIds(this, api, groupMode);
    const memberBatches = chunkArray(memberIds, batchSize);

    const returnData = [];
    let isFirst = true;

    for (const groupId of groupIds) {
      for (let i = 0; i < memberBatches.length; i++) {
        if (!isFirst) await sleep(delaySec * 1000);
        isFirst = false;
        try {
          const res = await api.addUserToGroup(memberBatches[i], groupId);
          const errorData = res.error_data || {};
          const alreadyMemberIds = errorData['178'] || [];
          returnData.push({
            json: {
              group_id: groupId,
              success_count: memberBatches[i].length - (res.errorMembers || []).length,
              members_attempted: memberBatches[i].length,
              already_member_ids: alreadyMemberIds,
              chi_tiet: {
                batch_index: i + 1,
                total_batches: memberBatches.length,
                error_members: res.errorMembers || [],
                error_data: errorData,
                already_member_note: alreadyMemberIds.length ? 'Ma loi 178 xac nhan: cac ID nay da la thanh vien cua nhom tu truoc, khong phai loi quyen han.' : undefined,
              },
            },
          });
        } catch (e) {
          returnData.push({
            json: {
              group_id: groupId,
              status: 'error',
              error: e.message || String(e),
              chi_tiet: {
                batch_index: i + 1,
                total_batches: memberBatches.length,
                members_attempted: memberBatches[i].length,
              },
            },
          });
        }
      }
    }

    return [returnData];
  }
}

module.exports = { ZaloAddUserToGroup };
