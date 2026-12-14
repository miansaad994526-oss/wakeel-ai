// Run with: node --test tests/
const test = require('node:test');
const assert = require('node:assert');

process.env.ANTHROPIC_API_KEY = 'test';
process.env.SUPABASE_SERVICE_ROLE_KEY = 'sb_secret_test';
const handler = require('../api/generate.js');

function mock({ signedIn = true, plan = 'Free Trial', used = 1, aiStatus = 200, stop = 'end_turn' } = {}) {
  const calls = [];
  global.fetch = async (url, opts = {}) => {
    const method = opts.method || 'GET';
    calls.push({ url, method, body: opts.body });
    const json = (status, body, headers = {}) => ({
      ok: status < 400, status, json: async () => body, text: async () => '', headers: { get: k => headers[k] }
    });
    if (url.includes('/auth/v1/user')) return signedIn ? json(200, { id: 'u1' }) : json(401, {});
    if (url.includes('/profiles')) return json(200, [{ plan }]);
    if (url.includes('/generation_logs') && method === 'POST') return json(201, [{ id: 'row1' }]);
    if (method === 'HEAD') return json(200, null, { 'content-range': `0-0/${used}` });
    if (method === 'DELETE') return json(204, null);
    return json(aiStatus, { stop_reason: stop, content: [{ type: 'text', text: '<div>' + 'x'.repeat(80) + '</div>' }] });
  };
  return calls;
}

async function call(body = { tool: 'bail', fields: { a: 'b' } }, auth = 'Bearer token') {
  const res = { status(c) { this.code = c; return this; }, json(b) { this.body = b; return this; } };
  await handler({ method: 'POST', headers: { authorization: auth }, body }, res);
  return res;
}

const aiCalls = calls => calls.filter(c => c.url.includes('anthropic'));
const released = calls => calls.some(c => c.method === 'DELETE');

test('no token: 401 and no AI call', async () => {
  const calls = mock();
  assert.equal((await call(undefined, '')).code, 401);
  assert.equal(aiCalls(calls).length, 0);
});

test('invalid token: 401', async () => {
  mock({ signedIn: false });
  assert.equal((await call()).code, 401);
});

test('within limit: draft returned with current model', async () => {
  const calls = mock({ used: 5 });
  assert.equal((await call()).code, 200);
  assert.equal(JSON.parse(aiCalls(calls)[0].body).model, 'claude-sonnet-5-5');
  assert.equal(released(calls), false);
});

test('over limit: 429, no AI call, reservation removed', async () => {
  const calls = mock({ used: 6 });
  assert.equal((await call()).code, 429);
  assert.equal(aiCalls(calls).length, 0);
  assert.ok(released(calls));
});

test('plan stored with trailing newline is honoured', async () => {
  mock({ plan: 'Professional\r\n', used: 40 });
  assert.equal((await call()).code, 200);
});

test('AI failure and cut-off drafts are not counted', async () => {
  for (const opts of [{ aiStatus: 404 }, { stop: 'max_tokens' }]) {
    const calls = mock(opts);
    assert.equal((await call()).code, 502);
    assert.ok(released(calls));
  }
});

test('an AI revision counts as a document', async () => {
  const calls = mock({ used: 6 });
  const res = await call({ tool: '__refine__', fields: { currentDoc: '<div>x</div>', instruction: 'shorter' } });
  assert.equal(res.code, 429);
  assert.ok(calls.some(c => c.url.includes('tool_type=not.in.(extract,intake)')));
  assert.equal(aiCalls(calls).length, 0);
});

test('every document type has a length guide', async () => {
  const src = require('fs').readFileSync(require.resolve('../api/generate.js'), 'utf8');
  for (const tool of ['argument','petition','writ','bail','plaint','appeal','legal-notice','affidavit','complaint','legal-opinion','agreement','deed','poa','application','mou']) {
    const calls = mock();
    assert.equal((await call({ tool, fields: { a: 'b' } })).code, 200);
    const system = JSON.parse(aiCalls(calls)[0].body).system;
    assert.match(system, /LENGTH GUIDE: main document about \d+-\d+ words/);
    assert.doesNotMatch(system, /468-473|204\(4\)|561-A Cr\.P\.C FOR|10 minimum|a-h minimum/);
  }
});

test('unknown document type: 400', async () => {
  mock();
  assert.equal((await call({ tool: 'anything', fields: {} })).code, 400);
});

test('missing service key: closed, no AI call', async () => {
  const calls = mock();
  delete process.env.SUPABASE_SERVICE_ROLE_KEY;
  assert.equal((await call()).code, 500);
  assert.equal(aiCalls(calls).length, 0);
  process.env.SUPABASE_SERVICE_ROLE_KEY = 'sb_secret_test';
});

test('weekly plan counts the week, not the month', async () => {
  const calls = mock({ plan: 'Weekly', used: 26 });
  assert.equal((await call()).code, 429);
  const counted = calls.find(c => c.method === 'HEAD').url;
  assert.match(counted, /created_at=gte\.\d{4}-\d{2}-\d{2}T00:00:00\.000Z/);
});
