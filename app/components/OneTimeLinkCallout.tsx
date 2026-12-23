import { useRef, useState } from 'react';
import type { OneTimeLink } from '~/lib/account-links.server';
import { formatActivityTime } from '~/lib/format';

/**
 * An invite or reset link for the admin to pass on. Whoever holds it can set the password, so
 * give this only what an action returned: never put a link in loader data or an address.
 */
export function OneTimeLinkCallout({
  email,
  url,
  expiresAt,
  kind,
  emailFailed,
}: Pick<OneTimeLink, 'email' | 'url' | 'expiresAt' | 'kind' | 'emailFailed'>) {
  const [copiedUrl, setCopiedUrl] = useState<string | null>(null);
  const field = useRef<HTMLInputElement>(null);
  const label = kind === 'invite' ? 'Invite link' : 'Reset link';

  async function copy() {
    try {
      await navigator.clipboard.writeText(url);
      setCopiedUrl(url);
      setTimeout(() => setCopiedUrl(null), 2000);
    } catch {
      // Clipboard unavailable (insecure context / permissions), so leave it ready for Ctrl+C.
      field.current?.focus();
      field.current?.select();
    }
  }

  return (
    <div
      className="issued-callout"
      role="status"
      aria-atomic={false}
      data-testid="one-time-link"
      style={{ marginBottom: 18 }}
    >
      <div className="issued-callout__label">{label}</div>
      {emailFailed ? (
        <p className="issued-callout__body" style={{ margin: '0 0 12px' }}>
          The email could not be sent.
        </p>
      ) : null}
      <div className="issued-callout__row">
        <input
          ref={field}
          className="input"
          readOnly
          value={url}
          aria-label={label}
          style={{ flex: '1 1 280px', width: 'auto', minWidth: 0 }}
        />
        {/* Wide enough for either word, so the row stays still. */}
        <button
          type="button"
          className="btn btn--outline btn--sm"
          onClick={copy}
          style={{ minWidth: 88, justifyContent: 'center' }}
        >
          {copiedUrl === url ? 'Copied' : 'Copy'}
        </button>
      </div>
      <p className="issued-callout__body">
        {`Send this link to ${email} yourself. It works once and expires ${formatActivityTime(expiresAt)} (Indiana time).`}
      </p>
    </div>
  );
}
