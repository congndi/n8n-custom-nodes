const { Zalo } = require('zca-js');
const { saveSessionFor, loadSessionFor } = require('./session');
const {
  sendTelegramText, sendTelegramPhoto, buildLoginNotifyText,
  lookupServerIp, lookupIpLocation, parseUserAgentOsAndBrowser, findZpwSekExpiry, canonIp,
  telegramState,
} = require('./zaloHelpers');

const CUSTOM_NODE_VERSION = '2.0.0';

function sanitizeLabel(name) {
  return String(name || '').trim().toLowerCase().replace(/[^a-z0-9_]+/g, '_').replace(/^_+|_+$/g, '');
}

async function fetchAccountProfile(api) {
  try {
    const info = await api.fetchAccountInfo();
    return (info && info.profile) || null;
  } catch (e) {
    return null;
  }
}

async function countAccountStats(api) {
  const result = {};
  try { const g = await api.getAllGroups(); result.groups = Object.keys(g.gridVerMap || {}).length; } catch (e) { result.groups = null; }
  try { const l = await api.getLabels(); result.tags = (l.labelData || []).length; } catch (e) { result.tags = null; }
  try { const f = await api.getAllFriends(); result.friends = (f || []).length; } catch (e) { result.friends = null; }
  return result;
}
function formatAccountStats(stats) {
  return [
    (stats.groups != null ? stats.groups : '?') + ' nhóm',
    (stats.tags != null ? stats.tags : '?') + ' tag',
    (stats.friends != null ? stats.friends : '?') + ' bạn bè',
  ].join(' · ');
}
function buildNote(cookieCount, stats) {
  return [
    cookieCount != null ? cookieCount + ' cookie' : null,
    stats ? formatAccountStats(stats) : null,
  ].filter(Boolean).join(' · ');
}

const pendingBackground = new Set();
function runInBackground(promise) {
  const p = Promise.resolve(promise).catch(() => {});
  pendingBackground.add(p);
  p.finally(() => pendingBackground.delete(p));
  return p;
}

