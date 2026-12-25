# Vercel + Neon migration — design

**Date:** 2026-12-22 · **Branch:** `feat/vercel-neon-migration` · **Status:** approved by Matt 2026-12-22

## 1. Intent

Move the portal from Netlify + Supabase to Vercel + Neon so it runs like the other Koehler Partners
applications. Matt asked for the same platform and the same Vercel account; login moves to Better Auth,
as in Momenta (his choice, 2026-12-22).

The timing is good: production holds 2 logins and no employers, cohorts, interns or submissions.
Staging (impact-dev) holds 22 logins, 27 employers, 143 interns and 244 submissions.

### Goals

- The app runs in the Vercel team `koehler-partners` on a Neon database, with nothing left on Supabase or Netlify.
- Every screen, URL and permission rule behaves as it does today, except where §6 says otherwise.
- Existing people keep their accounts and passwords. Staging data comes across complete.
- Employer access is enforced exactly as today: writes by the database (RLS), reads by the employer filters in
  `employer-scope.server.ts` and the reports queries. Moving reads under RLS as well is a possible follow-up.
- Matt sees it working on Vercel staging before production moves.

### Non-goals

- No move to Next.js, no visual changes, no new product features, no video library.
- No choice of sending domain or email provider. That decision is still Matt's.
- No Neon preview branch per pull request.
- Splitting database logins for the pool and service clients (#77) stays a follow-up.

### Failure even if it "works"

- An employer can read or write another employer's data.
- Someone is locked out because an account or password did not carry over.
- A merge breaks the live Netlify site before Vercel is ready.

## 2. Constraints

- Staging before production; every merge, production write, paid resource and deletion needs Matt's approval at the time.
- The repo is public: no credentials, real addresses or data dumps in it, in PRs, or in CI logs.
- Follow `C:\Projects\vercel-neon-best-practices.md`: Neon through the Vercel Marketplace, us-east-1 with functions in
  `iad1`, 0.25–2 CU, scale-to-zero, own login per branch, test suites on local Postgres, project added to its registry.
- Interns stay anonymous. No intern name is stored anywhere.

## 3. Approaches considered

| Approach | Trade-off | Outcome |
|---|---|---|
| **A. Better Auth in our database** | Most rework, but one system, matches Momenta | **Picked by Matt** |
| B. Neon Auth (hosted) | Similar rework, differs from Momenta | Rejected |
| C. Keep Supabase for login only | Least work, but still two vendors | Rejected |

## 4. Architecture

### Hosting

- React Router 7 stays. `@vercel/react-router`'s preset replaces the Netlify Vite plugin.
- `vercel.json` carries the three security headers from `netlify.toml` and pins `iad1`.
- One Vercel project, `impact-portal`, connected to this repo, with three separate setups (the KP team is on Vercel Pro
  since 2026-12-22 so that staging can be its own environment):
  - **Production:** follows `main` after cutover; Neon `main`.
  - **Staging:** a Vercel custom environment with its own variables, secrets and fixed address; Neon `staging`. It follows
    `vercel-staging` until cutover, then `staging`, so today's Netlify staging keeps working meanwhile.
  - **Preview:** other branches, behind Vercel login. It gets no database credentials, so a preview can never reach
    staging or production data.
- Staging opens without a Vercel login, as Netlify staging does today, because testers have no Vercel accounts. The
  app's own sign-in still protects it. It must send `noindex` so search engines skip it.
- `APP_URL` is set per environment. Other preview URLs may render but sign-in is only supported on the staging URL,
  production and localhost.

### Database

- One Neon project with branches `main` (production) and `staging`, each with its own login.
- The new databases start from a **new baseline migration** generated from the current schema. The Supabase-era
  migrations stay in git history. No Supabase database is ever migrated by the new code.
- `pg` with a small pool (max 5) and `attachDatabasePool` replaces postgres-js, whose pipelining hangs behind a
  transaction-mode pooler (incident 2026-09-12). Runtime uses Neon's pooled host; migrations use the direct host.
- Raw queries must be checked for the driver change: postgres-js returns an array, `pg` returns `{ rows }`.
- One shared helper reads Postgres error codes and constraint names, looking inside Drizzle's `DrizzleQueryError.cause`.
  Drizzle 0.45 wraps errors, so today's direct `err.code` checks miss them. That affects the duplicate-submission redirect,
  the Intern ID redraw and the admin role-delete message. Tests for it use real Postgres errors, not mocks.

### Access rules

- Policies `0002` and `0003` stay as written. A setup file creates the `authenticated`, `anon` and `service_role` roles
  and the `auth.jwt()` / `auth.uid()` helpers that Supabase used to supply, reading `request.jwt.claims`.
- The JWT hook (`0004`) goes away.
- Supabase's data API goes away. The employer writes (competency new/edit, exit survey, profile, role create/edit/delete)
  go through one helper, `withUserDb(auth, fn)`: it opens a transaction, sets the verified claims and
  `SET LOCAL ROLE authenticated`, then runs the Drizzle write. Settings are transaction-local, so they are safe with pooling.
- A write that RLS filters to zero rows must be reported as a failure, never as success.
- `anon` and `authenticated` get no access to the login tables or `identity_attempts`.
- The existing `dbService` rule is unchanged: two sanctioned anonymous callers, never a third.

### Login

- Better Auth with its Drizzle adapter, email + password only, public sign-up off. Its tables live in the `auth` schema,
  with the user table still `auth.users` and UUID ids, so `profiles.user_id` and `submitted_by` keep their meaning.
- `profiles` remains the source of role and employer. `getAuthContext()` keeps its name and shape, adds `userId`, and
  reads the session plus profile from the database on each request (no session cookie cache).
- Passwords are hashed and checked with bcrypt, the format Supabase used, so existing ones keep working.
  The 12-character minimum stays.
- `deactivated_at` on the user replaces the Supabase ban. Deactivating deletes that person's sessions and blocks new ones.
- Reset and invite links are single-use and expire: 1 hour for reset, 7 days for invites. A reset signs the person out
  everywhere. Links no longer depend on the browser that requested them, so the same-browser warning goes.
- Accepting an invite sets the password, confirms the account and signs the person in, as now.
- Sign-in and reset requests are rate limited by our own database-backed limiter, following the intern throttle. Better
  Auth's built-in limiter only runs in its HTTP router, which we do not mount.
- Page URLs (`/login`, `/auth/forgot`, `/auth/reset`, `/auth/accept`) stay. `/auth/callback` is removed. The app calls
  Better Auth from its own loaders and actions; its public HTTP API is not mounted unless something needs it.

### Request address

The intern throttle currently trusts `x-nf-client-connection-ip`. On Vercel a visitor could send that header themselves,
so it must be removed and replaced with Vercel's own forwarded-address header.

## 5. Data move

A re-runnable script copies from Supabase to Neon. It reads the source in a read-only transaction, refuses unknown
source/target pairs, never writes data to disk or logs, and refuses a non-empty target unless told to replace **staging**.

- **Staging:** every public table, plus all 22 logins with ids, password hashes, confirmed and deactivated states.
- **Production:** the reference data, program info and 2 logins.
- **Not copied:** sessions, outstanding links, `identity_attempts`. Everyone signs in again, and pending invites are re-sent.
- **Proof:** row counts and a per-table content checksum match, no orphaned references, and a real sign-in with an existing password.
- The shared demo admin login gets a new password on the new staging; it is not written in the repo or the guide.

## 6. What people will notice

1. Everyone signs in once after the move.
2. Role changes and deactivation apply immediately, instead of at the next sign-in.
3. **Until an email provider is set up, the portal sends no email** (Supabase sends it today):
   - Creating an invite shows the admin a one-time link to copy and send themselves.
   - Settings → Users → Manage gets **Create reset link**, which does the same for a forgotten password.
   - The forgot-password page tells people to contact their program administrator.
   - Once email variables exist, the invite and reset emails in `app/emails/` send instead, with no code change.

## 7. Testing

- CI swaps `supabase start` for a plain Postgres service. The same five jobs and names stay, so branch protection holds.
- The RLS suite keeps its local-only guard and every access rule it proves. Cases written against Supabase tokens or its
  data API are rewritten against `withUserDb` or `SET ROLE`; a denied table may now raise a permission error instead of
  returning nothing. It adds: cross-employer writes through `withUserDb` fail,
  settings do not leak between pooled transactions, and a filtered write is reported as a failure.
- New tests: bcrypt sign-in with a Supabase-format hash, deactivated and invited accounts refused, single-use and expired
  links, rate limiting, last-admin protection, and the forged address header.
- The 13 active Playwright files pass. The invite file, skipped today because the invite link did not complete, is
  rewritten and switched on, covering invite, accept and first sign-in.
- On staging, load the admin dashboards and intern chooser concurrently to rule out a repeat of the pooler hang.

## 8. Rollout

1. **Build** on the branch, CI green. Netlify and Supabase keep running untouched.
2. **Provision** the Vercel project and Neon database, after Matt approves the plan and cost.
3. **Staging:** deploy, copy data, run checks. Matt and any testers review.
4. **Production, on Matt's approval:** stop Netlify auto-builds for `main` and `staging` first (the new code cannot run there), snapshot Neon `main`,
   copy production data, merge, verify sign-in and an intern submission path, then point people to the new URL.
5. **Rollback:** Netlify's last deploy and Supabase stay live and unchanged. Before new data exists, rollback is just
   using the old URL. After that, new rows would have to be copied back, so Netlify's site should redirect to Vercel once verified.
6. **Clean-up after 30 days, with separate approval:** delete the Netlify app project, both Supabase projects and the
   keep-alive workflow. The prototype's own Netlify project is not touched.

`CLAUDE.md`, the CI/CD and deployment docs, and the guides' URLs are updated as part of the work.

## 9. Matt's to settle, none of which block the build

- **Production web address:** a `vercel.app` address works until a domain is chosen.
- **Email provider and sending domain:** until chosen, §6.3 applies.

## 10. Left to the builder

Module layout, exact Better Auth configuration, Postgres version (17 or newer), test-data factories, script names, and
how the work is split into tasks, provided CI stays green at each merge point.
