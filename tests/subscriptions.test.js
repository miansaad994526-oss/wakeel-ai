const { test } = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('crypto');
const { validSignature } = require('../api/safepay-webhook.js');

test('webhook accepts only the correct HMAC-SHA512 signature', () => {
  const raw = '{"type":"subscription.payment.succeeded"}';
  const good = crypto.createHmac('sha512', 'whsec').update(raw).digest('hex');
  assert.equal(validSignature(raw, good, 'whsec'), true);
  assert.equal(validSignature(raw + ' ', good, 'whsec'), false);
  assert.equal(validSignature(raw, good, 'other'), false);
  assert.equal(validSignature(raw, undefined, 'whsec'), false);
});
