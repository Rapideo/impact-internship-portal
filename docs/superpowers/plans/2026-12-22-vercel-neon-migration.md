# Vercel + Neon Migration Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Run the portal on Vercel + Neon with Better Auth, keeping today's behaviour, accounts and access rules, then switch production over with Matt's approval.

**Architecture:** React Router 7 stays. Better Auth stores logins in our own `auth` schema and `profiles` still holds role and employer. The existing RLS policies stay; employer writes run in a transaction that sets the caller's claims and role. Tasks 1–12 build on the branch, 13–15 touch real services and are gated on Matt.

**Tech Stack:** React Router 7, Drizzle 0.45, `pg`, Better Auth 1.7, `bcryptjs`, `@vercel/react-router`, `@vercel/functions`, Vitest, Playwright.

**Spec:** `docs/superpowers/specs/2026-12-22-vercel-neon-migration-design.md`

## Global Constraints

- Nothing is created, changed or deleted in Vercel, Neon, Netlify or Supabase before Task 13, and each step marked **GATE** needs Matt's explicit approval at that moment.
- The repo is public: no credentials, real email addresses or data dumps in files, commits, PRs or CI logs.
- Tests that write run only against a local database. Never bypass `tests/rls/setup.rls.ts`.
- No visual redesign. New UI uses existing classes (`.issued-callout`, `.btn`, `.auth__alert`).
- Passwords: minimum 12 characters, bcrypt. Reset links last 1 hour, invite links 7 days, both single-use.
- Neon: us-east-1, 0.25–2 CU, scale-to-zero on. Vercel functions: `iad1`. Pool `max: 5`.
- `dbService` keeps exactly two anonymous callers. Employer writes never use plain `db`.
- Conventional Commits, subject ≤ 72 characters. Every commit passes `npm run lint && npm run typecheck && npm test`.
- Look up current docs for Better Auth, Vercel and Neon before writing against them.

## Review Focus

1. A second login or reset with different email capitalisation or stray spaces must reach the same account (Task 4, Task 6).
2. An invite link opened twice, or after a newer link was issued, must show "link invalid", not an error page (Task 5, Task 6).
3. An employer save that matches no permitted row must say it failed, not "Saved" (Task 3, Task 7).
4. A person deactivated while signed in must be sent to `/login` on their next click (Task 4).
5. Someone already signed in as A who opens B's invite must end up signed in as B (Task 6).

## File map

| File | Responsibility |
|---|---|
| `scripts/local-db.ts` | Start/stop a private local Postgres for tests and development |
| `db/policies/0000_roles_and_helpers.sql` | Roles, grants, `auth.jwt()`, `auth.uid()` (replaces `0000_grants.sql`) |
| `app/lib/pg-error.ts` | Read Postgres code/constraint through Drizzle's wrapper |
| `app/lib/user-db.server.ts` | `withUserDb` |
| `app/lib/better-auth.server.ts` | Better Auth configuration only |
| `app/lib/auth.server.ts` | `getAuthContext`, `signIn`, `signOut` |
| `app/lib/account-links.server.ts` | Issue, check and redeem invite/reset links |
| `app/lib/client-ip.server.ts` | Trusted client address |
| `app/lib/login-throttle.server.ts` | Sign-in and reset limiter |
| `scripts/copy-from-supabase.ts` | One-way data copy and proof |

Runtime code moves to `pg`. Seeds, scripts and RLS tests keep `postgres` on direct connections (moved to `devDependencies`): the hang was specific to pipelining through a pooler, and rewriting them buys nothing.

---

### Task 1: Plain-Postgres database: local server, baseline, policies

**Files:** Create `scripts/local-db.ts`, `db/policies/0000_roles_and_helpers.sql`, `tests/rls/baseline.test.ts`. Modify `db/schema.ts`, `package.json`, `.env.example`, `tests/rls/test-helpers.ts`. Delete `db/policies/0000_grants.sql`, `db/policies/0004_jwt_hook.sql`; replace all of `db/migrations/`.

