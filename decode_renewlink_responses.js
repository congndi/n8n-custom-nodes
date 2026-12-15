// Chay tren VPS bang: docker exec -i n8n-latest node /home/node/.n8n/custom/decode_renewlink_responses.js
const { loginFromSession } = require('./nodes/ZaloPersonal/zaloClient');
const { pathToFileURL } = require('url');

const ACCOUNT_LABEL = '689082352400853678';
const UTILS_ABS_PATH = '/home/node/.n8n/custom/node_modules/zca-js/dist/utils.js';

async function loadZcaUtils() {
  return import(pathToFileURL(UTILS_ABS_PATH).href);
}

async function decodeBlob(utils, secretKey, label, encrypted) {
  console.log('\n========== ' + label + ' ==========');
  if (!encrypted) { console.log('(rong, bo qua)'); return; }
  try {
    const decoded = utils.decodeAES(secretKey, encrypted);
    if (!decoded) { console.log('decodeAES tra ve null/false.'); return; }
    try { console.log(JSON.stringify(JSON.parse(decoded), null, 2)); }
    catch (e) { console.log('(khong phai JSON):'); console.log(decoded); }
  } catch (e) { console.log('Loi: ' + (e.message || e)); }
}

async function main() {
  const api = await loginFromSession(ACCOUNT_LABEL);
  const ctx = api.ctx || (api.listener && api.listener.ctx);
  if (!ctx || !ctx.secretKey) throw new Error('Khong lay duoc ctx.secretKey.');
  const utils = await loadZcaUtils();

  const RENEWLINK_RESPONSE = 'B7xaotTl+mQMcfNctnL81GiV3BRFTCAQZqXAih/+BWTVovCOe7NoJAVhnzKtVK2Ym8dI5NYuZRmdYoMNifp+u73K2/2V7QHCkE9FeNkNZxY=';
  await decodeBlob(utils, ctx.secretKey, '1) Response /api/message/renewlink', RENEWLINK_RESPONSE);

  const FORWARD_RESPONSE_1 = 'B7xaotTl+mQMcfNctnL81GiV3BRFTCAQZqXAih/+BWTVovCOe7NoJAVhnzKtVK2YhfRHX9g75PJ6ITR0tyLRAbVTZBTc63ugYEI9YEdjeZg=';
  await decodeBlob(utils, ctx.secretKey, '2) Response /api/message/forward (lan 1)', FORWARD_RESPONSE_1);

  const FORWARD_RESPONSE_2 = 'B7xaotTl+mQMcfNctnL81GiV3BRFTCAQZqXAih/+BWTVovCOe7NoJAVhnzKtVK2YhfRHX9g75PJ6ITR0tyLRAb8FoQ+5JNWEROlyb2835m4=';
  await decodeBlob(utils, ctx.secretKey, '3) Response /api/message/forward (lan 2)', FORWARD_RESPONSE_2);

  console.log('\n\nXONG. Dan toan bo output o tren (ca 3 phan) de phan tich tiep.');
}

main().catch((e) => { console.error('LOI:', e); process.exit(1); });