import { describe, it, expect, vi, afterEach } from 'vitest';
import { fireEvent, render, screen, within } from '@testing-library/react';
import { createRoutesStub } from 'react-router';
import { EmployerAccountCard } from '~/components/admin/EmployerAccountCard';

const accountId = 'aaaaaaaa-0000-4000-8000-000000000001';
const accountEmail = 'made-up@example.com';

function show(status: 'none' | 'pending' | 'active' | 'deactivated') {
  const account =
    status === 'none' ? { accountId: null, accountEmail: null } : { accountId, accountEmail };
  const Stub = createRoutesStub([
    {
      path: '/',
      Component: () => (
        <EmployerAccountCard employerId="e1" contactEmail={null} status={status} {...account} />
      ),
    },
  ]);
  return render(<Stub />);
}

afterEach(() => vi.restoreAllMocks());

describe('<EmployerAccountCard>', () => {
  it.each([
    {
      status: 'pending',
      open: 'Cancel invite',
      title: 'Cancel this invite?',
      body: `The invitation link for ${accountEmail} will stop working. You can re-invite later from this page.`,
      confirm: 'Cancel Invite',
    },
    {
      status: 'active',
      open: 'Revoke access',
      title: 'Revoke this account?',
      body: `${accountEmail} will lose access immediately. You can re-invite later from this page.`,
      confirm: 'Revoke Access',
    },
    {
      status: 'deactivated',
      open: 'Revoke access',
      title: 'Revoke this account?',
      body: `The login for ${accountEmail} will be deleted. You can re-invite later from this page.`,
      confirm: 'Revoke Access',
    },
  ] as const)(
    '$status: names the address, then sends the id and status shown',
    ({ status, open, title, body, confirm }) => {
      let sent: unknown;
      vi.spyOn(HTMLFormElement.prototype, 'submit').mockImplementation(function (
        this: HTMLFormElement,
      ) {
        sent = Object.fromEntries(new FormData(this));
      });
      show(status);
      fireEvent.click(screen.getByRole('button', { name: open }));
      const dialog = within(screen.getByRole('dialog', { name: title }));
      expect(dialog.getByText(body)).toBeInTheDocument();
      expect(sent).toBeUndefined();
      fireEvent.click(dialog.getByRole('button', { name: confirm }));
      expect(sent).toEqual({ intent: 'revoke', accountId, shownStatus: status });
    },
  );

  it('with no account, offers nothing to remove', () => {
    const { container } = show('none');
    expect(container.querySelector('#employer-account-revoke-form')).toBeNull();
    expect(screen.getByRole('button', { name: 'Send invite' })).toBeInTheDocument();
  });
});
