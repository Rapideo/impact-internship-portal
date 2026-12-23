// Admin sign-in — SP7 Phase D1 rebuild against Prototypes/PROTOTYPE/login.html.
//
// The render body composes <PublicNav> (with prototype's login-page link set) + <AuthShell>
// (the SP5 branded two-column shell, prototype's `.login` block) + the
// prototype's `.login__form-head` "Credentials / Demo — any value works"
// strip (the demo-note retained for dev clarity — see Deviations in PR) +
// the email/password fields wrapped in `.auth__field` + the
// `.auth__submit` action + an `.login__divider`-equivalent OR rail + a
// `.login__secondary` outbound link to /intern/assessments.

import {
  data,
  Form,
  Link,
  redirect,
  useActionData,
  useLoaderData,
  useNavigation,
  useSearchParams,
} from 'react-router';
import { getAuthContext, signIn } from '~/lib/auth.server';
import { emailConfigured } from '~/lib/email.server';
import { LOGIN_LIMIT_MESSAGE } from '~/lib/login-throttle.server';
import { BUSY_MESSAGE } from '~/lib/password.server';
import type { Route } from './+types/_public.login';
import { AuthShell } from '~/components/auth/AuthShell';
import { PublicNav } from '~/components/nav/PublicNav';
import { PublicFooter } from '~/components/nav/PublicFooter';

const LOGIN_NAV_LINKS = [
  { to: '/', label: 'Back to home' },
  { to: '/intern/assessments', label: 'Intern Assessments' },
] as const;

const LOGIN_FOOTER_LINKS = [
  { to: '/', label: 'Home' },
  { to: '/intern/assessments', label: 'Intern Assessments' },
] as const;

export const meta: Route.MetaFunction = () => [
  { title: 'Sign in · Equus Portal' },
  {
    name: 'description',
    content: 'Administrator and employer sign-in for the Equus Internship Assessment Portal.',
  },
];

export async function loader({ request }: Route.LoaderArgs) {
  const headers = new Headers();
  const auth = await getAuthContext(request, headers);
  if (auth) {
    throw redirect(auth.role === 'admin' ? '/admin' : '/employer', { headers });
  }
  return data({ canEmail: emailConfigured() }, { headers });
}

export async function action({ request }: Route.ActionArgs) {
  const formData = await request.formData();
  const email = String(formData.get('email') ?? '').trim();
  const password = String(formData.get('password') ?? '');

  if (!email || !password) {
    return { error: 'Email and password are required.' };
  }

  const headers = new Headers();
  const result = await signIn(request, headers, { email, password });
  if (result.ok) {
    throw redirect(result.auth.role === 'admin' ? '/admin' : '/employer', { headers });
  }
  switch (result.reason) {
    case 'throttled':
      return { error: LOGIN_LIMIT_MESSAGE };
    case 'busy':
      return { error: BUSY_MESSAGE };
    case 'no-profile':
      return { error: NOT_LINKED };
    case 'invalid':
      return { error: 'Invalid email or password.' };
  }
}

const NOT_LINKED = 'This account is not linked to an employer. Contact your administrator.';

export interface LoginNotice {
  tone: 'success' | 'danger';
  message: string;
}

/** Notices other routes redirect here with. Exported for test. */
export function loginNotice(params: URLSearchParams, canEmail: boolean): LoginNotice | null {
  if (params.get('reset') === 'ok') {
    return { tone: 'success', message: 'Password updated. Sign in with your new password.' };
  }
  // The password was set from an invite, but signing in with it then failed.
  if (params.get('accept') === 'ok') {
    return {
      tone: 'success',
      message: 'Your password is set. Sign in with your email and new password.',
    };
  }
  switch (params.get('error')) {
    case 'link-invalid':
      return {
        tone: 'danger',
        message: canEmail
          ? 'That link has expired or has already been used. Request a new one.'
          : 'That link is no longer valid. Ask your administrator for a new one.',
      };
    case 'no-employer':
    case 'employer-missing':
      return { tone: 'danger', message: NOT_LINKED };
    default:
      return null;
  }
}

export default function Login() {
  const actionData = useActionData<typeof action>();
  const navigation = useNavigation();
  const isSubmitting = navigation.state === 'submitting';
  const [searchParams] = useSearchParams();
  const { canEmail } = useLoaderData<typeof loader>();
  const notice = loginNotice(searchParams, canEmail);

  return (
    <>
      <PublicNav links={LOGIN_NAV_LINKS} />

      <AuthShell
        microLabel="SIGN IN / 2026"
        title="Welcome back."
        sub="Administrator access for the Equus Internship Assessment Portal. Manage cohorts, run competency assessments, and record placement outcomes."
        facts={[
          { mono: '01', label: 'Intake — at placement' },
          { mono: '02', label: 'Competency — multi-phase' },
          { mono: '03', label: 'Outcomes — 90-day window' },
        ]}
      >
        <div className="auth__form-head">
          <span className="micro-label micro-label--navy">Credentials</span>
        </div>

        {notice ? (
          <div role="alert" className={`auth__alert auth__alert--${notice.tone}`}>
            {notice.message}
          </div>
        ) : null}

        {actionData?.error ? (
          <div role="alert" className="auth__alert auth__alert--danger">
            {actionData.error}
          </div>
        ) : null}

        <Form method="post">
          <label className="auth__field" htmlFor="login-email">
            <span className="auth__field-label">Email</span>
            <input
              className="input"
              type="email"
              id="login-email"
              name="email"
              required
              autoComplete="email"
              placeholder="you@example.org"
            />
          </label>

          <label className="auth__field" htmlFor="login-password">
            <span className="auth__field-label">Password</span>
            <input
              className="input"
              type="password"
              id="login-password"
              name="password"
              required
              autoComplete="current-password"
              placeholder="••••••••"
            />
          </label>

          <button type="submit" className="auth__submit" disabled={isSubmitting}>
            {isSubmitting ? 'Signing in…' : 'Sign in'}
            <span className="btn__arrow"> &rarr;</span>
          </button>
        </Form>

        <div className="auth__recover-row">
          <Link to="/auth/forgot" className="auth__recover">
            Recover password &rarr;
          </Link>
        </div>

        <div className="auth__divider">
          <span>OR</span>
        </div>

        <Link to="/intern/assessments" className="auth__secondary">
          Intern? Go to Intern Assessments &rarr;
        </Link>
      </AuthShell>

      <PublicFooter links={LOGIN_FOOTER_LINKS} />
    </>
  );
}
