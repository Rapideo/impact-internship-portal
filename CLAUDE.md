# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## What this project is

The **IMPACT Internship Assessment Portal** (client-facing name: Equus Portal) is a web app for an Indiana internship program. It tracks each intern's intake (Entry Assessment), competency assessments (several phases, completed by admins or employers), one-time self-assessments, and 90-day and 180-day employment outcomes.

Three audiences: admins, employers and anonymous interns. Everything in the original plan is built, including the Reports dashboards (`/admin/reports`, `/employer/reports`). Open items: `docs/launch-todo.md`.
Next planned work, not yet specced: a video library fed by videos made with Primer (Rapideo's own tool). Brainstorm, then spec, before building it.

## Until cutover: what is live today

This code is the new system: Vercel, Neon Postgres and Better Auth. **It is not live yet.** Since 2026-12-25 the Vercel project `impact-portal` and the Neon project `impact-portal-db` exist, for staging. Production there is empty.

- **Live today:** `impact-portal-app.netlify.app`, on Netlify with the Supabase project `impact-prod`. Staging is `staging--impact-portal-app.netlify.app` on the Supabase project `impact-dev`. Both run the older code on `main`.
- **To change the live site,** work from `origin/main`. Its own `CLAUDE.md` and docs describe that system. Do not use this file for it.
- **Never run this code on Netlify.** `netlify.toml` skips every build, but build hooks and `netlify deploy` ignore that. There, a visitor could choose their own address and get past both attempt limits (`app/lib/client-ip.server.ts`).
- **Never point this code at a Supabase database.** The database scripts and the development server refuse one; a built app does not check.
- **Merging this branch is the production cutover.** Do it only at the merge step of Task 14 in `docs/deployment.md`, with Matt's approval.
- `impact-dev` holds the program team's real testing data. Leave it alone; it is also the source of the staging copy.
- `.mcp.json` still gives access to both Supabase databases. `supabase-prod` is read-only; keep it so. `supabase-dev` can write; ask Matt before changing anything.

Delete this block once Task 14 is done. The rest of this file describes the new system. "Staging" and "production" mean the Vercel environments, which Tasks 13 and 14 create.

## Source-of-truth documents

Check these before inventing answers about scope, field names or flows.

- `docs/superpowers/specs/2026-12-22-vercel-neon-migration-design.md` and `docs/superpowers/plans/2026-12-22-vercel-neon-migration.md`: hosting, database, login, data copy, rollout. These win over older specs on those subjects.
- `docs/deployment.md`: environments, variables, the staging and cutover runbook, rollback. `docs/cicd-overview.md`: the pipeline in plain language.
- `docs/superpowers/specs/2026-05-10-production-rebuild-design.md`: product design: data model, permission model, question engine. Its Supabase and Netlify parts are history.
- `docs/superpowers/specs/2026-05-11-development-workflow-design.md`: branching, commits, PRs. Its hosting parts are history.
- `docs/superpowers/plans/`: one plan per sub-project, all done except the leftovers in `docs/launch-todo.md`. Plan drafts name classes, components and helpers that never existed; the code wins.
- `docs/superpowers/visual-fidelity-audit-2026-05-14.md` (closed) and `docs/superpowers/visual-fidelity-screenshots/2026-05-19-final/`: the visual reference.
- `docs/methodology.md` and `docs/case-study-2026-08-02.md`: how the project was run, and the post-mortem. Main lesson: screens matched the prototype only once it was treated as a literal specification.
- `docs/quick-start-guide/` (testing guide for the program team) and `docs/role-guides/` (Intern, Employer and Admin guides for the live portal): PDFs with their own `capture.ts` and `render.ts`. Their READMEs list what must be redone after cutover. This repo is public, so screenshots must never show real people's email addresses.
- `docs/dev-portal/`: status dashboard at `https://rapideo.github.io/impact-internship-portal/dev-portal/`. The Status tab reads `docs/dev-portal/data/status.json`; update it when a milestone closes.
- Prototype era: `PRD.md`, `IMPACT Internship Assessment Portal - App Outline.md` (field-level screen inventory), `Self-Assessment Questions (Placeholder).md`, `Sample Assessments for IMPACT Internship.docx`, `docs/BACKLOG.md`.

## Prototype

The prototype does not live in this repo. The frozen 34-page prototype, its `app.js` API reference and full history are in `Rapideo/impact-prototype` (local clone `C:\Projects\impact-prototype\`, live at `impact-internship-portal.netlify.app`, its own Netlify site, which the migration does not touch). What remains here is `Prototypes/impact-prototype.zip` — an archive snapshot; don't unpack or edit it. The prototype keeps the old gold branding; do not restyle it.

**Key prototype facts that the production rebuild inherits:**
- Admin navbar order: Home · Interns · Assessments · Reports · Settings · admin-chip.
- 5 question-bearing forms (Personal Goals, Midpoint Reflection, Participant Feedback, Exit Employer Survey, Competency Rubric) share one data-driven render/collect/validate/restore pipeline.
- Competency Rubric stitches 3 tiers at assessment time: program-wide Core + per-cohort + per-intern.

## Brand & style system

**Equus branding since 2026-09-14** (client punchlist 9.11 items 7–8): the brand mark is the **Equus Workforce Solutions** logo and the accent is **Equus green**; the navy/cyan/canvas set from the IMPACT era stays. All tokens are CSS custom properties in `:root` (`app/styles/tokens.css`).

| Token | Hex | Role |
|---|---|---|
| `--navy` | `#153A98` | Primary brand / buttons / headings |
| `--navy-deep` | `#051028` | Dark-surface backgrounds (nav, footer) |
| `--cyan` | `#00A6F6` | Secondary / info / focus accent |
| `--green` | `#73AF2F` | Accent — active-state rail, CTA pill, KPI/pill/toast modifiers (sampled from the Equus logo; **replaced `--gold #FFD71F`**) |
| `--green-soft` / `--green-deep` | `#E3EFD5` / `#5C9424` | Light fill tint / dark gradient stop |
| `--success` | `#1B8F4A` | Pass/positive semantics — a *different* green, kept distinct on purpose |
| `--canvas` | `#EFF1F5` | Body canvas (cool off-white) |

**Logo files** (`public/`): `logo.svg` is the Equus mark as delivered — a *light-surface* logo (near-black wordmark, Equus-blue `#004081` tagline) that vanishes on the dark nav. `logo-reverse.svg` is our derived reversed variant (wordmark + tagline white, green "E" kept) and is what all six nav/footer components render, at 44px inside the 64px `.wordmark` band (the mark is ~4.4:1). `tests/components/BrandMark.test.tsx` pins the `src`/`alt` across all six. If Equus supplies an official reversed logo, drop it in as `logo-reverse.svg`. There is no `--gold` token or `--gold` class modifier any more — `.kpi-card--green`, `.pill--green`, `.toast--green`, `.modal__card--green`, `.barlist__fill--green`, and the `'green'` variant/tone/kind unions.

The PDF guides carry their own copy of the tokens and the reversed logo. Fonts (Google Fonts): Display **Archivo Black** · Body **IBM Plex Sans** · Micro/tabular **IBM Plex Mono**.

## Product rules to know (from PRD)

- **Two roles in the PRD** (Admin + Intern); the production rebuild expands to **three** (Admin, Employer, anonymous Intern).
- **Intern identity** is a portal-assigned **Intern ID** (`IMP-YY-NNNN`, e.g. `IMP-26-0417`). The portal stores **no name of any kind** (client decision 2026-09-11; PRs #143/#144/#150). Program staff keep the ID↔person roster offline. Cohort implies employer; the intern chooser asks for employer, cohort and ID.
- **Minimum-PII policy**: the intern record carries the Intern ID, cohort, role, start/end dates and assessment data. No first name, initial, last name, DOB, or zipcode — anywhere, including the create form.
- **Intake**: captured on the intern record itself, in the Entry Assessment panel. There is no separate Readiness Assessment any more.
- **Competency phases**: a global admin-managed list (Settings → Phases). Each cohort selects a subset; the Competency assessment's Phase dropdown filters to the intern's cohort's phases.
- **Intern self-assessments**: each is **one submission per intern, immutable after submit**. Identity is captured upstream once on the chooser, validated, and persisted; form pages bounce to the chooser if missing.
- **Competency rubric**: 3-tier stitched (Core 7 Professional Competencies + per-cohort role-specific + per-intern customization). All authored in Settings → Questions → Competency.
- **Interns** = post-placement outcome tracking (90-day + 180-day employment checkboxes + notes).
- **Out of scope for v1**: Midpoint Performance Review, intern logins, notifications.

## Working conventions

- CSS tokens (`app/styles/tokens.css`) are the primary palette knob; don't hardcode hex inline (emails are the exception).
- Never change the visual design to satisfy an accessibility finding (stakeholder decision). Titles, ARIA and alt text are fine.
- New screens base on an existing page so navbar, typography, and button treatments stay consistent.
- Navbar/footer span the full viewport (no max-width container); body sections use `.container` (1240px). That asymmetry is intentional.

## Git and workflow

Branch `main`. GitHub: `https://github.com/Rapideo/impact-internship-portal.git`, **public**, under the `Rapideo` user. Local path: `C:\Projects\impact-internship-portal\`.

- **Conventional Commits**, enforced by commitlint and Husky. Subject at most 72 characters, body lines at most 100. `pre-commit` runs lint-staged.
- **Branch protection on `main`**: no direct pushes, squash-merge PRs only, CI required.
- **CI** (`.github/workflows/ci.yml`) runs on PRs to `main` and pushes to `main`. Five jobs: `Sanity checks (stub)`, `Lint & Typecheck` (also builds), `Vitest (unit)`, `Vitest (integration + RLS) on supabase start`, `Playwright`. The two database jobs use a plain `postgres:18` service container. The fourth job's name is out of date on purpose, because branch protection may match on it.
- **PR workflow**: branch (`feat/`, `fix/`, `chore/`, `docs/`, `test/`, `refactor/`), push, `gh pr create`, green CI, **staging check (below)**, Matt's approval, `gh pr merge --squash --delete-branch`.
- **STAGING BEFORE PRODUCTION: standing rule.** Nothing reaches production until Matt has seen it working on staging. This applies to every change, however small or well tested. Green CI proves the code is correct, not that the change is *right*.
  - `main` is the production branch, so a plain merge goes to production first. Put the branch on staging instead: `git push --force origin <branch>:staging`. Then check in Vercel that a new `staging` deployment shows this commit: Vercel may skip a commit it already built as a preview. The way out is in `docs/deployment.md`, "If staging does not show your commit". (Until cutover, `staging` belongs to the live site: never push this branch there. Between Task 13 and cutover push it to `vercel-staging`. Before Task 13 it has no staging.)
  - If the change needs a migration, apply it to the staging database first.
  - Merging is a production deploy. Get Matt's explicit approval every time. An earlier approval never carries over, nor does one given for another PR number.
  - After merging, reset staging: `git fetch origin && git push --force origin origin/main:staging`. Not the local `main`, which is usually behind. Otherwise `sync-staging.yml`, which moves `staging` along with `main`, fails, because it never overwrites a parked branch.
- **Dependabot** (`.github/dependabot.yml`) runs weekly. Minor and patch updates arrive as one grouped PR; majors arrive alone. Majors of React, TypeScript, React Router, Vite, ESLint and Vitest are ignored, because each must move together with its plugins as planned work. Close a lone major that fails CI with a reason and add it to that list. `resend` 4 to 6 (#182) waits for the email provider decision.

### Secrets and private files

- Never commit credentials, real email addresses, tester names or data: not in files, commits, PRs or CI logs.
- `.env.local`, `.env.test`, `.env.test.local` and anything matching `.env.*.local` are ignored by git. Any other `.env.<name>`, such as `.env.prod`, is **not**.
- `.env.prod.local` holds the `impact-prod` database password, for the live site. **Never source it in a shell used for this code.** For the production copy, paste the URL at the runbook's prompt.
- **Never run `vercel env pull` or `vercel pull` in this folder.** They write remote values to files here, and most `db:*` scripts read `.env.local`. `vercel integration add` pulls too, unless given `--no-env-pull`.
- `_secrets/` (credential notes) and `client-docs/` (client files) are in the folder but ignored by git. Never `git add -f` them. After changing `.gitignore`, check: `git check-ignore -v _secrets client-docs`. The password manager is the real store for credentials.

## Hosting and databases

| Environment | App | Database |
|---|---|---|
| Local, tests | `npm run dev`; test runners start their own server | Local Postgres on `127.0.0.1:5434` |
| CI | GitHub Actions | `postgres:18` container |
| Preview (other branches) | Vercel, behind a Vercel login | **None, on purpose** |
| Staging | Vercel custom environment `staging` | Neon branch `staging` |
| Production | Vercel, from `main` | Neon branch `main` |

- Vercel team `koehler-partners` (Pro), project `impact-portal`, region `iad1`. Neon is created through the Vercel Marketplace, in us-east-1, at 0.25 to 2 CU with scale-to-zero. Staging is `impact-portal-staging.vercel.app`; production will be `impact-portal-app.vercel.app` until the client chooses a domain. Follow `C:\Projects\vercel-neon-best-practices.md` and register the project there.
- **Previews have no database credentials, so a preview can never reach real data.** The server needs `DATABASE_POOL_URL` to start, so expect every page of a preview to fail. Review on staging.
- **A build never touches a database.** Migrations, policies, seeds and accounts are applied by hand, per environment.
- Every production write, paid resource and deletion needs Matt's approval at the time. Take a Neon snapshot before a production write.
- Variables the deployed app reads: `DATABASE_POOL_URL` (pooled host), `APP_URL`, `SESSION_SECRET`, `BETTER_AUTH_SECRET`; optional `DATABASE_SERVICE_URL`, `RESEND_API_KEY` with `RESEND_FROM`, `SENTRY_DSN`, `SENTRY_ENVIRONMENT`. `DATABASE_URL` (direct host) is for scripts. `env.server.ts` reads the database, `APP_URL`, email and Better Auth ones on use, and throws if a required one is missing. `SESSION_SECRET` and the Sentry ones are read elsewhere. Secrets differ per environment. A changed variable needs a new deploy.
- `APP_URL` must be the exact public address. Better Auth and every one-time link use it.
- Everything but production sends `X-Robots-Tag: noindex`, from `VERCEL_TARGET_ENV`. That needs "system environment variables" switched on in the Vercel project.
- Vercel stops a request after 30 seconds (`config` in `app/root.tsx`), and Postgres a query after 20: `statement_timeout`, set by hand on each environment's database login.
- `vercel.json` holds the security headers. `tests/guards/hosting-config.test.ts` pins them and the 30 seconds.

### Which database a script may touch

`db/environments.ts` recognises a URL as `local`, `staging` or `production`, by local host name or Neon endpoint id. Anything else is `unknown` and refused. `NEON_ENDPOINTS` holds the ids: put ids there, never URLs. Call `assertTarget` before connecting in every new script; never work around it.

| Command | Uses | Runs on |
|---|---|---|
| `db:migrate`, `db:push`, `db:studio` | `DATABASE_URL` | local, staging, production |
| `db:apply-policies` | `DATABASE_URL` | local, staging, production |
| `admin:create` | `DATABASE_POOL_URL` | local, staging, production |
| `db:seed` | `DATABASE_URL` | local |
| `db:seed:demo` | `DATABASE_URL` | local, staging |
| `db:seed-prod` | `PROD_DATABASE_URL`, else `DATABASE_URL` | production |
| `db:copy` | `SOURCE_DATABASE_URL`, `DATABASE_URL` | impact-dev to staging, impact-prod to production, nothing else |

- **`db:seed` wipes every table except the login ones, so it runs on a local database only.** Never widen that: staging holds the testers' data. `db:seed:demo` only adds rows; ask Matt before running it on staging.
- Never use `db:push`: it changes tables without a migration.
- These scripts, except `db:copy`, load `.env.local`, but variables already set win. For a remote database, set the URL for that one command (see `docs/deployment.md`). Never store a remote URL in this repo's folder.
- `admin:create` cannot change an existing account's password. Use **Create reset link** in Settings → Users.
- **`db:copy`** (`scripts/copy-from-supabase.ts`) copies Supabase data and accounts to Neon once per environment. It writes nothing without `--apply`, only reads the source, and compares checksums before committing. The target must be empty; `--replace` empties it first and works for staging only. **Never run `db:seed-prod` on production before the copy:** its rows make the target "not empty". The script is removed at Task 15.

## The app

The app in `app/` is a React Router 7 server (framework mode). Its own code signs people in, keeps each employer to its own data, and sends admins and employers to their own shells.

### Stack

React Router 7, React 18, TypeScript 5, Vite 6, Drizzle ORM 0.45, `pg`, Better Auth (pinned to an exact version, 1.7.31), `bcryptjs`, Resend (off until configured), Sentry, Vitest 3, Playwright, ESLint 9, Prettier 3, Node 22. `@vercel/react-router` builds for Vercel. The `postgres` package is a dev dependency for seeds, `db:apply-policies` and tests only; app code uses `pg`.

**After changing a dependency, run `npx npm@10 install --package-lock-only`.** CI and Vercel use Node 22 with npm 10, whose `npm ci` refuses a lock file that a newer npm wrote without some optional packages.

### Local development

Windows, in Git Bash. PostgreSQL 18 must be installed, or `PG_BIN` set to its `bin` folder.

```bash
npm install
npm run db:local:start                       # private Postgres on 127.0.0.1:5434; writes .env.test.local
set -a; source .env.test.local; set +a       # these values win over .env.local in this shell
npm run db:migrate
npm run db:apply-policies
npm run admin:create -- --email=admin@example.com --password=DevPassword123!
npm run admin:create -- --email=employer1@example.com --password=DevPassword123!
npm run db:seed                              # after the accounts: it gives these two their roles
npm run db:seed:demo                         # optional: realistic volume for Reports
npm run dev                                  # http://localhost:5173; stop the database with db:local:stop
```

- **`npm run dev` refuses any database that is not local.** An old `.env.local` holds `impact-dev`, the testers' real data. Source `.env.test.local` first, as above, or put the local URLs in `.env.local`. Remove `DATABASE_SERVICE_URL` and `RESEND_*` from it. `APP_URL`, `SESSION_SECRET` and `BETTER_AUTH_SECRET` come from `.env.local` (`.env.example` explains them).
- The tests use this same local database and delete rows in it. Run `db:seed` again if your data looks wrong.
- `db:seed` is small: 6 interns, no submissions. It wipes the data tables but keeps every account, its role and its employer, or changes nothing. `db:seed:demo` only adds, and can run again safely.

### Tests

- `npm test`: unit and component tests. They load no env file and get made-up database URLs.
- `npm run test:rls`: everything that needs a real database: access rules, sign-in, links, accounts, copy script. Needs the local database migrated, with policies and seed.
- `npm run test:e2e`: Playwright. Also needs the two accounts above. It starts its own server on port 5273 and never uses a running one, which could be on a cloud database.
- **The database suites run only against a local database** (`tests/rls/setup.rls.ts`, `tests/e2e/env.ts`). Never disable those checks. On 2026-09-11 the RLS suite reached the shared dev database through `.env.local` and deleted every submission.
- Tests that write to a database belong in `tests/rls/`. A unit test once erased one intern's submissions on every `npm test`, for four months. `tests/guards/unit-project-no-raw-sql.test.ts` now stops that.
- `tests/guards/` holds tripwires for rules in this file: database targets, `withUserDb` use, error logging, server code in the browser bundle, dev-only features, hosting config, and the screenshot scripts. If one fails, fix the code, not the guard.
- Before a PR: `npm run lint && npm run typecheck && npm test && npm run build`. The build fails if server code would reach the browser (`noServerCode` in `vite.config.ts`).

### Routes and modules

- Routes are listed in `app/routes.ts`; they are not file-based. Three layouts: `_public.tsx`, `admin.tsx`, `employer.tsx`.
- Server-only modules end in `.server.ts`. Client code cannot import them, nor anything under `db/`.
- **Dev-only features use `import.meta.env.DEV`, never `process.env.NODE_ENV`.** The build and the running server can disagree about `NODE_ENV`; on Netlify that once showed a destructive button in production. Only `app/routes.ts` reads `NODE_ENV`, because it runs at build time.

### Database

- Schema: `db/schema.ts`. Tables are in `public`, except the login tables, which are in `auth`. Migrations start from one baseline, `db/migrations/0000_baseline.sql`; the Supabase-era ones are in git history. Never edit the baseline: add a migration.
- `db/policies/*.sql` holds the roles, helper functions and RLS policies, applied in name order by `db:apply-policies`. Safe to run again: every `CREATE POLICY` follows a `DROP POLICY IF EXISTS`. A new public table needs `ENABLE ROW LEVEL SECURITY` in `0001_enable_rls.sql`, and its policies.
- `0000_roles_and_helpers.sql` creates `anon`, `authenticated` and `service_role`, and `auth.jwt()` / `auth.uid()`, which read the claims that `withUserDb` sets. The names come from Supabase; nothing else does. These roles have no access to the login tables, and `anon` and `authenticated` none to the attempt tables.
- **The app's own login bypasses RLS.** `db` and `dbService` both connect that way, today with the same URL, so the difference between them is a convention (#77). A plain `db` query is limited only by its own `WHERE`. RLS applies only inside `withUserDb`.
- **Open a database in app code only with `openDatabase()`** (`app/lib/db-pool.server.ts`). Plain `drizzle(pool)` ends the whole process, or loses a place in the pool, when a connection drops during a transaction. It keeps a small `pg` pool (5) with short idle time, keep-alive probes and `attachDatabasePool`. The runtime uses Neon's pooled host, where a connection is yours only for one transaction. Use only transaction-local settings and locks (`SET LOCAL`, `set_config(..., true)`, `pg_advisory_xact_lock`).
- History: on 2026-09-12 production hung because the previous driver, postgres-js, sends parallel queries down one connection and the transaction pooler stalled on that. Do not bring postgres-js back into app code.
- **Read database errors with `pgError()`** (`app/lib/pg-error.ts`). Drizzle wraps them, so `err.code` is empty. "Still in use" is `23001` on Postgres 18 and `23503` before it; accept both.

### Sign-in and accounts

- **Three roles.** Interns have no account: they are known by Intern ID and cohort (SP4 below). Admins and employers sign in with email and password. `profiles` holds role and employer.
- `getAuthContext(request, headers)` in `app/lib/auth.server.ts` says who is signed in: `{ userId, email, role, employerId }` or null. It checks the session, account and profile in the database on every request, so a role change or deactivation applies at once. Admin loaders and actions call `requireAdmin(request)`.
- **Return the `headers` you passed to `getAuthContext` or `requireAdmin` in every response, redirects and errors included.** They carry the session cookie when it is renewed. A dropped cookie once broke password reset everywhere for four months.
- **Better Auth's HTTP handler is not mounted, on purpose.** It would open a way around the sign-in limit. Call it only through `auth.server.ts`, `account-links.server.ts` and `users.server.ts`.
- An account is an `auth.users` row plus a `profiles` row, always written together. A password is an `auth.accounts` row. Create accounts through `users.server.ts`, never by hand.
- An account cannot sign in unless `email_verified` is true and `deactivated_at` is empty. `email_verified = false` means "invited".
- Passwords: 12 characters or more, at most 72 bytes, bcrypt. Passwords from Supabase keep working. Hashing runs one job at a time (`password.server.ts`), because parallel hashing starved the sign-in limiter. When its queue is full, people see a "busy" message.
- **Sign-in limit**: 10 failures in 15 minutes, per address and per email (`login-throttle.server.ts`). It records the attempt first and removes it on success; keep that order. If the database is slow, the attempt goes through unlimited; the password is still checked. Reset requests have their own limit.
- **Client address**: only `clientIp()` (`client-ip.server.ts`), which trusts `x-vercel-forwarded-for`. Never trust another host's header.
- Show one message for a wrong password, unknown email, and invited or deactivated account. Never reveal who has an account.

### One-time links

- `app/lib/account-links.server.ts` makes invite links (`/auth/accept`, 7 days) and reset links (`/auth/reset`, 1 hour). Each works once, in any browser. A new link cancels that person's earlier ones, and so does deactivating them.
- The database holds only a SHA-256 hash of a link's token (`linkIdentifier`), so a link cannot be looked up again, only replaced. `redeemLink` must call `checkLink` before Better Auth's `resetPassword`, which would also accept the stored hash.
- **Whoever holds a link can take over the account.** Never log one, and never put one in loader data or an address. Give it only to a signed-in admin, as an action's result, shown by `<OneTimeLinkCallout>` with the owner's address beside it.
- Opening the page only checks the link. Email scanners open links, so only submitting the form uses it up.
- The link pages send `Referrer-Policy: strict-origin` and `Cache-Control: no-store`, from both `link-page.server.ts` and `vercel.json`. Not `no-referrer`: browsers then send `Origin: null` with the form, and React Router refuses it.
- Accepting an invite sets the password, confirms the account and signs the person in. A reset ends all their sessions and sends them to `/login`.
- `/login` explains `?error=link-invalid`, `no-employer` and `employer-missing`, `?reset=ok` and `?accept=ok`. Add a message there for any new code you send.

### Email

- **The portal sends email only when both `RESEND_API_KEY` and `RESEND_FROM` are set. Neither is set anywhere.** Until then the admin sees the link and passes it on, and the forgot-password page says to contact the administrator. If a send fails, the admin gets the link too.
- The provider and sending domain are Matt's open decision. Do not set one up before he decides.
- `app/emails/` builds the invite and reset emails as plain strings: no React, inline styles only, everything from outside through `escapeHtml()`. The program name comes from Settings → Program Info (`resolveProgramName()`).
- **Never paste `app/emails/` output into Supabase.** Its wording describes the new links. `supabase/templates/` records what the live Supabase projects use, until they are retired. Leave those files as they are.
- The logo is `public/email-logo.png`, at an absolute address, because mail clients drop SVG. `npm run email:logo` remakes it. The address in `_layout.tsx` moves at cutover (Task 14).

### Private data in logs and Sentry

- Database errors quote the values being saved: assessment answers, emails, password hashes, link tokens. **Log a caught error only through `safeError(err)`** (`app/lib/safe-error.ts`). For account code use `authFailure` or `hideDetails`, and for `withUserDb` failures `writeFailure`.
- `app/lib/sentry-privacy.server.ts` keeps query strings, request bodies, cookies, headers and saved values out of Sentry. If a filter fails, the original is not sent. Do not add Sentry integrations or options around it.
- Sentry runs in built apps when `SENTRY_DSN` is set. `app/entry.server.tsx` must keep `handleError`; without it, route errors are not reported.

## SP2 (Admin core): accounts — contracts to preserve

- **Settings → Users** (`/admin/settings/users`, `app/lib/users.server.ts`): create with a password or an invite, change role or employer, create a reset link, deactivate, reactivate, delete. Status is worked out from the account row.
- **Delete is deactivate-first** (client punchlist 9.11 #5, decided 2026-09-14). Nobody can remove their own account. Deleting keeps the person's submissions and clears `submitted_by`.
- **The last active admin cannot be deactivated or demoted.** `keepAnActiveAdmin` checks again under a lock, so two admins cannot remove each other at once.
- **Cancel invite / Revoke access on an employer's page removes only the account shown** (Matt, 2026-12-23). The form carries that account's id and shown status (pending, active or deactivated), and the server refuses if either no longer matches. A deactivated login is shown only if there is no other; it has no Resend, but can be removed. Other logins of the employer stay. Card and server both use `chooseAccount` in `invites.server.ts`.

## SP4 (Assessment forms) — contracts to preserve

### Intern identity (anonymous flow)

- **Cookie**: `impact_intern_identity` — HMAC-signed via `SESSION_SECRET` (read from `process.env` on use, intentionally not part of `env.server.ts`, so tests can set it). Helpers in `app/lib/intern-identity.server.ts`.
- **Revalidation**: `getCurrentInternIdentity(request)` does NOT trust the signature alone. It re-resolves the `(internCode, cohortId)` pair against the live `interns` table on every read, returning `null` if the resolved id no longer matches the cookie's `internId`. Catches soft-deletes and cohort moves without explicit logout. Cookie payload is `{ internId, internCode, cohortId, employerId }`; a validly-signed cookie in the pre-Intern-ID (name-shaped) payload fails the type guard and is treated as absent.
- **Identity gate at `/intern/assessments`**: the confirm action must verify both that the normalised Intern ID resolves in the chosen cohort AND that the cohort belongs to the chosen employer before signing the cookie. The cookie's `employerId` is derived from the verified cohort row — **never trust form-supplied employerId** for the cookie payload.

### Anonymous submission path (do NOT generalize)

Intern submissions to `assessment_submissions` use `dbService` (`app/lib/db.service.server.ts`), which bypasses RLS because the policies block anonymous writes. The narrow contract: action handler → revalidate identity via `getCurrentInternIdentity` → `insertAnonymousSubmission()`. **`dbService` has exactly two sanctioned anonymous callers: this submission path (with `getOneShotSubmission`, which reads it) and the identity throttle (`app/lib/identity-throttle.server.ts`). Never add a third.** Admin writes use `db`.

**#77 is still open:** `db` and `dbService` connect with the same login. Employer writes no longer depend on that, because `withUserDb` switches role. **Do not just change the variables.** `db` also serves sign-in, all admin work and employer reads, and those rely on bypassing RLS: with a restricted login they would fail or show nothing. Move them to `withUserDb` or another login first. Only `dbService` already has a variable of its own (`DATABASE_SERVICE_URL`).

### One-shot enforcement

Three intern self-assessments are uniquely scoped per `(intern_id, type)` by a partial unique index on `assessment_submissions` (filtered on `deleted_at IS NULL` AND the three one-shot types). Enforced at two layers:

1. **Loader-side guard**: each form route's loader calls `getOneShotSubmission(internId, type)`; if found, `throw redirect('/intern/confirmation?type=…')`.
2. **Action-side race catch**: the action catches `AssessmentAlreadySubmittedError` (translated from PG `23505` through `pgError`) and redirects to `/intern/confirmation?type=…&already=1`.

Adding a new one-shot type requires updating both layers AND the DB partial index together.

An intern also has at most one live **exit survey**, but it can be saved again (partial unique index `submissions_one_exit_survey_per_intern`). The employer and admin forms both save through `savingExitSurvey`: if two people send the first one at once, the later one updates the earlier.

### Querystring validation

Admin routes reading `?internId=` validate against `UUID_RE` (exported from `app/lib/validation.ts`) before hitting the DB. Malformed UUIDs return 400 instead of bubbling up as PG `22P02` / unhandled 500. One regex check at the top of each loader/action.

## SP5 (Employer shell) — contracts to preserve

### Employer layout = single source of redirect truth

`app/routes/employer.tsx` is the trust boundary for the entire `/employer/*` subtree. It enforces:

1. Unauthenticated → `/login`.
2. Wrong role (admin) → `/admin`.
3. Authenticated employer with no `employerId` → `/login?error=no-employer` (profiles check constraint should make this unreachable; runtime guard remains as defense in depth).
4. Employer with an `employerId` that doesn't resolve to an `employers` row → `/login?error=employer-missing`.

Child loaders/actions get `auth?.employerId` via `getAuthContext` and use a single thin `if (!auth?.employerId) throw redirect('/login', { headers })` for TypeScript narrowing — **not the redirect ladder**. **Do NOT duplicate the layout's role/employerId enforcement in every child route**; one trust boundary is enough.

### Employer writes go through `withUserDb`

RLS decides what an employer may write:
- `assessment_submissions`: `employer_write_submissions` (INSERT) and `employer_update_submissions` (UPDATE) allow only `competency` and `exit-employer-survey`, for interns of that employer.
- `employers`: `employer_own_employer` allows only the person's own employer row.
- `roles`: `employer_own_roles` allows only that employer's roles.

`withUserDb(auth, async (tx) => ...)` in `app/lib/user-db.server.ts` runs one transaction as the signed-in person. Every employer write goes through it: competency new and edit, exit survey, profile, roles. The rules:
- **Inside the callback use only `tx`, never `db` or `dbService`.** They bypass RLS while looking protected. `tests/guards/user-db-scope.test.ts` catches the direct cases, but not a helper that uses `db` itself.
- Take `auth` from `getAuthContext`, never from the request.
- RLS hides rows from UPDATE and DELETE instead of raising an error. Pass every `.returning()` through `requireWritten()`, or a refused save looks like a success.
- Catch errors outside the callback and turn them into a message with `writeFailure()`. It gives one reply for "gone" and "not yours".
- `internInEmployerScope()` still runs first on submission writes, as a second check.

### Employer-scope helpers (`app/lib/employer-scope.server.ts`)

Employer **reads** are not limited by RLS. These helpers read through `db` and filter by the `employerId` the caller passes, which must come from `getAuthContext`:

- `kpisForEmployer(employerId)` → `{ activeCohorts, activeInterns, assessmentsNeeded }`.
- `cohortsForEmployer(employerId)`, `internsForEmployer(employerId)` — scoped lists.
- `internInEmployerScope(internId, employerId)` → boolean. **Single INNER JOIN query** (one round-trip), not the two-query version in some plan drafts. Precondition for every read/write of an intern-scoped resource in employer routes.

`assessmentsNeeded` ("interns without a competency submission") is a placeholder rule pending program-staff input. OK for v1.

### Branded auth pages — AuthShell pattern

The four auth routes (`_public.login.tsx`, `_public.auth.forgot.tsx`, `_public.auth.reset.tsx`, `_public.auth.accept.tsx`) wrap content in `<AuthShell>` (`app/components/auth/AuthShell.tsx`) with navy/cyan/green tokens in `app/styles/auth.css`. There is no `/auth/callback` any more.

After a reset, `/auth/reset` also signs out whoever was signed in in that browser, because `/login` sends a signed-in person straight to their dashboard. `/auth/accept` does the same, then signs the invited person in. Keep both.

### Form component reuse — confirmed contract

- `<CompetencyAssessmentForm>` props: `internId`, `phases`, `questions`, `sectionBoundaries`, `initialAnswers`, `initialPhase`, `errors`, `setLevelError`, `actionPath`, `submitLabel`, `readOnly`, `meta` (`{ internName, cohortName, employerName, roleName, startDate, endDate }`). Mirror `app/routes/admin.assessments.competency.new.tsx` exactly.
- `<AssessmentForm>` (used by exit-survey): `actionPath`, `questions`, `initialAnswers`, `errors`, `setLevelError`, `submitLabel`, `modalTitle`, `modalBody`, `readOnly`. **No separate `<ExitEmployerSurveyForm>`** — that name in plan drafts is fictional.
- **"Submit" is the word** on every assessment form (decided 2026-09-14 after KP testers could not tell Save from Submit): buttons say *Submit Assessment / Submit Changes / Submit Survey*, the competency confirm modal's title is `"${submitLabel}?"` with a *Submit* confirm, and post-submit toasts say "submitted". Only the intern one-shot forms are locked after submit; the modal body on admin/employer forms says they stay editable. Don't reintroduce "Save" on these.
- Both forms submit `answers` as a JSON-stringified blob in formData (+ a separate `phase` field for competency). Actions parse with `JSON.parse(String(formData.get('answers') ?? '{}'))`. **Never** call `serializeAnswers(formData, questions)` — the real signature takes already-parsed answers.
- Any layout whose children call `useToast()` must wrap them in the toast provider. The admin and employer layouts do; a new one must too.

### CSS class registry (avoid plan-doc traps)

Plan docs frequently reference classes that don't exist. The real registry:

- `.identity-card` (+ `__head`, `__title`, `__sub`, `__meta`, `__link`) — generic content card. **Do NOT use `.card`, `.card__head`, `.card__title`, `.card__list`, `.card__empty`, `.card__meta`** — never defined.
- `.assessments` is the table class used by admin self-assessment lists and employer cohorts/interns lists. **Do NOT use `.data-table`** — non-existent.
- `.btn`, `.btn--primary`, `.btn--outline`, `.btn--sm`, `.btn--danger`, `.btn--ghost-danger` — in admin.css.
- `.field`, `.field__label`, `.field__error`, `.field--error`, `.input` — form primitives.
- `.auth__alert`, `.auth__alert--danger`, `.auth__alert--success` — added in SP5 Phase C.
- `.employer-chip` (+ `__name`, `__email`, `__logout`) — top-right nav chip.
- `.kpi-card` (+ `__label`, `__value`, `__sub`, `__delta`) — admin.css defines first four; `__sub` added in Phase F for employer-dashboard reuse. Don't redefine in employer-shell.css; reuse admin.css.
- `.intern-code` (+ `--lg`), `.issued-callout` (+ `__label`, `__row`, `__body`) — added 2026-09-11 (Intern ID); also used for one-time links.

## Internship Participation Factors (2026-09-11) — contracts to preserve

The Entry-Assessment "Barriers" list was renamed and its values replaced, after the client raised PII concerns: the old twelve named personal circumstances (`Housing instability`, `Mental health`, `Substance use recovery`, `Justice-system involvement`). The replacements describe **effects on participation**, never the underlying cause.

- **Tables**: `participation_factors` (was `barriers`) and `intern_participation_factors` (was `intern_entry_barriers`, column `participation_factor_id`, was `barrier_id`). Route is `/admin/settings/participation-factors`.
- **`participation_factors.description`** — nullable. Shown as helper text beneath each label on the entry-assessment checklist and editable in Settings. Two of the eight values have none.
- **`participation_factors.code`** — nullable, **invisible and non-editable in the UI**. Seeded as `'none'` on the "No participation factors identified" row only. The Reports distribution query keys on it, NOT on the label, because admins can rename any row in Settings and a label-matched rule would silently stop working the first time someone did.
- **Reports counting rule**: an intern counts toward the `code = 'none'` factor **only if they have no other factor rows**. Data entry is deliberately unconstrained — admins may tick contradictory combinations — so without this the bars over-sum and the "no factors" number means something untrue.
- **"Other participation-related factor" takes NO free text**, deliberately. The client asked to shrink the PII surface; a prose field there would work against the request.
- **Survey questions still say "barriers"** (`pf-barriers`, `pf-barriers-detail`, `ees-barriers` in `db/seed-data/question-sets.ts`). The client approved that wording on 2026-09-21. Change it only if they ask.

### Migration gotchas learned here

- `drizzle-kit generate` **guesses drop-and-recreate non-interactively** and will emit `DROP TABLE`. Table/column renames must be generated interactively by a human. `--custom` is not a workaround: it writes a journal entry but copies the PREVIOUS snapshot. Always read the SQL.
- A drizzle snapshot records the **destination** schema, not the route taken — so a correct snapshot plus hand-written SQL is consistent. Prove it by re-running `generate`: it must say "No schema changes, nothing to migrate".
- Postgres keeps **old constraint names** through a table rename, and **policies travel with the renamed table**. So `DROP POLICY IF EXISTS x ON public.<oldname>` ERRORS afterwards — `IF EXISTS` guards the policy, not the table. Drop stale policies inside the migration, on the NEW table names, before `db:apply-policies` runs.
- **Deploys and migrations are separate steps**, so old code meets the new schema or the reverse. Add things before the deploy. Remove or rename things only after the new code is live. In September 2026, creating an intern failed until the migration that dropped the name columns had run.

## Intern ID (2026-09-11) — contracts to preserve

Interns are identified by a portal-assigned **Intern ID**, `IMP-YY-NNNN` (e.g. `IMP-26-0417`). Spec: `docs/superpowers/specs/2026-09-11-intern-id-identity-design.md`.

- **Format/normalize/year live in `app/lib/intern-code.ts`** (pure, client-safe). `IMP` is a code constant, not a setting — interns hold printed cards. `YY` = Start Date's year if given, else "now" in `PROGRAM_TIME_ZONE` (exported from `format.ts`; the server runs in UTC). `NNNN` is random 0001–9999 via `crypto.randomInt`, never sequential.
- **`createInternWithCode` (`intern-code.server.ts`) is the only *app-code* writer of `intern_code`** (the seeds and the RLS fixture supply fixed or deterministic codes by design). It redraws on PG `23505` *on the `intern_code` index only* (through `pgError`), up to 10 times, then throws `InternCodeExhaustedError`. No route, action or script updates the code after insert — immutability is the contract.
- **`interns_intern_code_unique` is a plain unique index, not partial on `deleted_at`.** A soft-deleted intern's code stays reserved forever. Do not "fix" this to allow reuse.
- **Admin create redirects to `/admin/interns/:id?issued=1`**; the detail page renders `<InternIdIssuedCallout>` off that flag (query-string driven, no state). The callout copy is fixed by the spec.
- **`<InternCode>` (`.intern-code`, `.intern-code--lg`) is the one way to render an ID.**
- **Chooser order is Employer → Cohort → Intern ID**; the action runs throttle → normalise → cohort∈employer → lookup → sign, and returns ONE message for unknown-ID and wrong-cohort.
- **Throttle**: ≥10 failures/IP/15 min (`identity_attempts`, `dbService` only, RLS on with no policies). Fails open. The action reserves the failure row before the lookup and releases it on success (reserve-then-count) so a parallel burst cannot exceed the threshold; do not reorder the action. The address comes from `clientIp()`. Browser tests that fail on purpose each send their own `x-forwarded-for` address, and clear it.
- **There are no name columns.** They were dropped in September 2026. Do not reintroduce a name field under any label — the client asked for none, and the roster lives offline.
- **Every intern rendering is `<InternCode>`.** The interns list, the Assessments-hub picker and the cohort-members table have the ID as their only identity column (`strong`). `.name-initial` avatars remain for employer/role names only.
- **Seeds**: `SEED_INTERNS` carry only `internCode` (fixed values, see `db/seed-data/interns.ts`); the demo seed derives codes deterministically per index.
