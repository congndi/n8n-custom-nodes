const { sendTelegramText, telegramState } = require('../ZaloPersonal/zaloHelpers');
const { formatReportNotice } = require('../ZaloPersonal/zaloNotice');
const activity = require('../ZaloPersonal/zaloActivity');
const { periodOf, buildReport } = require('../ZaloPersonal/zaloReport');

function getWorkflowLink(executeFns) {
  try {
    const wf = executeFns.getWorkflow();
    const base = String(process.env.WEBHOOK_URL || process.env.N8N_WEBHOOK_URL || '').replace(/\/+$/, '').replace(/\/webhook.*$/, '');
    return { name: (wf && wf.name) || '', url: base && wf && wf.id ? base + '/workflow/' + wf.id : '' };
  } catch (e) {
    return { name: '', url: '' };
  }
}

const PERIOD_OPTIONS = ['yesterday', 'last24h', 'lastHours'];

class ZaloReport {
  constructor() {
    this.description = {
      displayName: 'Zalo - Báo Cáo & Sức Khỏe',
      name: 'zaloReport',
      icon: 'file:zalo.svg',
      group: ['transform'],
      version: 1,
      description: 'Tổng hợp theo kỳ mọi việc các node Zalo đã làm ở mọi workflow (tham gia nhóm, chuyển tiếp...) kèm sức khỏe hiện tại, gửi Telegram. Workflow hoặc node Zalo mới tự được nhận - không cần sửa gì khi thêm workflow mới.',
      defaults: { name: 'Zalo - Báo Cáo & Sức Khỏe' },
      inputs: ['main'],
      outputs: ['main'],
      credentials: [
        {
          name: 'telegramApi',
          required: false,
          displayOptions: {
            show: {
              notifyTelegram: [true],
              telegramChatId: [{ _cnd: { not: '__khong_the_trung_voi_chat_id__' } }],
            },
          },
        },
      ],
      properties: [
        {
          displayName: 'Kỳ Báo Cáo',
          name: 'period',
          type: 'options',
          default: 'yesterday',
          options: [
            { name: 'Cả Ngày Hôm Qua (0h–24h Giờ Việt Nam)', value: 'yesterday', description: 'Phù hợp đặt lịch buổi sáng hằng ngày, ví dụ 6h' },
            { name: '24 Giờ Gần Nhất', value: 'last24h' },
            { name: 'Số Giờ Gần Nhất (Tự Chọn)', value: 'lastHours' },
          ],
        },
        {
          displayName: 'Số Giờ',
          name: 'hours',
          type: 'number',
          typeOptions: { minValue: 1, maxValue: 168 },
          default: 24,
          displayOptions: { show: { period: ['lastHours'] } },
          description: 'Tính ngược từ bây giờ, tối đa 168 giờ (7 ngày). Nhật ký chỉ được giữ 14 ngày.',
        },
        {
          displayName: 'Chỉ Tính Workflow Có Tên Chứa',
          name: 'workflowFilter',
          type: 'string',
          default: '',
          placeholder: 'ví dụ: Zalo',
          description: 'Để TRỐNG = báo cáo MỌI workflow có dùng node Zalo (kể cả workflow mới tạo sau này). Điền từ khóa (cách nhau bằng dấu phẩy) thì chỉ tính workflow có tên chứa một trong các từ đó, không phân biệt hoa thường.',
        },
        {
          displayName: 'Bỏ Workflow Có Tên Chứa',
          name: 'workflowExclude',
          type: 'string',
          default: '',
          placeholder: 'ví dụ: thử nghiệm, test',
          description: 'Bỏ các workflow có tên chứa một trong các từ này (cách nhau bằng dấu phẩy). Để trống = không bỏ workflow nào.',
        },
        {
          displayName: 'Kèm Mục Sức Khỏe Hiện Tại',
          name: 'includeHealth',
          type: 'boolean',
          default: true,
          description: 'Bật (mặc định): thêm phần danh sách tài khoản Zalo đã lưu. Chưa có kiểm tra phiên sống/chết (Zalo chưa có node "Giữ Phiên" như Facebook).',
        },
        {
          displayName: 'Nhật ký chỉ ghi được từ lúc các node Zalo được cập nhật thêm dòng ghi log - báo cáo đầy đủ bắt đầu từ ngày kế tiếp sau khi cập nhật. Muốn xem thử ngay: chạy tay node và đổi "Kỳ Báo Cáo" thành "24 Giờ Gần Nhất".',
          name: 'noticePartial',
          type: 'notice',
          default: '',
        },
        {
          displayName: 'Notifications to Telegram',
          name: 'notifyTelegram',
          type: 'boolean',
          default: true,
        },
        {
          displayName: 'Chat ID',
          name: 'telegramChatId',
          type: 'string',
          default: '',
          displayOptions: { show: { notifyTelegram: [true] } },
        },
      ],
    };
  }

  async execute() {
    const now = Date.now();
    let kind = String(this.getNodeParameter('period', 0, 'yesterday'));
    if (!PERIOD_OPTIONS.includes(kind)) kind = 'yesterday';
    const hours = this.getNodeParameter('hours', 0, 24);
    const workflowFilter = this.getNodeParameter('workflowFilter', 0, '') || '';
    const workflowExclude = this.getNodeParameter('workflowExclude', 0, '') || '';
    const includeHealth = this.getNodeParameter('includeHealth', 0, true);

    const tgs = await telegramState(this, 0);
    const workflow = getWorkflowLink(this);
    const period = periodOf(kind, now, hours);

    const report = buildReport({
      now, period, entries: activity.readAll(),
      include: workflowFilter, exclude: workflowExclude, health: !!includeHealth,
      baseUrl: workflow.url ? workflow.url.replace(/\/workflow\/.*$/, '') : '',
    });

    const parts = formatReportNotice(report, { workflow, atMs: now });

    if (tgs.tg) {
      for (const part of parts) {
        await sendTelegramText(tgs.tg.token, tgs.tg.chatId, part);
      }
    }

    return [[{ json: { report: true, ...report } }]];
  }
}

module.exports = { ZaloReport };
