# Deployment runbook

How the portal is deployed, and how it moves from Netlify and Supabase to Vercel and Neon.
For the pipeline in plain language, see `docs/cicd-overview.md`.

## Until cutover

Since 2026-12-25 the Vercel project `impact-portal` and the Neon project `impact-portal-db` exist, for staging. Production there is empty.

| | Live today | After cutover |
|---|---|---|
| Production | `impact-portal-app.netlify.app`, database `impact-prod` | `impact-portal-app.vercel.app`, Neon branch `main` |
| Staging | `staging--impact-portal-app.netlify.app`, database `impact-dev` | `impact-portal-staging.vercel.app`, Neon branch `staging` |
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
3. Put the branch on staging: `git push --force origin <branch>:staging`. **Check in Vercel: a new deployment says `staging` and shows
   this commit.** If not, see "If staging does not show your commit". Otherwise Matt approves the wrong version.
4. Matt checks it there and approves.
5. If there is a migration that adds things: get Matt's approval for this production write, take a Neon snapshot, then apply it.
6. Merge, on Matt's approval for this PR. Merging deploys to production.
7. If there is a migration that removes things, apply it now, with the same approval and snapshot.
8. Reset staging: `git fetch origin && git push --force origin origin/main:staging`. Push `origin/main`, not your local `main`, which is
   usually behind. Check as in step 3.

**Bad deploy:** in Vercel, open the last good production deployment and use Instant Rollback. This changes the code only. The
database keeps its schema and data. **After a rollback, new merges do not go live until you promote a deployment.**

### If staging does not show your commit

Vercel may not build a commit it has already built, for example as a preview of the same branch or as Production. Give staging a commit of
its own, one line at a time. `<source>` is your branch, or `origin/main` when you reset staging:

```bash
git switch --detach <source>
git commit --allow-empty -m "chore: deploy staging"
git push --force origin HEAD:staging
git switch -
```

Check again that the new deployment says `staging`. Until the next reset, staging is one empty commit away from `main`, so the job
`Sync staging branch` fails after a merge. The reset repairs that.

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
6. In Neon, set the project default and the compute of `main` to 0.25 to 2 CU with scale-to-zero. Both start at a fixed 1 CU. Check: read the settings back.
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
    Push here before you push the commit to its own branch: Vercel ignores a commit it has already skipped.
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
    Sign in to Vercel in that window first: the address is still behind its login.
31. Check: the old password is refused for each of them.
32. Give the new passwords to Matt, outside this repo.
33. In `docs/quick-start-guide/quick-start-guide.html`, change the password on the access card to `Shared with your invite`,
    and commit.
34. Under Settings → Deployment Protection, add an exception for the staging address only.
35. Open the staging address in a private window. Check: it opens without a Vercel login.
36. Open the deployment's own generated `….vercel.app` address in a private window. Check: it asks for a Vercel login.

**Check, then ask Matt**

37. Go through "Checks on staging" below.
38. Try the final export now, for both Supabase projects. See "Final export". It is needed only after cutover, but a problem with
    permissions or versions must show up while there is time to solve it.
39. **GATE.** Give Matt the address and a short checklist. Wait for his sign-off.
40. Tell the testers to use the new staging address. What they enter on the old one after step 23 does not come across.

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

1. **GATE.** Get Matt's go-ahead to start. The production address is `impact-portal-app.vercel.app` (Matt, 2026-12-25), until the client
   chooses a domain. Ask whether that has happened.
2. Bring the branch up to date: `git fetch origin && git merge origin/main`.
3. Change `EMAIL_LOGO_URL` in `app/emails/_layout.tsx` to the new address, and commit.
4. Push to staging first. Wait until Vercel has started that build, then push to the PR:

   ```bash
   git push origin feat/vercel-neon-migration:vercel-staging
   git push origin feat/vercel-neon-migration
   ```

5. Check: CI is green, and staging shows this commit. If staging does not, use the commands in Task 13, step 27, then push to the PR
   again.
6. **GATE.** Matt looks at staging again, because the code changed since his sign-off.
7. Run the SQL in "Counting the live data". If there are real interns or submissions, stop, and agree with Matt a time when nobody uses
   the site.
8. On the Netlify app site, under Project configuration → Developer settings → Continuous deployment → Build settings, set Build status to
   **Stopped builds**. This covers the whole app site, staging included. Do not touch the prototype's Netlify site.
9. Look for build hooks on the Netlify app site, and remove them with Matt's OK. They do nothing while builds are stopped, but once
   builds are on again they ignore the `ignore` line in `netlify.toml`.
10. Check: the live site still answers.
11. In Vercel, check that the production address belongs to Production and is valid: it was reserved on 2026-12-25. Remove
    `impact-portal-sage.vercel.app`, which Vercel added by itself, or redirect it.
12. Set the Production variables as in Task 13, steps 17 to 19, with `--environment production`, the production address and the pooled
    URL of Neon's main branch. The secrets must be new ones, not staging's. For `SENTRY_DSN`, use the value the live site has today:
    Netlify's production settings, or Sentry's Client Keys. Without it, error reports stop.
13. Check: five variables for Production, and no database variable for Preview.

