import fs from 'fs';
import os from 'os';
import path from 'path';

/**
 * Moves the test file into its own temporary working directory, so uploads
 * (written to public/... relative to it) never touch the repository. Import
 * it before anything that loads the app: app.ts resolves public/ on load.
 */
export const tempWorkingDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mod20-test-'));
const original = process.cwd();
process.chdir(tempWorkingDir);

afterAll(() => {
  process.chdir(original);
  fs.rmSync(tempWorkingDir, { recursive: true, force: true });
});
