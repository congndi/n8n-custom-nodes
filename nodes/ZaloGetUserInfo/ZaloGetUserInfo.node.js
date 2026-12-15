const { loginFromSession } = require('../ZaloPersonal/zaloClient');
const { mapUserFields, accountLabelProperty, accountLoadOptionsMethods } = require('../ZaloPersonal/zaloHelpers');

class ZaloGetUserInfo {
  constructor() {
    this.description = {
      displayName: 'Zalo - Lấy Thông Tin User',
      name: 'zaloGetUserInfo',
      icon: 'file:zalo.svg',
      group: ['transform'],
      version: 1,
      description: 'Lấy thông tin một hoặc nhiều user Zalo theo ID, qua zca-js',
      defaults: { name: 'Zalo - Lấy Thông Tin User' },
      inputs: ['main'],
      outputs: ['main'],
      properties: [
        accountLabelProperty(),
        {
          displayName: 'User ID',
          name: 'userId',
          type: 'string',
          default: '',
          required: true,
          description: 'Có thể nhập nhiều ID cách nhau bằng dấu phẩy',
        },
      ],
    };
    this.methods = { loadOptions: accountLoadOptionsMethods() };
  }

  async execute() {
    const accountLabel = this.getNodeParameter('accountLabel', 0);
    if (!accountLabel) throw new Error('Missing Account.');
    const userIdParam = this.getNodeParameter('userId', 0);
    const ids = String(userIdParam).split(',').map((s) => s.trim()).filter(Boolean);
    if (ids.length === 0) throw new Error('Missing User ID.');
    const api = await loginFromSession(accountLabel);
    const returnData = [];

    const res = await api.getUserInfo(ids);
    for (const u of Object.values(res.changed_profiles || {})) {
      returnData.push({ json: mapUserFields(u) });
    }

    return [returnData];
  }
}

module.exports = { ZaloGetUserInfo };
