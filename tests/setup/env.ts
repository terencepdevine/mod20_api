/**
 * Settings the app reads, for tests only. config.env is never loaded: the
 * tests don't import server.ts, and database settings from the shell are
 * removed so nothing can reach a real database.
 */
delete process.env.DATABASE;
delete process.env.DATABASE_PASSWORD;

process.env.NODE_ENV = 'test';
process.env.JWT_SECRET = 'test-only-secret';
process.env.JWT_EXPIRES_IN = '1h';
process.env.JWT_COOKIE_EXPIRES_IN = '1';
process.env.CLIENT_URL = 'http://client.test';
process.env.EMAIL_FROM = 'Mod20 Tests <tests@example.com>';

// Media files always go to the test file's own folders (tests/setup/tempWorkingDir.ts), never to R2
process.env.MEDIA_STORAGE = 'local';
for (const name of ['MEDIA_PUBLIC_URL', 'R2_ENDPOINT', 'R2_ACCESS_KEY_ID', 'R2_SECRET_ACCESS_KEY', 'R2_PUBLIC_BUCKET', 'R2_PRIVATE_BUCKET']) {
  delete process.env[name];
}
