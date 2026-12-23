// Accept invite — SP7 Phase D1 rebuild. Opened from a one-time link; see link-page.server.ts.

import { Form, useActionData, useLoaderData, useNavigation } from 'react-router';
import type { Route } from './+types/_public.auth.accept';
import { AuthShell } from '~/components/auth/AuthShell';
import { PublicNav } from '~/components/nav/PublicNav';
import { PublicFooter } from '~/components/nav/PublicFooter';
import { signIn, signOut, type SignInResult } from '~/lib/auth.server';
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

export const meta: Route.MetaFunction = () => [{ title: 'Accept your invite · Equus Portal' }];

export const headers: Route.HeadersFunction = () => LINK_PAGE_HEADERS;

export const loader = ({ request }: Route.LoaderArgs) => loadLinkPage(request);

export async function action({ request }: Route.ActionArgs) {
  const credentials = await submitLinkPage(request);
  if ('error' in credentials) return credentials;

  // The password is set and the link used up, so nothing after this may report a failure.
  // First end the session of whoever was signed in here.
  const signedOut = new Headers();
  try {
    await signOut(request, signedOut);
  } catch (err) {
    console.error(err);
  }

  const signedIn = new Headers();
  let result: SignInResult | undefined;
  try {
    result = await signIn(request, signedIn, credentials);
  } catch (err) {
    console.error(err);
  }
  if (!result?.ok) throw leaveLinkPage('/login?accept=ok', signedOut);
  throw leaveLinkPage(result.auth.role === 'admin' ? '/admin' : '/employer', signedIn);
}

export default function AcceptInvitePage() {
  const { token } = useLoaderData<typeof loader>();
  const actionData = useActionData<typeof action>();
  const navigation = useNavigation();
  const isSubmitting = navigation.state === 'submitting';

  return (
    <>
      <PublicNav links={NAV_LINKS} />
      <AuthShell
        microLabel="ACCEPT INVITE / 2026"
        title="Set your password."
        sub="Welcome to Equus. Pick a strong password — at least 12 characters. You’ll use this to sign in alongside your email."
        facts={[
          { mono: '01', label: 'Read your cohorts and interns' },
          { mono: '02', label: 'Submit competency assessments' },
          { mono: '03', label: 'Complete Exit Employer Surveys' },
        ]}
      >
        <div className="auth__form-head">
          <span className="micro-label micro-label--navy">Credentials</span>
          <span className="auth__demo-note">One account per employer</span>
        </div>

        {actionData?.error ? (
          <div role="alert" className="auth__alert auth__alert--danger">
            {actionData.error}
          </div>
        ) : null}

        <Form method="post">
          <input type="hidden" name="token" value={token} />
          <label className="auth__field" htmlFor="accept-password">
            <span className="auth__field-label">New password</span>
            <input
              className="input"
              type="password"
              id="accept-password"
              name="password"
              required
              minLength={12}
              autoComplete="new-password"
            />
          </label>
          <label className="auth__field" htmlFor="accept-confirm">
            <span className="auth__field-label">Confirm password</span>
            <input
              className="input"
              type="password"
              id="accept-confirm"
              name="confirm"
              required
              minLength={12}
              autoComplete="new-password"
            />
          </label>
          <button type="submit" className="auth__submit" disabled={isSubmitting}>
            {isSubmitting ? 'Saving…' : 'Save password and sign in'}
            <span className="btn__arrow"> &rarr;</span>
          </button>
        </Form>
      </AuthShell>
      <PublicFooter links={FOOTER_LINKS} />
    </>
  );
}
