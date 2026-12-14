const test = require('node:test');
const assert = require('node:assert');

process.env.ANTHROPIC_API_KEY = 'test';
process.env.SUPABASE_SERVICE_ROLE_KEY = 'sb_secret_test';
const handler = require('../api/intake.js');

function mock({ signedIn = true, used = 1, input } = {}) {
  const calls = [];
  global.fetch = async (url, opts = {}) => {
    const method = opts.method || 'GET';
    calls.push({ url, method, body: opts.body });
    const json = (status, body, headers = {}) => ({ ok: status < 400, status, json: async () => body, text: async () => '', headers: { get: k => headers[k] } });
    if (url.includes('/auth/v1/user')) return signedIn ? json(200, { id: 'u1' }) : json(401, {});
    if (url.includes('/profiles')) return json(200, [{ plan: 'Free Trial' }]);
    if (url.includes('/generation_logs') && method === 'POST') return json(201, [{ id: 'row1' }]);
    if (method === 'HEAD') return json(200, null, { 'content-range': `0-0/${used}` });
    if (method === 'DELETE') return json(204, null);
    return json(200, { stop_reason: 'tool_use', content: [{ type: 'tool_use', input }] });
  };
  return calls;
}
async function call(body = { explanation: 'My client was arrested', papers: [] }) {
  const res = { status(c) { this.code = c; return this; }, json(b) { this.body = b; return this; } };
  await handler({ method: 'POST', headers: { authorization: 'Bearer t' }, body }, res);
  return res;
}
const good = { case_title: 'Bail', summary: 's', questions: ['FIR number?'], documents: [
  { type: 'bail', priority: 'needed', why: 'w' }, { type: 'bail', priority: 'needed', why: 'again' }, { type: 'made-up', priority: 'needed', why: 'x' }] };
const ai = calls => calls.filter(c => c.url.includes('anthropic'));

test('signed out: 401, no AI call', async () => {
  const calls = mock({ signedIn: false });
  assert.equal((await call()).code, 401);
  assert.equal(ai(calls).length, 0);
});
test('uses the cheaper model, drops unknown and repeated documents', async () => {
  const calls = mock({ input: good });
  const res = await call();
  assert.equal(res.code, 200);
  assert.deepEqual(res.body.documents.map(d => d.type), ['bail']);
  assert.equal(JSON.parse(ai(calls)[0].body).model, 'claude-haiku-5-5');
  assert.equal(JSON.parse(calls.find(c => c.method === 'POST' && c.url.includes('generation_logs')).body).tool_type, 'intake');
});
test('discussion cap is separate from the document limit', async () => {
  const calls = mock({ used: 16, input: good });
  assert.equal((await call()).code, 429);
  assert.ok(calls.some(c => c.url.includes('tool_type=eq.intake')));
  assert.equal(ai(calls).length, 0);
});
test('nothing to read: 400', async () => {
  mock();
  assert.equal((await call({ explanation: '  ', papers: [] })).code, 400);
});
test('unusable answer: 502 and the use is released', async () => {
  const calls = mock({ input: { documents: [] } });
  assert.equal((await call()).code, 502);
  assert.ok(calls.some(c => c.method === 'DELETE'));
});
test('document types match the drafting prompts', () => {
  const src = require('fs').readFileSync(require.resolve('../api/generate.js'), 'utf8');
  const block = src.slice(src.indexOf('const LENGTH_GUIDE'), src.indexOf('function buildUserPrompt'));
  const keys = [...block.matchAll(/(?:'([a-z-]+)'|\b([a-z]+)): '\d/g)].map(m => m[1] || m[2]);
  assert.deepEqual(Object.keys(handler.DOCUMENT_TYPES).sort(), keys.sort());
});
