import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

const { mockGetProgramInfo, mockSend } = vi.hoisted(() => ({
  mockGetProgramInfo: vi.fn(),
  mockSend: vi.fn(),
}));
vi.mock('~/lib/admin-queries.server', () => ({ getProgramInfo: mockGetProgramInfo }));
vi.mock('resend', () => ({
  Resend: class {
    emails = { send: mockSend };
  },
}));

import {
  DEFAULT_PROGRAM_NAME,
  emailConfigured,
  resolveProgramName,
  sendEmail,
} from '~/lib/email.server';

afterEach(() => vi.unstubAllEnvs());

describe('resolveProgramName', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('uses the program_info row an admin edits in Settings', async () => {
    mockGetProgramInfo.mockResolvedValue({ id: 1, programName: 'HirePath' });
    expect(await resolveProgramName()).toBe('HirePath');
  });

  it('falls back when no program_info row exists', async () => {
    mockGetProgramInfo.mockResolvedValue(null);
    expect(await resolveProgramName()).toBe(DEFAULT_PROGRAM_NAME);
  });

  it('falls back when the stored name is blank or whitespace', async () => {
    mockGetProgramInfo.mockResolvedValue({ id: 1, programName: '   ' });
    expect(await resolveProgramName()).toBe(DEFAULT_PROGRAM_NAME);
  });

  it('falls back rather than throwing when the lookup fails', async () => {
    mockGetProgramInfo.mockRejectedValue(new Error('connection refused'));
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    expect(await resolveProgramName()).toBe(DEFAULT_PROGRAM_NAME);
    expect(warn).toHaveBeenCalled();
    warn.mockRestore();
  });
});

describe('emailConfigured', () => {
  it('needs both the key and the sender', () => {
    for (const [key, from, expected] of [
      ['k', 'a@example.com', true],
      ['k', '', false],
      ['', 'a@example.com', false],
    ] as const) {
      vi.stubEnv('RESEND_API_KEY', key);
      vi.stubEnv('RESEND_FROM', from);
      expect(emailConfigured()).toBe(expected);
    }
  });
});

describe('sendEmail', () => {
  it("throws Resend's error code without its message, which can quote addresses", async () => {
    mockSend.mockResolvedValue({
      error: { name: 'validation_error', message: 'only to someone@example.com' },
    });
    await expect(sendEmail({ to: 'x@example.com', subject: 's', text: 't' })).rejects.toThrow(
      /^Email was not sent: validation_error$/,
    );
  });
});
