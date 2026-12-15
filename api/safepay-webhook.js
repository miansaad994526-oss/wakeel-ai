// Safepay calls this when a subscription is created, charged, fails or ends.
// Only a request with a valid signature may change a plan. The raw body is needed to check it.
const crypto = require('crypto');
const { rest } = require('./_lib/usage');

const PLAN_BY_ID = () => ({
  [process.env.SAFEPAY_PLAN_WEEKLY_ID]: 'Weekly',
  [process.env.SAFEPAY_PLAN_MONTHLY_ID]: 'Monthly',
  [process.env.SAFEPAY_PLAN_ULTRA_ID]: 'Ultra'
});
const ENDED = new Set(['subscription.payment.failed', 'subscription.canceled', 'subscription.ended', 'subscription.unpaid']);

function readRaw(req) {
  return new Promise((resolve, reject) => {
    let data = '';
    req.setEncoding('utf8');
    req.on('data', c => { data += c; if (data.length > 1e6) reject(new Error('Body too large')); });
    req.on('end', () => resolve(data));
    req.on('error', reject);
  });
}

function validSignature(raw, header, secret) {
  if (!secret || !header) return false;
  const expected = crypto.createHmac('sha512', secret).update(raw).digest('hex');
  const a = Buffer.from(expected), b = Buffer.from(String(header).trim());
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

async function setPlan(userId, plan) {
  await rest(`profiles?id=eq.${encodeURIComponent(userId)}`, {
    method: 'PATCH',
    body: JSON.stringify({ plan, updated_at: new Date().toISOString() })
  });
}

module.exports = async function handler(req, res) {
  try {
    if (req.method !== 'POST') return res.status(405).end();
    const raw = await readRaw(req);
    if (!validSignature(raw, req.headers['x-sfpy-signature'], process.env.SAFEPAY_SANDBOX_WEBHOOK_SECRET)) {
      return res.status(401).end();
    }
    const event = JSON.parse(raw || '{}');
    const type = event.type || event.event || '';
    const reference = String(event?.data?.reference || event?.data?.subscription?.reference || '');
    const [userId, planName] = reference.split('|');
    const known = PLAN_BY_ID();

    if (userId && planName && known && Object.values(known).includes(planName)) {
      if (type === 'subscription.payment.succeeded') await setPlan(userId, planName);
      else if (ENDED.has(type)) await setPlan(userId, 'Free Trial');
    }
    return res.status(200).json({ received: true });
  } catch (err) {
    console.error('[pleader] safepay webhook', err.message);
    return res.status(500).end();
  }
};
module.exports.config = { api: { bodyParser: false } };
module.exports.validSignature = validSignature;
