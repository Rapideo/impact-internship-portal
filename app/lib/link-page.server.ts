import { redirect } from 'react-router';
import { checkLink, redeemLink } from './account-links.server';
import { BUSY_MESSAGE, passwordProblem } from './password.server';

/**
 * What /auth/reset and /auth/accept share: both open from a one-time link and set a password.
 * Opening the page only checks the link, because email scanners open links too.
 */

/** For every response from these pages: their address holds a working link. */
export const LINK_PAGE_HEADERS = {
  'Referrer-Policy': 'no-referrer',
  'Cache-Control': 'no-store',
};

/** A redirect away from a link page, carrying any cookies in `headers`. */
export function leaveLinkPage(to: string, headers = new Headers()): Response {
  for (const [name, value] of Object.entries(LINK_PAGE_HEADERS)) headers.set(name, value);
  return redirect(to, { headers });
}

const linkInvalid = () => leaveLinkPage('/login?error=link-invalid');

/** The token for the form's hidden field. Throws a redirect if the link does not work. */
export async function loadLinkPage(request: Request): Promise<{ token: string }> {
  const token = new URL(request.url).searchParams.get('token') ?? '';
  if (!(await checkLink(token))) throw linkInvalid();
  return { token };
}

/**
 * Set the password from the submitted form. Returns an error to show, with the link still
 * working, or whose password was set. Throws a redirect if the link does not work.
 */
export async function submitLinkPage(
  request: Request,
): Promise<{ error: string } | { email: string; password: string }> {
  const form = await request.formData();
  const password = String(form.get('password') ?? '');
  const problem =
    passwordProblem(password) ??
    (password === String(form.get('confirm') ?? '') ? null : 'Passwords do not match.');
  if (problem) return { error: problem };

  const result = await redeemLink(String(form.get('token') ?? ''), password);
  if (result.ok) return { email: result.email, password };
  if (result.reason === 'invalid-link') throw linkInvalid();
  return { error: BUSY_MESSAGE }; // the password itself was checked above
}
