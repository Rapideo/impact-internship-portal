# IMPACT Internship Assessment Portal

Web app for the IMPACT internship program (shown to users as the Equus Portal). See `PRD.md` for the original requirements and
`docs/superpowers/specs/` for the designs.

> **Moving hosts.** This code runs on Vercel, Neon and Better Auth. Until cutover, the live site still runs older code on Netlify and
> Supabase. See `docs/deployment.md`.

## Repo layout

- `app/`: the React Router 7 app
- `db/`: Drizzle schema, migrations, access rules, seeds
- `scripts/`: local database, accounts, data copy
- `tests/`: Vitest unit, component and database tests; Playwright browser tests
- `docs/`: specs, plans, guides, deployment
- `Prototypes/impact-prototype.zip`: snapshot of the original prototype, which lives in `Rapideo/impact-prototype`

## Local development

Windows, in Git Bash. Needs Node 22 and PostgreSQL 18 (or `PG_BIN` set to its `bin` folder).

```bash
npm install
cp -n .env.example .env.local                # new checkout only; see below
npm run db:local:start                       # private Postgres on 127.0.0.1:5434
set -a; source .env.test.local; set +a       # use that database in this shell
npm run db:migrate
npm run db:apply-policies
npm run admin:create -- --email=admin@example.com --password=DevPassword123!
npm run admin:create -- --email=employer1@example.com --password=DevPassword123!
npm run db:seed                              # after the accounts: it gives them their roles
npm run dev                                  # http://localhost:5173
```

In a new `.env.local`, set `SESSION_SECRET` and `BETTER_AUTH_SECRET`. Leave the `RESEND_...` lines commented out, or the app thinks email is
on and tries to send.

`npm run dev` uses the database in `.env.local` unless the shell has another, and refuses one that is not local: it starts,
but every page is an error that says why. Source `.env.test.local` first, every time.

`npm run db:seed` wipes the data and runs on a local database only. `npm run db:seed:demo` adds enough made-up data to fill the reports. `npm run db:local:stop` stops the database.

## Tests

```bash
npm run lint
npm run typecheck
npm test          # unit and component tests, no database
npm run test:rls  # access rules, sign-in and accounts, on the local database
npm run test:e2e  # Playwright, on the local database, with its own server
```

The database tests refuse any database that is not local.

## Deployment

After cutover, merging to `main` deploys to production on Vercel. Database changes are applied by hand. See
`docs/deployment.md` and `docs/cicd-overview.md`.