class LoginZaloPersonal {
  constructor() {
    this.description = {
      displayName: 'Zalo - Đăng Nhập (Login)',
      name: 'loginZaloPersonal',
      icon: 'file:zalo.svg',
      group: ['transform'],
      version: 1,
      description: 'Đăng nhập hoặc nhập phiên thủ công Zalo (nhiều tài khoản), qua zca-js. Mỗi tài khoản được nhận diện theo userId thật, không theo tên. Để xóa tài khoản đã lưu, dùng node riêng "Zalo - Xóa Tài Khoản".',
      defaults: { name: 'Zalo - Đăng Nhập (Login)' },
      inputs: ['main'],
      outputs: ['main'],
      // Thu tu trong panel: n8n dat o credential NGAY TRUOC tham so hien thi CUOI CUNG ma
      // displayOptions cua credential nhac toi. Credential nhac toi ca cong tac lan Chat ID
      // (dieu kien "not" luon dung voi moi gia tri Chat ID, chi de "neo" vi tri) nen o
      // credential roi vao GIUA hai o do: [Notifications to Telegram] -> [Credential] -> [Chat ID].
      credentials: [
        {
          name: 'telegramApi',
          required: false,
          displayOptions: {
            show: {
              operation: ['loginQr', 'importSession'],
              notifyTelegram: [true],
              telegramChatId: [{ _cnd: { not: '__khong_the_trung_voi_chat_id__' } }],
            },
          },
        },
      ],
      properties: [
        {
          displayName: 'Operation',
          name: 'operation',
          type: 'options',
          noDataExpression: true,
          options: [
            { name: 'Login Zalo by QR', value: 'loginQr', action: 'Login Zalo by QR' },
            { name: 'Nhập Phiên Thủ Công (Webhook)', value: 'importSession', action: 'Nhập phiên thủ công' },
          ],
          default: 'loginQr',
        },
        {
          displayName: 'Tên Tài Khoản (chỉ để hiển thị)',
          name: 'accountLabel',
          type: 'string',
          default: '',
          description: 'Tên bạn tự đặt để dễ nhận biết. Chỉ dùng để hiển thị - hệ thống luôn nhận diện tài khoản theo userId thật, không theo tên này, nên đổi tên không bao giờ tạo bản ghi trùng. Để trống sẽ tự lấy tên hiển thị Zalo.',
          displayOptions: { show: { operation: ['loginQr', 'importSession'] } },
        },
        {
          displayName: 'Replace the Credential in all workflows',
          name: 'replaceCredential',
          type: 'boolean',
          default: true,
          displayOptions: { show: { operation: ['loginQr'] } },
          description: 'Bật: lưu đè phiên của đúng tài khoản này (theo userId), các node khác chọn tài khoản này sẽ tự dùng ngay. Tắt: chỉ đăng nhập thử, không lưu.',
        },
        {
          displayName: 'Thời Gian Chờ Quét QR (giây) - sau khi hết giờ mà chưa quét/xác nhận, kết quả cuối sẽ báo qua Telegram, KHÔNG qua Output (Output đã trả ngay từ lúc có mã QR).',
          name: 'qrScanTimeoutSec',
          type: 'number',
          default: 60,
          displayOptions: { show: { operation: ['loginQr'] } },
        },
        {
          displayName: 'Cookie (JSON array hoặc expression)',
          name: 'cookie',
          type: 'string',
          default: '={{ $json.body.cookie }}',
          description: 'Mảng cookie lấy từ extension trình duyệt.',
          displayOptions: { show: { operation: ['importSession'] } },
        },
        {
          displayName: 'IMEI',
          name: 'imei',
          type: 'string',
          default: '={{ $json.body.imei }}',
          displayOptions: { show: { operation: ['importSession'] } },
        },
        {
          displayName: 'User Agent',
          name: 'userAgent',
          type: 'string',
          default: '={{ $json.body.userAgent }}',
          displayOptions: { show: { operation: ['importSession'] } },
        },
        {
          displayName: 'Thông Tin Client (Tự Động Lấy Từ Extension)',
          name: 'clientInfo',
          type: 'json',
          default: "={{ ({ egressIp: $json.body.egressIp || '', egressRoute: $json.body.egressRoute || '', egressIpError: $json.body.egressIpError || '', locale: $json.body.locale || '', timezone: $json.body.timezone || '', extVersion: $json.body.extVersion || '', headerIp: ($json.headers || {})['x-real-ip'] || ($json.headers || {})['x-forwarded-for'] || '' }) }}",
          description: 'IP mà extension đo được (egressIp, chỉ có giá trị khi egressRoute là "proxy" - vào Zalo qua proxy) và IP của chính kết nối gửi webhook (headerIp, dùng khi egressRoute là "direct" - extension không tự biết IP công khai của máy, phải hỏi ngược lại n8n). Kèm ngôn ngữ, múi giờ, phiên bản extension. Để mặc định.',
          displayOptions: { show: { operation: ['importSession'] } },
        },
        {
          displayName: 'Notifications to Telegram',
          name: 'notifyTelegram',
          type: 'boolean',
          default: true,
          displayOptions: { show: { operation: ['loginQr', 'importSession'] } },
        },
        {
          displayName: 'Chat ID',
          name: 'telegramChatId',
          type: 'string',
          default: '',
          displayOptions: { show: { operation: ['loginQr', 'importSession'], notifyTelegram: [true] } },
        },
        {
          displayName: 'Node này TRẢ KẾT QUẢ NGAY khi có mã QR (ảnh QR ở Output + gửi Telegram) - không chờ quét. Việc quét/xác nhận/lưu phiên tiếp tục chạy NGẦM sau đó; kết quả cuối (thành công/thất bại/hết hạn) chỉ báo qua Telegram, không quay lại Output nữa vì node đã chạy xong từ trước đó.',
          name: 'noticeAsync',
          type: 'notice',
          default: '',
          displayOptions: { show: { operation: ['loginQr'] } },
        },
      ],
    };
  }

