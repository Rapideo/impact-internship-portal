/**
 * The visitor's address, or `'unknown'`. Vercel sets `x-vercel-forwarded-for` itself and
 * overwrites one a visitor sends. Never trust another platform's header here: Vercel
 * passes those through, so a visitor could choose their own address.
 */
export function clientIp(request: Request): string {
  for (const name of ['x-vercel-forwarded-for', 'x-forwarded-for']) {
    const first = request.headers.get(name)?.split(',')[0]?.trim();
    if (first) return first;
  }
  return 'unknown';
}
