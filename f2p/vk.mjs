import { APP_ID } from './catalog.mjs';

// VK Play JS API. Neither callback is a purchase receipt; both just trigger a sync.
export async function connect(onSync) {
  if (window.parent === window) throw new Error('iframe');
  if (!window.iframeApi)
    await new Promise((ok, fail) => {
      const script = document.createElement('script');
      script.src = 'https://vkplay.ru/app/' + APP_ID + '/static/mailru.core.js';
      script.onload = ok;
      script.onerror = () => fail(new Error('sdk'));
      document.head.append(script);
    });
  let status;
  const ready = new Promise((resolve) => {
    status = resolve;
  });
  const api = await window.iframeApi({
    appid: Number(APP_ID),
    getLoginStatusCallback: (res) => status(res.status === 'ok' ? Number(res.loginStatus) : -1),
    userInfoCallback() {},
    userProfileCallback() {},
    getAuthTokenCallback() {},
    userConfirmCallback() {},
    paymentFrameUrlCallback() {},
    paymentFrameItem() {},
    getGameInventoryItems() {},
    registerUserCallback: (res) => {
      if (res.status === 'ok') location.reload();
    },
    paymentReceivedCallback: onSync,
    paymentWindowClosedCallback: onSync,
  });
  api.getLoginStatus();
  const level = await ready;
  if (![0, 1, 2, 3].includes(level)) throw new Error('login');
  return {
    level,
    login: () => (level === 0 ? api.authUser() : api.registerUser()),
    pay: (merchant) => {
      if (level < 2) throw new Error('login');
      return api.paymentFrame({ merchant_param: merchant });
    },
  };
}
