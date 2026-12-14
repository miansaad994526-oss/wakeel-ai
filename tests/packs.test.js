const { test, afterEach } = require('node:test');
const assert = require('node:assert/strict');
const realFetch = global.fetch;
afterEach(() => { global.fetch = realFetch; });
process.env.SUPABASE_SERVICE_ROLE_KEY = 'service-key';

function stub(handler) {
  const calls = [];
  global.fetch = async (url, opts = {}) => {
    const call = { url: String(url), method: opts.method || 'GET', body: opts.body ? JSON.parse(opts.body) : null };
    calls.push(call);
    const out = await handler(call);
    const status = out.status || 200;
    return { ok: status < 400, status, headers: new Map([['content-range', '0-0/' + (out.count ?? 0)]]), json: async () => out.body };
  };
  return calls;
}

test('a paid pack covers a document once the plan allowance is used up', async () => {
  const { reserveUsage } = require('../api/_lib/usage.js');
  const calls = stub(({ url, method }) => {
    if (url.includes('generation_logs') && method === 'POST') return { body: [{ id: 'log-1' }] };
    if (url.includes('profiles?')) return { body: [{ plan: 'Free Trial' }] };
    if (url.includes('generation_logs') && method === 'HEAD') return { count: 6 }; // 5 on plan, this one is the 6th
    if (url.includes('payg_packs') && method === 'GET') return { body: [{ id: 'pack-1', documents_used: 3, documents_total: 10 }] };
    if (url.includes('payg_packs') && method === 'PATCH') return { body: [{ id: 'pack-1' }] };
    return { body: [] };
  });
  const release = await reserveUsage('user-1', 'argument');
  assert.equal(typeof release, 'function');
  const patch = calls.find(c => c.method === 'PATCH' && c.url.includes('payg_packs'));
  assert.equal(patch.body.documents_used, 4);
});

test('no paid pack left: the document is refused as before', async () => {
  const { reserveUsage } = require('../api/_lib/usage.js');
  stub(({ url, method }) => {
    if (url.includes('generation_logs') && method === 'POST') return { body: [{ id: 'log-2' }] };
    if (url.includes('profiles?')) return { body: [{ plan: 'Free Trial' }] };
    if (url.includes('generation_logs') && method === 'HEAD') return { count: 6 };
    if (url.includes('payg_packs')) return { body: [] };
    return { body: [] };
  });
  await assert.rejects(reserveUsage('user-1', 'argument'), err => err.status === 429);
});
