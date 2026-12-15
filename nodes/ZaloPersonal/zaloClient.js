const { Zalo } = require('zca-js');
const { loadSessionFor } = require('./session');

async function loginFromSession(accountLabel) {
  if (!accountLabel) {
    throw new Error('Thieu Tai Khoan. Chon mot tai khoan da dang nhap truoc do (xem node "Login Zalo Personal").');
  }
  const session = loadSessionFor(accountLabel);
  if (!session) {
    throw new Error(
      'Chua co phien dang nhap cho tai khoan "' + accountLabel + '". Chay node "Login Zalo Personal" voi dung ten tai khoan nay truoc.'
    );
  }
  const zalo = new Zalo({ selfListen: false, checkUpdate: false });
  const api = await zalo.login(session);
  return api;
}

module.exports = { loginFromSession };