**Interfaces:**
- Produces: `npm run db:local:start | db:local:stop`; Drizzle tables `authUsers`, `authSessions`, `authAccounts`, `authVerifications`, `loginAttempts`; test helper `insertAuthUser(sql, { id, email })`.

- [ ] **Step 1:** Write `scripts/local-db.ts`: a cluster in `%LOCALAPPDATA%\impact-portal\pg` on `127.0.0.1:5434`, database `impact_test`, scram password written to git-ignored `.env.test.local`. Find binaries in `PG_BIN`, then `C:\Program Files\PostgreSQL\18\bin`, then `%LOCALAPPDATA%\momenta-gate\pgsql\bin` (read-only use). It writes a marker file, only ever touches a folder holding that marker, and stops only through `pg_ctl stop -D`. Never touch Momenta's cluster or port 5433.
- [ ] **Step 2:** Before deleting the old migrations, capture the reference schema: on a scratch local database, create a stub `auth.users(id uuid primary key, email text)`, run the old migrations, and save `pg_dump --schema-only --schema=public` to the scratchpad.
- [ ] **Step 3:** Extend `db/schema.ts`. In `pgSchema('auth')`: `users` (`id` uuid, `email` unique not null, `name` not null default `''`, `emailVerified` boolean default false, `image`, `deactivatedAt`, `createdAt`, `updatedAt`), `sessions`, `accounts`, `verifications` with Better Auth's required columns, uuid ids with `defaultRandom()`, FKs to `users` cascading. In `public`: `login_attempts` (`id`, `key` text, `attempted_at`, index on both).
- [ ] **Step 4:** Remove the old migrations and run `npx drizzle-kit generate --name baseline`. Expect one `0000_baseline.sql` containing `CREATE SCHEMA "auth"`.
- [ ] **Step 5:** Write `0000_roles_and_helpers.sql`, idempotent: create `anon`, `authenticated`, `service_role` as NOLOGIN if missing; grant all three to `CURRENT_USER` `WITH SET TRUE`; keep today's grants on `public`; revoke everything on `identity_attempts` and `login_attempts` from `anon` and `authenticated`; define `auth.jwt()` returning `coalesce(nullif(current_setting('request.jwt.claims', true), ''), '{}')::jsonb` and `auth.uid()` returning `(auth.jwt() ->> 'sub')::uuid`; grant USAGE on schema `auth` and EXECUTE on those two functions, and no table access in `auth`. Enable RLS on `login_attempts` in `0001`. Leave `0002` and `0003` untouched.
- [ ] **Step 6:** Write `tests/rls/baseline.test.ts`:

```ts
it('helpers read the transaction claims', async () => {
  await withClaims(ADMIN_CLAIMS(ID), async (sql) => {
    const [r] = await sql`select auth.uid() as uid, auth.jwt() ->> 'user_role' as role`;
    expect(r).toEqual({ uid: ID, role: 'admin' });
  });
});
it.each(['auth.users', 'auth.accounts', 'auth.sessions', 'auth.verifications',
  'public.identity_attempts', 'public.login_attempts'])('authenticated cannot read %s', async (t) => {
  await expect(withClaims(ADMIN_CLAIMS(ID), (sql) => sql.unsafe(`select 1 from ${t}`)))
    .rejects.toMatchObject({ code: '42501' });
});
```

- [ ] **Step 7:** Apply migration and policies twice to the local database. Expected: the second run changes nothing. Dump `public` again and compare with Step 2: the only differences are the new `login_attempts` table and column/statement order. Anything else means a hand-written migration was lost; add it to the baseline.
- [ ] **Step 8:** Convert fixtures that insert `auth.users (id, email, role)` to `insertAuthUser`. Run the RLS files that do not import Supabase plus the new one against the local database. Expected: PASS.
- [ ] **Step 9:** Commit `feat(db): add plain-postgres baseline and local test database`.

### Task 2: `pg` runtime client and Postgres error reader

