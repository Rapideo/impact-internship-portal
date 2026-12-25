// Employer account-access card (SP5 Phase B, Task 3).
//
// Mounted on the admin employer detail page. Renders status + the
// invite / resend / revoke actions. Status is resolved by the parent
// loader (via employerAccount) so we don't double-fetch.
//
// Destructive actions (revoke, cancel-invite) confirm via the shared
// ConfirmModal — the visible button is type=button and only opens the
// modal; the modal then programmatically submits the hidden form.

import { useState } from 'react';
import { Form } from 'react-router';
import type { OneTimeLink } from '~/lib/account-links.server';
import type { EmployerAccountStatus } from '~/lib/invites.server';
import { ConfirmModal } from '~/components/ConfirmModal';
import { OneTimeLinkCallout } from '~/components/OneTimeLinkCallout';

export interface EmployerAccountCardProps {
  employerId: string;
  contactEmail: string | null;
  status: EmployerAccountStatus;
  accountId: string | null;
  accountEmail: string | null;
  error?: string | null;
  success?: string | null;
  link?: OneTimeLink;
}

const STATUS_LABEL: Record<EmployerAccountStatus, string> = {
  none: 'No account',
  pending: 'Invite sent — awaiting accept',
  active: 'Active',
  deactivated: 'Deactivated',
};

const STATUS_PILL_CLASS: Record<EmployerAccountStatus, string> = {
  none: 'pill pill--neutral',
  pending: 'pill pill--green',
  active: 'pill pill--cyan',
  deactivated: 'pill pill--neutral',
};

export function EmployerAccountCard(props: EmployerAccountCardProps) {
  // The page's own action. Named in full so that posting drops any `?account=` notice.
  const action = `/admin/settings/employers/${props.employerId}`;
  const [revokeOpen, setRevokeOpen] = useState(false);

  const isPending = props.status === 'pending';
  const revokeLabel = isPending ? 'CANCEL INVITE' : 'REVOKE ACCESS';
  const revokeTitle = isPending ? 'Cancel this invite?' : 'Revoke this account?';
  const revokeBody = isPending
    ? `The invitation link for ${props.accountEmail} will stop working. You can re-invite later from this page.`
    : props.status === 'deactivated'
      ? `The login for ${props.accountEmail} will be deleted. You can re-invite later from this page.`
      : `${props.accountEmail} will lose access immediately. You can re-invite later from this page.`;
  const revokeButtonText = isPending ? 'Cancel Invite' : 'Revoke Access';
  // Says which account the admin was looking at, so that no other can be removed.
  const revokeForm = (
    <Form method="post" action={action} id="employer-account-revoke-form" hidden>
      <input type="hidden" name="intent" value="revoke" />
      <input type="hidden" name="accountId" value={props.accountId ?? ''} />
      <input type="hidden" name="shownStatus" value={props.status} />
    </Form>
  );

  return (
    <section
      className="identity-card"
      aria-labelledby="account-card-title"
      style={{ marginTop: 32 }}
    >
      <header className="identity-card__head">
        <span className="micro-label">EMPLOYER LOGIN</span>
        <span className={STATUS_PILL_CLASS[props.status]}>{STATUS_LABEL[props.status]}</span>
      </header>
      <h3 id="account-card-title" className="identity-card__title">
        Account access
      </h3>
      <p className="identity-card__sub">
        One sign-in account per employer in v1. Invite the contact above (or a custom email) so they
        can self-serve competency entry and Exit Employer Surveys.
      </p>

      {props.error && (
        <div role="alert" className="form-banner form-banner--danger">
          {props.error}
        </div>
      )}
      {props.success && (
        <div role="status" className="form-banner form-banner--success">
          {props.success}
        </div>
      )}

      {props.link && <OneTimeLinkCallout {...props.link} />}

      {props.status === 'none' && (
        <Form method="post" action={action} className="identity-card__form">
          <label className="field">
            <span>Email</span>
            <input
              className="input"
              type="email"
              name="email"
              defaultValue={props.contactEmail ?? ''}
              required
              autoComplete="email"
            />
          </label>
          <button type="submit" name="intent" value="invite" className="btn btn--primary">
            Send invite
          </button>
        </Form>
      )}

      {props.status === 'pending' && (
        <div>
          <p className="identity-card__meta">
            Invited <strong>{props.accountEmail}</strong>. They have not yet set a password.
          </p>
          <div className="identity-card__form-inline">
            <Form method="post" action={action}>
              <button type="submit" name="intent" value="resend" className="btn btn--outline">
                Resend invite
              </button>
            </Form>
            <button type="button" className="btn btn--danger" onClick={() => setRevokeOpen(true)}>
              Cancel invite
            </button>
            {revokeForm}
          </div>
        </div>
      )}

      {(props.status === 'active' || props.status === 'deactivated') && (
        <div>
          <p className="identity-card__meta">
            {props.status === 'active' ? (
              <>
                Signed in as <strong>{props.accountEmail}</strong>.
              </>
            ) : (
              <>
                <strong>{props.accountEmail}</strong> is deactivated. Reactivate it in Settings →
                Users.
              </>
            )}
          </p>
          <div className="identity-card__form-inline">
            <button type="button" className="btn btn--danger" onClick={() => setRevokeOpen(true)}>
              Revoke access
            </button>
            {revokeForm}
          </div>
        </div>
      )}

      <ConfirmModal
        open={revokeOpen}
        onClose={() => setRevokeOpen(false)}
        onConfirm={() => {
          (
            document.getElementById('employer-account-revoke-form') as HTMLFormElement | null
          )?.submit();
        }}
        label={revokeLabel}
        title={revokeTitle}
        body={revokeBody}
        confirmText={revokeButtonText}
        variant="danger"
      />
    </section>
  );
}
