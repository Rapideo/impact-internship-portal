# Deployment runbook

How the portal is deployed, and how it moves from Netlify and Supabase to Vercel and Neon.
For the pipeline in plain language, see `docs/cicd-overview.md`.

## Until cutover

As of 2026-12-23 nothing exists in Vercel or Neon yet.

| | Live today | After cutover |
|---|---|---|
| Production | `impact-portal-app.netlify.app`, database `impact-prod` | Vercel, Neon branch `main`; address set at Task 14 |
| Staging | `staging--impact-portal-app.netlify.app`, database `impact-dev` | Vercel, Neon branch `staging`; address set at Task 13 |
| Code | `main` | `feat/vercel-neon-migration`, merged at cutover |

- To run or change the live site, use the docs on `main`: `git show main:docs/deployment.md` and `git show main:CLAUDE.md`.
- Never deploy the new code to Netlify, and never point it at a Supabase database.
- Never merge the migration PR except as step 8 of Task 14 below. Merging is the cutover.

Delete this section, and the Task 13 and 14 sections, once they are done.

## Environments

| Environment | Builds from | Database | Who can open it |
|---|---|---|---|
| Production | `main` | Neon branch `main` | Everyone |
| Staging (a Vercel custom environment) | `vercel-staging` until cutover, then `staging` | Neon branch `staging` | Everyone with the address; the portal's own sign-in protects it |
| Preview | other branches | none | People with a Vercel login on the team |

Vercel team `koehler-partners`, project `impact-portal`, functions in `iad1`. Neon is in us-east-1.

**Previews do not work as a running site.** They get no database credentials, so that no preview can reach real data.
Without `DATABASE_POOL_URL` the server does not start, so every page fails. A preview proves that the build
passes, and nothing more. Review on staging.

### Variables

Set them per environment in Vercel, with different secrets in each. A change needs a new deploy.

