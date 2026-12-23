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

- To run or change the live site, use the docs on `main`: `git fetch origin`, then `git show origin/main:docs/deployment.md` and
  `git show origin/main:CLAUDE.md`.
- Never deploy the new code to Netlify, and never point it at a Supabase database.
- Never merge the migration PR except at the merge step of Task 14 below. Merging is the cutover.

Delete this section, and the task sections, once they are done.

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
| `DATABASE_POOL_URL` | required | Neon's **pooled** host (`-pooler` in the name), ending in `?sslmode=verify-full` |
| `APP_URL` | required | The exact public address, with `https://`. Sign-in and one-time links depend on it |
| `SESSION_SECRET` | required | Signs the intern identity cookie. `openssl rand -hex 32` |
| `BETTER_AUTH_SECRET` | required | Signs sign-in sessions. `openssl rand -hex 32`. Changing it signs everyone out |
| `SENTRY_DSN` | set it | The app runs without it, but then nobody hears about errors. The live site has it today |
| `SENTRY_ENVIRONMENT` | optional | Defaults to Vercel's environment name |
| `RESEND_API_KEY`, `RESEND_FROM` | leave unset | Both together switch email on. Waits for the provider decision |
| `DATABASE_SERVICE_URL` | leave unset | For the later split of database logins (#77), which needs code changes first |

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
- Never save a remote URL in a file in this folder. **Never run `vercel env pull` or `vercel pull` here:** they write to `.env.local`
  or into the folder, and most `db:*` scripts read `.env.local`.
- `admin:create` reads `DATABASE_POOL_URL` instead of `DATABASE_URL`. It makes new accounts only. For an existing one, use
  Settings → Users → Manage → **Create reset link**. The password is part of the command, so it stays in the shell history and on the
  screen. On a remote database use a throwaway one, then replace it at once with a reset link.
- `db:seed` wipes the data, so it runs on a local database only. `db:seed:demo` only adds, and also runs on staging: ask Matt first.
- When a release needs a migration: add things before the deploy, and remove things only after the new code is live.

## Releasing after cutover

1. Get CI green on the PR.
2. If there is a migration, apply it to staging.
3. Put the branch on staging: `git push --force origin <branch>:staging`.
4. Matt checks it there and approves.
5. If there is a migration that adds things: get Matt's approval for this production write, take a Neon snapshot, then apply it.
6. Merge, on Matt's approval for this PR. Merging deploys to production.
7. If there is a migration that removes things, apply it now, with the same approval and snapshot.
8. Reset staging: `git fetch origin && git push --force origin origin/main:staging`. Push `origin/main`, not your local `main`, which is
   usually behind.

**Bad deploy:** in Vercel, open the last good production deployment and use Instant Rollback. This changes the code only. The
database keeps its schema and data. **After a rollback, new merges do not go live until you promote a deployment.**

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
Notes marked with a letter are under the steps.

**Create the project and the database**

1. **GATE.** Show Matt the team, the project name, the staging address, the Neon plan and the cost. Go on only with his approval.
2. Update the Vercel CLI: `npm install -g vercel@latest`. Check: `vercel --version` shows 64.6.0 or
   later, and `vercel whoami` shows the right login.
3. Create the Vercel project `impact-portal` in the team `koehler-partners`, in the dashboard. Do not connect GitHub yet.
4. Create the Neon database in the dashboard, through the Vercel Marketplace: **Postgres 18**, us-east-1. When it asks which
   environments to connect, clear them all. (A)
5. In the Vercel project, open Settings → Environment Variables. Check: no database variable in Production, Preview or Development.
   If there are any, take those environments off in the Neon resource, under Projects, and look again.
6. In Neon, set the project default to 0.25 to 2 CU with scale-to-zero. Check: read the settings back.
7. In Neon, create the branch `staging` from the main branch.
8. Reset the password of the `staging` branch. A new branch starts with its parent's password. Check: the two passwords differ.
9. Put the endpoint ids (`ep-...`, without `-pooler`) in `NEON_ENDPOINTS` in `db/environments.ts`. Check each id twice against Neon:
   this list is what protects production. Then commit. Until this is done, every database script refuses to run.
10. Add the project to `C:\Projects\vercel-neon-best-practices.md`, section 5.

**Prepare Vercel**

11. Under Settings → Environment Variables, switch on access to system environment variables.
12. Under Settings → Build and Deployment, set the Ignored Build Step to **Custom**, with this command: (B)

    ```bash
    [ "$VERCEL_GIT_COMMIT_REF" != "vercel-staging" ]
    ```

13. Under Settings → Deployment Protection, check that Vercel Authentication is on with **Standard Protection**. Not "All Deployments":
    that would put production behind a Vercel login too.
14. Under Settings → Environments, create the custom environment `staging`, with branch tracking on `vercel-staging`.
15. In the same place, attach the staging address from step 1 to `staging`. Check: Vercel shows the domain as valid.
16. Connect the GitHub repo.

**Set the staging variables**

17. Set the address, then the two generated secrets, one line at a time:

    ```bash
    printf %s 'https://<staging address>' | vercel env add APP_URL --environment staging --project impact-portal --scope koehler-partners
    openssl rand -hex 32 | tr -d '\r\n' | vercel env add SESSION_SECRET --environment staging --project impact-portal --scope koehler-partners
    openssl rand -hex 32 | tr -d '\r\n' | vercel env add BETTER_AUTH_SECRET --environment staging --project impact-portal --scope koehler-partners
    ```

18. Set the database URL. Take the **pooled** URL of the branch `staging` from Neon, and make it end in `?sslmode=verify-full`, with
    nothing else after the `?`. Run this line, then paste the URL at the prompt: (C)

    ```bash
    read -rsp 'Pooled URL: ' V; echo; printf %s "$V" | vercel env add DATABASE_POOL_URL --environment staging --project impact-portal --scope koehler-partners; unset V
    ```

19. Set `SENTRY_DSN` the same way: the line from step 18 with that name. The value is in Sentry, under the project's Client Keys.
20. Open Settings → Environment Variables. Check: five variables, all for `staging` only.

**Fill the staging database**

21. Create the tables and access rules on Neon `staging`. See "Working on a remote database".
22. Check the access rules, then set the time limit for queries. See "Checking the access rules" and "Limiting how long a query may run".
23. Copy the data from `impact-dev`, dry run first. See "Copying the data". Expected: 22 accounts, 27 employers, 143 interns,
    244 submissions, unless testers changed something since 2026-12-22. Explain any difference.

**Deploy**

24. Push: `git push origin feat/vercel-neon-migration:vercel-staging`.
25. Read the build log to the end. This is the first real Vercel build of this code.
26. Look at the deployment's environment in Vercel. If it says `staging`, go to step 28.
27. If it says **Production**, deploy again with a new commit. Check: the new deployment says `staging`. (D)

    ```bash
    git commit --allow-empty -m "chore: deploy staging"
    git push origin feat/vercel-neon-migration:vercel-staging
    ```

28. Open the staging address, signed in to Vercel. Check: the login page of the portal.

**Replace the published passwords, then open the address**

29. Sign in as the demo admin with the old password. (E)
30. In Settings → Users → Manage, use **Create reset link** for the demo admin, the demo employer, and every other account that may
    still have the published password. Open each link in a private window, because using a link signs you out, and set a new password.
31. Check: the old password is refused for each of them.
32. Give the new passwords to Matt, outside this repo.
33. In `docs/quick-start-guide/quick-start-guide.html`, change the password on the access card to `Shared with your invite`,
    and commit.
34. Under Settings → Deployment Protection, add an exception for the staging address only.
35. Open the staging address in a private window. Check: it opens without a Vercel login.
36. Open the deployment's own generated `….vercel.app` address in a private window. Check: it asks for a Vercel login.

**Check, then ask Matt**

37. Go through "Checks on staging" below.
38. **GATE.** Give Matt the address and a short checklist. Wait for his sign-off.

Notes:

- **(A)** Vercel offers to connect a new database to Production, Preview and Development. This project sets its variables by hand instead.
  If you use the CLI rather than the dashboard, add `--no-env-pull --no-connect`; otherwise it writes the database URL to `.env.local`.
- **(B)** The exit codes are the reverse of what you may expect: 0 skips the build, 1 builds. The command builds `vercel-staging` and
  skips every other branch, `main` included.
- **(C)** Vercel shows a secret only while you enter it. If in doubt, set it again. Never put one in the command itself: it would stay in
  the shell history. A changed variable needs a new deploy.
- **(D)** Vercel makes the first deployment of a new project a Production one, whatever the branch, and also counts one that failed or was
  cancelled. Nothing real is exposed: Production has no variables and no database yet, so every page fails. It needs a new commit because
  Vercel may return the existing deployment for a commit it already knows.
- **(E)** The old password is printed in the Quick Start guide (also its PDF), `docs/Testing_Script_01.md`,
  `docs/team-walkthrough-runbook.md` and the capture scripts, all public. The PDF keeps it until it is rendered again. That is harmless
  once no account has it.

### Checks on staging

- Sign in first. If every form is refused, the server does not see its public address.
- An existing password from the copy works. The main journeys of all three roles work.
- An employer cannot open or change another employer's records.
- After ten wrong Intern IDs, the next one is refused, also when the request carries a made-up `x-nf-client-connection-ip` or
  `x-vercel-forwarded-for`.
- 20 loads at once of each of `/admin`, `/admin/reports` and `/intern/assessments`, with no error or hang.
- The security headers on ordinary pages and on `/auth/reset`; `X-Robots-Tag: noindex`; functions run in `iad1`.
- `vercel inspect <deployment address> --json` shows a `timeout` of 30 for the function.
- An error arrives in Sentry, without private values: as an admin, open `/admin/settings/employers/test`. It shows an error page on
  purpose.
- What Vercel's log prints for that error: no private values.
- How long one sign-in takes. `MAX_PASSWORD_JOBS` in `app/lib/password.server.ts` assumes 0.5 to 0.85 seconds.
- Whether the address answers over IPv6: `nslookup -type=AAAA <staging address>`. If it does, tell Matt: someone with many IPv6
  addresses can get around the limit per address. The sign-in limit per email still holds; Intern IDs have no such second limit.
- The database goes to sleep when idle.
- Not possible yet: `waitUntil`, which finishes sending the forgot-password email after the page has answered. Check it when email is
  switched on.

## Task 14: production cutover

**Prepare**

1. **GATE.** Agree the production address with Matt, and get his go-ahead to start.
2. Bring the branch up to date: `git fetch origin && git merge origin/main`.
3. Change `EMAIL_LOGO_URL` in `app/emails/_layout.tsx` to the new address, and commit.
4. Push to the PR and to staging:

   ```bash
   git push origin feat/vercel-neon-migration
   git push origin feat/vercel-neon-migration:vercel-staging
   ```

5. Check: CI is green, and staging shows this commit.
6. **GATE.** Matt looks at staging again, because the code changed since his sign-off.
7. Run the SQL in "Counting the live data". If there are real interns or submissions, stop, and agree with Matt a time when nobody uses
   the site.
8. Stop Netlify's automatic builds for the app site, `main` and `staging`. Do not touch the prototype's Netlify site.
9. Look for build hooks on the Netlify app site, and remove them with Matt's OK. They ignore the `ignore` line in `netlify.toml`.
10. Check: the live site still answers.
11. In Vercel, attach the production address to Production. Check: Vercel shows the domain as valid.
12. Set the Production variables as in Task 13, steps 17 to 19, with `--environment production`, the production address and the pooled
    URL of Neon's main branch. The secrets must be new ones, not staging's. For `SENTRY_DSN`, use the value the live site has today:
    Netlify's production settings, or Sentry's Client Keys. Without it, error reports stop.
13. Check: five variables for Production, and no database variable for Preview.

**Fill the production database**

14. **GATE.** Get Matt's approval for the production writes in steps 15 to 20.
15. Create the tables and access rules on Neon's main branch. See "Working on a remote database".
16. Check the access rules, then set the time limit for queries. See "Checking the access rules" and "Limiting how long a query may run".
17. In Neon, switch on the snapshot schedule and take a snapshot named `before-copy`. Check: it is in the list.
18. Do the dry run of the production copy. See "Copying the data". **Do not run `db:seed-prod`**: the copy would then refuse.
19. Tell the people who use the old site: **from now until the redirect in step 35, nothing entered there comes across.** Then run
    "Counting the live data" and keep the result.
20. Do the copy with `--apply`. Keep the output.
21. Run "Counting the live data" again. If it differs from step 19, stop. See "Copying again".

**Switch**

22. In Vercel, point the `staging` environment's branch tracking at `staging` instead of `vercel-staging`.
23. Check that `main` is the production branch, under the settings of Production.
24. Mark the draft PR as ready. Check: CI is green on its last commit.
25. **GATE.** Show Matt the output of the copy and the green CI. Merge only on his approval now.
26. Clear the Ignored Build Step.
27. Merge the PR. **This is the cutover.**
28. Check: the new deployment says Production, is built from the merge commit, and answers on the production address.
29. Verify. Matt signs in with his existing password. An unknown Intern ID gets the normal message. The Sentry check from "Checks on
    staging" arrives for production.
30. With Matt's OK, create a test employer, cohort and intern, and submit one self-assessment. Then remove them.

**Staging and redirect**

31. Reset staging: `git fetch origin && git push --force origin origin/main:staging`. Check: a new deployment says `staging`, and the
    staging address serves it. If there is none, see (F).
32. Delete the old branch: `git push origin --delete vercel-staging`.
33. Open the address of an ordinary preview, from any other branch, in a private window. Check: it asks for a Vercel login.
34. Run "Counting the live data" again. If it differs from step 19, stop: agree with Matt how to move what was added.
35. **GATE.** When Matt confirms that production is good, redirect the Netlify app site to the new address. Check: the old address leads
    to the new one. This ends the simple rollback.

Note **(F)**: Vercel may not build a commit twice, and `main` was just built for Production. Give staging a commit of its own:

```bash
git switch --detach origin/main
git commit --allow-empty -m "chore: deploy staging"
git push --force origin HEAD:staging
git switch -
```

The next staging reset removes it again.

## Task 15: after cutover

1. Update the address in the guides, and the notes marked "until cutover".
2. After 7 days, do the weekly Neon check. Expected: under 2,000 CU-seconds a day.
3. After 30 days, run "Counting the live data" once more. If anything was added, stop and ask Matt.
4. Take a final export of `impact-prod`, and one of `impact-dev`. See "Final export".
5. Store both where Matt agrees, never in this repo. Check: both open.
6. **GATE.** With Matt's separate approval for each, delete the Netlify app site, `impact-dev` and `impact-prod`. Deleting a Supabase
   project also deletes its backups, so the export is all that remains.
7. Remove `keepalive.yml`, `netlify.toml`, `supabase/templates/`, the Supabase entries in `.mcp.json`, and the copy script.

## If you stop before the merge

The live site is untouched, so nothing has to be undone there.

1. **Switch Netlify's builds for `main` and `staging` back on.** Until then, the live site cannot be fixed or updated. Check: Netlify
   shows builds as active.
2. Tell the people from step 19 that they can keep using the old site.
3. If the Ignored Build Step was already cleared, set it again (Task 13, step 12).
4. If the `staging` environment already tracks `staging`, point it back at `vercel-staging`.
5. Before the next attempt: if the copy was already applied, follow "Copying again". Otherwise start again at Task 14, step 1.

## Checking the access rules

In Neon's SQL editor, on the right branch, with the login the app uses:

```sql
SELECT count(*) FROM pg_policies WHERE schemaname = 'public';   -- 32
SELECT relname FROM pg_class
  WHERE relnamespace = 'public'::regnamespace AND relkind = 'r' AND NOT relrowsecurity;   -- no rows
SELECT pg_has_role(current_user, 'authenticated', 'SET');   -- true
```

Without the policies, employer saves fail and nothing in the logs says why.

## Limiting how long a query may run

A stuck query holds one of the app's few database connections. Vercel stops the request after 30 seconds (`app/root.tsx`), but the
query can go on in the database, so the login has a shorter limit of its own. In Neon's SQL editor, on the right branch, with the login
the app uses:

```sql
ALTER ROLE CURRENT_USER SET statement_timeout = '20s';
```

It counts for new connections only. Check it through the **pooled** URL, as the app connects, in Git Bash, one line at a time:

```bash
read -rsp 'Pooled URL: ' V; echo
"/c/Program Files/PostgreSQL/18/bin/psql" "$V" -c 'SHOW statement_timeout' -c 'SELECT pg_sleep(25)'
unset V
```

Expected: `20s`, then after 20 seconds `canceling statement due to statement timeout`. If it still shows `0`, the pooler is using older
connections: wait a few minutes and try again.

The scripts use the same login, so a migration that needs longer must start with `SET LOCAL statement_timeout = 0`. A new Neon branch
takes the limit over from its parent. Check it again after restoring a snapshot.

## Counting the live data

On `impact-prod`, through the read-only MCP connection `supabase-prod` or the SQL editor in Supabase:

```sql
SELECT (SELECT count(*) FROM auth.users) AS accounts,
       (SELECT count(*) FROM public.employers) AS employers,
       (SELECT count(*) FROM public.cohorts) AS cohorts,
       (SELECT count(*) FROM public.interns) AS interns,
       (SELECT count(*) FROM public.assessment_submissions) AS submissions;

SELECT relname, n_tup_ins, n_tup_upd, n_tup_del FROM pg_stat_user_tables
  WHERE schemaname = 'public' AND relname <> 'identity_attempts' ORDER BY relname;
```

The first query counts rows. The second also shows changes to existing rows: its numbers go up with every write. They can go back
to zero after a database restart, so look into any difference. A password changed on the old site does not show; that person needs a
reset link on the new one.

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

- The database passwords of both Supabase projects are in the password manager. If one is missing, ask Matt. Do not reset it: that
  breaks the site that uses it. The Neon URL is the **direct** one, as in "Working on a remote database".
- Take the snapshot (Task 14, step 17) before the production copy.
- The Supabase URL is one of these, with nothing after it and special characters in the password percent-encoded:
  - `postgresql://postgres:<password>@db.<ref>.supabase.co:5432/postgres`
  - `postgresql://postgres.<ref>:<password>@aws-1-us-east-2.pooler.supabase.com:5432/postgres`
- **If the certificate cannot be verified** (likely), download the CA certificate from the Supabase dashboard and add
  `SOURCE_CA_FILE=<path>` in front of the command, next to the URLs. Do not switch the check off.
- It refuses while any `PG...` variable is set. Unset the ones it names.
- "The target is not empty" on production has no override, on purpose. Find out what is there.
- **"Interns with more than one live exit survey"** stops the copy, dry run included. The new database allows one live exit survey per
  intern. Show Matt which ones they are, and let him choose which to keep. Mark the others as deleted (`deleted_at`) in the old
  database, with his approval for that write, then start the copy again.
- Not copied: sessions, unused links, and attempt counters. Everyone signs in again. Send pending invites again.
- The output counts the accounts with a password but an unconfirmed email. They need a new link.
- The script has only run against local databases so far. The first dry run is the first real test.

## Copying again

Production has no `--replace`, on purpose. If the copy must be done again, for example because something was entered on the old site after
it, or after a rollback:

1. Ask Matt what to do with anything already entered on the new site. The next step deletes it.
2. **GATE.** With Matt's approval at that moment, restore Neon's main branch to the snapshot `before-copy`.
3. Check that the endpoint id of the main branch is still the one in `NEON_ENDPOINTS` and in the Production variable.
4. Go on from Task 14, step 2. Skip only what you have checked is still in place. Netlify's builds in particular may be on again.

## Rollback of the cutover

For use after the merge and before the redirect (Task 14, step 35). Netlify's last deploy and both Supabase projects are as they were, so
the old address works the whole time.

1. Tell people to use the old address.
2. Block the new site: in Vercel, Settings → General → **Pause Project**. Check: the new address shows an error. Otherwise people keep
   entering data there.
3. **Repeat on the old site, at once, any deactivation made on the new one.** Those people can still sign in there. Then repeat new
   accounts and changed roles. Password changes made on the new site do not exist on the old one either.
4. Set the Ignored Build Step again (Task 13, step 12), so that Vercel does not build the old code.
5. Open a PR that reverts the merge. Merge it with green CI and Matt's approval. The old address works meanwhile, so there is no hurry.
6. Switch Netlify's builds for `main` and `staging` back on. Check: the next build succeeds, and the old address still works.
7. Decide with Matt about data entered on the new site. It is only in Neon, and there is no script to copy it back.

After the redirect: remove the redirect first, then do the same. More will have been entered on the new site by then, so ask Matt before
anything else.

To try the cutover again, unpause the project, bring the migration back with a PR that reverts the revert, and follow "Copying again".

## Final export

Before the Supabase projects are deleted. In Git Bash, one line at a time, for each project. `<folder>` is outside this repo.

```bash
read -rsp 'Supabase URL: ' SRC; echo
"/c/Program Files/PostgreSQL/18/bin/pg_dump" --format=custom --schema=public --schema=auth --file='<folder>/impact-prod.dump' "$SRC"
unset SRC
"/c/Program Files/PostgreSQL/18/bin/pg_restore" --file=/dev/null '<folder>/impact-prod.dump' && echo readable
```

The last line reads the whole file and prints `readable`. The file holds personal data and password hashes, so keep it encrypted, where
Matt agrees. It does not include Supabase's own settings or email templates.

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
