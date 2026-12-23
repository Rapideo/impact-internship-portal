import { redirect } from 'react-router';
import type { Route } from './+types/sign-out';
import { signOut } from '~/lib/auth.server';

export async function action({ request }: Route.ActionArgs) {
  const headers = new Headers();
  // Throws if the session could not be ended. Better an error page than seeming signed out.
  await signOut(request, headers);
  throw redirect('/login', { headers });
}

export async function loader() {
  throw redirect('/login');
}