**Files:** Create `app/lib/pg-error.ts`, `tests/lib/pg-error.test.ts`, `tests/rls/pg-errors.test.ts`. Modify `app/lib/db.server.ts`, `app/lib/db.service.server.ts`, `app/lib/assessment-submissions.server.ts`, `app/lib/intern-code.server.ts`, `app/routes/admin.settings.roles.$roleId._index.tsx`, matching tests.

**Interfaces:**
- Produces: `pgError(err: unknown): { code: string; constraint: string } | null`, which walks `.cause`, at most 5 levels, and reads `constraint` or `constraint_name`. `db` and `dbService` keep their export names; `DB` becomes the node-postgres Drizzle type. `type Tx = Parameters<Parameters<DB['transaction']>[0]>[0]`.

- [ ] **Step 1:** Unit-test `pgError` with a bare pg error, a `DrizzleQueryError` wrapping one, a non-Postgres error (null) and a self-referencing `cause` (null, no hang).
- [ ] **Step 2:** Write `tests/rls/pg-errors.test.ts` against real errors:

```ts
it('a second one-shot submission throws AssessmentAlreadySubmittedError');  // two insertAnonymousSubmission calls, same intern + type
it('two simultaneous one-shot submissions store exactly one row');          // Promise.allSettled, then count
it('an Intern ID collision is redrawn, not thrown');                        // first draw returns an existing code, second is free
it('deleting a role in use reports 23503 through pgError');
```

- [ ] **Step 3:** Run both. Expected: FAIL (the collision cases fail for the wrapped-error reason).
- [ ] **Step 4:** Implement `pgError`; use it at every `23505`/`23503` check. Swap both clients to `pg.Pool` with `max: 5`, `idleTimeoutMillis: 5000`, `connectionTimeoutMillis: 10000`, a logged `error` handler, and `attachDatabasePool`. `dbService` uses `DATABASE_SERVICE_URL ?? DATABASE_POOL_URL` as now.
- [ ] **Step 5:** Run unit and RLS suites. Expected: PASS. Commit `fix(db): move to pg and read wrapped postgres errors`.

### Task 3: `withUserDb`

**Files:** Create `app/lib/user-db.server.ts`, `tests/rls/user-db.test.ts`.

**Interfaces:**
- Consumes: `Tx`, `db`.
- Produces: `withUserDb<T>(auth: { userId: string; role: AppRole; employerId: string | null }, fn: (tx: Tx) => Promise<T>): Promise<T>`; `class NothingWrittenError extends Error`; `requireWritten<R>(rows: R[]): R` which returns the first row or throws `NothingWrittenError`.

- [ ] **Step 1:** Write tests with employers A and B, each with a cohort, role and intern. Through `withUserDb` as A:

```ts
it('inserts a competency submission for A\'s own intern');
it('rejects a submission for B\'s intern with 42501');
it('rejects a self-assessment type with 42501');
it('updating B\'s employer row throws NothingWrittenError');     // via requireWritten(…returning())
it('cannot move A\'s role to B, or delete B\'s role');
it('leaves no claims or role behind on the pooled connection');  // pool max 1: next query shows current_user and empty request.jwt.claims
it('restores the connection after fn throws');
it('keeps 20 concurrent A and B calls separate');               // each reads back its own employer_id claim
```

- [ ] **Step 2:** Run, expect FAIL. Implement: one transaction; `set_config('request.jwt.claims', <json>, true)` as a bound parameter with `sub`, `role: 'authenticated'`, `user_role`, `employer_id`; then `SET LOCAL ROLE authenticated`; then `fn(tx)`.
- [ ] **Step 3:** Run, expect PASS. Commit `feat(auth): run employer writes under row-level security`.

### Task 4: Better Auth, sessions and sign-in limits

**Files:** Create `app/lib/better-auth.server.ts`, `app/lib/client-ip.server.ts`, `app/lib/login-throttle.server.ts`, `tests/rls/auth-sessions.test.ts`, `tests/lib/client-ip.server.test.ts`. Modify `app/lib/auth.server.ts`, `app/lib/env.server.ts`, `app/lib/identity-throttle.server.ts` and their tests.

