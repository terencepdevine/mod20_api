// First: a temporary working directory, so no script reads config.env
import { tempWorkingDir } from '../setup/tempWorkingDir';
import { spawnSync } from 'child_process';
import fs from 'fs';
import path from 'path';
import mongoose from 'mongoose';
import { testDatabaseUri } from '../setup/database';
import { createAdmin, createSystem } from '../helpers';

/**
 * The migration runner (scripts/migrate.js) against this test file's
 * in-memory database: it lists what hasn't run, marks older migrations as
 * run without running them, and runs the rest in order, recording each.
 */

const API_DIR = path.resolve(__dirname, '../..');
const SCRIPTS_DIR = path.join(API_DIR, 'scripts');

const migrate = (...args: string[]) => {
  const result = spawnSync('node', [path.join(SCRIPTS_DIR, 'migrate.js'), ...args], {
    cwd: tempWorkingDir,
    encoding: 'utf8',
    env: { PATH: process.env.PATH, SystemRoot: process.env.SystemRoot, DATABASE: testDatabaseUri() }
  });
  return { status: result.status, output: `${result.stdout}${result.stderr}` };
};

const records = () => mongoose.connection.collection('migrations').find().toArray();
// The migrations the runner lists as not run yet
const pending = (output: string) => [...output.matchAll(/^ {2}(\d{4}-\d{2}-\d{2}-\w+)$/gm)].map((match) => match[1]);

beforeAll(async () => {
  if (!fs.existsSync(path.join(API_DIR, 'dist/mod20_api/server.js'))) throw new Error('Build the API first (npm run build)');
  await createSystem(await createAdmin(), 'Migrations');
});

it('lists every migration script, in date order, until they have run', () => {
  const { status, output } = migrate();
  expect(status).toBe(0);
  const listed = pending(output);
  // Every script but the runner, its connection and the go-live tools (run by hand) is a migration
  const notMigrations = ['connectDB.js', 'migrate.js', 'checkMediaStorage.js', 'copyMediaToR2.js'];
  const scripts = fs.readdirSync(SCRIPTS_DIR).filter((file) => !notMigrations.includes(file));
  expect(listed.map((id) => `${id.slice(11)}.js`).sort()).toEqual(scripts.sort());
  expect(listed.map((id) => id.slice(0, 10))).toEqual(listed.map((id) => id.slice(0, 10)).sort());
});

it('marks migrations as run only with --apply, and refuses an unknown name', async () => {
  expect(migrate('--mark', '--through', 'updateSystemListDetails').output).toMatch(/to mark as run/);
  expect(await records()).toHaveLength(0);

  expect(migrate('--mark', 'noSuchScript', '--apply')).toMatchObject({ status: 1, output: expect.stringMatching(/No migration "noSuchScript"/) });

  const { status, output } = migrate('--mark', '--through', 'updateSystemListDetails', '--apply');
  expect(status).toBe(0);
  expect(output).toMatch(/36 migration\(s\) marked as run/);
  expect(pending(migrate().output)).toEqual([
    '2026-12-25-convertArmor',
    '2026-12-25-syncIndexes',
    '2026-12-26-fillMissingArrays',
    '2027-01-01-moveMediaLibrary'
  ]);
});

it('runs the rest in order with --apply, records them, and then has nothing to run', async () => {
  const { status, output } = migrate('--apply');
  expect(status).toBe(0);
  expect(output.indexOf('=== 2026-12-25-convertArmor')).toBeLessThan(output.indexOf('=== 2026-12-25-syncIndexes'));
  expect(output).toMatch(/4 migration\(s\) run/);

  const ran = (await records()).filter((record) => record.ranAt);
  expect(ran.map((record) => record._id)).toEqual([
    '2026-12-25-convertArmor',
    '2026-12-25-syncIndexes',
    '2026-12-26-fillMissingArrays',
    '2027-01-01-moveMediaLibrary'
  ]);
  expect(migrate().output).toMatch(/Every migration has run/);
});