| Name | Staging and production | Note |
|---|---|---|
| `DATABASE_POOL_URL` | required | Neon's **pooled** host (`-pooler` in the name) |
| `APP_URL` | required | The exact public address, with `https://`. Sign-in and one-time links depend on it |
| `SESSION_SECRET` | required | Signs the intern identity cookie. `openssl rand -hex 32` |
| `BETTER_AUTH_SECRET` | required | Signs sign-in sessions. `openssl rand -hex 32`. Changing it signs everyone out |
| `SENTRY_DSN` | optional | Without it, no error reports |
| `SENTRY_ENVIRONMENT` | optional | Defaults to Vercel's environment name |
| `RESEND_API_KEY`, `RESEND_FROM` | leave unset | Both together switch email on. Waits for the provider decision |
| `DATABASE_SERVICE_URL` | leave unset | For the later split of database logins (#77) |

- `DATABASE_URL` (Neon's direct host) is for scripts. The deployed app does not read it.
- "Automatically expose system environment variables" must be **on** in the project. Without `VERCEL_TARGET_ENV`, staging does
  not tell search engines to stay away.
- Give Preview none of these. The Neon integration can add database variables by itself, so check after connecting it.

## Working on a remote database

A deploy never changes a database. Do it by hand, in Git Bash, from the repo root. Any production write needs Matt's
approval at the time and a Neon snapshot first.

**Type or paste one line at a time.** `read` waits for the URL, and if you paste the whole block it takes the next line instead.

```bash
read -rsp 'Neon direct URL: ' DST; echo
DATABASE_URL="$DST" npm run db:migrate
DATABASE_URL="$DST" npm run db:apply-policies
unset DST
```

- Take the URL from Neon and make it end in `?sslmode=verify-full`, with nothing else after the `?`. Remove
  `channel_binding`: `db:apply-policies` would pass it on as a server setting.
- The scripts refuse any database that `db/environments.ts` does not list, and never show the URL.
- Never save a remote URL in a file in this folder.
- `admin:create` reads `DATABASE_POOL_URL` instead of `DATABASE_URL`. It makes new accounts only. For an existing one, use
  Settings → Users → Manage → **Create reset link**.
- `db:seed` wipes the data, and staging is not protected from it. Never run it there without Matt's approval.
- When a release needs a migration: add things before the deploy, and remove things only after the new code is live.

## Releasing after cutover

1. Get CI green on the PR.
2. If there is a migration, apply it to staging.
3. Put the branch on staging: `git push --force origin <branch>:staging`.
4. Matt checks it there and approves.
5. Apply any migration that only adds things to production, then merge. Merging deploys to production.
6. Reset staging: `git push --force origin main:staging`.

**Bad deploy:** in Vercel, open the last good production deployment and use Instant Rollback. This changes the code only. The
database keeps its schema and data. Check afterwards that new merges go live again.

## Accounts and email

- The portal sends no email until both `RESEND_API_KEY` and `RESEND_FROM` are set. An invite or reset then shows the admin a
  link to copy and send. Whoever holds that link can set the password, so send it only to its owner.
- Invite links last 7 days, reset links 1 hour. Each works once.
- **Never paste the output of `app/emails/` into Supabase.** The portal sends those emails itself, and their wording is about
  its own links. The live Supabase projects use the HTML in `supabase/templates/`. It is a record; leave it as it is.
- If `public/logo-reverse.svg` changes, run `npm run email:logo` and deploy. Emails load the logo from the address in
  `app/emails/_layout.tsx`.

---

## Task 13: build Vercel staging

The steps are from `docs/superpowers/plans/2026-12-22-vercel-neon-migration.md`. Nothing here touches the live site.

1. **GATE.** Show Matt the team, project name, Neon plan and cost. Continue only with his approval.
2. Create the Vercel project `impact-portal` and its Neon database through the Vercel Marketplace, on **Postgres 18** (CI and
   the local database use 18). Set the project default to 0.25 to 2 CU with scale-to-zero. Create the branch `staging` and
   reset its password: a new branch has its parent's. Read the settings back.
3. Put the endpoint ids (`ep-...`, without `-pooler`) in `NEON_ENDPOINTS` in `db/environments.ts` and commit. **Until then every
   script below refuses to run.** Check twice which id is staging and which is production: this list is what protects
   production. Add the project to `C:\Projects\vercel-neon-best-practices.md`.
4. In Vercel, before connecting GitHub: set the Ignored Build Step so that only `vercel-staging` builds, and switch on system
   environment variables. Then connect the repo and create the custom environment `staging` for the branch `vercel-staging`.
5. Set the staging variables from the table above. For example:

   ```bash
   printf %s "$(openssl rand -hex 32)" | vercel env add BETTER_AUTH_SECRET staging
   ```

   Use `printf %s`, never `echo`, which adds a line break. Check that Preview has no database variables.
6. Create the tables and access rules on Neon `staging`, with the commands in "Working on a remote database".
7. **Check the access rules** in Neon's SQL editor, on the `staging` branch, with the same login the app uses:

   ```sql
   SELECT count(*) FROM pg_policies WHERE schemaname = 'public';   -- 32
   SELECT relname FROM pg_class
     WHERE relnamespace = 'public'::regnamespace AND relkind = 'r' AND NOT relrowsecurity;   -- no rows
   SELECT pg_has_role(current_user, 'authenticated', 'SET');   -- true
   ```

   Without the policies, employer saves fail and nothing in the logs says why.
8. Copy the data. See "Copying the data" below. Expected: 22 accounts, 27 employers, 143 interns, 244 submissions, unless
   testers changed something since 2026-12-22. Explain any difference.
9. Push the branch: `git push origin feat/vercel-neon-migration:vercel-staging`. Leave the address behind the Vercel login.
10. **Replace the published password before opening the address to others.** The testing guide and the scripts in this public repo
    print the password of the shared demo admin, and its accounts come across with their old passwords. Sign in, and use
    Settings → Users → Manage → Create reset link for the demo admin, the demo employer and any other account that still has
    it. Give the new passwords to Matt outside the repo. In the testing guide, change the password on the access card to
    `Shared with your invite`.
11. Add a deployment-protection exception for the staging address only. Check that an ordinary preview still asks for a
    Vercel login.
12. Check on staging:
    - Sign in first. If every form is refused, the server does not see its public address.
    - An existing password works. The main journeys of all three roles work.
    - An employer cannot open or change another employer's records.
    - Ten wrong Intern IDs are refused after that, also when the request carries a made-up `x-nf-client-connection-ip` or
      `x-vercel-forwarded-for`.
    - 20 loads at once of each of `/admin`, `/admin/reports` and `/intern/assessments`, with no error or hang.
    - The security headers, on ordinary pages and on `/auth/reset`; `X-Robots-Tag: noindex`; functions run in `iad1`.
    - How long one sign-in takes. `MAX_PASSWORD_JOBS` in `app/lib/password.server.ts` assumes 0.5 to 0.85 seconds.
    - What Vercel prints for an error nobody caught: no private values.
    - The database goes to sleep when idle.
13. **GATE.** Give Matt the address and a short checklist. Wait for his sign-off.

## Task 14: production cutover

1. **GATE.** Agree the production address with Matt and get his go-ahead for the steps below.
2. Count the rows in `impact-prod` again. If it now holds real interns or submissions, stop and agree a time when nobody uses it.
3. Stop Netlify's automatic builds for `main` and `staging`. **Check the Netlify app site for build hooks**: they ignore the
   `ignore` line in `netlify.toml`. If there are any, remove them with Matt's OK. Confirm that the live site still answers.
   Do not touch the prototype's Netlify site.
4. Set the Production variables in Vercel, with new secrets. Do not reuse staging's.
5. Create the tables and access rules on Neon `main` and repeat the access-rule check from Task 13, step 7. Switch on the
   snapshot schedule and take a snapshot.
6. Copy the data, dry run first. **Do not run `db:seed-prod` before this.** From here until the switch, nobody should enter
   anything on the old site: it would not come across.
7. Change `EMAIL_LOGO_URL` in `app/emails/_layout.tsx` to the new address, on the branch, with CI green.
8. Clear the Ignored Build Step, set `main` as the production branch, and merge the PR. This is the cutover (step 5 of Task 14 in the plan).
9. Verify. Matt signs in with his existing password. An unknown Intern ID gets the normal message. Create a test employer, cohort
   and intern, submit one self-assessment, then remove them with Matt's OK.
10. Reset staging with `git push --force origin main:staging`, point the Vercel staging environment at `staging`, and delete
    `vercel-staging`.
11. **GATE.** When Matt confirms that production is good, redirect the Netlify app site to the new address. This ends the simple
    rollback below.

Afterwards (Task 15): update the address in the guides, and correct the notes marked "until cutover". Thirty days later, with
Matt's separate approval for each, delete the Netlify app site and both Supabase projects.

## Copying the data

`db:copy` copies `impact-dev` to staging, or `impact-prod` to production, and refuses any other pair. It only reads the source.
Without `--apply` it checks everything and writes nothing. With it, the copy is compared with the source before it is kept, and
undone if anything differs. The output holds only table names, counts and results.

First: `NEON_ENDPOINTS` filled in, tables and access rules created on the target, target empty.

**This block is a list to choose from, not a script. Run one line at a time,** and read the output before the next one.

```bash
read -rsp 'Supabase URL: ' SRC; echo; read -rsp 'Neon URL: ' DST; echo

# Staging: impact-dev to Neon staging
SOURCE_DATABASE_URL="$SRC" DATABASE_URL="$DST" npm run db:copy -- --target staging            # writes nothing
SOURCE_DATABASE_URL="$SRC" DATABASE_URL="$DST" npm run db:copy -- --target staging --apply

# Staging again later. This deletes what staging holds first:
SOURCE_DATABASE_URL="$SRC" DATABASE_URL="$DST" npm run db:copy -- --target staging --apply --replace

# Production: impact-prod to Neon main. Only with Matt's approval at the time
SOURCE_DATABASE_URL="$SRC" DATABASE_URL="$DST" npm run db:copy -- --target production         # writes nothing
SOURCE_DATABASE_URL="$SRC" DATABASE_URL="$DST" npm run db:copy -- --target production --apply

unset SRC DST
```

- The Supabase URL is one of these, with nothing after it and special characters in the password percent-encoded:
  - `postgresql://postgres:<password>@db.<ref>.supabase.co:5432/postgres`
  - `postgresql://postgres.<ref>:<password>@aws-1-us-east-2.pooler.supabase.com:5432/postgres`
- **If the certificate cannot be verified** (likely), download the CA certificate from the Supabase dashboard and add
  `SOURCE_CA_FILE=<path>` in front of the command, next to the URLs. Do not switch the check off.
- It refuses while any `PG...` variable is set. Unset the ones it names.
- "The target is not empty" on production has no override, on purpose. Find out what is there.
- Not copied: sessions, unused links, and attempt counters. Everyone signs in again. Send pending invites again.
- The output counts the accounts with a password but an unconfirmed email. They need a new link.
- The script has only run against local databases so far. The first dry run is the first real test.

## Rollback of the cutover

Works until Task 14, step 11. Netlify's last deploy and both Supabase projects stay as they were, so the old address keeps working.

1. Tell people to use the old address.
2. In Vercel, set the Ignored Build Step again, so that Vercel does not build the old code from `main`.
3. Revert the merge on `main` with a PR.
4. Switch Netlify's builds for `main` and `staging` back on.

Anything entered on the new site is only in Neon. There is no script to copy it back, so decide with Matt first. After step 11,
remove the redirect as well.

---

## The live site until cutover

For reference. Operate it from the docs on `main`.

- Netlify app project `impact-portal-app`, id `6e071577-7adb-4cae-82d6-b2b2b66a47aa`. On `main`, a merge deploys to production.
- Supabase projects `impact-dev` (`zdrxxcbhiovoaubkcqfj`) and `impact-prod` (`ptnhzdkspzquwcxdoqbt`), both in `us-east-2`.
- Its database URLs must use the **session** pooler, port 5432. Port 6543 hung production on 2026-09-12.
- Backups: Supabase keeps daily ones that cannot be downloaded. To recover data, use Database → Backups → Restore to new
  project, and take the rows from that copy. Check there before calling anything lost.
- Email comes from Supabase. If a link lands on the wrong site, check Authentication → URL Configuration first: Supabase
  silently replaces an address that is not on its list.

## The prototype

A separate static site: `https://impact-internship-portal.netlify.app`, Netlify project
`65497097-8b5c-471e-a0c9-dc7ddea0fb2c`, from the repo `Rapideo/impact-prototype`. It is frozen, and the migration does not touch it.
