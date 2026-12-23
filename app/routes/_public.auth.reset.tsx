// Reset password — SP7 Phase D1 rebuild. Opened from a one-time link; see link-page.server.ts.

import { Form, Link, useActionData, useLoaderData, useNavigation } from 'react-router';
import type { Route } from './+types/_public.auth.reset';
import { AuthShell } from '~/components/auth/AuthShell';
import { PublicNav } from '~/components/nav/PublicNav';
import { PublicFooter } from '~/components/nav/PublicFooter';
import { signOut } from '~/lib/auth.server';
import {
  leaveLinkPage,
  LINK_PAGE_HEADERS,
  loadLinkPage,
  submitLinkPage,
} from '~/lib/link-page.server';

const NAV_LINKS = [
  { to: '/', label: 'Back to home' },
  { to: '/login', label: 'Sign in' },
] as const;

const FOOTER_LINKS = [
  { to: '/', label: 'Home' },
  { to: '/login', label: 'Sign in' },
] as const;

export const meta: Route.MetaFunction = () => [{ title: 'Reset your password · Equus Portal' }];

export const headers: Route.HeadersFunction = () => LINK_PAGE_HEADERS;

export const loader = ({ request }: Route.LoaderArgs) => loadLinkPage(request);

export async function action({ request }: Route.ActionArgs) {
  const result = await submitLinkPage(request);
  if ('error' in result) return result;

  // That ended the person's own sessions. This ends the one in this browser, whoever's it is,
  // because /login sends anyone signed in straight to their dashboard.
  const headers = new Headers();
  try {
    await signOut(request, headers);
  } catch (err) {
    console.error(err); // the password is already changed, so do not report a failure
  }
  throw leaveLinkPage('/login?reset=ok', headers);
}

export default function ResetPasswordPage() {
  const { token } = useLoaderData<typeof loader>();
  const actionData = useActionData<typeof action>();
  const navigation = useNavigation();
  const isSubmitting = navigation.state === 'submitting';

  return (
    <>
      <PublicNav links={NAV_LINKS} />
      <AuthShell
        microLabel="RESET PASSWORD / 2026"
        title="Set a new password."
        sub="Choose a new password to regain access. At least 12 characters. You’ll use this to sign in next time."
      >
        <div className="auth__form-head">
          <span className="micro-label micro-label--navy">New Credentials</span>
        </div>

        {actionData?.error ? (
          <div role="alert" className="auth__alert auth__alert--danger">
            {actionData.error}
          </div>
        ) : null}

        <Form method="post">
          <input type="hidden" name="token" value={token} />
          <label className="auth__field" htmlFor="reset-password">
            <span className="auth__field-label">New password</span>
            <input
              className="input"
              type="password"
              id="reset-password"
              name="password"
              required
              minLength={12}
              autoComplete="new-password"
            />
          </label>
          <label className="auth__field" htmlFor="reset-confirm">
            <span className="auth__field-label">Confirm password</span>
            <input
              className="input"
              type="password"
              id="reset-confirm"
              name="confirm"
              required
              minLength={12}
              autoComplete="new-password"
            />
          </label>
          <button type="submit" className="auth__submit" disabled={isSubmitting}>
            {isSubmitting ? 'Saving…' : 'Save new password'}
            <span className="btn__arrow"> &rarr;</span>
          </button>
        </Form>
        <p className="auth__secondary">
          <Link to="/login">Back to sign in &rarr;</Link>
        </p>
      </AuthShell>
      <PublicFooter links={FOOTER_LINKS} />
    </>
  );
}
