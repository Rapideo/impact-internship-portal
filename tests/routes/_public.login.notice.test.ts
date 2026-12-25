// /login is the landing spot for several redirects that carry a reason in the
// query string. None of them were rendered, so a dead recovery link looked
// exactly like arriving at the sign-in page normally — which is what made the
// 2026-09-22 reset failure so hard to read.

import { describe, it, expect } from 'vitest';
import { loginNotice } from '~/routes/_public.login';

const notice = (qs: string, canEmail = true) => loginNotice(new URLSearchParams(qs), canEmail);

describe('loginNotice', () => {
  it('confirms a completed password reset', () => {
    expect(notice('reset=ok')).toEqual({
      tone: 'success',
      message: 'Password updated. Sign in with your new password.',
    });
  });

  it('confirms a password set from an invite, when signing in then failed', () => {
    expect(notice('accept=ok')).toEqual({
      tone: 'success',
      message: 'Your password is set. Sign in with your email and new password.',
    });
  });

  it('explains a dead link', () => {
    expect(notice('error=link-invalid')).toEqual({
      tone: 'danger',
      message: 'That link has expired or has already been used. Request a new one.',
    });
  });

  it('sends people to their administrator for a new link when the portal sends no email', () => {
    expect(notice('error=link-invalid', false)).toEqual({
      tone: 'danger',
      message: 'That link is no longer valid. Ask your administrator for a new one.',
    });
  });

  it('explains both employer-scope redirects the employer layout sends', () => {
    for (const code of ['no-employer', 'employer-missing']) {
      const n = notice(`error=${code}`);
      expect(n?.tone).toBe('danger');
      expect(n?.message).toMatch(/not linked to an employer/i);
    }
  });

  it('returns nothing for a plain visit or an unknown code', () => {
    expect(notice('')).toBeNull();
    expect(notice('error=something-else')).toBeNull();
    expect(notice('reset=nope')).toBeNull();
  });
});
