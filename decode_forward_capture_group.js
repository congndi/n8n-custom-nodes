// Chay tren VPS bang: docker exec -i n8n-latest node /home/node/.n8n/custom/decode_forward_capture.js
// (truoc do nho copy file nay vao /root/n8n-latest/custom-nodes/decode_forward_capture.js tren host)
const { loginFromSession } = require('./nodes/ZaloPersonal/zaloClient');
const { pathToFileURL } = require('url');

const ACCOUNT_LABEL = '689082352400853678'; // doi neu dung tai khoan khac
const UTILS_ABS_PATH = '/home/node/.n8n/custom/node_modules/zca-js/dist/utils.js';

async function loadZcaUtils() {
  return import(pathToFileURL(UTILS_ABS_PATH).href);
}

// Lay dung gia tri "params" tu 1 dong --data-raw cua curl, giai ma dung URL-decode
function extractParams(dataRawLine) {
  const sp = new URLSearchParams(dataRawLine);
  return sp.get('params');
}

async function decodeBlob(utils, secretKey, label, encrypted) {
  console.log('\n========== ' + label + ' ==========');
  if (!encrypted) {
    console.log('(rong, bo qua)');
    return;
  }
  try {
    const decoded = utils.decodeAES(secretKey, encrypted);
    if (!decoded) {
      console.log('decodeAES tra ve null/false - khong giai ma duoc.');
      return;
    }
    try {
      const obj = JSON.parse(decoded);
      console.log(JSON.stringify(obj, null, 2));
    } catch (e) {
      console.log('(Khong phai JSON, in nguyen chuoi da giai ma):');
      console.log(decoded);
    }
  } catch (e) {
    console.log('Loi khi giai ma: ' + (e.message || e));
  }
}

