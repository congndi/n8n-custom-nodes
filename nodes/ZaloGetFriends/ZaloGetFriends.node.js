const { loginFromSession } = require('../ZaloPersonal/zaloClient');
const { mapUserFields, accountLabelProperty, accountLoadOptionsMethods } = require('../ZaloPersonal/zaloHelpers');

class ZaloGetFriends {
  constructor() {
    this.description = {
      displayName: 'Zalo - Lấy Danh Sách Bạn Bè',
      name: 'zaloGetFriends',
      icon: 'file:zalo.svg',
      group: ['transform'],
      version: 1,
      description: 'Lấy danh sách bạn bè của tài khoản Zalo, qua zca-js',
      defaults: { name: 'Zalo - Lấy Danh Sách Bạn Bè' },
      inputs: ['main'],
      outputs: ['main'],
      properties: [accountLabelProperty()],
    };
    this.methods = { loadOptions: accountLoadOptionsMethods() };
  }

  async execute() {
    const accountLabel = this.getNodeParameter('accountLabel', 0);
    if (!accountLabel) throw new Error('Missing Account.');
    const api = await loginFromSession(accountLabel);
    const returnData = [];

    const friends = await api.getAllFriends();
    for (const u of friends) {
      returnData.push({ json: mapUserFields(u) });
    }

    return [returnData];
  }
}

module.exports = { ZaloGetFriends };
