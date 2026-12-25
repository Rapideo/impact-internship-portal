import { describe, it, expect, vi, afterEach } from 'vitest';
import { act, fireEvent, render, screen } from '@testing-library/react';
import { OneTimeLinkCallout } from '~/components/OneTimeLinkCallout';

const url = 'http://localhost:5173/auth/accept?token=made-up';
const email = 'made-up@example.com';
const link = { kind: 'invite', email, url, expiresAt: new Date('2026-01-08T01:30:00Z') } as const;

const setClipboard = (writeText?: (text: string) => Promise<void>) =>
  Object.defineProperty(navigator, 'clipboard', {
    configurable: true,
    value: writeText && { writeText },
  });
const click = () => act(async () => void fireEvent.click(screen.getByRole('button')));
const field = () => screen.getByRole<HTMLInputElement>('textbox');

afterEach(() => {
  setClipboard(undefined);
  vi.useRealTimers();
});

describe('<OneTimeLinkCallout>', () => {
  it('shows the link read-only, whose it is, and when it expires in Indiana time', () => {
    const { container } = render(<OneTimeLinkCallout {...link} emailFailed={false} />);
    expect(field()).toHaveValue(url);
    expect(field()).toHaveAttribute('readonly');
    expect(field()).toHaveAccessibleName('Invite link');
    // 01:30 UTC on the 8th is the evening of the 7th there.
    expect(container).toHaveTextContent(
      'Send this link to made-up@example.com yourself. It works once and expires 01.07.2026 · 20:30 (Indiana time).',
    );
    expect(container).not.toHaveTextContent('could not be sent');
  });

  it('names a reset link, and says when the email could not be sent', () => {
    render(<OneTimeLinkCallout {...link} kind="reset" emailFailed />);
    expect(field()).toHaveAccessibleName('Reset link');
    expect(screen.getByText('The email could not be sent.')).toBeInTheDocument();
  });

  it('copies the link, says so, then goes back', async () => {
    vi.useFakeTimers();
    const writeText = vi.fn(async () => {});
    setClipboard(writeText);
    render(<OneTimeLinkCallout {...link} emailFailed={false} />);
    await click();
    expect(writeText).toHaveBeenCalledWith(url);
    expect(screen.getByRole('button')).toHaveTextContent('Copied');
    act(() => void vi.advanceTimersByTime(2000));
    expect(screen.getByRole('button')).toHaveTextContent(/^Copy$/);
  });

  it('does not say a newer link was copied when an older one was', async () => {
    setClipboard(async () => {});
    const { rerender } = render(<OneTimeLinkCallout {...link} emailFailed={false} />);
    await click();
    rerender(<OneTimeLinkCallout {...link} url={`${url}-2`} emailFailed={false} />);
    expect(screen.getByRole('button')).toHaveTextContent(/^Copy$/);
  });

  it.each([
    ['refused', () => Promise.reject(new Error('NotAllowedError'))],
    ['missing', undefined],
  ])('selects the link to copy by hand when the clipboard is %s', async (_, writeText) => {
    setClipboard(writeText);
    render(<OneTimeLinkCallout {...link} emailFailed={false} />);
    await click();
    expect(field()).toHaveFocus();
    expect([field().selectionStart, field().selectionEnd]).toEqual([0, url.length]);
    expect(screen.getByRole('button')).toHaveTextContent(/^Copy$/);
  });
});
