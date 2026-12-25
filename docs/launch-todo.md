# Launch To-Do

What is still open for the portal. The live site is `impact-portal-app.netlify.app`, on Netlify and Supabase, since 2026-05-26.
The code on this branch moves it to Vercel and Neon. For how to run things, see `docs/deployment.md` and `CLAUDE.md`. Closed items
further down describe the system as it was at the time.

## Move to Vercel, Neon and Better Auth

Plan: `docs/superpowers/plans/2026-12-22-vercel-neon-migration.md`. Runbook: `docs/deployment.md`.

- [ ] **Build staging on Vercel** (Task 13). Needs Matt's go-ahead: it creates paid resources.
- [ ] **Replace the published staging password** (Task 13). The password of the shared demo admin is printed in the Quick Start guide
      and is the default in the capture scripts, all public. The demo employer uses the same one. Replace it on the new staging before
      its address opens to anyone without a Vercel login.
- [ ] **Try the final export early** (Task 13): `pg_dump` of both Supabase projects, accounts included. Nobody has tried it yet, and the
      projects are deleted later on the strength of it.
- [x] **Decide the production address.** `impact-portal-app.vercel.app` for now (Matt, 2026-12-25), reserved in Vercel.
- [ ] **Add the client's own domain** once they choose one. It changes `APP_URL`, the logo in emails, and the guides.
- [ ] **Production cutover** (Task 14). Needs Matt's go-ahead.
- [ ] **Update and re-render the guides** (Task 15). Their READMEs list what is out of date.
- [ ] **Clean up 30 days after cutover** (Task 15). First check that nothing was added to `impact-prod` after the copy, and
      take a final export of both Supabase projects. Store it where Matt agrees (never in this repo) and check that it opens. Then,
      with Matt's separate approval for each, delete the Netlify app site, `impact-dev` and `impact-prod`. Then remove `keepalive.yml`,
      `netlify.toml`, `supabase/templates/`, the Supabase entries in `.mcp.json`, and the copy script. The prototype's Netlify site stays.

## Client punchlist 9.11.26 (Koehler Partners / IMPACT program team)

The client's list, received 2026-09-11; the original file lives outside this public repo
(`client-docs/` in this repo — **gitignored**, moved in-tree 2026-09-22). Status is tracked here.

| # | Item | Status |
|---|---|---|
| 1 | Make the "Good Morning" greeting dynamic | Done (time-of-day greeting on admin home) |
| 2 | Rename "Entry Assessment Barriers" → "Internship Participation Factors" | Done — #138/#139/#140 |
| 3 | Add Start Date / End Date to the Intern Profile | Done — #156 (2026-09-14). Both dates were captured on create and *displayed* on the record since SP2; the gap was that they were locked with identity. Now editable on the record (End ≥ Start rule; Intern ID not re-issued) |
| 4 | Replace First Initial / Last Name with a unique ID | Done — #143/#144/#150 (Intern ID `IMP-YY-NNNN`) |
| 5 | Add the ability to delete users | Done — #157 (2026-09-14). **Deactivate-first** (Matt, 2026-09-14): Delete appears on the user page only once the account is deactivated; confirm modal; hard-deletes the auth user (profiles cascade, submissions keep their rows with attribution cleared) |
| 6 | Add Start Date / End Date to Cohort | Closed 2026-09-21 — already built since SP2 (cohort create + edit require both; cohort detail and both employer views show them). Confirmed with the client: in place, no issue, no change needed |
| 7 | Replace the logo with the Equus logo | Done — #154 |
| 8 | Update colours to Equus green (replace the yellow) | Done — #154 |
| — | "Review KP feedback for add items" | Parsed 2026-09-14 into 17 candidates (Save/Submit modal copy mismatch is the cheap headline; outcome-status model and employer-transfer history need KP definitions first) — see the "KP July 2026 feedback" section below |

## KP July 2026 feedback — to-do candidates (triaged 2026-09-14)

