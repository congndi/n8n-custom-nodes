const { loginFromSession } = require('../ZaloPersonal/zaloClient');
const { sleep, accountLabelProperty, accountLoadOptionsMethods } = require('../ZaloPersonal/zaloHelpers');

const GROUP_TYPE_NAMES = { 1: 'Group', 2: 'Community' };

class ZaloGetGroups {
  constructor() {
    this.description = {
      displayName: 'Zalo - Lấy Danh Sách Nhóm',
      name: 'zaloGetGroups',
      icon: 'file:zalo.svg',
      group: ['transform'],
      version: 1,
      description: 'Lấy danh sách tất cả nhóm Zalo của tài khoản, kèm chi tiết từng nhóm nếu cần, qua zca-js',
      defaults: { name: 'Zalo - Lấy Danh Sách Nhóm' },
      inputs: ['main'],
      outputs: ['main'],
      properties: [
        accountLabelProperty(),
        {
          displayName: 'Lấy Chi Tiết Từng Nhóm (tên, mô tả, thành viên...)',
          name: 'fetchDetails',
          type: 'boolean',
          default: true,
          description: 'Tắt: chỉ trả về Group ID thô, nhanh hơn nhiều với tài khoản nhiều nhóm. Bật: gọi thêm thông tin chi tiết từng nhóm (tốn thời gian hơn vì phải gọi theo lô).',
        },
      ],
    };
    this.methods = { loadOptions: accountLoadOptionsMethods() };
  }

  async execute() {
    const accountLabel = this.getNodeParameter('accountLabel', 0);
    if (!accountLabel) throw new Error('Missing Account.');
    const fetchDetails = this.getNodeParameter('fetchDetails', 0);
    const api = await loginFromSession(accountLabel);
    const returnData = [];

    const all = await api.getAllGroups();
    const groupIds = Object.keys(all.gridVerMap || {});

    if (!fetchDetails) {
      for (const gid of groupIds) {
        returnData.push({ json: { group_id: gid } });
      }
      return [returnData];
    }

    const chunkSize = 30;
    const mergedInfo = {};
    const handledIds = new Set();
    let errorCount = 0;

    for (let i = 0; i < groupIds.length; i += chunkSize) {
      const chunk = groupIds.slice(i, i + chunkSize);
      try {
        const info = await api.getGroupInfo(chunk);
        Object.assign(mergedInfo, info.gridInfoMap || {});
      } catch (e) {
        for (const gid of chunk) {
          returnData.push({
            json: { group_id: gid, group_name: '', error: 'Batch fetch error: ' + (e.message || e) },
          });
          handledIds.add(gid);
          errorCount++;
        }
      }
      if (i + chunkSize < groupIds.length) await sleep(400);
    }

    for (const gid of groupIds) {
      const g = mergedInfo[gid];
      if (!g) continue;
      handledIds.add(gid);
      const setting = g.setting || {};
      returnData.push({
        json: {
          group_id: gid,
          group_name: g.name,
          description: g.desc || '',
          avatar: g.avt || '',
          type: GROUP_TYPE_NAMES[g.type] || g.type,
          total_member: g.totalMember,
          max_member: g.maxMember,
          creator_id: g.creatorId,
          admin_count: (g.adminIds || []).length,
          created_time: g.createdTime,
          chi_tiet: {
            sub_type: g.subType,
            full_avatar: g.fullAvt || '',
            has_more_member: g.hasMoreMember || 0,
            admin_ids: g.adminIds || [],
            member_ids: g.memberIds || [],
            member_ids_count: (g.memberIds || []).length,
            member_ids_note: 'Danh sách thô, có thể không đầy đủ với nhóm lớn hoặc bị khóa xem thành viên. Dùng node "Lấy Thành Viên Nhóm" để có danh sách chắc chắn đầy đủ kèm tên.',
            group_version: g.version,
            global_id: g.globalId,
            visibility: g.visibility,
            e2ee: g.e2ee === 1,
            lock_send_msg: setting.lockSendMsg === 1,
            lock_create_post: setting.lockCreatePost === 1,
            lock_create_poll: setting.lockCreatePoll === 1,
            lock_view_member: setting.lockViewMember === 1,
            join_approval_required: setting.joinAppr === 1,
            add_member_only: setting.addMemberOnly === 1,
            set_topic_only: setting.setTopicOnly === 1,
            enable_msg_history: setting.enableMsgHistory === 1,
          },
        },
      });
    }

    for (const gid of groupIds) {
      if (!handledIds.has(gid)) {
        returnData.push({ json: { group_id: gid, group_name: '', error: 'No info returned for this group.' } });
        errorCount++;
      }
    }

    returnData.push({
      json: {
        _summary: true,
        groups_requested_count: groupIds.length,
        groups_fetched_count: groupIds.length - errorCount,
        groups_error_count: errorCount,
        groups_complete: errorCount === 0,
      },
    });

    return [returnData];
  }
}

module.exports = { ZaloGetGroups };
