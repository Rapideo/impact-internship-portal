// Unit and component tests use no database, so no env file is loaded and these replace
// whatever the shell has set: modules that open a client on import still load, and a test
// that forgot to mock one cannot reach a real database. Tests that need one live in
// tests/rls/, which only runs against a local one.
Object.assign(process.env, {
  DATABASE_URL: 'postgresql://fake',
  DATABASE_POOL_URL: 'postgresql://fake',
  BETTER_AUTH_SECRET: 'fake',
  RESEND_API_KEY: 'fake',
  RESEND_FROM: 'fake@example.com',
  APP_URL: 'http://localhost:5173',
});
delete process.env.DATABASE_SERVICE_URL;
