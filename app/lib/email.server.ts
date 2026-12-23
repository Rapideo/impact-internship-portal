import { Resend } from 'resend';
import { getProgramInfo } from './admin-queries.server';
import { db } from './db.server';
import { env } from './env.server';

let _resend: Resend | null = null;

export function getResend(): Resend {
  if (!_resend) {
    _resend = new Resend(env.RESEND_API_KEY);
  }
  return _resend;
}

/** Without both settings the portal sends no email; links are shown to the admin instead. */
export const emailConfigured = (): boolean => Boolean(env.RESEND_API_KEY && env.RESEND_FROM);

/** `reason` is Resend's error code. Its message is left out because it can quote addresses. */
export class EmailSendError extends Error {
  constructor(readonly reason: string) {
    super(`Email was not sent: ${reason}`);
    this.name = 'EmailSendError';
  }
}

export async function sendEmail(opts: {
  to: string;
  subject: string;
  text: string;
  html?: string;
}) {
  if (!env.RESEND_FROM) throw new Error('Email is not configured: RESEND_FROM is not set');
  const resend = getResend();
  const { error } = await resend.emails.send({
    from: env.RESEND_FROM,
    to: opts.to,
    subject: opts.subject,
    text: opts.text,
    html: opts.html,
  });
  if (error) throw new EmailSendError(error.name);
}

/**
 * Used only when `program_info` can't supply a name. The row is seeded and
 * admin-editable, so this should never be what actually ships in an email.
 */
export const DEFAULT_PROGRAM_NAME = 'Equus Internship Program';

/**
 * The program name for branded emails, read from the `program_info` singleton
 * that admins edit at Settings -> Program Info. Previously hardcoded, which
 * meant renaming the program in Settings silently failed to reach the invite
 * and reset subject lines.
 *
 * Never throws: a display string is not worth failing an invite over, so a
 * missing row, a blank name or a dead connection all fall back.
 */
export async function resolveProgramName(): Promise<string> {
  try {
    const info = await getProgramInfo(db);
    const name = info?.programName?.trim();
    return name ? name : DEFAULT_PROGRAM_NAME;
  } catch (err) {
    console.warn(
      `[email] program_info lookup failed; falling back to "${DEFAULT_PROGRAM_NAME}". Error: ${
        err instanceof Error ? err.message : String(err)
      }`,
    );
    return DEFAULT_PROGRAM_NAME;
  }
}