**Fill the production database**

14. **GATE.** Get Matt's approval for the production writes in steps 15 to 17.
15. Create the tables and access rules on Neon's main branch. See "Working on a remote database".
16. Check the access rules, then set the time limit for queries. See "Checking the access rules" and "Limiting how long a query may run".
17. In Neon, switch on the snapshot schedule and take a snapshot named `before-copy` with today's date. Check: it is in the list.
18. Do the dry run of the production copy. See "Copying the data". **Do not run `db:seed-prod`**: the copy would then refuse.
19. Tell the people who use the old site: **from now until the redirect in step 35, nothing entered there comes across.** Then run
    "Counting the live data" and keep the result.
20. **GATE.** Show Matt the output of the dry run. On his approval now, do the copy with `--apply`. Keep the output.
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
    staging address serves it. If there is none, see "If staging does not show your commit".
32. Delete the old branch: `git push origin --delete vercel-staging`.
33. Open the address of an ordinary preview, from any other branch, in a private window. Check: it asks for a Vercel login.
34. Run "Counting the live data" again. If it differs from step 19, stop: agree with Matt how to move what was added.
35. **GATE.** When Matt confirms that production is good, run "Counting the live data" once more, just before the redirect. Stop if it
    differs from step 19. Then redirect the old address. See "Redirecting the old address". This ends the simple rollback.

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

1. **On Netlify, set Build status back to Active builds** (Task 14, step 8). Until then, the live site cannot be fixed or updated.
2. Tell the people from step 19 that they can keep using the old site.
3. If the Ignored Build Step was already cleared, set it again (Task 13, step 12).
4. If the `staging` environment already tracks `staging`, point it back at `vercel-staging`.
5. If this was a retry after a rollback, pause the project. For the next attempt, follow "Trying the cutover again".
6. If it was the first attempt: once the copy has been applied, the next one follows "Copying again". Otherwise start again at Task 14,
   step 1.

## Redirecting the old address

The app site on Netlify is replaced by one that holds only a redirect. **Do this in an empty folder outside this repo.** In the repo folder,
`netlify deploy` would build and publish the new app on Netlify. In Git Bash, one line at a time:

```bash
mkdir /c/Projects/portal-redirect && cd /c/Projects/portal-redirect
printf '%s\n' '/* https://<production address>/:splat 302!' > _redirects
netlify deploy --no-build --dir . --site 6e071577-7adb-4cae-82d6-b2b2b66a47aa
netlify deploy --prod --no-build --dir . --site 6e071577-7adb-4cae-82d6-b2b2b66a47aa
```

- If `mkdir` or `cd` fails, stop: you are still in the old folder.
- The third line makes a draft and prints its address. Check: it leads to the new site. Only then run the last line, which replaces the live
  site.
