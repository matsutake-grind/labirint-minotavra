import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createHash, randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { ledger, identify } from '../server/ledger.mjs';
import { application, settings } from '../server/app.mjs';
import { CRESTS, SKU, APP_ID, remaining } from '../f2p/catalog.mjs';
import { connect } from '../f2p/vk.mjs';

const key = randomUUID();
function sign(raw) {
  return createHash('md5')
    .update(raw + key)
    .digest('hex');
}
function launch(uid = '17', currency = 'RUB', appid = APP_ID) {
  return new URLSearchParams({
    uid,
    currency,
    appid,
    lang: 'ru_RU',
    sign: sign('appid=' + appid + 'currency=' + currency + 'lang=ru_RUuid=' + uid),
  }).toString();
}
function receipt(m, { tid = 'a-123', sum = '49.00', uid = '17' } = {}) {
  const merchant_param = JSON.stringify(m, null, 1);
  return new URLSearchParams({
    uid,
    tid,
    merchant_param,
    sum,
    sign: sign('merchant_param=' + merchant_param + 'sum=' + sum + 'tid=' + tid + 'uid=' + uid),
  });
}
const product = { sku: SKU, price: 49 };
function store(t) {
  const d = ledger(':memory:', { random: () => 0 });
  t.after(() => d.close());
  return d;
}
function free(d, uid = '17') {
  const gift = d.account(uid).ready;
  return d.account(uid, 'open', gift);
}
function buy(d, uid = '17') {
  return d.account(uid, 'order', product).merchant;
}
function prepare(t) {
  const d = store(t);
  free(d);
  return { d, m: buy(d) };
}

