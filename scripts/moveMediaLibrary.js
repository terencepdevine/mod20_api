const fs = require('fs');
const path = require('path');
const mongoose = require('mongoose');
const connectDB = require('./connectDB');

/**
 * Moves the old image and PDF libraries (/images, /pdfs) into the media
 * library (/media):
 * - each old Image and Pdf record becomes a media record with the same id,
 *   so entries keep their images. The file goes through the same upload
 *   code as POST /media: new sizes, stored wherever MEDIA_STORAGE says.
 * - the title comes from the original file name; tags and the upload date
 *   are kept. Alt text someone wrote is kept; the old automatic alt text
 *   ("race image", "Fighter image", the file name) and descriptions are not.
 * - every character sheet with a fileId gets the mediaId of its PDF; the
 *   fileId stays for now
 * Missing or unreadable files are listed by name and skipped. The old
 * records and files are never changed or deleted. Safe to run again: what
 * has moved is skipped, and new uploads to the old libraries are picked up.
 *
 * Reads the old files from PUBLIC_DIR (public/ in the folder it runs in),
 * so run it where the uploads are. Uses the compiled code, so run
 * `npm run build` first. Dry run by default. Usage (from the mod20_api folder):
 *   node scripts/moveMediaLibrary.js           # report only, changes nothing
 *   node scripts/moveMediaLibrary.js --apply   # move and link
 */
const apply = process.argv.includes('--apply');
const dist = (file) => require(`../dist/mod20_api/${file}`);

// What the old client wrote as alt text: "<entity type> image" ...
const ENTITY_TYPES = ['background', 'equipment', 'feat', 'power system', 'power', 'race', 'role', 'subrole', 'system', 'track', 'trait'];

const stem = (name) => path.basename(name, path.extname(name));

/**
 * The alt text to keep: empty when it was written automatically, as
 * "<entity type> image", "<a role's name> image" (an older client used the
 * role's name), or the file name (the old API's default)
 */
const keptAlt = (image, roleNames) => {
  const alt = (image.alt ?? '').trim();
  const lower = alt.toLowerCase();
  const fileNames = [image.originalName, image.filename].filter(Boolean).flatMap((name) => [name, stem(name)]);
  if (!alt || fileNames.some((name) => name.trim().toLowerCase() === lower)) return '';
  const subject = lower.match(/^(.+) image$/)?.[1];
  if (subject && (ENTITY_TYPES.includes(subject) || roleNames.has(subject))) return '';
  return alt;
};

// Old tags as the media library keeps them: trimmed, each once whatever its capitals, at most 20
const keptTags = (tags = []) => {
  const kept = [];
  for (const tag of tags.map((entry) => String(entry).trim().slice(0, 50)).filter(Boolean)) {
    if (!kept.some((other) => other.toLowerCase() === tag.toLowerCase())) kept.push(tag);
  }
  return kept.slice(0, 20);
};