**Interfaces:**
- Produces:
  - `interface AuthContext { userId: string; email: string; role: AppRole; employerId: string | null }`
  - `getAuthContext(request: Request, headers: Headers): Promise<AuthContext | null>`
  - `signIn(request: Request, headers: Headers, creds: { email: string; password: string }): Promise<{ ok: true; auth: AuthContext } | { ok: false; reason: 'invalid' | 'throttled' | 'no-profile' }>`
  - `signOut(request: Request, headers: Headers): Promise<void>`
  - `hashPassword(plain: string): Promise<string>`, `normaliseEmail(raw: string): string` (trim + lowercase)
  - `clientIp(request: Request): string`
  - `reserveLoginAttempt(keys: string[]): Promise<{ id: string; limited: boolean } | null>`, `releaseLoginAttempt(id: string): Promise<void>`

- [ ] **Step 1:** Write `auth-sessions.test.ts`:

```ts
it('signs in with a $2a$10$ hash made by another bcrypt library');   // fixture hash of a made-up password
it('accepts "  Admin@Example.com " for admin@example.com');
it('refuses a wrong password, an unknown email and an invited account with the same reason'); // 'invalid'
it('refuses a deactivated account');                                 // 'invalid'
it('ends an open session as soon as the account is deactivated');    // getAuthContext → null
it('a role change shows on the next getAuthContext call');
it('a login with no profile gets no session');                       // 'no-profile', zero rows in auth.sessions
it('the 11th failure in 15 minutes for one address is throttled, even with the right password');
it('a tampered session cookie yields null');
it('the session cookie is HttpOnly, SameSite=Lax, and Secure when APP_URL is https');
```

- [ ] **Step 2:** Write `client-ip` tests: `x-vercel-forwarded-for` wins, then the first `x-forwarded-for` hop, then `'unknown'`; `x-nf-client-connection-ip` is ignored. Move `clientIp` out of `identity-throttle.server.ts`.
- [ ] **Step 3:** Run, expect FAIL.
- [ ] **Step 4:** Configure Better Auth: Drizzle adapter mapped to the Task 1 tables, `advanced.database.generateId: 'uuid'`, `disableSignUp: true`, `minPasswordLength: 12`, bcryptjs hash (cost 12) and verify, `revokeSessionsOnPasswordReset: true`, no session cookie cache, sessions lasting 7 days and refreshed daily, a session-create hook refusing `deactivatedAt`, `baseURL` and `trustedOrigins` from `APP_URL`, secret from `BETTER_AUTH_SECRET`. Its HTTP handler is not mounted. Keep its verification identifiers unhashed; Task 5 relies on that.
- [ ] **Step 5:** Implement the rest. Copy every `Set-Cookie` Better Auth returns into `headers`. The limiter follows `identity-throttle` (reserve, count, release on success, 4 s timeout, fail open) with limits of 10 failures per address and 10 per email in 15 minutes. `env.server.ts` gains `BETTER_AUTH_SECRET`; `RESEND_API_KEY` and `RESEND_FROM` become optional.
- [ ] **Step 6:** Run, expect PASS. Keep `createSupabaseServerClient` until Task 7 so the build stays green. Commit `feat(auth): add better auth sessions and login limits`.

### Task 5: Accounts and one-time links

**Files:** Create `app/lib/account-links.server.ts`, `tests/rls/account-links.test.ts`, `tests/rls/accounts.test.ts`. Modify `app/lib/users.server.ts`, `app/lib/invites.server.ts`, `app/lib/email.server.ts`, `app/emails/password-reset.tsx`, `app/emails/employer-invite.tsx`, `scripts/create-admin.ts` and their unit tests.

