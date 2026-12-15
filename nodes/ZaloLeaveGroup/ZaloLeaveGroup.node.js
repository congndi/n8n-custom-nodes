const { loginFromSession } = require('../ZaloPersonal/zaloClient');
const { sleep, splitList, accountLabelProperty, accountLoadOptionsMethods, groupLoadOptionsMethods, friendLoadOptionsMethods } = require('../ZaloPersonal/zaloHelpers');

class ZaloLeaveGroup {
  constructor() {
    this.description = {
      displayName: 'Zalo - Rời Nhóm',
      name: 'zaloLeaveGroup',
      icon: 'file:zalo.svg',
      group: ['transform'],
      version: 1,
      description: 'Rời khỏi một hoặc nhiều nhóm Zalo, qua zca-js',
      defaults: { name: 'Zalo - Rời Nhóm' },
      inputs: ['main'],
      outputs: ['main'],
      properties: [
        accountLabelProperty(),
        {
          displayName: 'Chọn Nhóm',
          name: 'groupIdsList',
          type: 'multiOptions',
          typeOptions: { loadOptionsMethod: 'getGroupsForAccount', loadOptionsDependsOn: ['accountLabel'] },
          default: [],
          description: 'Có thể để trống và dùng ô Group ID bên dưới thay thế.',
        },
        {
          displayName: 'Hoặc Nhập Group ID (nhiều ID cách nhau dấu phẩy hoặc xuống dòng)',
          name: 'groupIdsManual',
          type: 'string',
          default: '',
        },
        {
          displayName: 'Rời Âm Thầm (Silent)',
          name: 'silent',
          type: 'boolean',
          default: false,
          description: 'Bật: rời nhóm không hiện thông báo "đã rời nhóm" cho thành viên khác (nếu Zalo hỗ trợ).',
        },
        {
          displayName: 'Nghỉ Giữa Mỗi Lần Rời (giây)',
          name: 'delaySec',
          type: 'number',
          default: 2,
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
    const fromList = this.getNodeParameter('groupIdsList', 0) || [];
    const fromManual = splitList(this.getNodeParameter('groupIdsManual', 0));
    const silent = this.getNodeParameter('silent', 0);
    const delaySec = this.getNodeParameter('delaySec', 0) || 2;
    const targets = [...new Set([...fromList, ...fromManual])].filter(Boolean);
    if (!targets.length) throw new Error('Missing group(s) to leave - choose from list or enter Group ID.');

    const api = await loginFromSession(accountLabel);
    const returnData = [];

    for (let i = 0; i < targets.length; i++) {
      try {
        const res = await api.leaveGroup(targets[i], silent);
        returnData.push({ json: { group_id: targets[i], status: 'left', chi_tiet: { member_errors: res.memberError || [] } } });
      } catch (e) {
        returnData.push({ json: { group_id: targets[i], status: 'error', error: e.message || String(e) } });
      }
      if (i < targets.length - 1) await sleep(delaySec * 1000);
    }

    return [returnData];
  }
}

module.exports = { ZaloLeaveGroup };
