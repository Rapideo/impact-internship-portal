import { describe, it, expect } from 'vitest';
import { clientIp } from '~/lib/client-ip.server';

const req = (headers: Record<string, string>) => new Request('https://x.test/login', { headers });

describe('clientIp', () => {
  it("prefers Vercel's own header", () => {
    expect(
      clientIp(req({ 'x-vercel-forwarded-for': '198.51.100.7', 'x-forwarded-for': '10.0.0.1' })),
    ).toBe('198.51.100.7');
  });

  it('falls back to the first x-forwarded-for hop', () => {
    expect(clientIp(req({ 'x-forwarded-for': '203.0.113.9, 10.0.0.2' }))).toBe('203.0.113.9');
  });

  it('returns "unknown" when neither header has an address', () => {
    expect(clientIp(req({}))).toBe('unknown');
    expect(clientIp(req({ 'x-forwarded-for': ' ' }))).toBe('unknown');
  });

  it('ignores the Netlify header, which a visitor to Vercel could send', () => {
    const forged = { 'x-nf-client-connection-ip': '192.0.2.1' };
    expect(clientIp(req(forged))).toBe('unknown');
    expect(clientIp(req({ ...forged, 'x-forwarded-for': '203.0.113.9' }))).toBe('203.0.113.9');
  });
});
