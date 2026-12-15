const { loginFromSession } = require('../ZaloPersonal/zaloClient');
const { accountLabelProperty, accountLoadOptionsMethods, groupLoadOptionsMethods, friendLoadOptionsMethods } = require('../ZaloPersonal/zaloHelpers');

async function fetchUrlToAttachment(url, timeoutMs) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  let res;
  try {
    res = await fetch(url, { signal: controller.signal });
  } catch (e) {
    throw new Error('Could not fetch avatar URL: ' + (e.message || e));
  } finally {
    clearTimeout(timer);
  }
  if (!res.ok) throw new Error('Failed to fetch avatar from URL (HTTP ' + res.status + ')');
  const buf = Buffer.from(await res.arrayBuffer());
  return { data: buf, filename: 'avatar.jpg', metadata: { totalSize: buf.length } };
}

class ZaloUpdateGroupProfile {
  constructor() {
    this.description = {
      displayName: 'Zalo - Đổi Tên/Ảnh Nhóm',
      name: 'zaloUpdateGroupProfile',
      icon: 'file:zalo.svg',
      group: ['transform'],
      version: 1,
      description: 'Đổi tên và/hoặc ảnh đại diện một nhóm Zalo, qua zca-js',
      defaults: { name: 'Zalo - Đổi Tên/Ảnh Nhóm' },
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
        {
          displayName: 'Tên Nhóm Mới (để trống nếu không đổi tên)',
          name: 'newName',
          type: 'string',
          default: '',
        },
        {
          displayName: 'Nguồn Ảnh Đại Diện Mới',
          name: 'avatarSourceType',
          type: 'options',
          options: [
            { name: 'Không Đổi Ảnh', value: 'none' },
            { name: 'Từ URL', value: 'url' },
            { name: 'Đường Dẫn File Trên Server n8n', value: 'filePath' },
            { name: 'Binary (từ Node Trước)', value: 'binary' },
          ],
          default: 'none',
        },
        {
          displayName: 'Avatar URL',
          name: 'avatarUrl',
          type: 'string',
          default: '',
          displayOptions: { show: { avatarSourceType: ['url'] } },
        },
        {
          displayName: 'Đường Dẫn File Ảnh (trên server n8n)',
          name: 'avatarFilePath',
          type: 'string',
          default: '',
          displayOptions: { show: { avatarSourceType: ['filePath'] } },
        },
        {
          displayName: 'Tên Trường Binary',
          name: 'avatarBinaryProperty',
          type: 'string',
          default: 'data',
          displayOptions: { show: { avatarSourceType: ['binary'] } },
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
    const newName = this.getNodeParameter('newName', 0);
    const avatarSourceType = this.getNodeParameter('avatarSourceType', 0);

    const api = await loginFromSession(accountLabel);
    const result = { group_id: groupId, chi_tiet: {} };

    if (newName) {
      const res = await api.changeGroupName(newName, groupId);
      result.name_changed = true;
      result.chi_tiet.name_change_status = res.status;
    } else {
      result.name_changed = false;
    }

    if (avatarSourceType && avatarSourceType !== 'none') {
      let avatarSource;
      if (avatarSourceType === 'url') {
        const url = this.getNodeParameter('avatarUrl', 0);
        if (!url) throw new Error('Missing Avatar URL.');
        avatarSource = await fetchUrlToAttachment(url, 20000);
      } else if (avatarSourceType === 'filePath') {
        const filePath = this.getNodeParameter('avatarFilePath', 0);
        if (!filePath) throw new Error('Missing avatar file path.');
        avatarSource = filePath;
      } else if (avatarSourceType === 'binary') {
        const propName = this.getNodeParameter('avatarBinaryProperty', 0);
        if (!propName) throw new Error('Missing binary property name.');
        const buf = await this.helpers.getBinaryDataBuffer(0, propName);
        avatarSource = { data: buf, filename: 'avatar.jpg', metadata: { totalSize: buf.length } };
      }
      await api.changeGroupAvatar(avatarSource, groupId);
      result.avatar_changed = true;
    } else {
      result.avatar_changed = false;
    }

    return [[{ json: result }]];
  }
}

module.exports = { ZaloUpdateGroupProfile };
