# Deployment and CI/CD overview

How code gets from a developer's laptop to the live portal, for readers who are new to this kind of setup. The commands are in
`docs/deployment.md`.

> **Short version:** open a PR, robots test it, Matt checks it on staging, merge to `main`, and it goes live by itself. The
> pipeline ships **code**. It never touches the **database**: a person applies table changes, access rules and starting data.

> **Until cutover:** this page describes the new setup on Vercel and Neon, which does not exist yet (2026-12-23). The live site
> still runs on Netlify and Supabase. Its version of this page is on `main`: `git fetch origin`, then `git show origin/main:docs/cicd-overview.md`.

## Who does what

| System | Role | Think of it as |
| --- | --- | --- |
| **GitHub** (`Rapideo/impact-internship-portal`) | Holds the code, starts everything | The filing cabinet |
| **GitHub Actions** | **CI**: tests every change | The quality inspector |
| **Vercel** (project `impact-portal`) | **CD**: builds and hosts the app | The publisher |
| **Neon** | The Postgres database, including the login accounts | The records room |

**CI = Continuous Integration**: test every change automatically. **CD = Continuous Deployment**: ship what passes. Sign-in is part
of the app itself, not a separate service.

## The environments

| Environment | Where it runs | Database | Used for |
| --- | --- | --- | --- |
| **Local** | `npm run dev` on your machine | Postgres on your machine | Coding |
| **CI** | GitHub Actions | A throwaway Postgres | Automated tests |
| **Preview** | Vercel, one per branch, needs a Vercel login | **None** | Proving that the build passes |
| **Staging** | Vercel, address set at Task 13 | Neon branch `staging` | Checking a change before it goes live |
| **Production** | Vercel, address set at Task 14 | Neon branch `main` | Real users |

**Previews do not show the app.** They have no database on purpose, so that an unreviewed branch can never reach real data.
Without one, the app does not start. Use staging to look at a change.

## Step by step

1. **Branch.** `git checkout -b feat/my-change`. Never commit to `main`.
2. **Commit.** Git hooks tidy the changed files and check the message style.
3. **Open a PR.** CI runs five jobs: sanity checks, lint and typecheck (with a full build), unit tests, database tests, and browser
   tests. The PR cannot merge until CI passes.
4. **Put it on staging.** Vercel does not do this by itself:
   `git push --force origin <branch>:staging`. Check in Vercel that a new `staging` deployment shows your commit. If the change needs a database change, apply that to staging first.
5. **Matt checks staging and approves.** Passing tests show that the code is correct, not that the change is right.
6. **Merge**, with "Squash and merge". Vercel builds `main` and puts it live. There is no further button to press, so **merging is
   the release**.
7. **Reset staging**: `git fetch origin && git push --force origin origin/main:staging`.

## What is automatic, and what is not

| Action | Automatic? | Who |
| --- | --- | --- |
| Run tests on a PR | Yes | GitHub Actions |
| Build a preview | Yes | Vercel |
| Put merged code live | Yes | Vercel |
| Move `staging` along with `main` after a merge | Yes, unless a branch is parked there | GitHub Actions |
| Put a branch on staging | **No** | A person |
| Change database tables (`npm run db:migrate`) | **No** | A person, per environment |
| Change access rules (`npm run db:apply-policies`) | **No** | A person, per environment |
| Create the first accounts (`npm run admin:create`) | **No** | A person |
| Set variables and secrets | **No** | A person, in Vercel |

If a release needs a new column, add it to production before the code that uses it goes live. Otherwise the live app breaks. Remove
old columns only afterwards.

The database scripts check which database they are given and refuse any they do not know. See `db/environments.ts`.

## Where settings live

- **On your machine:** `.env.local` for the app, `.env.test.local` for the local database. Git ignores both. Never put a staging or
  production database address in either.
- **In Vercel:** variables per environment, with different secrets for staging and production. A change needs a new deploy.
- **In the portal:** the program name and contact details, under Settings.

## Undoing a bad deploy

In Vercel, open the last good production deployment and choose **Instant Rollback**. It takes effect at once, without a new build.
**After a rollback, new merges do not go live until you promote a deployment.**

This brings back old code, not old data. To recover data, use a Neon snapshot, with Matt's approval.

## Rules the pipeline enforces

- **Conventional Commits:** subject at most 72 characters, body lines at most 100.
- **`main` is protected:** no direct pushes, squash merges only, CI required.
- **Branch names** (a habit, not enforced): `feat/`, `fix/`, `chore/`, `docs/`, `test/`, `refactor/`.

## Words

- **Build:** turning the source code into the running site. **Deploy:** putting a build online.
- **Environment:** one copy of the site, with its own settings and database.
- **Migration:** a numbered change to the database tables.
- **RLS (Row-Level Security):** database rules about which rows a person may read or change. The portal uses them for what employers
  save.
- **Seed:** starting data for an empty database.
- **Snapshot:** a saved copy of the database to go back to.
