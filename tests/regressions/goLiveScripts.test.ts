// First: a temporary working directory, so no script reads config.env
import { tempWorkingDir } from '../setup/tempWorkingDir';
import { spawnSync } from 'child_process';
import path from 'path';
import { testDatabaseUri } from '../setup/database';

/**
 * scripts/checkMediaStorage.js and scripts/copyMediaToR2.js as the user runs
 * them. Without the R2 settings they stop before any network call, naming
 * what's missing and nothing else. Their R2 logic is tested with a fake
 * client in tests/r2GoLive.test.ts.
 */

const API_DIR = path.resolve(__dirname, '../..');

const run = (script: string, env: Record<string, string> = {}) =>
  spawnSync('node', [path.join(API_DIR, 'scripts', script)], {
    cwd: tempWorkingDir,
    encoding: 'utf8',
    env: { PATH: process.env.PATH, SystemRoot: process.env.SystemRoot, DATABASE: testDatabaseUri(), ...env } as NodeJS.ProcessEnv
  });

const SECRET = 'never-print-this-secret-5a7c';

it.each(['checkMediaStorage.js', 'copyMediaToR2.js'])('%s names the missing R2 settings and never prints a value', (script) => {
  const result = run(script, { R2_SECRET_ACCESS_KEY: SECRET, R2_ENDPOINT: 'https://account.r2.cloudflarestorage.com' });
  expect(result.status).toBe(1);
  const output = `${result.stdout}${result.stderr}`;
  expect(output).toMatch(/set MEDIA_PUBLIC_URL, R2_ACCESS_KEY_ID, R2_PUBLIC_BUCKET, R2_PRIVATE_BUCKET/);
  expect(output).not.toContain(SECRET);
});