async function moveMediaLibrary() {
  try {
    await connectDB();
    // Loaded after connectDB, which reads config.env (PUBLIC_DIR, MEDIA_STORAGE, ...)
    const { mediaStorageProblems } = dist('utils/mediaStorage');
    const problemsWithStorage = mediaStorageProblems();
    if (problemsWithStorage.length) throw new Error(`${problemsWithStorage.join('; ')} (see config.env.example)`);

    ['raceModel', 'roleModel', 'subroleModel', 'backgroundModel', 'systemModel'].forEach((model) => dist(`models/${model}`));
    const Image = dist('models/imageModel');
    const Pdf = dist('models/pdfModel');
    const Media = dist('models/mediaModel');
    const System = mongoose.model('System');
    const Role = mongoose.model('Role');
    const { IMAGE_MEDIA_DIR, PDF_LIBRARY_DIR } = dist('utils/mediaFiles');
    const { storeMediaUpload } = dist('utils/mediaUpload');
    const { systemSpelling, titleFromName } = dist('utils/mediaLibrary');
    const { inspectImage, looksLikePdf, IMAGE_MAX_BYTES } = dist('utils/uploadChecks');

    console.log(apply ? 'Moving files into the media library.\n' : 'Dry run: nothing will be written (use --apply).\n');
    const counts = { images: 0, pdfs: 0, skipped: 0, sheets: 0, problems: 0 };
    const problem = (text) => {
      counts.problems++;
      console.log(`  ${text}`);
    };

    const systems = new Set((await System.find({}, '_id', { skipPopulation: true }).lean()).map((system) => String(system._id)));
    const moved = new Set((await Media.find({}, '_id').lean()).map((media) => String(media._id)));
    // Ids that are (or, in a dry run, would be) in the media library after this run
    const inLibrary = new Set(moved);

    // Lower-case role names by system, for the old "<role name> image" alt text
    const roleNames = new Map();
    for (const role of await Role.find({}, 'name system', { skipPopulation: true }).lean()) {
      const key = String(role.system);
      if (!roleNames.has(key)) roleNames.set(key, new Set());
      roleNames.get(key).add(role.name.trim().toLowerCase());
    }

    // Moves one old record, or lists why it can't be
    const move = async (record, kind, dir, check) => {
      const id = String(record._id);
      const label = `${record.filename} (${id})`;
      if (moved.has(id)) {
        counts.skipped++;
        return;
      }
      if (!systems.has(String(record.system))) return problem(`${kind} ${label}: its system no longer exists`);
      const file = path.join(dir, record.filename);
      if (!fs.existsSync(file)) return problem(`${kind} ${label}: missing file`);
      let buffer;
      try {
        buffer = await fs.promises.readFile(file);
        await check(buffer);
      } catch (error) {
        return problem(`${kind} ${label}: ${error.message}`);
      }
      const systemId = String(record.system);
      const upload = {
        buffer,
        originalName: record.originalName || record.filename,
        systemId,
        id: record._id,
        title: titleFromName(record.originalName || record.filename),
        uploadedAt: record.uploadedAt,
        ...(kind === 'image' && {
          tags: await systemSpelling(systemId, keptTags(record.tags)),
          alt: keptAlt(record, roleNames.get(systemId) ?? new Set())
        })
      };
      if (apply) {
        try {
          await storeMediaUpload(upload);
        } catch (error) {
          return problem(`${kind} ${label}: ${error.message}`);
        }
      }
      inLibrary.add(id);
      counts[kind === 'image' ? 'images' : 'pdfs']++;
      console.log(`  ${kind} ${label} -> "${upload.title}"${upload.alt ? `, alt "${upload.alt}"` : ''}${upload.tags?.length ? `, tags ${upload.tags.join(', ')}` : ''}`);
    };

    console.log('Images:');
    for (const image of await Image.find({}).sort({ uploadedAt: 1, _id: 1 }).lean()) {
      await move(image, 'image', IMAGE_MEDIA_DIR, async (buffer) => {
        await inspectImage(buffer);
        if (buffer.length > IMAGE_MAX_BYTES) throw new Error('larger than the 10 MB limit for images');
      });
    }

    console.log('\nPDFs:');
    const pdfs = await Pdf.find({}).sort({ uploadedAt: 1, _id: 1 }).lean();
    for (const pdf of pdfs) {
      await move(pdf, 'pdf', PDF_LIBRARY_DIR, async (buffer) => {
        if (!looksLikePdf(buffer)) throw new Error('not a PDF');
      });
    }

    // Character sheets: each fileId gets its PDF's media id (the same as the old record's)
    console.log('\nCharacter sheets:');
    const pdfByName = new Map(pdfs.map((pdf) => [pdf.filename, pdf]));
    for (const modelName of ['Race', 'Role', 'Subrole', 'Background']) {
      const Model = mongoose.model(modelName);
      const docs = await Model.find({ 'characterSheets.fileId': { $exists: true, $nin: [null, ''] } }, 'name characterSheets')
        .setOptions({ skipPopulation: true })
        .lean();
      for (const doc of docs) {
        let changed = false;
        const sheets = doc.characterSheets.map((sheet) => {
          if (!sheet.fileId || sheet.mediaId) return sheet;
          const pdf = pdfByName.get(sheet.fileId);
          if (!pdf) {
            problem(`${modelName} "${doc.name}", sheet "${sheet.name}": no PDF ${sheet.fileId}`);
            return sheet;
          }
          if (!inLibrary.has(String(pdf._id))) {
            problem(`${modelName} "${doc.name}", sheet "${sheet.name}": PDF ${sheet.fileId} wasn't moved`);
            return sheet;
          }
          changed = true;
          counts.sheets++;
          console.log(`  ${modelName} "${doc.name}", sheet "${sheet.name}" -> ${pdf._id}`);
          return { ...sheet, mediaId: String(pdf._id) };
        });
        // Written as stored, without the model's hooks
        if (changed && apply) await Model.collection.updateOne({ _id: doc._id }, { $set: { characterSheets: sheets } });
      }
    }

    const verb = apply ? 'moved' : 'to move';
    console.log(
      `\n${counts.images} image(s) and ${counts.pdfs} PDF(s) ${verb}; ${counts.skipped} already moved; ` +
        `${counts.sheets} character sheet(s) ${apply ? 'linked' : 'to link'}; ${counts.problems} problem(s) listed.`
    );
  } catch (error) {
    console.error('Moving the media library failed:', error.message);
    process.exitCode = 1;
  } finally {
    await mongoose.disconnect();
  }
}

moveMediaLibrary();
