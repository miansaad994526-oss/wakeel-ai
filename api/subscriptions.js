// Starts a Safepay subscription checkout for Weekly, Monthly or Ultra.
// The plan itself is activated only by the signed webhook (api/safepay-webhook.js), never here.
const { HttpError, requireUser } = require('./_lib/usage');

const SAFEPAY_BASE = 'https://sandbox.api.getsafepay.com'; // sandbox until a live account is approved
const CHECKOUT_PATH = '/checkout/auth/login';
// Plan IDs are created once in the Safepay dashboard (Subscriptions → Plans) and stored in Vercel.
const PLANS = {
  Weekly: { env: 'SAFEPAY_PLAN_WEEKLY_ID' },
  Monthly: { env: 'SAFEPAY_PLAN_MONTHLY_ID' },
  Ultra: { env: 'SAFEPAY_PLAN_ULTRA_ID' }
};

function returnBase(origin) {
  const fallback = 'https://wakeel-ai-beige.vercel.app';
  return typeof origin === 'string' && /^https:\/\/[a-z0-9.-]+\.vercel\.app$/.test(origin) ? origin : fallback;
}

async function createSubscription(user, planName, origin) {
  const plan = PLANS[planName];
  if (!plan) throw new HttpError(400, 'Unknown plan.');
  const planId = process.env[plan.env];
  const secret = process.env.SAFEPAY_SANDBOX_SECRET;
  if (!planId || !secret) throw new HttpError(500, 'Payments are not configured yet. Please contact support.');

  // The reference ties the webhook back to this user and plan.
  const reference = `${user.id}|${planName}`;

  const tokenRes = await fetch(`${SAFEPAY_BASE}/client/passport/v1/token`, {
    method: 'POST',
    headers: { 'X-SFPY-MERCHANT-SECRET': secret, 'Content-Type': 'application/json' }
  });
  const tbt = (await tokenRes.json().catch(() => ({}))).data;
  if (!tokenRes.ok || !tbt) throw new HttpError(502, 'The payment provider did not respond. Please try again.');

  const base = returnBase(origin);
  const url = new URL(`${SAFEPAY_BASE}${CHECKOUT_PATH}`);
  url.searchParams.set('plan_id', planId);
  url.searchParams.set('auth_token', tbt);
  url.searchParams.set('env', 'sandbox');
  url.searchParams.set('reference', reference);
  url.searchParams.set('redirect_url', `${base}/?payment=return`);
  url.searchParams.set('cancel_url', `${base}/?payment=cancelled`);
  return { checkout_url: url.toString(), plan: planName };
}

module.exports = async function handler(req, res) {
  const reply = (code, body) => res.status(code).json(body);
  try {
    if (req.method !== 'POST') return reply(405, { error: 'Method not allowed.' });
    const user = await requireUser(req);
    const body = typeof req.body === 'string' ? JSON.parse(req.body || '{}') : (req.body || {});
    return reply(200, await createSubscription(user, body.plan, body.origin));
  } catch (err) {
    if (err instanceof HttpError) return reply(err.status, { error: err.message });
    console.error('[pleader] subscriptions', err.message);
    return reply(500, { error: 'Something went wrong. Please try again.' });
  }
};
module.exports.PLANS = PLANS;