  async execute() {
    const operation = this.getNodeParameter('operation', 0);
    const returnData = [];

    const tgs = await telegramState(this, 0);
    const notify = (opts) =>
      sendTelegramText(tgs.tg && tgs.tg.token, tgs.tg && tgs.tg.chatId, buildLoginNotifyText(Object.assign({ platform: 'Zalo' }, opts)));

    const typedLabel = this.getNodeParameter('accountLabel', 0);

    if (operation === 'loginQr') {
      const METHOD = 'Đăng Nhập QR';
      const replaceCredential = this.getNodeParameter('replaceCredential', 0);
      const qrScanTimeoutSec = this.getNodeParameter('qrScanTimeoutSec', 0) || 60;
      const serverIp = await lookupServerIp();
      const zalo = new Zalo({ selfListen: false, checkUpdate: false });

      let qrResolve, qrReject;
      const qrReadyPromise = new Promise((res, rej) => { qrResolve = res; qrReject = rej; });
      let finalResolve, finalReject;
      const finalResultPromise = new Promise((res, rej) => { finalResolve = res; finalReject = rej; });

      let qrImageBase64 = null;
      let scannedDisplayName = '';

      const loginCallPromise = zalo.loginQR({}, (event) => {
        switch (event.type) {
          case 0: {
            const img = event.data.image || '';
            qrImageBase64 = img.replace(/^data:[^;]+;base64,/, '');
            sendTelegramPhoto(
              tgs.tg && tgs.tg.token,
              tgs.tg && tgs.tg.chatId,
              qrImageBase64,
              buildLoginNotifyText({
                headline: 'pending',
                platform: 'Zalo',
                method: METHOD,
                account: typedLabel || '(chưa quét)',
                action: 'Đã tạo mã QR - chờ quét',
                ip: serverIp,
                note: 'Mã có hiệu lực khoảng 45 giây.',
              })
            );
            qrResolve(qrImageBase64);
            break;
          }
          case 1:
            notify({ headline: 'error', method: METHOD, account: typedLabel || '(chưa xác định)', action: 'QR hết hạn - chưa quét kịp', ip: serverIp });
            finalReject(new Error('QR expired before being scanned.'));
            break;
          case 2:
            scannedDisplayName = event.data.display_name || '';
            notify({ headline: 'pending', method: METHOD, account: scannedDisplayName || typedLabel, action: 'Đã quét - đang xác nhận...', ip: serverIp });
            break;
          case 3:
            notify({ headline: 'error', method: METHOD, account: scannedDisplayName || typedLabel || '(chưa xác định)', action: 'Bị từ chối trên điện thoại', ip: serverIp });
            finalReject(new Error('Login was declined on the phone.'));
            break;
          case 4:
            finalResolve(event.data);
            break;
        }
      });
      loginCallPromise.catch((e) => { finalReject(e); });

      qrImageBase64 = await Promise.race([
        qrReadyPromise,
        new Promise((_, rej) => setTimeout(() => rej(new Error('Không nhận được mã QR từ Zalo sau 30 giây.')), 30000)),
      ]);

      const output = {
        json: {
          status: 'qr_generated',
          message: 'Đã sinh mã QR và gửi qua Telegram. Node đã hoàn tất tại đây - kết quả đăng nhập (thành công/thất bại/hết hạn) sẽ được báo RIÊNG qua Telegram sau khi quét, không quay lại Output nữa.',
          qrGeneratedAt: new Date().toISOString(),
          telegram: tgs.state,
        },
        binary: {
          data: await this.helpers.prepareBinaryData(Buffer.from(qrImageBase64, 'base64'), 'zalo-qr.png', 'image/png'),
        },
      };
      returnData.push(output);

      runInBackground(
        (async () => {
          let loginResult;
          try {
            loginResult = await Promise.race([
              finalResultPromise,
              new Promise((_, rej) => setTimeout(() => rej(new Error('Hết thời gian chờ quét (' + qrScanTimeoutSec + 's).')), qrScanTimeoutSec * 1000)),
            ]);
          } catch (e) {
            await notify({ headline: 'error', method: METHOD, account: scannedDisplayName || typedLabel || '(chưa xác định)', action: 'Đăng nhập KHÔNG thành công', ip: serverIp, note: e.message || String(e) });
            return;
          }

          let accountKey = null;
          let profile = null;
          let wasExisting = false;
          let api2 = null;
          if (replaceCredential) {
            try {
              const zaloInner = new Zalo({ selfListen: false, checkUpdate: false });
              api2 = await zaloInner.login(loginResult);
              profile = await fetchAccountProfile(api2);
            } catch (e) {}
            accountKey = (profile && profile.userId) || sanitizeLabel(typedLabel || scannedDisplayName) || 'zalo_' + Date.now();
            wasExisting = !!loadSessionFor(accountKey);
            saveSessionFor(accountKey, Object.assign({}, loginResult, {
              userId: (profile && profile.userId) || '',
              label: typedLabel || (profile && profile.displayName) || scannedDisplayName || accountKey,
              displayName: (profile && profile.displayName) || scannedDisplayName || accountKey,
              phoneNumber: (profile && profile.phoneNumber) || '',
            }));
          } else {
            accountKey = sanitizeLabel(typedLabel || scannedDisplayName) || 'zalo_' + Date.now();
          }

          const displayedName = (profile && profile.displayName) || scannedDisplayName || accountKey;
          const action = !replaceCredential
            ? 'Đăng nhập thử - KHÔNG lưu phiên'
            : wasExisting
              ? 'Ghi đè - đã cập nhật phiên'
              : 'Ghi mới - đã lưu phiên';

          const cookieArr = (loginResult && loginResult.cookie) || [];
          const stats = api2 ? await countAccountStats(api2) : null;

          await notify({
            headline: !replaceCredential ? 'pending' : (wasExisting ? 'update' : 'new'),
            method: METHOD,
            account: displayedName + (profile && profile.userId ? ' · ' + profile.userId : ''),
            action,
            ip: serverIp,
            cookieExpiresAtIso: findZpwSekExpiry(cookieArr),
            note: buildNote(cookieArr.length, stats),
            versionLabel: 'Custom Node version',
            versionValue: CUSTOM_NODE_VERSION,
          });
        })(),
      );

      return [returnData];
    } else if (operation === 'importSession') {
      const METHOD_BASE = 'Nhập Phiên (Webhook)';
      let cookieParam = this.getNodeParameter('cookie', 0);
      const imei = this.getNodeParameter('imei', 0);
      const userAgent = this.getNodeParameter('userAgent', 0);
      const clientInfo = this.getNodeParameter('clientInfo', 0, {}) || {};

      try {
        if (typeof cookieParam === 'string') {
          try {
            cookieParam = JSON.parse(cookieParam);
          } catch (e) {
            throw new Error('Cookie field must be valid JSON (a cookie array) or an expression pointing to webhook data.');
          }
        }
        if (!Array.isArray(cookieParam) || cookieParam.length === 0) {
          throw new Error('Missing cookie, or cookie is not an array.');
        }
        if (!imei) throw new Error('Missing imei.');
        if (!userAgent) throw new Error('Missing userAgent.');

        const zalo = new Zalo({ selfListen: false, checkUpdate: false });
        const api = await zalo.login({ cookie: cookieParam, imei, userAgent });
        const profile = await fetchAccountProfile(api);

        const displayedName = (profile && profile.displayName) || typedLabel || 'Zalo';
        const accountKey = (profile && profile.userId) || sanitizeLabel(typedLabel || (profile && profile.displayName)) || 'zalo_' + Date.now();
        const wasExisting = !!loadSessionFor(accountKey);

        saveSessionFor(accountKey, {
          cookie: cookieParam,
          imei,
          userAgent,
          userId: (profile && profile.userId) || '',
          label: typedLabel || displayedName,
          displayName: displayedName,
          phoneNumber: (profile && profile.phoneNumber) || '',
        });

        const headerIp = String(clientInfo.headerIp || '').trim();
        returnData.push({
          json: {
            status: 'success',
            accountKey,
            message: 'Đã lưu phiên từ trình duyệt (tài khoản: ' + displayedName + '). Thông tin chi tiết sẽ được báo riêng qua Telegram.',
            cookieCount: cookieParam.length,
            savedAt: new Date().toISOString(),
            session_info: { ip: headerIp },
            telegram: tgs.state,
          },
        });

        runInBackground(
          (async () => {
            const { browser, os } = parseUserAgentOsAndBrowser(userAgent);
            const egressIp = String(clientInfo.egressIp || '').trim();
            const egressRoute = String(clientInfo.egressRoute || '').trim();
            // 'direct' (vao thang Zalo, khong proxy): egressIp la IP cua chinh may chu Zalo,
            // KHONG phai IP tai khoan - phai dung headerIp (IP cua ket noi gui webhook) thay the.
            // 'proxy' (co proxy): egressIp moi la IP that cua tai khoan (IP proxy).
            const ip = egressRoute === 'direct' ? headerIp : (egressIp || headerIp);
            const locale = String(clientInfo.locale || '').trim();
            const timezone = String(clientInfo.timezone || '').trim();
            const extVersion = String(clientInfo.extVersion || '').trim();
            const cookieExpiresAtIso = findZpwSekExpiry(cookieParam);

            const [location, stats, serverIpForCompare] = await Promise.all([
              ip ? lookupIpLocation(ip) : Promise.resolve(''),
              countAccountStats(api),
              lookupServerIp(),
            ]);
            // Luon so sanh IP dang hien (du la IP proxy do duoc hay IP header khi di thang)
            // voi IP that cua VPS - huu ich trong moi truong hop, khong chi rieng 'proxy'.
            const ipNote = !ip
              ? null
              : canonIp(ip) === canonIp(serverIpForCompare)
                ? 'VPS cùng IP'
                : serverIpForCompare
                  ? 'VPS khác: ' + serverIpForCompare
                  : null;

            await notify({
              headline: wasExisting ? 'update' : 'new',
              method: 'Extension Chrome (gửi tay)',
              account: displayedName + (profile && profile.userId ? ' · ' + profile.userId : ''),
              action: wasExisting ? 'Ghi đè - đã cập nhật phiên' : 'Ghi mới (phiên độc lập)',
              ip,
              ipNote,
              device: os,
              browser,
              locale,
              timezone,
              location,
              cookieExpiresAtIso,
              note: buildNote(cookieParam.length, stats),
              versionLabel: 'Extension version',
              versionValue: extVersion || null,
            });
          })(),
        );
      } catch (e) {
        await notify({ headline: 'error', method: METHOD_BASE, account: typedLabel || '(chưa xác định)', action: 'Lỗi nhập phiên', note: e.message || String(e) });
        throw e;
      }
    }

    return [returnData];
  }
}

module.exports = { ZaloPersonal: LoginZaloPersonal };
