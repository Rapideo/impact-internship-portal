# Quick Start & Testing Guide

A branded, ~10-page onboarding PDF for the program team, styled to match the app
(navy/cyan/green tokens, Archivo Black + IBM Plex). The deliverable is
**`Equus-Portal-Quick-Start-Guide.pdf`**.

## Files

| File | Purpose |
| --- | --- |
| `Equus-Portal-Quick-Start-Guide.pdf` | The deliverable. Open / print / share this. |
| `quick-start-guide.html` | Source document (edit copy + layout here). |
| `screenshots/` | App screenshots captured from staging, embedded by the HTML. |
| `capture.ts` | Playwright script that logs into staging and (re)captures the screenshots. |
| `render.ts` | Playwright script that renders the HTML to the PDF (US Letter + footer). |

## Regenerate

Both scripts run with the repo's existing Playwright + Chromium — no extra deps.

```bash
# 1. (Only if you want fresh screenshots) re-capture from a populated env.
#    Always name the site. The default is staging of the old system.
#    The demo password comes from ADMIN_PASSWORD; its default is the old, published one.
#    Run one line at a time, so that the password stays out of the shell history.
read -rsp 'Demo admin password: ' P; echo
BASE_URL='<staging address, set at Task 13>' ADMIN_PASSWORD="$P" npx tsx docs/quick-start-guide/capture.ts
unset P

# 2. Render the PDF (uses the committed screenshots — no live env required).
npx tsx docs/quick-start-guide/render.ts
```

Editing copy or layout only needs step 2; the committed screenshots make the PDF
reproducible offline.

## Notes

- Screenshots come from **staging** and its demo data, never from production.
- **Screenshots show fictional accounts only.** `capture.ts` swaps the Users table for
  demo rows and refuses any shot that shows an address outside `example.com`. Don't bypass that check. `ONLY=users-list` recaptures one shot.
- The "Test URL" on page 2 is intentionally a placeholder ("Shared with your
  invite"). Keep it out of this public repo.

## To redo after the move to Vercel (Tasks 13 and 15)

The PDF still describes the live site. Nothing here has been re-rendered for the new one.

- [ ] **The demo password on page 2.** It is public. Replace it with "Shared with your invite" as soon as the account has a new one.
      Never print or commit the new one, and remove the default in `capture.ts`.
- [ ] The default `BASE_URL` in `capture.ts`.
- [ ] "Role changes take effect at the next sign-in": they now apply at once.
- [ ] The note about limited email: without an email provider, the portal shows the admin a link to copy and send.
- [ ] Anything about setting a password: 12 characters or more.
- [ ] Screenshots of screens that changed (Settings → Users, an employer's page), then `render.ts`.
