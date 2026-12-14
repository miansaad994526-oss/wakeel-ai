const { test, beforeEach, afterEach } = require('node:test');
const assert = require('node:assert/strict');

const realFetch = global.fetch;
let calls;
function stubFetch(handler) {
  calls = [];
  global.fetch = async (url, opts = {}) => {
    calls.push({ url: String(url), method: opts.method || 'GET', headers: opts.headers || {}, body: opts.body ? JSON.parse(opts.body) : null });
    const out = await handler(String(url), opts);
    const status = out.status || 200;
    return { ok: status < 400, status, headers: new Map(), json: async () => out.body };
  };
}

beforeEach(() => {
  process.env.SUPABASE_SERVICE_ROLE_KEY = 'service-key';
  process.env.SAFEPAY_SANDBOX_PUBLIC_KEY = 'sec_public_test';
  process.env.SAFEPAY_SANDBOX_SECRET = 'secret_test';
});
afterEach(() => { global.fetch = realFetch; });

function fakeReq(body) {
  return { method: 'POST', headers: { authorization: 'Bearer user-jwt' }, body };
}
function fakeRes() {
  const r = { code: 200, body: null };
  r.status = c => { r.code = c; return r; };
  r.json = b => { r.body = b; return r; };
  return r;
}
const user = { id: 'user-1' };

test('create starts a Safepay tracker and links the pending pack', async () => {
  const handler = require('../api/payments.js');
  stubFetch(async (url) => {
    if (url.includes('/auth/v1/user')) return { body: user };
    if (url.includes('/rest/v1/payg_packs') && !url.includes('?')) return { body: [{ id: 'pack-1' }] };
    if (url.endsWith('/order/payments/v3/')) return { body: { data: { tracker: { token: 'track_abc-123' } } } };
    if (url.endsWith('/client/passport/v1/token')) return { body: { data: 'tbt_xyz' } };
    return { body: [] };
  });
  const res = fakeRes();
  await handler(fakeReq({ action: 'create', pack: 'payg10' }), res);
  assert.equal(res.code, 200);
  assert.equal(res.body.tracker, 'track_abc-123');
  assert.match(res.body.checkout_url, /tracker=track_abc-123/);
  const order = calls.find(c => c.url.endsWith('/order/payments/v3/'));
  assert.equal(order.body.amount, 150000); // 1500 PKR in paisa
  assert.equal(order.body.currency, 'PKR');
  assert.equal(order.body.merchant_api_key, 'sec_public_test');
  const secretCall = calls.find(c => c.url.endsWith('/client/passport/v1/token'));
  assert.equal(secretCall.headers['X-SFPY-MERCHANT-SECRET'], 'secret_test');
});

test('create rejects unknown packs without calling Safepay', async () => {
  const handler = require('../api/payments.js');
  stubFetch(async (url) => (url.includes('/auth/v1/user') ? { body: user } : { body: [] }));
  const res = fakeRes();
  await handler(fakeReq({ action: 'create', pack: 'free-lunch' }), res);
  assert.equal(res.code, 400);
  assert.equal(calls.some(c => c.url.includes('safepay') || c.url.includes('getsafepay')), false);
});

test('confirm marks a pack paid only when Safepay says the tracker ended', async () => {
  const handler = require('../api/payments.js');
  stubFetch(async (url) => {
    if (url.includes('/auth/v1/user')) return { body: user };
    if (url.includes('/rest/v1/payg_packs?payment_ref')) return { body: [{ id: 'pack-1', status: 'pending', documents_total: 10 }] };
    if (url.includes('/reporter/api/v1/payments/')) return { body: { data: { tracker: { state: 'TRACKER_ENDED' } } } };
    return { body: [] };
  });
  const res = fakeRes();
  await handler(fakeReq({ action: 'confirm', tracker: 'track_abc-123' }), res);
  assert.deepEqual(res.body, { status: 'paid', pack_id: 'pack-1' });
  const update = calls.find(c => c.method === 'PATCH' && c.url.includes('payg_packs?id=eq.pack-1'));
  assert.equal(update.body.status, 'paid');
});

test('confirm stays pending while Safepay has not ended the tracker', async () => {
  const handler = require('../api/payments.js');
  stubFetch(async (url) => {
    if (url.includes('/auth/v1/user')) return { body: user };
    if (url.includes('/rest/v1/payg_packs?payment_ref')) return { body: [{ id: 'pack-1', status: 'pending', documents_total: 10 }] };
    if (url.includes('/reporter/api/v1/payments/')) return { body: { data: { tracker: { state: 'TRACKER_STARTED' } } } };
    return { body: [] };
  });
  const res = fakeRes();
  await handler(fakeReq({ action: 'confirm', tracker: 'track_abc-123' }), res);
  assert.equal(res.body.status, 'pending');
  assert.equal(calls.some(c => c.method === 'PATCH'), false);
});

test('confirm refuses a payment reference that is not a tracker token', async () => {
  const handler = require('../api/payments.js');
  stubFetch(async () => ({ body: user }));
  const res = fakeRes();
  await handler(fakeReq({ action: 'confirm', tracker: "'; drop" }), res);
  assert.equal(res.code, 400);
});
