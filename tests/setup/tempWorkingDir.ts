import fs from 'fs';
import os from 'os';
import path from 'path';

/**
 * Gives the test file its own temporary folder for uploads: the app's public
 * folder (PUBLIC_DIR) is <tempWorkingDir>/public, so uploads never touch the
 * repository. Scripts run with it as their working directory. Import it
 * before anything that loads the app: the public folder is resolved on load.
 *
 * The working directory itself isn't changed: under Jest, process.chdir moves
 * the operating system's directory while Node's path.resolve keeps its old
 * one, and the two drift apart between test files.
 */
export const tempWorkingDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mod20-test-'));
process.env.PUBLIC_DIR = path.join(tempWorkingDir, 'public');

afterAll(() => {
  fs.rmSync(tempWorkingDir, { recursive: true, force: true });
});
