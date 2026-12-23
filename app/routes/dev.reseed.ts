// Dev-only: the "Reseed dev data" button in Settings → Program Info posts here, and this
// runs `db/seed.ts`, the script behind `npm run db:seed`.
//
// Kept off production three ways: `app/routes.ts` does not register the route in a
// production build, the handlers below answer 404 in one, and the button is not shown.
// Whatever the build, both this route and the script refuse any database that
// `assertTarget` does not recognise as local or staging.

import { redirect, type ActionFunctionArgs } from 'react-router';
import { spawn } from 'node:child_process';
import { assertTarget, SEED_TARGETS } from '../../db/environments';
import { requireAdmin } from '~/lib/admin-guard.server';
import { safeError } from '~/lib/safe-error';

function refuseInProd(): never | void {
  // `import.meta.env.DEV`, not `process.env.NODE_ENV`: a server can run a production
  // build with NODE_ENV unset, as Netlify's did, and the old check then never fired.
  if (!import.meta.env.DEV) {
    throw new Response('Not Found', { status: 404 });
  }
}

export async function loader() {
  refuseInProd();
  // POST-only — block direct browser GETs.
  throw new Response('Method Not Allowed', { status: 405 });
}

export async function action({ request }: ActionFunctionArgs) {
  refuseInProd();
  const { headers } = await requireAdmin(request);
  const finish = (outcome: 'done' | 'failed' | 'refused') =>
    redirect(`/admin/settings/program-info?reseed=${outcome}`, { headers });

  try {
    assertTarget(process.env.DATABASE_URL, SEED_TARGETS);
  } catch (err) {
    console.error('[dev/reseed] refused:', safeError(err));
    throw finish('refused');
  }

  const result = await new Promise<{ code: number; output: string }>((resolve) => {
    // Node itself rather than `npm`: Windows cannot start `npm.cmd` without a shell.
    const child = spawn(process.execPath, ['--import', 'tsx', 'db/seed.ts'], {
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let output = '';
    child.stdout.on('data', (c: Buffer) => {
      output += c.toString();
    });
    child.stderr.on('data', (c: Buffer) => {
      output += c.toString();
    });
    child.on('close', (code) => resolve({ code: code ?? -1, output }));
    child.on('error', (err) => resolve({ code: -1, output: String(err) }));
  });

  if (result.code !== 0) {
    console.error('[dev/reseed] the seed failed', result.output);
    throw finish('failed');
  }
  console.log('[dev/reseed] reseed complete');
  throw finish('done');
}
