// app/routes/admin.settings.users.$userId.tsx
import { useState } from 'react';
import { data, Form, Link, redirect, useActionData, useLoaderData } from 'react-router';
import type { Route } from './+types/admin.settings.users.$userId';
import { requireAdmin } from '~/lib/admin-guard.server';
import { db } from '~/lib/db.server';
import { UUID_RE } from '~/lib/validation';
import { listAllEmployers } from '~/lib/admin-queries.server';
import {
  changeAccountRole,
  createResetLink,
  deactivateAccount,
  reactivateAccount,
  resendInvite,
  cancelInvite,
  deleteAccount,
  getAccount,
  guardDelete,
  guardLockout,
  listAccounts,
  type AccountRole,
} from '~/lib/users.server';
import type { OneTimeLink } from '~/lib/account-links.server';
import { OneTimeLinkCallout } from '~/components/OneTimeLinkCallout';
import { PageHead } from '~/components/PageHead';
import { SettingsShell } from '~/components/SettingsShell';
import { UserStatusPill } from '~/components/UserStatusPill';
import { ConfirmModal } from '~/components/ConfirmModal';

export const meta: Route.MetaFunction = () => [{ title: 'Manage User — Settings — Equus Admin' }];

export async function loader({ request, params }: Route.LoaderArgs) {
  const { headers } = await requireAdmin(request);
  if (!params.userId || !UUID_RE.test(params.userId))
    throw new Response('Bad Request', { status: 400, headers });
  const [account, employerList] = await Promise.all([
    getAccount(params.userId),
    listAllEmployers(db),
  ]);
  if (!account) throw new Response('Not found', { status: 404, headers });
  return data(
    { account, employers: employerList.map((e) => ({ id: e.id, name: e.name })) },
    { headers },
  );
}

export async function action({ request, params }: Route.ActionArgs) {
  const { auth, headers } = await requireAdmin(request);
  const actingUserId = auth.userId;
  const userId = params.userId;
  if (!userId || !UUID_RE.test(userId)) throw new Response('Bad Request', { status: 400, headers });

  const form = await request.formData();
  const intent = String(form.get('intent') ?? '');
  const backTo = `/admin/settings/users/${userId}`;

  try {
    if (intent === 'change-role') {
      const role = String(form.get('role') ?? '') as AccountRole;
      const employerId = role === 'employer' ? String(form.get('employerId') ?? '') || null : null;
      const block = guardLockout({
        accounts: await listAccounts(),
        actingUserId,
        targetUserId: userId,
        action: 'change-role',
        nextRole: role,
      });
      if (block) return data({ error: block }, { headers });
      await changeAccountRole({ userId, role, employerId });
      throw redirect(`${backTo}?updated=1`, { headers });
    }
    if (intent === 'deactivate') {
      const block = guardLockout({
        accounts: await listAccounts(),
        actingUserId,
        targetUserId: userId,
        action: 'deactivate',
      });
      if (block) return data({ error: block }, { headers });
      await deactivateAccount({ userId });
      throw redirect(`${backTo}?updated=1`, { headers });
    }
    if (intent === 'reactivate') {
      await reactivateAccount({ userId });
      throw redirect(`${backTo}?updated=1`, { headers });
    }
    if (intent === 'resend') {
      const target = await getAccount(userId);
      if (!target) return data({ error: 'Account not found.' }, { headers });
      if (target.status !== 'invited') {
        return data(
          { error: 'Only pending invite accounts can have their invite resent.' },
          { headers },
        );
      }
      const invite = await resendInvite({ userId });
      if (invite.delivered === 'link') return data({ link: invite }, { headers });
      throw redirect('/admin/settings/users?resent=1', { headers });
    }
    if (intent === 'reset-link') {
      // Refuses an account that is not active.
      const reset = await createResetLink({ userId });
      if (reset.delivered === 'link') return data({ link: reset }, { headers });
      const target = await getAccount(userId);
      return data({ notice: `Reset link emailed to ${target?.email}.` }, { headers });
    }
    if (intent === 'cancel') {
      if (userId === actingUserId)
        return data({ error: "You can't remove your own account." }, { headers });
      const target = await getAccount(userId);
      if (!target) return data({ error: 'Account not found.' }, { headers });
      if (target.status !== 'invited') {
        return data({ error: 'Only pending invite accounts can be cancelled.' }, { headers });
      }
      await cancelInvite({ userId });
      throw redirect('/admin/settings/users?cancelled=1', { headers });
    }
    if (intent === 'delete') {
      const target = await getAccount(userId);
      if (!target) return data({ error: 'Account not found.' }, { headers });
      const block = guardDelete({ actingUserId, target });
      if (block) return data({ error: block }, { headers });
      await deleteAccount({ userId });
      throw redirect('/admin/settings/users?deleted=1', { headers });
    }
    return data({ error: `Unknown action: ${intent}` }, { headers });
  } catch (err) {
    if (err instanceof Response) throw err;
    return data({ error: err instanceof Error ? err.message : 'Action failed.' }, { headers });
  }
}

