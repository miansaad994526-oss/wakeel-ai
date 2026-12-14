// Server-side sign-in check and monthly usage limits. Files under api/_lib are not public routes.
const SUPABASE_URL = 'https://ininmjjxnemjyvqhrhup.supabase.co';
// Publishable (anon) key: the same one the browser already uses.
const ANON_KEY = 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6ImluaW5tamp4bmVtanl2cWhyaHVwIiwicm9sZSI6ImFub24iLCJpYXQiOjE3NzI1NjE1NDQsImV4cCI6MjA4ODEzNzU0NH0.RQvFBJWBK5PgqviHGPLW5TBKw_YaIM15SYqaT8uWfGA';

// Each plan: documents allowed per window. 'Professional' is the stored name of the Monthly plan.
// Firm is set by agreement; its limit is kept here until a firm record exists.
const PLANS = {
  'Free Trial': { limit: 5, window: 'month' },
  'Weekly': { limit: 25, window: 'week' },
  'Monthly': { limit: 100, window: 'month' },
  'Professional': { limit: 100, window: 'month' },
  'Ultra': { limit: 200, window: 'month' },
  'Firm': { limit: 150, window: 'month' }
};
const PLAN_LIMITS = Object.fromEntries(Object.entries(PLANS).map(([k, v]) => [k, v.limit]));

function windowStart(window) {
  const now = new Date();
  if (window === 'week') {
    const day = (now.getUTCDay() + 6) % 7; // Monday = 0
    return new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() - day)).toISOString();
  }
  return monthStart();
}

class HttpError extends Error {
  constructor(status, message) { super(message); this.status = status; }
}

function serviceHeaders() {
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!key) throw new HttpError(500, 'Server is not configured. Please contact support.');
  const headers = { apikey: key, 'Content-Type': 'application/json' };
  if (key.startsWith('eyJ')) headers.Authorization = `Bearer ${key}`; // legacy JWT-style key
  return headers;
}

async function requireUser(req) {
  const auth = req.headers.authorization || '';
  if (!auth.startsWith('Bearer ')) throw new HttpError(401, 'Please sign in again.');
  const res = await fetch(`${SUPABASE_URL}/auth/v1/user`, { headers: { apikey: ANON_KEY, Authorization: auth } });
  if (!res.ok) throw new HttpError(401, 'Please sign in again.');
  const user = await res.json();
  if (!user || !user.id) throw new HttpError(401, 'Please sign in again.');
  return user;
}

async function rest(path, options = {}) {
  const res = await fetch(`${SUPABASE_URL}/rest/v1/${path}`, {
    ...options,
    headers: { ...serviceHeaders(), ...(options.headers || {}) }
  });
  if (!res.ok) throw new HttpError(503, 'Could not check your usage. Please try again.');
  return res;
}

function monthStart() {
  const now = new Date();
  return new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1)).toISOString();
}

const INTAKE_MULTIPLIER = 3; // case discussions allowed per document of allowance

// Records the use first and counts afterwards, so parallel requests cannot exceed the limit.
// Returns a release() function that removes the record if the work fails.
// Paid pay-as-you-go packs cover documents once the plan's allowance is used up.
async function consumePack(userId) {
  const id = encodeURIComponent(userId);
  const now = encodeURIComponent(new Date().toISOString());
  const packs = await (await rest(`payg_packs?user_id=eq.${id}&status=eq.paid&expires_at=gt.${now}&select=id,documents_used,documents_total&order=expires_at.asc`)).json();
  if (!Array.isArray(packs)) return null;
  for (const pack of packs) {
    if (pack.documents_used >= pack.documents_total) continue;
    // Conditional update: only succeeds if nobody else used this document at the same moment.
    const updated = await (await rest(`payg_packs?id=eq.${encodeURIComponent(pack.id)}&documents_used=eq.${pack.documents_used}`, {
      method: 'PATCH',
      headers: { Prefer: 'return=representation' },
      body: JSON.stringify({ documents_used: pack.documents_used + 1 })
    })).json();
    if (updated.length) return pack.id;
  }
  return null;
}

async function refundPack(packId) {
  const [pack] = await (await rest(`payg_packs?id=eq.${encodeURIComponent(packId)}&select=documents_used`)).json();
  if (!pack || pack.documents_used < 1) return;
  await rest(`payg_packs?id=eq.${encodeURIComponent(packId)}&documents_used=eq.${pack.documents_used}`, {
    method: 'PATCH',
    body: JSON.stringify({ documents_used: pack.documents_used - 1 })
  });
}

async function reserve(userId, toolType, filter, limitFor, message, usePacks = false) {
  const id = encodeURIComponent(userId);
  const profile = await (await rest(`profiles?id=eq.${id}&select=plan`)).json();
  const plan = String(profile[0]?.plan || 'Free Trial').trim();
  const rule = PLANS[plan] || PLANS['Free Trial'];
  const limit = limitFor(rule.limit);

  const created = await (await rest('generation_logs', {
    method: 'POST',
    headers: { Prefer: 'return=representation' },
    body: JSON.stringify({ user_id: userId, tool_type: toolType })
  })).json();
  const rowId = created[0].id;
  let packId = null;
  const release = async () => {
    await rest(`generation_logs?id=eq.${rowId}`, { method: 'DELETE' })
      .catch(err => console.error('[pleader] Could not release usage row', rowId, err.message));
    if (packId) await refundPack(packId).catch(err => console.error('[pleader] Could not refund pack', packId, err.message));
  };

  try {
    const counted = await rest(`generation_logs?user_id=eq.${id}&created_at=gte.${windowStart(rule.window)}&${filter}&select=id`, {
      method: 'HEAD',
      headers: { Prefer: 'count=exact' }
    });
    const used = Number((counted.headers.get('content-range') || '').split('/')[1]);
    if (!Number.isFinite(used)) throw new HttpError(503, 'Could not check your usage. Please try again.');
    if (used > limit) {
      packId = usePacks ? await consumePack(userId) : null;
      if (!packId) throw new HttpError(429, message(limit));
    }
  } catch (err) {
    await release();
    throw err;
  }
  return release;
}

// Every draft, redraft and AI revision counts as one document.
const reserveUsage = (userId, toolType) => reserve(userId, toolType, 'tool_type=not.in.(extract,intake)',
  base => base, limit => `You have used all ${limit} documents on your plan this month.`, true);

// Case discussions are not documents, but are capped to control cost.
const reserveIntake = userId => reserve(userId, 'intake', 'tool_type=eq.intake',
  base => base * INTAKE_MULTIPLIER, () => 'You have reached this month\'s limit for case discussions.');

module.exports = { HttpError, requireUser, rest, reserveUsage, reserveIntake };
