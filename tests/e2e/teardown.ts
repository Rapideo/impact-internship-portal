import { ADMIN, EMPLOYER, withDatabase } from './support';

/** End the sessions every spec started with the two shared accounts. */
export default () =>
  withDatabase(
    (sql) => sql`
      DELETE FROM auth.sessions s USING auth.users u
      WHERE u.id = s.user_id AND u.email IN ${sql([ADMIN.email, EMPLOYER.email])}`,
  );
