// Forgot password — SP7 Phase D1 rebuild against Prototypes/PROTOTYPE/login.html
// (the Recover Password modal). Copy mirrors the prototype's RECOVER PASSWORD
// modal ("Send a recovery link."). Without email there is no form, only who to ask.

import { waitUntil } from '@vercel/functions';
import { Form, Link, useActionData, useLoaderData, useNavigation } from 'react-router';
import type { Route } from './+types/_public.auth.forgot';
import { AuthShell } from '~/components/auth/AuthShell';
import { PublicNav } from '~/components/nav/PublicNav';
import { PublicFooter } from '~/components/nav/PublicFooter';
import { normaliseEmail } from '~/lib/auth.server';
import { clientIp } from '~/lib/client-ip.server';
import { emailConfigured } from '~/lib/email.server';
import { LOGIN_LIMIT_MESSAGE, reserveLoginAttempt } from '~/lib/login-throttle.server';
import { emailResetLink } from '~/lib/users.server';

const NAV_LINKS = [
  { to: '/', label: 'Back to home' },
  { to: '/login', label: 'Sign in' },
] as const;

const FOOTER_LINKS = [
  { to: '/', label: 'Home' },
  { to: '/login', label: 'Sign in' },
] as const;

export const meta: Route.MetaFunction = () => [
  { title: 'Forgot password · Equus Portal' },
  {
    name: 'description',
    content: 'Request a password recovery link for your Equus Portal account.',
  },
];

export const loader = () => ({ canEmail: emailConfigured() });

/** Everything up to the reply is the same whether or not the email has an account. */
export async function action({ request }: Route.ActionArgs) {
  if (!emailConfigured()) return { sent: false }; // the page has no form then
  const formData = await request.formData();
  const email = normaliseEmail(String(formData.get('email') ?? ''));
  if (!email) {
    return { error: 'Email is required.' };
  }

  // Every request counts, so nothing is released. Keys of their own, or asking for links
  // would lock someone out of signing in.
  const { limited } = await reserveLoginAttempt([
    `forgot-ip:${clientIp(request)}`,
    `forgot-email:${email}`,
  ]);
  if (limited) return { error: LOGIN_LIMIT_MESSAGE };

  // Not awaited: looking up the account and emailing it takes longer than finding none.
  // waitUntil keeps a Vercel function running until it is done, and does nothing elsewhere.
  waitUntil(emailResetLink(email));
  return { sent: true };
}

export default function ForgotPasswordPage() {
  const { canEmail } = useLoaderData<typeof loader>();
  const actionData = useActionData<typeof action>();
  // The two branches return different shapes, so narrow rather than reaching
  // for a property that only exists on one of them.
  const errorMessage = actionData && 'error' in actionData ? actionData.error : null;
  const sent = Boolean(actionData && 'sent' in actionData && actionData.sent);
  const navigation = useNavigation();
  const isSubmitting = navigation.state === 'submitting';

  if (!canEmail) {
    return (
      <>
        <PublicNav links={NAV_LINKS} />
        <AuthShell
          microLabel="RECOVER PASSWORD / 2026"
          title="Contact your administrator."
          sub="Password resets are handled by your program administrator. Contact them and they’ll send you a link to set a new password."
        >
          <p className="auth__secondary">
            <Link to="/login">Back to sign in &rarr;</Link>
          </p>
        </AuthShell>
        <PublicFooter links={FOOTER_LINKS} />
      </>
    );
  }

  if (sent) {
    return (
      <>
        <PublicNav links={NAV_LINKS} />
        <AuthShell
          microLabel="RECOVER PASSWORD / 2026"
          title="Check your email."
          sub="If an account exists for that email, we’ve sent a branded reset link from Equus. It expires in 1 hour."
        >
          <p className="auth__secondary">
            <Link to="/login">Back to sign in &rarr;</Link>
          </p>
        </AuthShell>
        <PublicFooter links={FOOTER_LINKS} />
      </>
    );
  }

  return (
    <>
      <PublicNav links={NAV_LINKS} />
      <AuthShell
        microLabel="RECOVER PASSWORD / 2026"
        title="Send a recovery link."
        sub="Enter the admin email on file. We’ll send a password reset link within a few minutes. If you don’t receive it, contact your program lead."
      >
        <div className="auth__form-head">
          <span className="micro-label micro-label--navy">Recover</span>
        </div>

        {errorMessage ? (
          <div role="alert" className="auth__alert auth__alert--danger">
            {errorMessage}
          </div>
        ) : null}

        <Form method="post">
          <label className="auth__field" htmlFor="forgot-email">
            <span className="auth__field-label">Admin Email</span>
            <input
              className="input"
              type="email"
              id="forgot-email"
              name="email"
              required
              autoComplete="email"
              placeholder="you@example.org"
            />
          </label>
          <button type="submit" className="auth__submit" disabled={isSubmitting}>
            {isSubmitting ? 'Sending…' : 'Send Link'}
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