test('the first chest is free only once, retries are idempotent', (t) => {
  const d = store(t),
    ready = d.account('17').ready;
  assert.equal(ready.free, true);
  assert.throws(() => buy(d), /refresh/);
  const a = free(d),
    b = d.account('17', 'open', ready);
  assert.equal(a.reveal, b.reveal);
  assert.equal(b.history.length, 1);
  assert.equal(b.ready, null);
  assert.throws(() => d.account('18', 'open', ready), /refresh/);
});
test('user cannot set price, SKU or start two checkouts', (t) => {
  const d = store(t);
  free(d);
  for (const p of [
    { sku: SKU, price: 1 },
    { sku: 'other', price: 49 },
  ])
    assert.throws(() => d.account('17', 'order', p), /price/);
  buy(d);
  assert.throws(() => buy(d), /refresh/);
});
test('only signed launch for this game, with no duplicate parameters', () => {
  assert.equal(identify(launch(), key).uid, '17');
  for (const query of [
    launch() + '&uid=17',
    launch().replace('uid=17', 'uid=55'),
    launch('17', 'RUB', '999'),
    launch('0'),
    'uid=17',
  ])
    assert.throws(() => identify(query, key));
});
test('payment needs valid notification, closing an unpaid order grants nothing', (t) => {
  const { d, m } = prepare(t);
  const id = m.additional_param;
  assert.throws(() => d.account('17', 'open', { id }), /refresh/);
  d.account('17', 'cancel', { id });
  assert.equal(d.account('17').ready, null);
  const q = receipt(m);
  q.set('sign', '0'.repeat(32));
  assert.throws(() => d.callback(q, key), /signature/);
  assert.equal(d.account('17').owned.length, 1);
});
test('reject currency, amount, SKU, uid, order mismatch and forged receipts', (t) => {
  const { d, m } = prepare(t);
  for (const q of [
    receipt({ ...m, currency: 'EUR' }),
    receipt({ ...m, item_id: 'wrong' }),
    receipt({ ...m, amount: 0 }),
    receipt(m, { uid: '91' }),
    receipt(m, { sum: '49.01' }),
    receipt(m, { sum: '49.001' }),
    receipt(m, { sum: '4.9e1' }),
    receipt({ ...m, additional_param: randomUUID() }),
    receipt({ ...m, uid: 55 }),
  ]) {
    assert.throws(() => d.callback(q, key));
  }
  assert.equal(d.account('17').ready, null);
});
test('late receipt survives cancellation, same transaction replay never grants twice', (t) => {
  const { d, m } = prepare(t);
  d.account('17', 'cancel', { id: m.additional_param });
  const q = receipt(m);
  assert.equal(d.callback(q, key).status, 'ok');
  assert.equal(d.callback(q, key).status, 'ok');
  assert.equal(d.account('17').ready.id, m.additional_param);
  free(d);
  assert.equal(d.callback(q, key).status, 'ok');
  assert.equal(d.account('17').ready, null);

  assert.throws(() => d.callback(receipt(buy(d)), key), /duplicate/);
});
test('all eight rewards are unique and further purchases are blocked', (t) => {
  const d = store(t);
  for (let i = 0; i < CRESTS.length; i++) {
    if (i > 0) {
      const m = buy(d);
      d.callback(receipt(m, { tid: randomUUID() }), key);
    }
    const state = free(d);
    assert.equal(new Set(state.owned).size, i + 1);
    assert.equal(remaining(state.owned).length, CRESTS.length - i - 1);
  }
  assert.throws(() => buy(d), /refresh/);
});
test('equipping is scoped to the owning account and persists across restart', () => {
  const dir = mkdtempSync(join(tmpdir(), 'knossos-'));
  const file = join(dir, 'orders.sqlite');
  let d = ledger(file);
  try {
    const id = free(d).reveal;
    assert.throws(() => d.account('18', 'equip', { id }), /ownership/);
    d.account('17', 'equip', { id });
    const m = buy(d);
    d.close();
    d = ledger(file, { price: 99 });
    assert.equal(d.account('17').equipped, id);
    assert.equal(d.callback(receipt(m), key).status, 'ok');
    assert.equal(d.account('17').ready.id, m.additional_param);
  } finally {
    d.close();
    rmSync(dir, { recursive: true, force: true });
  }
});
test('demo and VK have separate configuration and require explicit opt-in', () => {
  assert.equal(settings({ VK_SECRET: key }).mode, 'demo');
  assert.throws(() => settings({ VK_MODE: 'vk', VK_SECRET: key }));
  assert.throws(() => settings({ VK_MODE: 'test' }));
  assert.throws(() =>
    settings({
      VK_MODE: 'vk',
      VK_SECRET: key,
      ENABLE_VK_CHECKOUT: '51840',
      PUBLIC_ORIGIN: 'http://example.test',
      VK_PRICE_RUB: '49',
    }),
  );
});
test('all crest files exist', () => {
  for (const c of CRESTS)
    assert.ok(existsSync(new URL('../assets/trophy/' + c.id + '.webp', import.meta.url)));
});
test('VK JS bridge does not treat the browser callback as a receipt', async (t) => {
  let hooks,
    params,
    notifications = 0;
  const old = globalThis.window;
  t.after(() => {
    if (old === undefined) delete globalThis.window;
    else globalThis.window = old;
  });
  globalThis.window = {
    parent: {},
    iframeApi: async (callbacks) => {
      hooks = callbacks;
      return {
        getLoginStatus() {
          hooks.getLoginStatusCallback({ status: 'ok', loginStatus: 2 });
        },
        paymentFrame(p) {
          params = p;
        },
      };
    },
  };
  const sdk = await connect(() => notifications++);
  const { d, m } = prepare(t);
  sdk.pay(m);
  assert.deepEqual(params, { merchant_param: m });
  assert.equal(hooks.appid, 51840);
  hooks.paymentReceivedCallback({ uid: '17' });
  hooks.paymentWindowClosedCallback();
  assert.equal(notifications, 2);
  assert.equal(d.account('17').ready, null);
});
async function http(t, vk) {
  const config = settings(
    vk
      ? {
          VK_MODE: 'vk',
          PUBLIC_ORIGIN: 'https://demo.invalid',
          VK_PRICE_RUB: '49',
          ENABLE_VK_CHECKOUT: '51840',
          VK_SECRET: key,
        }
      : {},
  );
  const server = application(config, ':memory:');
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => server.close());
  config.port = server.address().port;
  const base = 'http://127.0.0.1:' + config.port;
  const get = (path) => fetch(base + path);
  const post = (route, data = {}, origin = vk ? config.origin : base) =>
    fetch(base + '/api/' + route, {
      method: 'POST',
      headers: { origin, 'content-type': 'application/json' },
      body: JSON.stringify({ launch: launch(), ...data }),
    });
  return { get, post };
}
test('demo handles a complete order, blocks cross-origin and callback requests', async (t) => {
  const { get, post } = await http(t, false);
  assert.equal((await get('/api/vk/callback')).status, 404);
  assert.equal((await post('state', {}, 'http://other.test')).status, 403);
  const state = await (await post('state')).json();
  await post('open', state.ready);
  const { pending } = await (await post('order', product)).json();
  const paid = await (await post('simulate', pending)).json();
  assert.equal(paid.ready.id, pending.id);
  assert.equal((await post('simulate', pending)).status, 409);
});
test('VK HTTP flow requires signed launch, blocks simulation and credits correct callback', async (t) => {
  const { get, post } = await http(t, true);
  assert.equal((await post('state', { launch: 'uid=17' })).status, 401);
  const state = await (await post('state')).json();
  await post('open', state.ready);
  assert.equal((await post('order', { ...product, launch: launch('17', 'EUR') })).status, 403);
  const { merchant, pending } = await (await post('order', product)).json();
  assert.equal((await post('simulate', pending)).status, 404);
  assert.equal((await (await get('/api/vk/callback?sign=bad')).json()).status, 'error');
  const r = await (await get('/api/vk/callback?' + receipt(merchant))).json();
  assert.deepEqual(r, { status: 'ok' });
  const next = await (await post('state')).json();
  assert.equal(next.ready.id, pending.id);
});
test('server exposes only game files, never code of server, private state or git', async (t) => {
  const { get } = await http(t, false);
  for (const file of [
    '/',
    '/index.html',
    '/r3/world.js',
    '/assets/trophy/MINOTAUR.webp',
    '/f2p/vault.mjs',
    '/vault.html',
  ])
    assert.equal((await get(file)).status, 200);
  for (const file of [
    '/.git/config',
    '/.env',
    '/server/app.mjs',
    '/tests/vault.test.mjs',
    '/.state/vk.sqlite',
    '/r3/..%2fserver/app.mjs',
  ])
    assert.equal((await get(file)).status, 404);
});
test('a different transaction for a settled order enters review and blocks another checkout', (t) => {
  const { d, m } = prepare(t);
  d.callback(receipt(m), key);
  free(d);
  const extra = receipt(m, { tid: 'second-charge' });
  assert.equal(d.callback(extra, key).errmsg, 'review');
  assert.equal(d.callback(extra, key).errmsg, 'review');
  assert.equal(d.account('17').review, m.additional_param);
  assert.throws(() => buy(d), /review/);
  assert.equal(d.account('17').history.length, 2);
});
test('late receipt after a completed set is retained for reconciliation', (t) => {
  const { d, m } = prepare(t);
  d.account('17', 'cancel', { id: m.additional_param });
  for (let i = 1; i < CRESTS.length; i++) {
    const order = buy(d);
    d.callback(receipt(order, { tid: randomUUID() }), key);
    free(d);
  }
  assert.equal(d.callback(receipt(m), key).errmsg, 'review');
  assert.equal(d.account('17').owned.length, CRESTS.length);
  assert.equal(d.account('17').review, m.additional_param);
});
