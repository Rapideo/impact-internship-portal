// Employer role creation (SP5 Phase J).
//
// The insert runs in `withUserDb`, so the `employer_own_roles` RLS policy is
// enforced; the `employer_id` column is pinned to the signed-in user's
// employer server-side.
//
// SP7 Phase G rebuild: MetaStrip in PageHead shows the parent Employer name
// (sourced from the layout outlet context — no additional DB round-trip),
// matching the admin role-new pattern.
//
// Auth is enforced by the parent `employer.tsx` layout; the
// `!auth?.employerId` guard here is for TypeScript narrowing.

import {
  data,
  Form,
  Link,
  redirect,
  useActionData,
  useNavigation,
  useOutletContext,
} from 'react-router';
import type { Route } from './+types/employer.roles.new';
import { getAuthContext } from '~/lib/auth.server';
import { requireWritten, withUserDb, writeFailure } from '~/lib/user-db.server';
import { errorsByField, optionalString, parseFormFields, requireString } from '~/lib/validation';
import { roles } from '../../db/schema';
import { PageHead } from '~/components/PageHead';
import { MetaStrip } from '~/components/MetaStrip';
import { IdentityCard } from '~/components/IdentityCard';
import { ActionBar } from '~/components/ActionBar';

export const meta: Route.MetaFunction = () => [{ title: 'New Role — Equus Employer' }];

type EmployerCtx = { employer: { id: string; name: string }; userEmail: string };

export async function action({ request }: Route.ActionArgs) {
  const headers = new Headers();
  const auth = await getAuthContext(request, headers);
  if (!auth?.employerId) {
    throw redirect('/login', { headers });
  }
  const fd = await request.formData();
  const { values, errors } = parseFormFields(fd, {
    label: requireString('Role Name'),
    description: optionalString('Description'),
  });
  if (errors.length > 0) {
    return data({ errors, values }, { headers, status: 400 });
  }
  const { employerId } = auth;
  try {
    await withUserDb(auth, async (tx) =>
      requireWritten(
        await tx
          .insert(roles)
          .values({ ...values, employerId })
          .returning({ id: roles.id }),
      ),
    );
  } catch (err) {
    const { status, message } = writeFailure('adding a role', err);
    return data({ errors: [{ field: '_form', message }], values }, { headers, status });
  }
  throw redirect('/employer/roles?created=1', { headers });
}

export default function NewEmployerRole() {
  const actionData = useActionData<typeof action>();
  const nav = useNavigation();
  const { employer } = useOutletContext<EmployerCtx>();
  const errs = errorsByField(actionData?.errors ?? []);
  const v = (actionData?.values ?? {}) as Partial<Record<string, string | null>>;
  const formError = errs._form;
  return (
    <>
      <PageHead
        breadcrumb={
          <>
            <Link to="/employer/roles" style={{ color: 'inherit', textDecoration: 'none' }}>
              EMPLOYER / ROLES
            </Link>
            {' / NEW'}
          </>
        }
        title="NEW ROLE."
        sub="Define a role template. Your program admin can attach it to a cohort."
      >
        <MetaStrip items={[{ label: 'Employer', value: employer.name }]} />
      </PageHead>
      <section>
        <div className="container">
          {formError ? (
            <div
              role="alert"
              className="auth__alert auth__alert--danger"
              style={{ marginBottom: 16 }}
            >
              {formError}
            </div>
          ) : null}
          <Form method="post">
            <IdentityCard title="Role Record" subnote="NEW ROLE · DEFINE DETAILS">
              <div className="id-grid id-grid--4">
                <div
                  className={`field${errs.label ? ' field--error' : ''}`}
                  style={{ gridColumn: 'span 4' }}
                >
                  <label htmlFor="r-name">Role Name</label>
                  <input
                    className="input"
                    type="text"
                    id="r-name"
                    name="label"
                    placeholder="e.g. Medical Assistant"
                    defaultValue={String(v.label ?? '')}
                  />
                  {errs.label ? <span className="field__error">{errs.label}</span> : null}
                </div>
              </div>
              <div style={{ paddingTop: 22, marginTop: 22, borderTop: '1px solid var(--rule)' }}>
                <div className="field">
                  <label htmlFor="r-desc">Description</label>
                  <textarea
                    className="textarea"
                    id="r-desc"
                    name="description"
                    rows={3}
                    placeholder="Role overview, responsibilities, credentials earned…"
                    defaultValue={String(v.description ?? '')}
                  />
                </div>
              </div>
            </IdentityCard>
            <ActionBar status="ROLE RECORD · NEW">
              <Link to="/employer/roles" className="btn btn--outline">
                Cancel
              </Link>
              <button
                type="submit"
                className="btn btn--primary"
                disabled={nav.state === 'submitting'}
              >
                {nav.state === 'submitting' ? (
                  'Saving…'
                ) : (
                  <>
                    Create Role <span className="btn__arrow">&rarr;</span>
                  </>
                )}
              </button>
            </ActionBar>
          </Form>
        </div>
      </section>
    </>
  );
}