**Interfaces:**
- Produces:
  - `type LinkKind = 'invite' | 'reset'`
  - `issueLink(userId: string, kind: LinkKind): Promise<{ url: string; expiresAt: Date }>`: `${APP_URL}/auth/accept?token=…` or `/auth/reset?token=…`
  - `checkLink(token: string): Promise<{ userId: string; email: string } | null>`
  - `redeemLink(token: string, password: string): Promise<{ ok: true; email: string } | { ok: false }>`
  - `emailConfigured(): boolean`
  - `type Delivery = { delivered: 'email' } | { delivered: 'link'; url: string; expiresAt: Date }`
  - `inviteAccount(args): Promise<{ userId: string } & Delivery>`, `resendInvite(args): Promise<Delivery>`, `createResetLink(args: { userId: string }): Promise<Delivery>`, `inviteEmployerUser` and `resendEmployerInvite` likewise. Other exported names in both modules keep their signatures.

- [ ] **Step 1:** Write link tests: works once and only once; expired links refused at 1 hour and 7 days; a new link cancels that person's earlier ones; two simultaneous redemptions give one success; deactivated accounts refused; redeeming confirms the account, stores the password and ends every session; a password under 12 characters does not use up the link.
- [ ] **Step 2:** Write account tests against the local database: create with password then sign in; invite shows `invited`, then `active` after redeeming; deactivate and reactivate; the last active admin cannot be deactivated or demoted; delete cascades `profiles` and leaves submissions with `submitted_by` null; a duplicate email in different case gives `An account with that email already exists.`; a failed profile insert leaves no orphan user; resending an invite keeps the same user id.
- [ ] **Step 3:** Run, expect FAIL. Implement: tokens are 32 random bytes, base64url, stored as `reset-password:<token>` in `auth.verifications` and redeemed through Better Auth's `resetPassword`. User and profile are created in one transaction. Status: `deactivatedAt` → deactivated, not `emailVerified` → invited, else active.
- [ ] **Step 4:** With email configured, send the existing templates and return `{ delivered: 'email' }`; if sending fails, return the link and log the failure without the address or URL. Drop the same-browser wording from the reset template; give the invite template neutral wording for admins, who have no employer, and state the 7-day limit.
- [ ] **Step 5:** Run, expect PASS. Commit `feat(auth): add accounts, invites and one-time links`.

### Task 6: Sign-in, forgot, reset and accept pages

**Files:** Modify `app/routes/_public.login.tsx`, `_public.auth.forgot.tsx`, `_public.auth.reset.tsx`, `_public.auth.accept.tsx`, `sign-out.ts`, `app/routes.ts`, route tests. Delete `_public.auth.callback.tsx`.

**Interfaces:** Consumes Task 4 and 5 functions. Tokens travel from the query string into a hidden form field.

- [ ] **Step 1:** Write route tests: login redirects by role and returns cookies; the throttled message is `Too many attempts. Wait 15 minutes and try again.`; reset and accept with a missing, used or expired token redirect to `/login?error=link-invalid`; a short or mismatched password re-renders with the token intact; reset ends at `/login?reset=ok` signed out; accept signs in as the invited person even when someone else was signed in, and routes by role; forgot returns the same reply for known and unknown emails, and counts towards the limiter; forgot sends nothing and creates no token when email is not configured.
- [ ] **Step 2:** Run, expect FAIL. Implement. Reset and accept responses set `Referrer-Policy: strict-origin` (not `no-referrer`, which makes browsers send `Origin: null` with a plain form submit, so React Router refuses it) and `Cache-Control: no-store`, because the URL holds a token. The `link-invalid` notice becomes `That link has expired or has already been used. Request a new one.`
- [ ] **Step 3:** When email is not configured, `/auth/forgot` replaces its form with: `Password resets are handled by your program administrator. Contact them and they’ll send you a link to set a new password.`
- [ ] **Step 4:** Run, expect PASS. Commit `feat(auth): move the sign-in pages to better auth`.

### Task 7: Move every route off Supabase

