# Project: Omni Bible (Bible)

> Tier 2 of the Information Hierarchy. Read `../_ABOUT-ME/` first.

## What it is

**Omni Bible** — Bible study and sermon-prep **PWA** (React + Vite). Reading, highlights/notes,
exact + concept search, AI Bible Search (Gemini), sermon preparation, stats, reading plans,
trivia, blog, subscriptions. Brand: **Omni Bible**; live site linked from `README.md`.

## Stack & key paths

| Item | Detail |
|------|--------|
| **GitHub** | [Andre6553/bible-app](https://github.com/Andre6553/bible-app) |
| **Hosting** | Vercel (`vercel.json` SPA rewrites) — production URL in `README.md` |
| **Frontend** | React 18, React Router, Vite 5, PWA (`vite-plugin-pwa`) |
| **Backend** | Supabase (`@supabase/supabase-js`) — client-side; project ref **`fikjnvkzhemamtlwsrin`** |
| **AI** | Google Gemini (`@google/generative-ai`) — search, sermon, quotas in app |
| **Analytics** | Vercel Analytics |

**Paths (this folder):**

- `docs/` — audit and process: [`PROJECT_REVIEW_2026-11-11.md`](docs/PROJECT_REVIEW_2026-11-11.md), [`LIVE_VERIFY_2026-11-11.md`](docs/LIVE_VERIFY_2026-11-11.md), [`DEVELOPMENT_TRACK.md`](docs/DEVELOPMENT_TRACK.md)
- `src/` — app source (`components/`, `services/`, `context/`, etc.)
- `public/` — static assets, PWA manifest, themes
- `scripts/` — reading-plan generators, Supabase upserts (`upsert_reading_plans_remote.js`); live audit probe [`live_verify_readonly.js`](scripts/live_verify_readonly.js)
- `changes Log` — plain-English **user-facing changelog** (maintained each ship; see rule below)
- `.cursor/rules/` — project rules (`responsive-design.mdc`, `changes-log.mdc`, …)
- `.env` — local secrets (see `C:\Users\User\.secrets\` README); **`.env.example`** for variable names only

**Run locally:**

```text
npm install
npm run dev      # Vite, --host 0.0.0.0
npm run build    # production build
npm run preview
```

**Supabase / DB work**

- Use Bible **`.env`** (`VITE_SUPABASE_URL`, service role for scripts).
- **Not** the BizTap Supabase MCP project (`user-supabase` / `vsujfqufdyoxfaopqcut`).
- Reading-plan remote upsert: `node scripts/upsert_reading_plans_remote.js` (see `scripts/PLAN_CURATION.md`).

## Status

**Active** (Andre, 2026-11-12). **Key check 2026-12-10:** live AI provider is Groq (`openai/gpt-oss-20b`) and that key answers. Gemini key returns HTTP 403 `ACCESS_DENIED` on `generativelanguage.googleapis.com` (fallback will fail). Supabase anon, service role, and access token all answer; JWTs expire 2035-12-12. Local `PAYFAST_PASSPHRASE` has leading/trailing whitespace in `.env` (not live-tested). **Free mode ON**. **Reliability follow-up (2026-11-12):** guest migrate is a DB transaction RPC (`inspect_guest_migration` / `migrate_guest_data`); note labels atomic RPC; plan days bounded; AI `reserve_ai_usage`; deletion job leases in SQL. SQL **applied live**. Edge functions **not deployed** (CLI `.env` parse). Do **not** treat deletion as live until Dashboard deploy + `CRON_SECRET` schedule + a test-account run. PayFast left unchanged. See `changes Log` 2026-11-12 follow-up. `exec_sql` revoked from anon. Checkout: first-month promo R5. `omnibible@gmail.com` is **free** for one PayFast test. Auto-subscribe **restored** to January behaviour: COMPLETE + `custom_str1` grants Premium (signature logged, not used to drop the payment).

## Notes

- **2026-12-14 Offline reading:** Airplane/offline used to hang because books + counts waited on Supabase (and the SW `NetworkFirst` had no timeout) even when translations were in IndexedDB. Reader now uses downloaded copies first when offline. Re-download in Profile if an old device has empty IDB. PWA vs in-browser Safari are **separate storage**.

- **2026-11-12 For You v2:** SQL **applied live** (`20261112160000_for_you_v2.sql` + schema verify). Frontend ships with this commit. 67 non-PayFast tests + UI harness EN/AF 375/1280 passed. Disposable-account RLS and live editorial smoke still outstanding. PayFast/free mode/login policy unchanged. Handoff: `docs/CURSOR_FOR_YOU_IMPLEMENTED_2026-11-12.md`.

- **2026-11-12 Auth:** Shared route guards on `/admin` (existing admin override) and `/study/:id` (signed-in). Public pages and PayFast unchanged. Signup requires a returned session before migration; handles PASSWORD_RECOVERY; safe local return destinations. Live note-label policy tightened. Existing subscription-field guard retained. See `docs/AUTH_SETUP_2026-11-12.md` for checks and limitations. Frontend changes not pushed/deployed by this task.

- **2026-11-12 corrections:** Migration `20261112100000_reliability_corrections.sql` **applied live** (apply script preflight + `exec_sql`). Requires verified `legacy_guest_migration_claims` before guest inspect/migrate. Conflict snapshots + study-link remap. Signed-in AI limits from DB. Deletion worker SQL RPCs live; **edge functions still not deployed**. Handoff: `docs/CURSOR_HANDOFF_2026-11-12_RELIABILITY_CORRECTIONS.md`.

- **2026-11-12:** Inspect/migrate use `user_id::text` so UUID tables (sermons) do not block Sync (`20261112150000_inspect_userid_text.sql`).
- **2026-11-12:** Andre: users only log in — leftover guest data on that browser auto-migrates. Claim gate removed (`20261112140000_auto_migrate_on_login.sql`). No support/admin step for guests.
- **2026-11-12:** `inspect_guest_migration` live (`20261112120000_inspect_guest_no_raise.sql`): unverified leftover `bible_user_id` returns `{ verification_required: true }` (HTTP 200) instead of 400. `migrate_guest_data` still requires a claim. Client ships with this commit.
- **2026-11-12:** Reliability follow-up SQL live (`20261112090000_reliability_followup.sql`). Deletion edge functions still need Dashboard deploy + cron. Browser AI keys/quotas remain untrusted until a server proxy (separate P1).
- **2026-11-11:** Andre: leave live PayFast (`…/functions/v1/payfast-webhook`) unchanged; free mode stays on. Git webhook restored to match that live handler (do not deploy signature experiments).
- **2026-11-11:** ChatGPT review archived under `docs/`; **live verify** then **`exec_sql` revoked from anon**. Details: [`docs/LIVE_VERIFY_2026-11-11.md`](docs/LIVE_VERIFY_2026-11-11.md).
- **2026-11-11:** `changes Log` + `.cursor/rules/changes-log.mdc` — log user-visible changes; one
  git push per ship when possible (avoid double Vercel builds).
- **2026-11-11:** Plan **Read Today** — `plan-reading-active` body class, top back bar, bottom
  next/complete (`BibleReader.jsx` / `BibleReader.css`).
- **2026-11-11:** Search launcher — full-screen keyword + AI modals; home is card/button launcher
  (`Search.jsx`, `Search.css`).
- **Play Store / PWA:** assets and notes under `Google play store/`, `public/`.
- **Backups / imports:** `Bible Versions/` (XML corpus), `backup_before_versions/` — reference;
  not day-to-day edit targets unless importing text.

_Add deployment URLs, subscription/PayFast state, and schema migration paths here as they change._
