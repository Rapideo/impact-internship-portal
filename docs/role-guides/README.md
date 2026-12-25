# Role quick-start guides

Three branded PDFs for the people who use the live portal, one per audience. They
share the look of the app (navy/cyan/green tokens, Archivo Black + IBM Plex).

| PDF | For | Pages |
| --- | --- | --- |
| `Equus-Portal-Intern-Quick-Start.pdf` | Interns — a two-page handout to give out with the ID card | 2 |
| `Equus-Portal-Employer-Quick-Start.pdf` | The sign-in contact at a partner employer | 7 |
| `Equus-Portal-Admin-Quick-Start.pdf` | Equus program staff | 10 |

These are for **production** use. The older `docs/quick-start-guide/` is a different
document: a testing guide for the program team that points at staging.

## Files

| File | Purpose |
| --- | --- |
| `intern-guide.html`, `employer-guide.html`, `admin-guide.html` | Sources. Edit copy and layout here. |
| `guide.css` | Shared stylesheet for all three. |
| `screenshots/` | App screenshots captured from staging, embedded by the HTML. |
| `capture.ts` | Playwright script that (re)captures the screenshots from staging. |
| `render.ts` | Playwright script that renders the HTML to the PDFs (US Letter + footer). |

## Regenerate

Both scripts run with the repo's existing Playwright + Chromium.

```bash
# 1. Only when the UI has changed: re-capture from staging. Always name the site: the default is
#    staging of the old system, and the default passwords are the old, published ones.
#    Run one line at a time, so that the passwords stay out of the shell history.
read -rsp 'Demo admin password: ' P; echo
read -rsp 'Demo employer password: ' E; echo
BASE_URL='<staging address, set at Task 13>' ADMIN_PASSWORD="$P" EMPLOYER_PASSWORD="$E" npx tsx docs/role-guides/capture.ts
unset P E

# 2. Render the PDFs from the committed screenshots (no live environment needed).
npx tsx docs/role-guides/render.ts            # all three
npx tsx docs/role-guides/render.ts employer   # or one: intern | employer | admin
```

`render.ts` exits non-zero if an image is missing or a page overflows, since either
ships a broken PDF. Each `.page` section is one printed page; if one overflows, shorten
a screenshot (`style="height: …in"`) or trim copy.

## Notes

- Screenshots come from **staging** and its demo data, never production.
  `capture.ts` signs in as the demo admin and demo employer and confirms one demo
  intern's identity on the chooser. It submits nothing.
- **Settings → Users and Settings → Program Info are deliberately not captured.** On
  staging those pages show real people's email addresses and contact details, and this
  repository is public.
- The portal address printed in all three guides is `impact-portal-app.netlify.app`, the live
  site until cutover.
- The guides say "your Equus program contact" and leave write-in lines for names and
  numbers, because the program's contact details are not settled in the portal yet.

## To redo after the move to Vercel (Task 15)

The PDFs describe the live site and stay right for it until cutover. One sentence in `admin-guide.html` is
already new (creating an account: 12 characters, and the link to copy and send). **Do not render the
admin guide before cutover**, or it will describe a screen that is not live yet.

- [ ] The portal address in all three HTML files.
- [ ] Admin and employer: links no longer need "the same browser". They work once, in any browser.
      Invite links last 7 days, reset links 1 hour.
- [ ] Admin: a role change takes effect at once, not at the next sign-in.
- [ ] Admin: a lost password is now fixed with Settings → Users → Manage → **Create reset link**.
- [ ] Admin: what to do "when an email doesn't arrive". Without an email provider, the portal shows a link to
      copy and send. Whoever has that link can set the password, so send it only to its owner.
- [ ] Employer: how an invite or a new password arrives, and 12 characters or more.
- [ ] Screenshots: the forgot-password page and creating a user. Check the others.
- [ ] The default `BASE_URL` and passwords in `capture.ts`.
- [ ] Page counts in the table above, then `render.ts`.