**Files:** Modify the remaining routes listed by `git grep -il supabase -- app` (`admin.tsx`, `admin._index.tsx`, the admin assessment routes, `admin.settings.employers.$employerId._index.tsx`, `admin.settings.users.*`, `employer.tsx`, `employer.competency.new/edit`, `employer.exit-survey`, `employer.profile`, `employer.roles.new`, `employer.roles.$roleId`). Create `app/components/OneTimeLinkCallout.tsx`, its component test, and `tests/rls/employer-routes.test.ts`. Delete `app/lib/supabase-admin.server.ts`. Remove both `@supabase/*` packages.

**Interfaces:** Consumes `withUserDb`, `requireWritten`, `Delivery`, `createResetLink`. Produces `<OneTimeLinkCallout url expiresAt kind />`.

- [ ] **Step 1:** Write `employer-routes.test.ts`, calling each of the six employer write actions with a real session: succeeds for A's own data; is refused for B's intern, role and submission; a write that touches no row returns the form error, never a success redirect; deleting a role in use shows the existing reassign message.
- [ ] **Step 2:** Run, expect FAIL. Convert employer writes to Drizzle inside `withUserDb`, always with `.returning()` and `requireWritten`. Replace every `getUser`/`getClaims` with `getAuthContext`. Replace the all-users email lookup with a join to `authUsers`. Show form errors in plain words, not raw database messages.
- [ ] **Step 3:** Build `OneTimeLinkCallout` on `.issued-callout`: the link in a read-only field, a Copy button, and `Send this link to them yourself. It works once and expires <date>.` Return the link in action data only, with `Cache-Control: no-store`; never in a redirect URL. Use it for new invites, resent invites and employer invites. Add **Create reset link** to Manage User for active accounts.
- [ ] **Step 4:** Drop the `SUPABASE_*` variables. `git grep -il supabase -- app` must return nothing. Run lint, typecheck, unit, RLS and build. Expected: PASS. Commit `feat: remove supabase from the application`.

### Task 8: Seeds, RLS suite and guards

**Files:** Modify `db/seed.ts`, `db/seed-demo.ts`, `db/seed-prod.ts`, `db/profile-restore-plan.ts`, `app/routes/dev.reseed.ts`, `tests/rls/*`, `tests/setup.ts`. Create `db/environments.ts`, `tests/lib/environments.test.ts`. Rename `tests/rls/postgrest-write.test.ts` to `employer-writes.test.ts`.

**Interfaces:** Produces `databaseTarget(url: string): 'local' | 'staging' | 'production' | 'unknown'`, `assertTarget(url: string, allowed: DatabaseTarget[]): void`. Neon endpoint ids are added in Task 13; until then every remote host is `unknown`.

- [ ] **Step 1:** Test that a pooled and a direct host for the same endpoint resolve alike, that lookalike hosts and unparseable URLs are `unknown`, and that errors never include the URL.
- [ ] **Step 2:** Implement and use it: `db:seed` allows local and staging, `db:seed:demo` the same, `db:seed-prod` production only, `admin:create` any known target. The Supabase project-ref checks go.
- [ ] **Step 3:** List each case in the Supabase-based RLS files, then rewrite each as a `withUserDb` or `SET ROLE` equivalent. Record the old-to-new mapping in the commit body. Only token-issuing cases may be dropped, and only where Task 4 covers the behaviour.
- [ ] **Step 4:** Make `tests/setup.ts` stop loading `.env.local`, so unit tests can no longer reach a shared database. Run every suite. Expected: PASS. Commit `test: port the rls suite and guard database targets`.

### Task 9: CI and Playwright

**Files:** Modify `.github/workflows/ci.yml`, `playwright.config.ts`, `tests/e2e/auth.spec.ts`, `employer-login.spec.ts`, `users.spec.ts`, the two throttle specs, `admin-invite-accept.spec.ts`. Delete `supabase/config.toml`.

