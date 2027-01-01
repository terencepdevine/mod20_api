const dotenv = require('dotenv');

/**
 * Checks the Cloudflare R2 settings before the site uses them: writes a
 * small test file to each bucket, reads the public one at its public
 * address (MEDIA_PUBLIC_URL), confirms the private one can't be read without
 * a key, and removes both. Works whatever MEDIA_STORAGE is, so it can be
 * run before switching. Prints only setting names and results, never a key.
 *
 * Not a migration: run it yourself. Uses the compiled code, so run
 * `npm run build` first. Usage (from the mod20_api folder):
 *   node scripts/checkMediaStorage.js
 * Exits with 1 when a step fails.
 */

// config.env, unless the settings are already in the environment (the host's settings win)
dotenv.config({ path: './config.env', quiet: true });

const dist = (file) => require(`../dist/mod20_api/${file}`);

async function checkMediaStorage() {
  const { r2Settings, createR2Client } = dist('utils/mediaStorage');
  const { checkR2Storage } = dist('utils/r2GoLive');
  const { config, missing } = r2Settings();
  if (!config) {
    console.error(`Can't check R2: set ${missing.join(', ')} (see config.env.example).`);
    process.exitCode = 1;
    return;
  }

  console.log(`Checking R2: public bucket ${config.R2_PUBLIC_BUCKET} at ${config.MEDIA_PUBLIC_URL}, private bucket ${config.R2_PRIVATE_BUCKET}.\n`);
  const steps = await checkR2Storage(config, createR2Client(config), fetch);
  for (const { step, ok, detail } of steps) console.log(`  ${ok ? 'ok  ' : 'FAIL'} ${step}: ${detail}`);
  const failed = steps.filter((step) => !step.ok).length;
  console.log(failed ? `\n${failed} step(s) failed.` : '\nR2 is ready: both buckets work, and only the public one can be read.');
  if (failed) process.exitCode = 1;
}

checkMediaStorage().catch((error) => {
  console.error('Checking R2 failed:', error.message);
  process.exitCode = 1;
});
