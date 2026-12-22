/**
 * Stops the database scripts from reaching a Supabase project. `.env.local` still
 * points at one, and it holds testers' data that the Neon-era schema must never touch.
 * Throws without printing the URL, which carries a password.
 */
export function refuseSupabase(varName: string, url: string | undefined): void {
  if (!url) return; // each script reports a missing variable itself

  let hosts: string[];
  try {
    hosts = new URL(url).hostname.toLowerCase().split(',');
  } catch {
    throw new Error(
      `${varName} is not a valid URL, so its host cannot be checked. Refusing to run.`,
    );
  }
  if (hosts.some((host) => /(^|\.)supabase\.(co|com)\.?$/.test(host))) {
    throw new Error(
      `${varName} points at Supabase. This branch only works on plain Postgres: run ` +
        '`npm run db:local:start` and set DATABASE_URL to the local database first.',
    );
  }
}