- [ ] **Step 1:** Replace both `supabase start` blocks with a Postgres service container matching the Neon version, keeping all five job names. Playwright reads `.env.test.local` first and refuses a non-local `DATABASE_URL`.
- [ ] **Step 2:** Un-skip and rewrite the invite spec: admin invites an employer, copies the link from the callout, a clean browser context accepts it, sets a password, lands on `/employer`, signs out and in again; reopening the link shows the invalid-link notice. Add a reset-link journey and a "deactivated while signed in" journey to `users.spec.ts`.
- [ ] **Step 3:** Run all 14 files locally, then twice in a row against one database to prove they are re-runnable. Expected: PASS with none skipped.
- [ ] **Step 4:** Commit `ci: run on plain postgres and enable the invite test`.

### Task 10: Vercel build

**Files:** Create `vercel.json`, `tests/guards/hosting-config.test.ts`. Modify `react-router.config.ts`, `vite.config.ts`, `netlify.toml`, `package.json`, `app/instrument.server.mjs`, `app/lib/format.ts` comments.

- [ ] **Step 1:** Guard test: `vercel.json` sets `regions: ["iad1"]` and the headers `X-Frame-Options: DENY`, `X-Content-Type-Options: nosniff`, `Referrer-Policy: strict-origin-when-cross-origin`; `netlify.toml` contains `ignore = "exit 0"`.
- [ ] **Step 2:** Send `X-Robots-Tag: noindex` from the server whenever `VERCEL_TARGET_ENV` is set and is not `production`, with a test. Add `vercelPreset()`; remove the Netlify plugin. Set the Netlify `ignore` line, which stops Netlify building this code from any branch, including `main` after the merge, while its last good deploy stays live. Confirm the page-level `Referrer-Policy` from Task 6 survives the global header, and exclude the two token pages from it if not.
- [ ] **Step 3:** Run `npm run build`, then `vercel build` with made-up variables if it works without a linked project. Expected: success, Node 22 or newer. Commit `build: target vercel`.

### Task 11: Data copy script

**Files:** Create `scripts/copy-from-supabase.ts`, `scripts/copy-plan.ts` (pure), `tests/lib/copy-plan.test.ts`, `tests/rls/copy-from-supabase.test.ts`. Modify `package.json` (`db:copy`).

**Interfaces:** `npm run db:copy -- --target staging|production [--apply] [--replace]`. Reads `SOURCE_DATABASE_URL` and `DATABASE_URL`.

- [ ] **Step 1:** Write tests. Pure: the only allowed pairs are impact-dev → staging and impact-prod → production; `--replace` with production is refused; every table in `db/schema.ts` is listed as copied or deliberately skipped, so a new table cannot be forgotten. Against two local databases: ids, hashes, timestamps, JSON and soft-deleted rows survive; `banned_until` in the future becomes `deactivated_at`; an account with an empty hash gets no credential and shows as invited; a forced mid-copy failure leaves the target empty; running without `--apply` writes nothing; output contains no address, hash or URL.
- [ ] **Step 2:** Run, expect FAIL. Implement: source in one `REPEATABLE READ READ ONLY` transaction; target in one transaction, parents before children; then compare counts and an order-independent checksum per table before committing. Emails are lowercased, and two that collide after that stop the run.
- [ ] **Step 3:** Run, expect PASS. Commit `feat(db): add supabase to neon copy script`.

### Task 12: Docs and whole-branch review

**Files:** Modify `CLAUDE.md`, `README.md`, `docs/cicd-overview.md`, `docs/deployment.md`, `docs/launch-todo.md`, `docs/quick-start-guide/README.md`.

- [ ] **Step 1:** Rewrite the hosting, database, auth, CI and email sections for the new setup, keeping the client decisions and incident lessons that still apply. Mark facts that become true only at cutover.
- [ ] **Step 2:** Run everything once more: lint, typecheck, unit, RLS, Playwright, build. Get a whole-branch review focused on employer isolation, login and links, and fix what it finds.
- [ ] **Step 3:** Push the branch and open a **draft** PR titled `feat: migrate to vercel and neon`, marked do-not-merge until Task 14. Expected: all five CI jobs pass.