export default function ManageUser() {
  const { account, employers } = useLoaderData<typeof loader>();
  const actionData = useActionData<{ error?: string; notice?: string; link?: OneTimeLink }>();
  const [deleteOpen, setDeleteOpen] = useState(false);

  return (
    <>
      <PageHead
        breadcrumb="ADMIN / SETTINGS / USERS / MANAGE"
        title="MANAGE USER."
        sub={account.email}
      />
      <SettingsShell active="users">
        {actionData?.error ? (
          <div
            role="alert"
            className="auth__alert auth__alert--danger"
            style={{ marginBottom: 16 }}
          >
            {actionData.error}
          </div>
        ) : null}
        {actionData?.notice ? (
          <div
            role="status"
            className="auth__alert auth__alert--success"
            style={{ marginBottom: 16 }}
          >
            {actionData.notice}
          </div>
        ) : null}
        {actionData?.link ? <OneTimeLinkCallout {...actionData.link} /> : null}

        <div className="detail-header" style={{ marginTop: 0 }}>
          <h2 className="detail-header__title">{account.email}</h2>
          <UserStatusPill status={account.status} />
        </div>

        {/* Role + employer */}
        <Form method="post" style={{ maxWidth: 560, marginBottom: 28 }}>
          <input type="hidden" name="intent" value="change-role" />
          <div className="field">
            <label className="field__label" htmlFor="role">
              Role
            </label>
            <select className="input" id="role" name="role" defaultValue={account.role}>
              <option value="employer">Employer</option>
              <option value="admin">Admin</option>
            </select>
          </div>
          <div className="field" style={{ marginTop: 16 }}>
            <label className="field__label" htmlFor="employerId">
              Employer (employer accounts only)
            </label>
            <select
              className="input"
              id="employerId"
              name="employerId"
              defaultValue={account.employerId ?? ''}
            >
              <option value="">— none (admin) —</option>
              {employers.map((e) => (
                <option key={e.id} value={e.id}>
                  {e.name}
                </option>
              ))}
            </select>
          </div>
          <button type="submit" className="btn btn--primary" style={{ marginTop: 18 }}>
            Save changes
          </button>
        </Form>

        {/* Lifecycle */}
        <div className="detail-header">
          <h2 className="detail-header__title">Account access</h2>
        </div>
        <div style={{ display: 'flex', gap: 12, flexWrap: 'wrap' }}>
          {account.status === 'deactivated' ? (
            <>
              <Form method="post">
                <input type="hidden" name="intent" value="reactivate" />
                <button className="btn btn--outline" type="submit">
                  Reactivate
                </button>
              </Form>
              {/* Deactivate-first: the irreversible step only appears once the
                  login is already off. Submits the hidden form after confirm. */}
              <Form method="post" id="delete-account-form">
                <input type="hidden" name="intent" value="delete" />
              </Form>
              <button type="button" className="btn btn--danger" onClick={() => setDeleteOpen(true)}>
                Delete account
              </button>
            </>
          ) : (
            <Form method="post">
              <input type="hidden" name="intent" value="deactivate" />
              <button className="btn btn--ghost-danger" type="submit">
                Deactivate
              </button>
            </Form>
          )}
          {account.status === 'active' ? (
            <Form method="post">
              <input type="hidden" name="intent" value="reset-link" />
              <button className="btn btn--outline" type="submit">
                Create reset link
              </button>
            </Form>
          ) : null}
          {account.status === 'invited' ? (
            <>
              <Form method="post">
                <input type="hidden" name="intent" value="resend" />
                <button className="btn btn--outline" type="submit">
                  Resend invite
                </button>
              </Form>
              <Form method="post">
                <input type="hidden" name="intent" value="cancel" />
                <button className="btn btn--ghost-danger" type="submit">
                  Cancel invite
                </button>
              </Form>
            </>
          ) : null}
          <Link to="/admin/settings/users" className="btn btn--outline">
            Back to Users
          </Link>
          <ConfirmModal
            open={deleteOpen}
            onClose={() => setDeleteOpen(false)}
            onConfirm={() => {
              (document.getElementById('delete-account-form') as HTMLFormElement).submit();
            }}
            label="DELETE ACCOUNT"
            title="Delete this account?"
            body={`This permanently removes the login for ${account.email}. Assessments they submitted are kept — only the "submitted by" attribution is cleared. This cannot be undone.`}
            confirmText="Delete Permanently"
            variant="danger"
          />
        </div>
      </SettingsShell>
    </>
  );
}
