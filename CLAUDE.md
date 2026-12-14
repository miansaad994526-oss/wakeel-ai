# PleaderAI (formerly WakeelAI) — Project Memory

## What this is
A Pakistani legal document generation platform for advocates. Users fill a form
(or upload a source document for auto-extraction), pick a document type, and an
AI generates a court-ready draft in authentic Pakistani filing format — plaints,
writ petitions, bail applications, criminal complaints, legal opinions, etc.

Currently pre-revenue, in testing with a small network of lawyers. Considering
expansion into UAE/DIFC (English, common law, high-paying, small user base) as
a second market, acquired purely through Google/SEO — no other acquisition
channel is planned.

## Live infrastructure
- **Frontend + API**: Vercel, project `wakeel-ai` (prj_Uwy2xUttzLXMKatXCXsxZrBhhZaP,
  team team_hn3tmlbrGMtySwXUDWbnL3Os). Live at wakeel-ai-beige.vercel.app.
- **Repo**: github.com/miansaad994526-oss/wakeel-ai, branch `main`, auto-deploys on push.
- **Backend**: Supabase project `wakeel-ai-v2`, ref `ininmjjxnemjyvqhrhup`.
  **This project pauses on the free tier when idle — check it's resumed
  (Supabase dashboard → Resume) before assuming auth/DB works.**
- **AI**: Anthropic Claude API, called server-side from `api/generate.js`.
- **Payments**: Safepay (sandbox mode currently). Needs Privacy/Terms/Refund
  pages live before Safepay will approve a live merchant account — these exist
  at `/privacy.html`, `/terms.html`, `/refund.html`.

## File structure
```
index.html          — entire frontend, single file (~211KB). Auth, dashboard,
                       all 15 document tool forms, SSE streaming client,
                       document viewer/export, plan/billing UI.
api/generate.js      — Vercel serverless function. SYSTEM_PROMPT +
                       TOOL_PROMPTS{} (one prompt per document type) +
                       buildUserPrompt(). Streams via SSE. Also handles
                       mode:'extract' is NO LONGER used here — extraction
                       moved to a separate Supabase Edge Function (see below).
vercel.json          — rewrites everything except real files (css/js/html/etc)
                       to index.html for SPA routing. Do NOT let this
                       regress to a blanket `/(.*)` rewrite — that was a
                       real bug that broke /privacy.html, /terms.html,
                       /refund.html by routing them all back into the app.
privacy.html
terms.html
refund.html          — standalone legal pages, NOT part of the SPA. Required
                       for Safepay approval. Static HTML, no auth needed.
```

Supabase side (not in this repo, managed via Supabase dashboard/MCP):
- `extract-doc` Edge Function — reads uploaded PDF/image, calls Claude API,
  returns extracted field values as JSON to auto-fill the form. Exists
  because Vercel's free tier has a **hardcoded 4.5MB request body limit**
  that cannot be raised via config — large file uploads to `/api/generate`
  return plain-text 413 errors that break JSON parsing on the frontend.
  Edge Function needs `ANTHROPIC_API_KEY` set manually in
  Supabase Dashboard → Settings → Edge Functions → Secrets, and
  `verify_jwt: false` for public access.
- `profiles`, `documents` tables + RLS policies + auto-create-profile trigger
  + email confirmation disabled (for smooth registration flow).

## Document tools (15 total, must stay in sync across 3 places)
argument, petition, writ, bail, plaint, appeal, legal-notice, affidavit,
complaint, legal-opinion, agreement, deed, poa, application, mou

These three places must always have matching keys — a tool missing from any
one silently breaks or falls back to the wrong prompt:
1. `index.html` → `TOOLS{}` (frontend form fields, one per tool)
2. `index.html` → `DOC_ICONS{}` / `DOC_TAGS{}` (display icon/colour)
3. `generate.js` → `TOOL_PROMPTS{}` (AI system instructions per tool)

**Known past bug**: `complaint` existed in TOOLS but had no TOOL_PROMPTS
entry for a while, so every Criminal Complaint silently fell back to the
generic `application` prompt and produced the wrong document type. A guard
was added in generate.js that console.errors when TOOL_PROMPTS[tool] is
missing — check server logs if a tool "generates fine" but reads generic.

## Court-ready compliance (important, don't regress)
Documents must survive an actual filing-counter review, not just "look legal".
The SYSTEM_PROMPT in generate.js has a COURT-READY FILING COMPLIANCE block
covering, per document class:
- Civil pleadings (plaint/appeal): Order VI/VII CPC — cause of action,
  jurisdiction, limitation, valuation & court fee paragraphs, split
  verification (Order VI Rule 15), affidavit, list of documents.
