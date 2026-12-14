// Pay-as-you-go checkout through Safepay (sandbox for now).
// create: records a pending pack and returns a Safepay checkout link.
// confirm: asks Safepay for the tracker's state and marks the pack paid only when it has ended.
// Plans are changed only here, on the server. The browser never writes a plan or a pack.
const { HttpError, requireUser, rest } = require('./_lib/usage');

const SAFEPAY_BASE = 'https://sandbox.api.getsafepay.com'; // sandbox only until a live merchant account is approved
// ASSUMPTION to confirm on the first sandbox run: Safepay takes amounts in the lowest unit (paisa for PKR).
const MINOR_UNITS = 100;
// Checkout page address. The docs do not publish the exact hosted-checkout URL, so this must be
// confirmed in the Safepay sandbox before any real payment.
const CHECKOUT_URL = `${SAFEPAY_BASE}/checkout/pay`;

const PACKS = {
  payg10: { label: 'Pay as you go: 10 documents', price_pkr: 1500, documents: 10 }
};

function safepayKeys() {
  const publicKey = process.env.SAFEPAY_SANDBOX_PUBLIC_KEY;
  const secret = process.env.SAFEPAY_SANDBOX_SECRET;
  if (!publicKey || !secret) throw new HttpError(500, 'Payments are not configured yet. Please contact support.');
  return { publicKey, secret };
}

async function safepay(path, options = {}) {
  const res = await fetch(`${SAFEPAY_BASE}${path}`, {
    ...options,
    headers: { 'Content-Type': 'application/json', ...(options.headers || {}) }
  });
  const body = await res.json().catch(() => null);
  if (!res.ok || !body) throw new HttpError(502, 'The payment provider did not respond. Please try again.');
  return body;
}

// Starts a payment: a Safepay tracker for this pack, and a short-lived auth token for the checkout page.
// Only our own sites may receive the shopper after payment.
function returnBase(origin) {
  const fallback = 'https://wakeel-ai-beige.vercel.app';
  return typeof origin === 'string' && /^https:\/\/[a-z0-9.-]+\.vercel\.app$/.test(origin) ? origin : fallback;
}

async function createCheckout(user, packId, origin) {
  const pack = PACKS[packId];
  if (!pack) throw new HttpError(400, 'Unknown pack.');
  const { publicKey, secret } = safepayKeys();

  // Record the pending pack first, so a paid tracker always has a row to attach to.
  const created = await (await rest('payg_packs', {
    method: 'POST',
    headers: { Prefer: 'return=representation' },
    body: JSON.stringify({
      user_id: user.id,
      documents_total: pack.documents,
      documents_used: 0,
      payment_ref: null,
      status: 'pending'
    })
  })).json();
  const packRow = created[0];

  const tracker = await safepay('/order/payments/v3/', {
    method: 'POST',
    body: JSON.stringify({
      merchant_api_key: publicKey,
      intent: 'CYBERSOURCE',
      mode: 'payment',
      entry_mode: 'raw',
      currency: 'PKR',
      amount: pack.price_pkr * MINOR_UNITS,
      metadata: { source: 'hosted', pack_id: packRow.id, plan: packId },
      include_fees: false
    })
  });
  const token = tracker?.data?.tracker?.token;
  if (!token) throw new HttpError(502, 'The payment provider did not start a payment. Please try again.');

  const auth = await safepay('/client/passport/v1/token', {
    method: 'POST',
    headers: { 'X-SFPY-MERCHANT-SECRET': secret }
  });
  const tbt = auth?.data;
  if (!tbt) throw new HttpError(502, 'The payment provider did not start a payment. Please try again.');

  await rest(`payg_packs?id=eq.${encodeURIComponent(packRow.id)}`, {
    method: 'PATCH',
    body: JSON.stringify({ payment_ref: token })
  });

  const url = new URL(CHECKOUT_URL);
  url.searchParams.set('tracker', token);
  url.searchParams.set('tbt', tbt);
  url.searchParams.set('environment', 'sandbox');
  url.searchParams.set('source', 'hosted');
  url.searchParams.set('redirect_url', `${returnBase(origin)}/?payment=return`);
  url.searchParams.set('cancel_url', `${returnBase(origin)}/?payment=cancelled`);
  return { pack_id: packRow.id, tracker: token, checkout_url: url.toString() };
}

// Asks Safepay directly whether a tracker has been paid. The browser's word is never trusted.
async function confirmPayment(user, trackerToken) {
  if (!trackerToken || !/^track_[A-Za-z0-9-]+$/.test(trackerToken)) throw new HttpError(400, 'Invalid payment reference.');
  const { secret } = safepayKeys();

  const rows = await (await rest(`payg_packs?payment_ref=eq.${encodeURIComponent(trackerToken)}&user_id=eq.${encodeURIComponent(user.id)}&select=id,status,documents_total`)).json();
  const pack = rows[0];
  if (!pack) throw new HttpError(404, 'We could not find that payment.');
  if (pack.status === 'paid') return { status: 'paid', pack_id: pack.id };

  const report = await safepay(`/reporter/api/v1/payments/${encodeURIComponent(trackerToken)}`, {
    headers: { 'X-SFPY-MERCHANT-SECRET': secret }
  });
  const state = report?.data?.tracker?.state;
  if (state !== 'TRACKER_ENDED') return { status: 'pending', pack_id: pack.id };

  await rest(`payg_packs?id=eq.${encodeURIComponent(pack.id)}&status=neq.paid`, {
    method: 'PATCH',
    body: JSON.stringify({ status: 'paid', purchased_at: new Date().toISOString() })
  });
  return { status: 'paid', pack_id: pack.id };
}

module.exports = async function handler(req, res) {
  const reply = (code, body) => res.status(code).json(body);
  try {
    if (req.method !== 'POST') return reply(405, { error: 'Method not allowed.' });
    const user = await requireUser(req);
    const body = typeof req.body === 'string' ? JSON.parse(req.body || '{}') : (req.body || {});
    if (body.action === 'create') return reply(200, await createCheckout(user, body.pack, body.origin));
    if (body.action === 'confirm') return reply(200, await confirmPayment(user, body.tracker));
    return reply(400, { error: 'Unknown action.' });
  } catch (err) {
    if (err instanceof HttpError) return reply(err.status, { error: err.message });
    console.error('[pleader] payments', err.message);
    return reply(500, { error: 'Something went wrong. Please try again.' });
  }
};

module.exports.PACKS = PACKS;