- Check: `https://impact-portal-app.netlify.app/login` leads to the login page on the new address.
- This works while builds are stopped. Leave them stopped.
- **To undo it:** in Netlify, under Deploys, open the last deploy before the redirect and select **Publish deploy**.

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
V="$V" node -e 'const c=new (require("pg").Client)(process.env.V);c.connect().then(()=>c.query("SHOW statement_timeout")).then(r=>{console.log(r.rows[0].statement_timeout);return c.query("SELECT pg_sleep(25)")}).then(()=>console.log("not stopped"),e=>console.log(e.message)).finally(()=>c.end())'
unset V
```

`psql` does not work here: on Windows it cannot check Neon's certificate with `sslmode=verify-full`.

Expected: `20s`, then after 20 seconds `canceling statement due to statement timeout`. If it still shows `0`, the pooler is using older
connections: wait a few minutes and try again.

The scripts use the same login, so a migration that needs longer must start with `SET LOCAL statement_timeout = 0`. A new Neon branch
takes the limit over from its parent.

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
  intern. On 2026-12-23 neither old database had such an intern. To find them:
  `SELECT intern_id, count(*) FROM public.assessment_submissions WHERE type = 'exit-employer-survey' AND deleted_at IS NULL GROUP BY 1 HAVING count(*) > 1;`
  Show Matt which ones they are, and let him choose which to keep. Mark the others as deleted (`deleted_at`) in the old
  database, with his approval for that write, then start the copy again.
- Not copied: sessions, unused links, and attempt counters. Everyone signs in again. Send pending invites again.
- The output counts the accounts with a password but an unconfirmed email. They need a new link.
- An account with no creation or update date gets the time of the copy, and is counted. On 2026-12-25 `impact-dev` had three, all left
  over from automated tests.
- The script has only run against local databases so far. The first dry run is the first real test.

## Copying again

Production has no `--replace`, on purpose. If the copy must be done again, for example because something was entered on the old site after
it, follow these steps. After a rollback, start with "Trying the cutover again", which says when to use them.

1. Ask Matt what to do with anything already entered on the new site. The next step takes it out of the database.
2. **GATE.** With Matt's approval at that moment, restore Neon's main branch to the newest `before-copy` snapshot. Use a one-step restore.
   If nothing was copied since the last restore, skip this step and the next, and check that `auth.users` and `public.interns` are empty.
3. Go through "After restoring a Neon snapshot".
4. Go on from Task 14, step 2. Skip only what you have checked is still in place. Netlify's builds in particular may be on again.
   **Always take the new snapshot in step 17:** Neon can restore a snapshot in this way only once.

## After restoring a Neon snapshot

Do this before you trust the app or a script again.

1. Check that the endpoint id of the restored branch is still the one in `NEON_ENDPOINTS`. If it is not, stop every script, correct the
   list, and commit.
2. Take the pooled URL from Neon again and connect with it, as in "Limiting how long a query may run". Check: it connects and shows `20s`.
   If it shows `0`, set the limit again.
3. If the branch is **protected** in Neon, every login has a new password now. Set `DATABASE_POOL_URL` in Vercel again (Task 13, step 18,
   for the right environment) and deploy; during a cutover, the merge is that deploy. Vercel does not show the value it holds, so also do
   this when you are not sure.
4. Repeat "Checking the access rules".
5. If the app is running, sign in once.

Neon keeps the replaced data as a branch named `... (old)`. It holds personal data. Delete it when Matt agrees that nothing in it is needed.
**First look at its child branches.** After a restore of main, `staging` is probably one of them, and Neon then refuses to delete the old
branch. **Never delete `staging` to get round that:** it holds the testers' data. Leave the old branch, and ask Matt how to remove the data
in it.

## Rollback of the cutover

For use after the merge and before the redirect (Task 14, step 35). Netlify's last deploy and both Supabase projects are as they were, so
the old address works the whole time.

1. Tell people to use the old address.
2. Block the new site: in Vercel, Settings → General → **Pause Project**. Check: the new address shows an error. Otherwise people keep
   entering data there.
3. **Repeat on the old site, at once, any deactivation made on the new one.** Those people can still sign in there. Then repeat new
   accounts and changed roles. Password changes made on the new site do not exist on the old one either.
4. Set the Ignored Build Step again (Task 13, step 12), so that Vercel does not build the old code from `main`. A paused project builds
   nothing, staging included, but it may be resumed later.
5. Open a PR that reverts the merge. Merge it with green CI and Matt's approval. The old address works meanwhile, so there is no hurry.
6. On Netlify, set Build status back to **Active builds**. That starts no build, so use **Trigger deploy** for `main`. Check: the build
   succeeds, and the old address still works.
7. Reset staging: `git fetch origin && git push --force origin origin/main:staging`.
8. Decide with Matt about data entered on the new site. It is only in Neon, and there is no script to copy it back.

After the redirect: undo it first (see "Redirecting the old address"), then do the same. More will have been entered on the new
site by then, so ask Matt before anything else.

### Trying the cutover again

Bringing the migration back to `main` is itself the cutover, so it comes last.

1. Open a PR that reverts the revert. **Do not merge it.** Use this PR and its branch wherever Task 14 names the migration PR or
   `feat/vercel-neon-migration`.
2. Keep the project paused, and do steps 1 to 3 of "Copying again". The new site's database is then empty.
3. Only now, resume the project in Vercel: a paused project cannot build staging. Check: signing in on the new address is refused. With no
   accounts and no interns in the database, nobody can enter anything there.
4. Point the `staging` environment back at `vercel-staging`.
5. Go on with step 4 of "Copying again", through every gate of Task 14, with these differences:
   - In step 4, push to `vercel-staging` with `--force`: it may still hold the old branch.
   - **When Matt has approved staging (step 6), pause the project again, before the copy.** Otherwise the version that was rolled back
     serves real data on the new address, for as long as the approvals take. If staging must be built once more, resume for that build only,
     and only before the copy.
   - Resume the project after Matt's approval in step 25, just before the merge in step 27: a paused project does not build the merge.

## Final export

Twice for each Supabase project: a trial during Task 13, and the real one before the project is deleted. In Git Bash, one line at a time.
`<folder>` is outside this repo, and `<project>` is `impact-prod` or `impact-dev`: a second export with the same name replaces the first.
It only reads the database.

```bash
read -rsp 'Supabase URL: ' SRC; echo
"/c/Program Files/PostgreSQL/18/bin/pg_dump" --format=custom --schema=public --schema=auth --file='<folder>/<project>.dump' "$SRC"
unset SRC
"/c/Program Files/PostgreSQL/18/bin/pg_restore" --file=/dev/null '<folder>/<project>.dump' && echo readable
```

The last line reads the whole file and prints `readable`. Then check that the accounts and the assessments are in it:

```bash
"/c/Program Files/PostgreSQL/18/bin/pg_restore" --list '<folder>/<project>.dump' | grep -E 'TABLE DATA (auth users|public assessment_submissions) '
```

Expected: two lines. If `pg_dump` stops on a table in `auth` that it may not read, note which one and tell Matt. The accounts are in
`auth.users` and `auth.identities`. Export those two in a second file, with `--table=auth.users --table=auth.identities` instead of both
`--schema` options, and leave `--schema=auth` out of the first.

After the trial, delete the files, or keep them where Matt agrees. The trial does not replace the real export: later changes are missing.

The file holds personal data and password hashes, so keep it encrypted, where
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