- Criminal complaints: Section 200/156(3) CrPC distinction, PPC section
  selection from facts, mandatory witness list (Section 204(4) CrPC) —
  a complaint without this list literally cannot proceed to summoning.
- Bail applications: FIR particulars table, mandatory "no other pending
  bail application" disclosure clause.
- Writs: alternate-remedy clause, first-petition certificate, lettered grounds.
- Universal: advocate signature block with Enrolment/CC No., place+date line.

**Rule of blanks**: where the user hasn't supplied a mandatory statutory
particular (CNIC, valuation, court fee, dates), the AI must print a ruled
blank `________________` and keep the clause — never invent the value,
never drop the clause. This is a hard instruction in the system prompt;
don't let future prompt edits soften it.

## Frontend/backend auth flow (fixed bug — don't reintroduce)
`sb.auth.getSession()` on boot previously had no timeout and no `.catch()`.
When Supabase was paused, that promise never resolved and the landing page
hung forever instead of falling back to a usable state. Fixed with a
`Promise.race()` against an 8-second timeout plus proper `.catch()` blocks
that show a toast and let the landing page render. If you touch the auth
boot sequence, keep this race/timeout pattern.

## File upload / extraction flow (by design, don't merge these back together)
1. User uploads PDF/image → read as base64 client-side.
2. "Extract & Fill Fields" button → posts file to the Supabase Edge Function
   `extract-doc` (NOT `/api/generate`) → returns JSON field values → form
   auto-fills.
3. User clicks Generate → posts ONLY the form field values to
   `/api/generate` — raw file data is deliberately NOT sent here.

This split exists for two reasons: (a) Vercel's 4.5MB body limit made
sending large files to `/api/generate` fail with 413s, and (b) when file
data was previously included as "context" in the generate call, the AI
picked up filenames like `C:\fakepath\Permission To Mortgage.pdf` and
inserted them as party names in the generated document. Keep generate
free of raw file payloads.

## Brand
Renamed WakeelAI → PleaderAI in all user-facing strings (title, logos,
sign-in button, topbar, export filenames). Internal sessionStorage keys
(`wakeel_pending_payment`, `wakeel_complete_upgrade`) and the Safepay
`&source=wakeel-ai` tag were deliberately left unrenamed — renaming them
mid-flight would orphan in-progress payment state, and the source tag may
already be registered on Safepay's side. Don't "clean these up" without
checking Safepay's dashboard first.

## Things NOT yet done / open items
- Live verification: no end-to-end test has been run against the live
  Vercel deployment because Supabase has been paused. Once resumed, do a
  full pass: register a fresh account, generate one document per tool,
  confirm court-ready sections render, confirm auth/session persistence,
  confirm the three legal pages load standalone (not routed into the SPA).
- Visual redesign not started — only functional/content fixes done so far.
- No UAE/multi-country tool variants built yet — Pakistan-only prompts today.
- Safepay is still in sandbox mode; needs to be flipped to live once legal
  pages + business verification are confirmed acceptable.

## Working conventions for this repo
- Always `node --check` any JS after editing (both inline `<script>` in
  index.html and generate.js) before considering an edit done.
- `index.html` is large (~3200 lines) — prefer targeted str_replace/edit
  over full rewrites, and re-view a section immediately before editing it.
- When adding a new document tool, add it in all three sync points listed
  above in the same change, and verify parity (a quick python script
  comparing TOOLS keys vs TOOL_PROMPTS keys) before calling it done.
- Never invent case citations, statute sections, or factual particulars
  the user didn't provide — this is a hard rule in SYSTEM_PROMPT, not just
  a style preference.

## Rules added December 2026 (these override anything older above)
- Every generation, regeneration and AI revision counts as one document. Failed or cut-off
  generations and file extraction do not count against the document limit.
- Drafts follow per-type length guides (`LENGTH_GUIDE` in `api/generate.js`), concise except on
  decisive points, and the whole package is produced complete in one response.
- No case citations from memory. No asserted facts the user did not supply.
- `/api/generate` returns plain JSON (no SSE). Both AI endpoints require a signed-in user.
- The Safepay checkout and the template fallback were removed. Run tests: `node --test tests/*.test.js`.
- Home is the case flow (`case-home.js`): papers + explanation -> `/api/intake` (cheaper model) ->
  lawyer picks documents -> `/api/generate`. A new document type must also be added to
  `DOCUMENT_TYPES` in `api/intake.js`. Nothing counts against the plan until the lawyer confirms.