---

### Task 13: Vercel staging

- [ ] **Step 1 — GATE:** Show Matt the team, project name, Neon plan and any cost. On approval, create the `impact-portal` Vercel project and its Neon database through the Marketplace.
- [ ] **Step 2:** Set the project default to 0.25–2 CU, create the `staging` branch, and reset its password so it differs from `main`. Read the settings back. Add endpoint ids to `db/environments.ts` and the project to `C:\Projects\vercel-neon-best-practices.md` §5.
- [ ] **Step 3:** Set the Ignored Build Step so only `vercel-staging` builds, then connect the GitHub repo. Create the custom environment `staging` tracking the `vercel-staging` branch, and set its variables and secrets with `printf %s`, never `echo`. Give Preview no database credentials. Production variables wait for Task 14.
- [ ] **Step 4:** Migrate and apply policies to Neon staging. Run `db:copy` as a dry run, then with `--apply`. Expected: 22 logins, 27 employers, 143 interns, 244 submissions unless staging changed since; explain any difference.
- [ ] **Step 5:** Give the shared demo admin a new password and hand it to Matt outside the repo. Remove the old one from the guide; its access card then reads `Shared with your invite`. CI and local tests keep their own local-only password.
- [ ] **Step 6:** Push to `vercel-staging`. Add a deployment-protection exception for the staging address only, and confirm an ordinary preview URL still asks for a Vercel login.
- [ ] **Step 7:** Check on staging: an existing password works; all three roles' main journeys; employer isolation; a forged `x-nf-client-connection-ip` does not dodge the throttle; 20 concurrent loads each of `/admin`, `/admin/reports` and `/intern/assessments` with no error or hang; security headers; `X-Robots-Tag: noindex` on staging; the database going to sleep when idle.
- [ ] **Step 8 — GATE:** Give Matt the staging link and a short checklist. Wait for his sign-off.

### Task 14: Production cutover

- [ ] **Step 1 — GATE:** Confirm with Matt: the production address and the go-ahead for the steps below.
- [ ] **Step 2:** Re-check production counts in Supabase. If real interns or submissions now exist, stop and agree a freeze window.
- [ ] **Step 3:** Stop Netlify auto-builds for `main` and `staging`. Confirm the live site still answers.
- [ ] **Step 4:** Set Production variables, with new secrets that differ from staging. Migrate and apply policies to Neon `main`, turn on the snapshot schedule, take a snapshot, then `db:copy` dry run and `--apply`.
- [ ] **Step 5:** Clear the Ignored Build Step, set `main` as the production branch, and merge the PR.
- [ ] **Step 6:** Verify: Matt signs in with his existing password; an unknown Intern ID gets the normal message; create a test employer, cohort and intern, submit one self-assessment, then remove them with Matt's OK.
- [ ] **Step 7:** Reset `staging` to `main`, point the staging environment at `staging` instead of `vercel-staging`, and delete `vercel-staging`.
- [ ] **Step 8 — GATE:** Redirect the Netlify app site to the new address. This ends the simple rollback, so do it only after Matt confirms production is good. The prototype's Netlify site is not touched.

**Rollback before Step 8:** re-enable Netlify builds, revert the merge, and keep using the old URL. Supabase has not changed.

### Task 15: After cutover

- [ ] **Step 1:** Update URLs in the three role guides and the testing guide, refresh affected screenshots, and re-render. Correct the notes marked in Task 12 and update `docs/dev-portal/data/status.json`.
- [ ] **Step 2:** Run the weekly Neon check after 7 days. Expected: under 2,000 CU-seconds a day.
- [ ] **Step 3 — GATE, 30 days after cutover:** With Matt's separate approval for each, delete the Netlify app project, `impact-dev` and `impact-prod`, after taking a final export he agrees to store. Then remove `keepalive.yml`, `netlify.toml`, `supabase/templates/`, the Supabase entries in `.mcp.json` and the copy script.
