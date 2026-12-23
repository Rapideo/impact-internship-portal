import { matchPath, redirect } from 'react-router';
import { checkLink, redeemLink } from './account-links.server';
import { BUSY_MESSAGE, passwordProblem } from './password.server';

/**
 * What /auth/reset and /auth/accept share: both open from a one-time link and set a password.
 * Opening the page only checks the link, because email scanners open links too.
 */

const PATHS = ['/auth/reset', '/auth/accept'];

/**
 * These pages' addresses hold a working link, so keep them out of caches and out of the
 * Referer sent to other pages and sites. `strict-origin`, not `no-referrer`: under that,
 * browsers send `Origin: null` with a plain form submit, which React Router refuses.
 */
function keepAddressPrivate(headers: Headers): void {
  headers.set('Referrer-Policy', 'strict-origin');
  headers.set('Cache-Control', 'no-store');
}

/**
 * Called by entry.server for every page and data response, errors included, which a route's
 * own `headers` would miss. Matches the path as React Router does: any case, encoded or not.
 * Only React Router's bare text replies (a refused cross-site form, a failed render) skip it.
 */
export function protectLinkPage(request: Request, headers: Headers): void {
  let path = new URL(request.url).pathname.replace(/\.data$/, '');
  try {
    path = decodeURI(path);
  } catch {
    // Not a valid address, so not one of these pages.
  }
  if (PATHS.some((page) => matchPath(page, path))) keepAddressPrivate(headers);
}

/**
 * A redirect away from a link page, carrying any cookies in `headers`. A redirect for a whole
 * page does not pass through entry.server, so it gets its headers here.
 */
export function leaveLinkPage(to: string, headers = new Headers()): Response {
  keepAddressPrivate(headers);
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
