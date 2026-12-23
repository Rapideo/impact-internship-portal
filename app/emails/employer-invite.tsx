// Branded invite email, for employers and admins. Plain string builder (no JSX) — see
// `_layout.tsx` for the rationale on inline hex literals. Sent by
// app/lib/account-links.server.ts; the older wording pasted into the live Supabase
// projects is kept in supabase/templates/ and is no longer rendered from here.

import { emailLayout, escapeHtml } from './_layout';

export interface EmployerInviteArgs {
  /** Null for an admin, who belongs to no employer. */
  employerName: string | null;
  acceptUrl: string;
  programName: string;
}

export interface RenderedEmail {
  subject: string;
  html: string;
  text: string;
}

export function renderEmployerInvite(args: EmployerInviteArgs): RenderedEmail {
  const { employerName } = args;
  const subject = `You're invited: ${args.programName} ${employerName ? 'Employer Portal' : 'Portal'}`;
  const accountFor = employerName ? `<strong>${escapeHtml(employerName)}</strong>` : 'you';
  const nextStep = employerName
    ? 'set your password and start completing competency assessments for your interns'
    : 'set your password and sign in';
  const access = employerName
    ? `
      <p style="margin:0;font-size:13px;color:#5B6376;">
        You'll be able to view your cohorts and interns, submit competency assessments, and complete Exit Employer Surveys. Your account only sees data for ${escapeHtml(employerName)}.
      </p>`
    : '';
  const bodyHtml = `
      <h2 style="font-family:'Archivo Black', Arial, sans-serif;font-size:22px;color:#051028;margin:0 0 16px;">Welcome to the ${escapeHtml(args.programName)}.</h2>
      <p style="margin:0 0 16px;">
        An account has been created for ${accountFor} in the Equus Internship Assessment Portal. Click the button below to ${nextStep}.
      </p>
      <p style="margin:24px 0;">
        <a href="${escapeHtml(args.acceptUrl)}" style="display:inline-block;background:#153A98;color:#ffffff;text-decoration:none;padding:14px 22px;border-radius:4px;font-weight:600;">
          Accept invite &rarr;
        </a>
      </p>
      <p style="margin:0 0 8px;font-size:13px;color:#5B6376;">
        This link works once and expires in 7 days. If it doesn't work, contact your program lead and they can resend it.
      </p>${access}
    `;
  const text = `Welcome to the ${args.programName}.

An account has been created for ${employerName ?? 'you'} in the Equus Internship Assessment Portal.

Set your password to start: ${args.acceptUrl}

This link works once and expires in 7 days. If it doesn't work, contact your program lead.
`;
  return {
    subject,
    html: emailLayout({
      previewText: `Set your password for the ${args.programName}.`,
      bodyHtml,
    }),
    text,
  };
}
