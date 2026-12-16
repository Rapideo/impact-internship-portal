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
# 1. Only when the UI has changed: re-capture from staging.
npx tsx docs/role-guides/capture.ts

# 2. Render the PDFs from the committed screenshots (no live environment needed).
npx tsx docs/role-guides/render.ts            # all three
npx tsx docs/role-guides/render.ts employer   # or one: intern | employer | admin
```

`render.ts` exits non-zero if an image is missing or a page overflows, since either
ships a broken PDF. Each `.page` section is one printed page; if one overflows, shorten
a screenshot (`style="height: …in"`) or trim copy.

## Notes

- Screenshots come from **staging (impact-dev)** and its demo data, never production.
  `capture.ts` signs in as the demo admin and demo employer and confirms one demo
  intern's identity on the chooser. It submits nothing.
- **Settings → Users and Settings → Program Info are deliberately not captured.** On
  staging those pages show real people's email addresses and contact details, and this
  repository is public.
- The portal address printed in all three guides is `impact-portal-app.netlify.app`. If
  the portal moves to its own domain, search-and-replace it in the three HTML files and
  re-render.
- The guides say "your Equus program contact" and leave write-in lines for names and
  numbers, because the program's contact details are not settled in the portal yet.