Seventeen candidates parsed from the July tester feedback (meeting notes, two testers' logs);
the full inventory with source citations is `TRIAGE_KP_Feedback_ToDo_Candidates_2026-09-14.md`
next to the client files. Already addressed: Intern ID, participation-factor values, logo.
Already tracked: Whitaker display bug, favicon, survey "barriers" copy. Ordered by value:

**No client decision needed**
- [x] **Save/Submit copy mismatch** — done 2026-09-14 (#158). **"Submit" is the word** (Matt's
      call): the competency modal now mirrors the button (`"${submitLabel}?"` / Submit), the
      employer competency + both exit-survey forms say Submit, and the post-submit toasts say
      "submitted". The modal body still states that admin/employer submissions stay editable.
- [ ] **Saving/Submitting state + disabled button while in flight (M)** — the reported "lag"
      with no feedback; also closes the double-submit risk.
- [ ] **"Editable" vs "one-time, locked" badge on assessment list/detail (S/M)** — admin forms
      stay editable, intern self-assessments never are; nothing shows which after the fact.
- [ ] **Unsaved-changes warning on long forms (S/M).**
- [x] **One-line instruction above the Participation Factors checklist** — done 2026-09-14 (#160):
      "Check each factor that applied… Leave a factor unchecked if it did not apply." Settings →
      Participation Factors subtitle says the same.
- [x] **"Not yet tracked" pill tooltip** — done 2026-09-14 (#160): hover title on both the admin
      and employer interns lists (non-visual).
- [x] **Assessment Phases copy** — done 2026-09-14 (#160): Settings → Assessment Phases subtitle
      says the phase is chosen by hand per competency assessment; nothing moves interns
      automatically.
- [ ] **Required-field marker before submit + clearer question-vs-answer styling (S/M)** —
      the prompt is already non-editable; the confusion is visual.
- [ ] **In-app Help (S/M as a nav link to the rendered Quick Start guide; L as a real section)**
      + a "how it connects" explainer (Program → Employer → Cohort → Intern → Assessment →
      Phase → Factor) and the answer to "does editing Settings change submitted assessments?"
      (no — answers are a jsonb snapshot at submission).
- [ ] **Page 8 of the testing guide is unclear** — bundle with the guide regen; need someone to
      say what page 8 is.

**Needs a KP decision first**
- [ ] **Outcome / intern-status model (L)** — On Hold, Not Yet Placed, Waiting for
      Requalification, active/paused/ineligible/exited; today outcomes are two booleans. KP has
      not yet defined what 90D means or which states they want.
- [ ] **Employer / role transfer with history (L)** — `interns.cohort_id` is a single FK, no
      history, and submissions carry no employer/cohort/role snapshot. Needs their rules.
- [ ] **Participation-factor change history** — none today (re-editing overwrites). Ask if it
      matters.
- [ ] **Autosave / drafts for long forms (L)** — never for the one-shot intern forms.
- [ ] **Employer-to-employer connection / monthly check-in** — in-platform or a program process?

## Tester round on staging (autumn 2026) — status as of 2026-12-01

After the Equus rename closed (2026-09-22), Matt sent the program team the staging
link (`staging--impact-portal-app.netlify.app`) with the Quick Start PDF
(`docs/quick-start-guide/Equus-Portal-Quick-Start-Guide.pdf`). Everyone looked at
it. Feedback so far is light and positive — testers were impressed — and **no new
defects or change requests have come out of the round**. Anything that does arrive
goes in the KP-feedback section above.

## Coming up (Dec 2026 – Jan 2027) — not yet specced

- [ ] **Training PDFs** for the program team / employers.
- [ ] **Video library on the site**, fed by a corpus of videos produced with Primer
      (Rapideo's own tool). Needs a brainstorm → spec pass first: where the library
      lives (public, admin, employer?), where the files are hosted, and who curates it.

## Before real team / employer use

- [ ] **Email provider and sending domain.** Matt's decision, open since 2026-12-01: whether to buy a domain, and whether to use
      Resend. An earlier note ruled Resend out; on 2026-09-22 Matt proposed it himself. Do not set anything up before he decides.
      - The new portal works without email: the admin gets a link to copy and send, and the forgot-password page says to contact the
        administrator.
      - To switch email on: a sending domain with DNS records, then `RESEND_API_KEY` and `RESEND_FROM` in Vercel, and a new deploy.
        The code uses Resend; another provider needs a change in `app/lib/email.server.ts`. Supabase SMTP is no longer needed.
      - #182 (`resend` 4 to 6) waits for the same decision.
- [x] **Branded email templates**: pasted into both Supabase projects 2026-09-22 and again 2026-12-01 (#178), for the live site. The
      new portal sends its own emails from `app/emails/`, with the program name from Settings. **Do not paste that output into
      Supabase any more.** `supabase/templates/` records what the live projects use.
- [ ] **Real program data.** Enter employers / cohorts / roles / interns via the
      admin UI (by design these are not seeded — `db:seed-prod` only loads
      program-wide reference data). prod is empty until the team does this.

- [ ] **Real contact details on `program_info`.** Both environments still carry the
      seeded placeholders: an email address on the old domain and `(317) 555-0100`
      (the reserved fictional 555-01xx block). Testers see these on Settings →
      Program Info. Editable in the admin UI, no deploy needed. The email may
      wait for the sending domain; the phone does not.

## Closed 2026-09-22 — auth defects found during the Equus rename

Neither was a branding problem; both were found while verifying the rename.

- [x] **Supabase redirect allow-list was empty on impact-dev.** A staging reset mail
      arrived pointing at `http://localhost:3000` — the Supabase scaffold default, and
      not even a port this app uses. **Supabase silently DISCARDS a `redirectTo` that is
      not on the allow list and substitutes the Site URL, with no error anywhere.**
      Fixed in the dashboard: Site URL `https://staging--impact-portal-app.netlify.app`
      plus wildcard entries for staging, `localhost:5173` and deploy previews.
      impact-prod was already configured correctly (2026-05-26) and was never affected.
      `docs/deployment.md` §3 had documented this failure mode before it happened — it
      was an execution gap, not a knowledge gap.
- [x] **Password reset was broken in EVERY environment since it was built** (#163).
      `_public.auth.forgot.tsx` built a `Headers`, handed it to the Supabase client, then
      returned a bare `{ sent: true }` — dropping it. `@supabase/ssr` runs the PKCE flow,
      so `resetPasswordForEmail()` writes the **code verifier** cookie through the cookie
      adapter into exactly those headers; no cookie meant `exchangeCodeForSession()` in
      `/auth/callback` failed and the user was bounced to `/login` with no explanation.
      Now `data({ sent: true }, { headers })`.
      **Rule: any action that calls a Supabase auth method and RETURNS DATA — rather than
      `throw redirect(..., { headers })` — must return the headers.**
      `/login` now also renders the query-string notices four routes were already sending
      and nothing displayed (`link-invalid`, `no-employer`, `employer-missing`, `reset=ok`),
      which is what made this expensive to diagnose.
- [x] **Dev-only features were gated on runtime `process.env.NODE_ENV`** (#165). Netlify
      builds with `NODE_ENV=production` but serves from a Lambda where it is **unset**, so
      `routes.ts` (build time) correctly left `/dev/reseed` unregistered while the Danger
      Zone card (runtime) rendered on staging and prod — a red destructive button whose
      target 404s. All dev-only gates now use `import.meta.env.DEV`, which Vite substitutes
      at build time. Guarded by `tests/guards/dev-only-gating.test.ts`.

## SP6 launch-plan phases still open

- [x] **Reports (Phase C).** Admin + employer reports dashboards built — KPI
      tiles, bars, gauges, meters, and an activity trend, with employer/cohort
      scope filtering. Outcome denominator = all in-scope interns (v1 rule).
      Stakeholder input on *which* metrics matter most can still refine it.
- [x] **Sentry (Phase E).** DSN set on the production context + `handleError`
      wired (`createSentryHandleError`) so loader/action/render errors are
      captured — `Sentry.init()` alone didn't do that. Active on prod after
      deploy. Optional follow-ups: client-side browser errors, source-map upload
      for readable stack traces, and request tracing via `wrapSentryHandleRequest`.
- [x] **Admin invite → accept E2E test (Phase F.2).** Done on the migration branch: `tests/e2e/admin-invite-accept.spec.ts` creates
      the invite as an admin and opens the link in another browser.

## Hardening / cleanup

- [x] **Stop impact-prod auto-pausing (free tier).** Done 2026-09-11 — the Supabase org
      moved to **Pro** (both projects), which does not auto-pause. Kept for the record: on the
      free tier prod paused after ~7 idle days and went fully down on 2026-06-08 — paused =
      `<ref>.supabase.co` drops from DNS, every login returns "Invalid email or password",
      password reset silently no-ops; keyless `curl <ref>.supabase.co` → "Could not resolve
      host" when paused, HTTP 401 when live. The keep-alive cron below is now belt-and-braces.
- [x] **Keep-alive cron**: no longer needed. Both projects are on Pro, which does not pause, and they are retired after cutover.
      `keepalive.yml` goes with them.
- [ ] **`#77` Separate database logins.** Partly done on the migration branch: employer writes now really run under the access rules,
      because `withUserDb` switches to the `authenticated` role. Still true: `db` and `dbService` use one login, which bypasses RLS,
      so employer reads and all admin work are limited only by the queries. To finish, **do not just change the variables**: `db` also
      serves sign-in, admin work and employer reads, which would break under a restricted login. Move those to `withUserDb` or another
      login first.
- [ ] **Remove the bootstrap test admin** if no longer needed — impact-prod has two
      admin accounts for the same person, one of them from the bootstrap. The copy brings both across. Easiest after cutover, in
      Settings → Users.
- [x] **Runbook for setting up production**: now in `docs/deployment.md`. The new production database gets its data from the copy, so
      `db:seed-prod` is not part of it.

## Deferred by stakeholder (revisit later)

- [x] **Netlify manual-publish gate**: dropped with the move to Vercel. The staging rule is the gate.
- [x] **Post-mortem.** Done 2026-08-02 (PR #135) — `docs/case-study-2026-08-02.md`
      plus a standalone `docs/case-study-2026-08-02.html`. Covers the full arc
      (prototype 2026-04-16 → launch and hardening 2026-06-19) with figures
      verified from git history. Central finding: fidelity came from promoting
      the prototype to *literal specification* (SP7), not from careful work.
      Top recommendation is a reorder — SP7's Phase A/B (tokens, then primitives
      against a dev-only demo route, gated on sign-off) becomes SP1's Phase A/B.
      §8 records what the process missed; §9 is the revised playbook.

## Follow-ups from the Intern ID rebuild (2026-09-11/12)

- [x] **Regenerate the Quick Start & Testing Guide** — done 2026-09-13 (#151): copy for the
      Intern ID and participation factors, all 18 screenshots recaptured from staging, PDF re-rendered.
- [x] **Recover pre-2026-09-11 impact-dev data** — done 2026-09-13 via Database → Backups →
      **Restore to new project** (clone of the 11 Sep 08:46Z backup), then lifted the 12
      human-entered `assessment_submissions` (Whitaker ×4, Test1 ×2, Castillo ×3, Davenport,
      Thornton, Dorsey) and the 10 missing `profiles` rows into impact-dev; clone deleted.
      Runbook now in CLAUDE.md (Supabase → Backups).
- [x] **Whitaker "data-loss" report — ROOT-CAUSED 2026-09-14 (#159): test pollution, not a
      display bug.** `tests/lib/assessment-submissions.server.test.ts` (unit project, since
      2026-05-13) ran `DELETE FROM assessment_submissions WHERE intern_id = <Whitaker>` in a
      `beforeEach` and inserted two `'Phase 1'`/one-answer fixture rows — against impact-dev, on
      every `npm test`, because `tests/setup.ts` loads `.env.local`. The "blank form" the tester
      opened in July was one of those fixture rows; her two July-8 submissions were intact and
      render fully (verified 2026-09-14). The file now lives under `tests/rls/` (guarded), the
      guard also checks `DATABASE_POOL_URL`/`DATABASE_SERVICE_URL`, and a unit-project tripwire
      (`tests/guards/`) fails if any unit test opens a raw SQL client or carries a destructive
      SQL literal. Whitaker's July rows were re-inserted from the 09-13 recovery JSON (kept with
      the client files). Left over: the `phase` column still mixes free text and UUIDs (a migration; low value). The
      raw-UUID display is fixed in #160 (`phaseDisplayLabel`: label → legacy text as-is →
      "Phase removed" for a dangling id → "—").
- [x] **`db:seed` profile-restore ordering**: fixed on the migration branch. The seed keeps every account with its role and employer,
      and changes nothing if it fails. (In September it locked out demo employers whose employer existed only in the demo data.)
- [x] **Remove the `[chooser:*]` step-timing logs** (#147) — done 2026-09-14 (#153). (The staging
      Sentry vars from the incident reproduction were unset 2026-09-13.)
- [ ] **Intern ID re-issue path** (spec D6 follow-up) — only if the program ever asks.

## Follow-ups from the Equus rebrand (2026-09-14, punchlist 9.11 items 7–8)

- [x] **Regenerate the Quick Start & Testing Guide** — done 2026-09-22 (#166). Its private
      `--gold: #ffd71f` token became `--green #73af2f`; the hand-built `IM/P/ACT` cover wordmark
      became the real reversed Equus mark (copied into the guide folder); body copy that said
      "things to be aware of are in gold" now says green; all 18 screenshots recaptured from
      staging. PDF is now `Equus-Portal-Quick-Start-Guide.pdf` — the IMPACT-named file was
      deleted so it cannot be handed out by mistake.
- [x] **Official reversed (white) Equus logo** — asked 2026-09-15; Equus has none. Our derived
      `public/logo-reverse.svg` (wordmark + tagline white, green "E" kept) is the logo. Closed
      2026-09-21.
- [ ] **Favicon** — there has never been one. The green "E" from the Equus mark would do; the
      SVG's paths are grouped, so it needs a small extraction, not a crop.
- [ ] **`--success` vs `--green`** — two greens now sit side by side (pass pills / 90-day rail vs
      the accent). Deliberately left distinct; revisit if the program team finds them confusing.
- [x] **Email templates** (`app/emails/`) — done 2026-09-22 (#163). The text masthead is now the
      Equus logo on the navy-deep band with the green accent rule beneath, and the IMPACT wording
      is gone from the layout, the invite body and both subject lines. Installed in Supabase the
      same day (see "Branded email templates" above).

- [x] **Survey copy still says "barriers"** (`pf-barriers`, `pf-barriers-detail`, `ees-barriers`)
      — note sent 2026-09-15; **client approved the current wording as-is for now** (2026-09-21).
      Reopen only if they send new wording.

## Tooling / developer experience

Ideas from the launch (2026-05-26). Items about Netlify and the Supabase CLI were dropped with the migration.

- [x] **Supabase MCP** — done 2026-09-11 (`.mcp.json`, PR #141): `supabase-dev`
      writable, `supabase-prod` `read_only=true` (OAuth `database:read` only, no
      `apply_migration`, read-only transactions). See CLAUDE.md → Supabase.
- [x] **Dependency refresh + Dependabot tuning** — 2026-12-01. Merged #176, #179
      (React Router 7.15→7.18, Vite 6.4.6), #183 (lint-staged 17) and #180
      (vite-tsconfig-paths 6). Closed the lone majors that failed CI (#171 React
      Router serve 8, #173 Vite 8, #181 ESLint 10) and added those families to the
      ignore list (#177, #184). **Held: #182 `resend` 4→6**, pending the domain /
      Resend decision.
- [ ] **`@sentry/vite-plugin`** (dev dep) — upload source maps at build so
      Sentry shows real code, not minified stack traces (needs
      `SENTRY_AUTH_TOKEN`). This is the "readable stack traces" Sentry follow-up.
- [ ] **Nice-to-have:** `@lhci/cli` (Lighthouse CI perf budgets in CI), `act`
      (run GitHub Actions workflows locally).

## Intentionally NOT doing

- The `.kpi-card__delta` color-contrast a11y finding is **left as-is** by
  stakeholder decision (no visual design changes for accessibility). The axe
  spec stays in baseline/log-only mode for the same reason.