async function main() {
  const api = await loginFromSession(ACCOUNT_LABEL);
  const ctx = api.ctx || (api.listener && api.listener.ctx);
  if (!ctx || !ctx.secretKey) throw new Error('Khong lay duoc ctx.secretKey - kiem tra lai ACCOUNT_LABEL.');
  const utils = await loadZcaUtils();

  // ---- 1. Response cua /api/group/mforward (truong "data" trong JSON tra ve) ----
  const mforwardResponseData = 'B7xaotTl+mQMcfNctnL81GiV3BRFTCAQZqXAih/+BWTVovCOe7NoJAVhnzKtVK2Y4OC2TDMsX+tJHVyzqssw4yImo42XzF2vxgMwJ6I6eM2EoPsA66MA06P0MCQ0wJtNU7KzdxWCyr4K94W8pT8KGT1WLgSYq0x+0qVlEYEI/sR4/V1m20cgefG2sLgXAp20suJmXDujA46J96br8NATVFn/viHe4XcLdBB/9b5a24llm7uwJG7n9iODk5hbJ00T';
  await decodeBlob(utils, ctx.secretKey, '1) Response /api/group/mforward (data)', mforwardResponseData);

  // ---- 2. Request params cua chinh loi goi /api/group/mforward (--data-raw) ----
  const mforwardRequestRaw = "params=TTf5IrJahmuENl9KRZAV2%2Bes%2BPcxPaLQ1AU%2Fmcoj%2B%2FQZVQ%2FPEghzx2%2FLWZDGgsdW6ZVkhpoPwtlWroxuq6PWh0dV%2FD%2FVeCJWW8WP1n%2FJDFohzBGsR%2BF%2FDhQuWaByLIrhAvRW8xyvwZ%2B%2BbKm83de%2BkFPwwoMmGAkwBNYHmrTO6bT1nIQRtYQQrYpsTNphiUExZLuCOeb6N3eCa7enQHDAlGTv6MnDsgBjwT3nqT%2Bu7Ktlq%2BG4ivByPEyaCSlFepIYqHpWzm%2B7%2FqyOERJJRvjVGdj6MERwg0LBuPAYCgPUlk%2FpomC69DVe1l8gZg5eNnRtCEP0%2FiojCg%2BmnR5us2%2F5Tavq8NtZaRG6r4S7bHKuVbOWuWeHKiNn%2BxDBOmXckwaqSm3gCaRNrQUDK3D4pol8ESJw4y5cVLIRF1ptu6U6Rs%2Bx9CDmRXiqhaFA%2BzMSPshfNM1pNIN6ZG9ZzBuny9mjKrtnFR7na4%2B6K94WgCKGcGvGHa%2BKWCLhqiD%2BmkglRJAPOiCD4S1aPKT89qXliDNafZrM04%2F6k60y6v1jCFx9aoYqUqExHFehAGCI0knBXnGt1S3vDgTQ%2FKRKZ7rfrezXmoWjrmR3WKb7g8ZvU%2Bw6Z1MKokyVCkFeMAaHaZecUV00Q4hCIwdKQcZSWF8kQvKsnoO3cRE3Vtp%2B52u5wl8BgftYPqnsZTy9jh9NLbOIn2L2S4ylj4Xe3PU5X8mkM%2Fl5JUvI969IoEbGSeJUdSehMAJjGaFjLhZWcRtbSeYuUELh%2BYlivtiV2a2QEcntZD4O1SxrBoghy1unjY%2Falk4T2QKX%2BMvRZQrscXABGmAssrQfLPA%2FCWo0UNnSgJoy4HUWGVhCEBIz7eOi1tYsDaFqf1KpMIQDwya8i95yTMS%2B%2B2E2xgEP8cDvpehG0N%2Bkix0pk4EYbhJvwWfEUIxt9kLC%2B3ZLM7E3DMRE3R6y3Jso%2F5xdFJ7bQJWEdy%2BWYZ40WaDY9KeUYiobo2BfkN5POi4XBNZPy%2Fw1nPVJJcG7hwsJO4iQq%2FS2pCpQFLdau0m%2FurrvoodPNVUMhVw%2FRYjdCTTFnNrvioNp97Q6SfFehJGWqDgZ8qYlDyimwvFPcfnlFiFlBHkAqLqoYxd2VvujZKkkO1nWw3viLUqN6V4J7DCR6%2FEKmejdOwhiNtvCh4N6PgXmpDOMdzHgEKh5NF6zA9gE%2BQIYobJA%2BICQm17ALNDK27TP5EFNqRZoj2s%2FI4qJVxGRXatNm%2FMI9KSDZjIolrZ06pwpqdHaU73iBQOLVqfXOzVTUJtOyTn3v5mY722jwUZKZgIaq1bvWRL4yGyZB%2BEyGdys6JKI%2F1dxkqLwgww9LinCW6glPHWUpVoXX6jgnNU9EFB33lILNh0zS0s8mLoSfvwO63pxIPHmwYQ8ELFKfPpi3OTKBMSlU2fXCijJxZAl5ZGHaNLWxqsqRzNkq9JlmQjI51et9RPFh6NTM87dyZTsnSZodZmbJBu8g7RbKLV4pX8zdVXgSEo82SjP3ZCCDBnWeMfotJe7Zdmm9xWkgpIK5sXqnGiDZx0d%2B5WlN5D3VERa0UJiMqhYa8K8REb8kTOWrJSsX4ytSCYFvL6kFIfvsAmV8LhHbcRo1MJiBLAEoynOy9QSqUz1bYctfTwcqXXs%2FmwqHQZpm%2But%2F2iuS5eEnNcsihEWIds7pc7SZiotcY96K5nJIkoXezJQigO43gkSOF3bG1vct4Cy7Oyc0GWS";
  await decodeBlob(utils, ctx.secretKey, '2) Request params /api/group/mforward', extractParams(mforwardRequestRaw));

  // ---- 3. Request params cua lan goi /api/group/forward THU NHAT ----
  const forward1Raw = "params=fij90wAZZnblKtRH4ILsNBDZiHNDoyHEjkYVjXegL9wzNdYexikEti%2Fgzyxi6JR8DzRNpkPzrv4dzIcAPbs9HbyUSLt8DuNPeYhwXceEMcQdQj9I4knokomacQ5MCgcdIdFHUM%2BvS4bd3vwMSeXQXmSDxvJYPc8Ne8JgqDewnAcMgggmOJRtxb%2FfvlJNixInyKekEWr58CIFcrNjX17k0Mq0XQdC0eLdcggYv%2FAxau4%2FMj183taSK6Ez8OdCkDwDzCGui89DDu%2FwDAbtTbGkqE4Kt%2FBhNQB%2FpxqVGWz3ijMfHgsYGHUU8PzsNieAdbz8tVNzSvj5f92Q9XML03o8F0UAfV7GbcAwsvaWY1PjZSRaUedB%2BypPT5DpXurUw6%2BUiNCRmsNnhgVllZYX%2F7tpMHyfmc4JfVbmKyS01jwOMI4eeeoQh9FHnaf6xVNHLrDODCLM037rb1jYBJf4Ug4l6PgYF%2Blgj5Bb2U2tr3ytRq7Npsykfo1M2I9I2Jn5qFCXGUkXNJKjCVYLCsSAx5kFkEYfjcWw04bDnY%2FQXaaDY3G%2BXrqp5gSYE12eS0LuO8y8Eij0Jou8ljg3HK8U3%2BRcMphmkbaU0ZB3f0bnWsH%2BILYhU3q5WRErbRDP5e1Oo5Y40vVQTzScxDwyzGEa4bt%2FPjjbyK7222M%2FuGGpbs3CG4xswByfVGKnQWqfGnmjvFbWR9A1V0yIkccV%2B1oVfM9Ou4a%2FULVnFJD%2F0ss8%2FnvgFy6lYPtawol3ROHnzYbh89UVyYN3kaGyb6QbaF%2BNHF4lLr57PdrAckW0860H0huKrBMu3Y9MZOaLQxgnFHgxQQdqVPkUQOPsR%2Fr9kJXZXbl7BKPWrDTD%2FJ84K8Nn0Bvhl1o1xjl7Xpx5QosM0GC%2FO4E%2BSwleLxesjeNfh1ZqngjCd72o9cJUIMqdYDOgsqO0ztrA9ttoc87UNmgAmxexmMD%2BiYlAsN5eGJ0f1dDW2y%2FNQdkUf6%2BmdQ66k6hKAnY%2Ba%2FGfBfwitOCRYOq3iieqqwYRDWGIrO0XEi5e7mZjWxAVO4T0Wpt3OcvT%2FQKG9UVZyKzbD1FwonvOlemJ%2BgQ9QAkhdm8qxYigIGaRROcYtv%2FQdtUYnPDGlIhNLs0b6CHgbsOfSMTZObCPjkPGUz6EYqNsjGgMp0qvUJ%2FX5DwJhHAiusalzulM8fKqu4bUo79263cCiFdlTb5gUp1PCQMzoCtakgOolNDIChhoNzVGCH9jg%2Bjg4gmJ1Xo5EEk%2F%2Br6OuGIYrejE42fqCl9g27oO9pYhUP0Z7K3Ezm%2BPS7bBytmi5xkCA%2B3La4PsbwLz3wx3PrM0%2BSKIhtPJTusubj9OKim02Xd5q6YtDVqqXRtA3PAolqHk8ZHanBAvtJVj0%2BNekHY4uj2hHBSqpRzhweDpC7nSKeJWD4liNZJc3JFgl462bxcptFsERssSM%2Fbsobu4pf9Y1K3bmwdSjXcZoTAjRkcuy4eivOJJuH0U%2BrsG2vUWFxVBKVBmaWYjTvqUs5yIsxmFkict9OvE%2FVJXBw1olAlbNJrzvAzIc2VdOFlPHZ852iAKrrF1TmGApozcnc5ATgEUej59g44OeFO0SFKKYhziWqp%2FA6kL%2FUW%2BJMxPLijr6ijWdQSVh476shCdMAjxofyVUSyFqL9H9LIxB9imzf2f9a6WVP4NATgRhneEdTLcN1tqJaaNdv%2BmoE4BlPKGRERHi0B8eIASC6fcJqzKuI2A7MAEblvT3UuA78DAoLnfUpQXxQ5nYW6ycJUE9WF5sSlvNUKQr7J2Gvp3CJb3olgJ";
  await decodeBlob(utils, ctx.secretKey, '3) Request params /api/group/forward (lan 1)', extractParams(forward1Raw));

  // ---- 4. Request params cua lan goi /api/group/forward THU HAI ----
  const forward2Raw = "params=20oAFBBIiOOle4hjHySeZa141Ud8uAO8%2BYQ9zu0wy9pWB3zFECTAoLgPzSmEyMg%2BS4Q5x%2FmMunIASGKTx0lNzpnWwjFM%2Fd%2Fb%2BxyadXZIeQ018Br6NJaPMSh3d52OR4LixAdPbWfU%2FpXE6uOpodaHU0pz75jhN5tnT9kjBj3XSIfEbbQkuAyvnNrAnU3PBIhP%2BD4AZYZ7CqisUPNAR%2B4PDs%2Bjn%2Fb%2B1ik9ndI4KvtvUEyapT%2BaguyR70FJr%2Fk1kvwMbzbmodQQChrdfNS3hUYu0iF8AYYXIVce5FEZj17RKsgXfX9RdvwFWtObRF%2Fl8%2BRAIug1fDHcxLzdU68cw2pscyhlhreEJD4tBUKL7YJ5PBuMDQ8O3c3uCT4DW1Axo%2FftmhmxodqJ8iq7a6ezBdIvIYGH%2F1yvzCadXTcCiEELT8lSzKzIDuNKqIZmeta8Dt4eLEzAf1BjduyK7qsqyko7%2FAgckGCKgh7C%2FPeGNozbQBoH89yulbgY1mo3WfzXbc25wTsrRQAh79YWLChssUwbw5eZ1LX71Foiwb3HSEpY5F8mx6xMzwNZ%2FxncO1x4%2B%2FvFls1c%2F8X5CahjYbeXTmRjEJQAH361aMIe07M5atX6R7uZMEHwytNCxfgPPdnOSpLERNbcnWCYnQsmnsIZwp99RPPwBKvZg5ksaMmq27MVQUSmlL6rDu%2FYKf%2FY5zXQ65pD9gbfkiWaJAy9rh%2Bx1QfuDyslSiaR2XxB7nH8rl%2BAT18SbC7Rrt6bPpXjGVTmbi8aAca2z7GZVYNCyU%2BhU1kBIeem1yg3kNQQkGNo%2Foe7zWUJDfdSj7wi1BGmCmFDF%2Fj1Glv%2F%2FMCSADqtfzO4wEhC9CEuPErsOgMacM%2BEBFmFXe0%2BZ7hGJc6TFFKvVZMq3ReW3NGEi%2BWSVNxRlzc6Geo5pOZnIbwmT9ZfFo7v6sQr%2B0GeC3w1RiSzzTW38p%2BzlkShjR9gEZIEWk3VEE4pZr0Xb7nQk2qyL7PpLs40pHihoH3g0bP%2B%2FJ3gHoGiASAGPUdrnynPwL4EtdFMSzU2LEsgNmqrQdqAaNSQw17JYR8qVh79xpqkfS36QL%2BHE6rfL4E7CfWk3jXXXfHc9cP89V%2BC1VBFT45yNrrG%2B7IkNiVGD2HmQLJeI7t8vLS487z6DqHRUZgepIod8q1xE1pyBSSFelE1ZfIJ4u9v8uqutx4OoXbcgtmN6SIdiKWPEpNqahELiEFWmXFR9E1nq6%2F%2FkxN6I4eMRqQsVjsf6raDgt7%2BdW8XjSi1G4KHcoqNIhCKwFyHkAM961s3QRnCb6SF40Eyq5bm069j46FVLFG78ebtOjmJDKG8EpHwBo0UDznZnPN%2FXzpPOQNLTn7kTfOQT6KbK4jZAo%2BbZvmK2kmD0xf2jgkxcSqg02pK1wdIKhypHZtO%2FL%2FipC166ey9A%2FEnoxOXtWWOw%2F1nBMspXPfZ87M3HtCKsr2h3n288x5DlsPtW%2Bzqb2KDsCyP%2Bz1yfllc%2BjdKJiCAKANem3QFsbG8w8h5RDw9hOE%2BR%2F6WckMKXPL9xHF%2BhFKoppRdqMj6iSjUU35Br7P8CkhUbua70ljLes5Jpgoy78qflLLYlEcZRMLWh6JC4wONnTlJBTddKnzV5dRNqQMUWwfTo8r2M%2FzJ3ZlxVIQEcIK7%2FkHyiPZk8zWrzmKBQLpY3XXntCBcOE1KjrhAiQ%3D%3D";
  await decodeBlob(utils, ctx.secretKey, '4) Request params /api/group/forward (lan 2)', extractParams(forward2Raw));

  // ---- 5. Request params cua lan goi /api/group/forward THU BA ----
  const forward3Raw = "params=20oAFBBIiOOle4hjHySeZa141Ud8uAO8%2BYQ9zu0wy9pWB3zFECTAoLgPzSmEyMg%2BS4Q5x%2FmMunIASGKTx0lNzpnWwjFM%2Fd%2Fb%2BxyadXZIeQ018Br6NJaPMSh3d52OR4LixAdPbWfU%2FpXE6uOpodaHU0pz75jhN5tnT9kjBj3XSIfEbbQkuAyvnNrAnU3PBIhP%2BD4AZYZ7CqisUPNAR%2B4PDrLYXE%2BAccJCOyTSK5DpJ77BkdmetiBWViMS4KW0Zy3YykMkw2fYm%2FR%2FYmRsxPphY0jQQ5Ecsto7PR3r7V1L2AMadPMJvpBpuLN3Gmq%2BFoYPo0E2J3CCjiedApxjkRwOTO79IwGTMZDgA1rdmUDZrZZXWz3NvjX%2FUnUdcbKDGDEo6Ww6YFhuumDpC5Kpu9rG2FN4e4dDRfkQ%2FNWGCY2HFI%2BHz2TnhMP%2BAEneRhCFxbqsIrSNMhv81Altd854Je41o6RvsOl0OWN3EI4N%2BeTHEdYRXER%2FaP3pFNeii%2FuHNRaeR9bwiLye9BMe9fUUoYzNVKbcqeLiwV382kvaGBQPEk8NjGcVL9BkjigvCEGdD0oyiSFX4NqD6Jd5X6r5LN076zxFheIebZlg6bRkzWrZ%2FjfrOI%2F%2BDjHjONrQ2T1ype5gHFHVztKPac88IBQ1M8iblKBdUvehUkLFNPAtolpLYwbPppXoVlwYCwtD4guDg8ByiHC%2Bwxbw63g5Ne28ChtDg9PvdFc24b%2BRMKilsEZKEBZuw8ttfBdMXg7Pr5CPDv04%2B8%2F5GmYSoXyhvd3AQkrHbpUP8sikiFfBK9uzQZElMJYuEiQ1ZPQ3s7vgjCnervPRLHOVh242aFUM9rrRnbCe6Gz3izK7EikpD9bNAdLVFlKGodr8l9ratOjKR7qFs3F8k8yf0Kti8hTGbNvmWOiNHrJeXMQ0MAOcEQPfrPrFtZz26mD828cxzWqGWcZt8kASTjfT3k2ui7K8kxqF9ip%2F%2F1tDxLDShTotpef31b%2FTdBfWp9aC5tpC4iaHTSm19vz3H4Mq2xNc2HkvWHEiA1udMsI1wX37l%2BjXYOP%2BAAmUix%2FU%2B6GoM0rsp1HEAUdIpRVJifvv1qHd9%2BUOXO6bC1Nu1h6ASziKY3ZZzAfqqmDjpPEnhryoGsCS3S%2BapsLF%2FtqjNZvWV1t9EoNWVji7V3SUy3J%2BlgY8psjg0SK9OQgGnBsU5yqewWGG1f23kidvtLPMiEjDOGRbztrK1nbu1DrgkxO45hUZz%2Foa7A%2BrFWFZPOPNNKz%2BXCkJgba%2BAv%2FJXQ0OrB0Pm2G6R%2BPVcPm9X7PauZnT0tFsN%2FgwM4lImdPtZmFa2Cos5r%2F4bAD3V8pMjFSYUZ4AHn1bCa4moFI9pEbzd81a1q%2F5ZogD9P05RyOpgcyBq3LJMJwE0Ct8x%2Fsm2bhnKydo8lVQEC1QzumpyitTd5oVqHPD71qIEFKdEpQD6rt2z8fZYISaTdOZocD6AfjlqQlKor4NVOnli4EHEw1bawmaWAvOl6bQ2tPvB8Gt6kmfo5H55NW52a4Mh%2FnOI2THCZu0%2BNgcYGApWrKJusjC51c%2BJfMmGuzszhI714VGvBW18VIJmo0jM9PsWEesZrqMWGmU9s%2BpC1wnbxHOPBHSNYEWF0y8KPptAciu9mSHh4jAD3rJN%2BAsnT3NMrZQvZVjlN0LHE0De9OPU%2F5HE5mIKA%3D%3D";
  await decodeBlob(utils, ctx.secretKey, '5) Request params /api/group/forward (lan 3)', extractParams(forward3Raw));

  console.log('\n\nXONG. Dan toan bo output o tren (ca 5 phan) de phan tich tiep.');
}

main().catch((e) => {
  console.error('LOI:', e);
  process.exit(1);
});