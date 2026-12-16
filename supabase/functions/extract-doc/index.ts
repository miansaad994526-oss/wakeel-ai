// Reads an uploaded PDF or image and returns form field values.
// Deploy with verify_jwt = false: the sign-in check is done below so CORS preflight keeps working.
import "jsr:@supabase/functions-js/edge-runtime.d.ts";

const ANTHROPIC_API_KEY = Deno.env.get('ANTHROPIC_API_KEY');
const SUPABASE_URL = Deno.env.get('SUPABASE_URL')!;
const ANON_KEY = Deno.env.get('SUPABASE_ANON_KEY')!;
const SERVICE_KEY = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!;

const MODEL = 'claude-sonnet-5-5';
// Documents per month, matching api/_lib/usage.js. Weekly plans are counted monthly here, so their uploads are capped at the monthly figure.
const PLAN_LIMITS: Record<string, number> = { 'Free Trial': 5, 'Weekly': 25, 'Monthly': 100, 'Professional': 100, 'Ultra': 200, 'Firm': 150 };
const EXTRACT_MULTIPLIER = 3; // uploads read per document of allowance
const MAX_BODY_CHARS = 6_000_000;

const CORS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
  'Access-Control-Allow-Headers': 'Content-Type, Authorization',
};

const reply = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), { status, headers: { ...CORS, 'Content-Type': 'application/json' } });

function db(path: string, init: RequestInit = {}) {
  return fetch(`${SUPABASE_URL}/rest/v1/${path}`, {
    ...init,
    headers: {
      apikey: SERVICE_KEY, Authorization: `Bearer ${SERVICE_KEY}`,
      'Content-Type': 'application/json', ...(init.headers || {}),
    },
  });
}

async function signedInUser(req: Request): Promise<string | null> {
  const auth = req.headers.get('Authorization') || '';
  if (!auth.startsWith('Bearer ')) return null;
  const res = await fetch(`${SUPABASE_URL}/auth/v1/user`, { headers: { apikey: ANON_KEY, Authorization: auth } });
  if (!res.ok) return null;
  return (await res.json())?.id ?? null;
}

async function overLimit(userId: string): Promise<boolean> {
  const profileRes = await db(`profiles?id=eq.${userId}&select=plan`);
  if (!profileRes.ok) throw new Error('profile lookup failed');
  const plan = String((await profileRes.json())[0]?.plan || 'Free Trial').trim();
  const limit = (PLAN_LIMITS[plan] || PLAN_LIMITS['Free Trial']) * EXTRACT_MULTIPLIER;

  const logged = await db('generation_logs', { method: 'POST', body: JSON.stringify({ user_id: userId, tool_type: 'extract' }) });
  if (!logged.ok) throw new Error('usage log failed');

  const now = new Date();
  const start = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1)).toISOString();
  const counted = await db(`generation_logs?user_id=eq.${userId}&tool_type=eq.extract&created_at=gte.${start}&select=id`,
    { method: 'HEAD', headers: { Prefer: 'count=exact' } });
  const used = Number((counted.headers.get('content-range') || '').split('/')[1]);
  if (!counted.ok || !Number.isFinite(used)) throw new Error('usage count failed');
  return used > limit;
}

Deno.serve(async (req: Request) => {
  if (req.method === 'OPTIONS') return new Response(null, { headers: CORS });
  if (req.method !== 'POST') return reply(405, { error: 'Method not allowed' });
  if (!ANTHROPIC_API_KEY) return reply(500, { error: 'Server is not configured.' });

  try {
    const userId = await signedInUser(req);
    if (!userId) return reply(401, { error: 'Please sign in again.' });

    const raw = await req.text();
    if (raw.length > MAX_BODY_CHARS) return reply(413, { error: 'File is too large.' });
    const { toolTitle, tool, fields, attachedFiles } = JSON.parse(raw);

    const file = attachedFiles?.[0];
    const isImage = !!file && /^image\//i.test(file.type);
    const isPDF = !!file && (file.type === 'application/pdf' || file.name?.toLowerCase().endsWith('.pdf'));
    if (!file?.data || (!isImage && !isPDF)) return reply(400, { error: 'Only PDF and image files support auto-extraction' });

    if (await overLimit(userId)) return reply(429, { error: "You have reached this month's limit for reading uploads." });

    const source = { type: 'base64', media_type: isImage ? file.type : 'application/pdf', data: file.data };
    const res = await fetch('https://api.anthropic.com/v1/messages', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-api-key': ANTHROPIC_API_KEY, 'anthropic-version': '2023-06-01' },
      body: JSON.stringify({
        model: MODEL,
        max_tokens: 4000,
        thinking: { type: 'between_tools' },
        output_config: { effort: 'low' },
        messages: [{
          role: 'user',
          content: [
            { type: isImage ? 'image' : 'document', source },
            { type: 'text', text: `You are extracting information from a legal document to fill a form for the tool: "${toolTitle || tool}".\n\nExtract only information explicitly present and return ONLY a JSON object with the following field IDs as keys. Use the label hints to map content correctly:\n\n${fields?.fieldSchema}\n\nReturn ONLY valid JSON, no explanation, no markdown fences. If a field cannot be determined, use empty string "".` },
          ],
        }],
      }),
    });

    if (!res.ok) {
      console.error('AI API error', res.status, await res.text());
      return reply(502, { error: 'Could not read the file. Please try again.' });
    }

    const data = await res.json();
    const text = data.content.filter((b: { type: string }) => b.type === 'text').map((b: { text: string }) => b.text).join('')
      .trim().replace(/^```json?\s*/i, '').replace(/```\s*$/i, '').trim();
    try {
      return reply(200, { extracted: JSON.parse(text) });
    } catch {
      return reply(502, { error: 'Could not read the file. Please try again.' });
    }
  } catch (error) {
    console.error(error);
    return reply(500, { error: 'Something went wrong. Please try again.' });
  }
});
