const mongoose = require('mongoose');
const connectDB = require('./connectDB');

/**
 * Copies every media library file from the local folders (public/media and
 * private/media beside PUBLIC_DIR) to the R2 buckets, under the same keys,
 * with the same content types and cache time. Files already in the bucket at
 * the same size are skipped, so it can be run again safely. Works from the
 * media records in the database, whatever MEDIA_STORAGE is. Never changes or
 * deletes the local files or the records.
 *
 * Not a migration: run it yourself, where the local files are, before
 * switching MEDIA_STORAGE to r2. Uses the compiled code, so run
 * `npm run build` first. Dry run by default. Usage (from the mod20_api folder):
 *   node scripts/copyMediaToR2.js           # what it would copy
 *   node scripts/copyMediaToR2.js --apply   # copy
 * Ends with the number copied, skipped and missing; exits with 1 if a copy failed.
 */
const apply = process.argv.includes('--apply');
const dist = (file) => require(`../dist/mod20_api/${file}`);

async function copyMediaToR2() {
  try {
    await connectDB();
    // Loaded after connectDB, which reads config.env (PUBLIC_DIR, the R2 settings)
    const { r2Settings, createR2Client, LOCAL_PUBLIC_MEDIA_DIR, LOCAL_PRIVATE_MEDIA_DIR } = dist('utils/mediaStorage');
    const { mediaFilesToCopy, copyFilesToR2 } = dist('utils/r2GoLive');
    const Media = dist('models/mediaModel');
    const { config, missing } = r2Settings();
    if (!config) throw new Error(`set ${missing.join(', ')} (see config.env.example)`);

    console.log(apply ? 'Copying media files to R2.\n' : 'Dry run: nothing will be copied (use --apply).\n');
    console.log(`From ${LOCAL_PUBLIC_MEDIA_DIR} and ${LOCAL_PRIVATE_MEDIA_DIR}`);
    console.log(`To ${config.R2_PUBLIC_BUCKET} (public) and ${config.R2_PRIVATE_BUCKET} (private)\n`);

    const records = await Media.find({}, 'title mimetype storageKeys').sort({ _id: 1 }).lean();
    const files = mediaFilesToCopy(records, LOCAL_PUBLIC_MEDIA_DIR, LOCAL_PRIVATE_MEDIA_DIR);
    const counts = await copyFilesToR2(files, config, createR2Client(config), { apply, log: (line) => console.log(line) });

    console.log(
      `\n${files.length} file(s) in ${records.length} media record(s): ${counts.copied} ${apply ? 'copied' : 'to copy'}, ` +
        `${counts.skipped} skipped (already there), ${counts.missing} missing locally${counts.failed ? `, ${counts.failed} failed` : ''}.`
    );
    if (counts.failed) process.exitCode = 1;
  } catch (error) {
    console.error('Copying media to R2 failed:', error.message);
    process.exitCode = 1;
  } finally {
    await mongoose.disconnect();
  }
}

copyMediaToR2();
