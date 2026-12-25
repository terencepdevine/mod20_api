const fs = require('fs');
const path = require('path');
const mongoose = require('mongoose');
const sharp = require('sharp');
const connectDB = require('./connectDB');

/**
 * Checks the media library against its files:
 * - corrects each image's stored width, height and mimetype from its file
 *   (size as displayed, after EXIF rotation)
 * - lists images and PDFs whose file is missing
 * - lists files that aren't real images (or PDFs)
 * - lists records that point at images or PDFs that don't exist, or that
 *   belong to another system
 * Only the corrections are written, and only with --apply. It never deletes
 * files or records: fix what it lists in the admin.
 *
 * Uses the compiled models, so run `npm run build` first.
 * Dry run by default. Usage (from the mod20_api folder):
 *   node scripts/fixImageRecords.js           # report only, changes nothing
 *   node scripts/fixImageRecords.js --apply   # write the corrections
 */
const apply = process.argv.includes('--apply');
const dist = (file) => require(`../dist/mod20_api/${file}`);

// What sharp detects, as uploads store it (see imageController IMAGE_FORMATS)
const MIMETYPES = { jpeg: 'image/jpeg', png: 'image/png', webp: 'image/webp', gif: 'image/gif', avif: 'image/avif' };

/** The values at a dotted path, through arrays at any step */
const valuesAt = (doc, dotted) =>
  dotted
    .split('.')
    .reduce(
      (values, key) => values.flatMap((value) => (Array.isArray(value) ? value : [value])).map((value) => value?.[key]),
      [doc]
    )
    .flatMap((value) => (Array.isArray(value) ? value : [value]))
    .filter(Boolean)
    .map(String);

/** An image file's format and displayed size, or null when sharp can't read it */
const readImage = async (file) => {
  try {
    const metadata = await sharp(file).metadata();
    const format = metadata.format === 'heif' && metadata.compression === 'av1' ? 'avif' : metadata.format;
    return { mimetype: MIMETYPES[format], format, ...metadata.autoOrient };
  } catch {
    return null;
  }
};

async function fixImageRecords() {
  try {
    await connectDB();
    // Every model a reference can point from
    ['raceModel', 'roleModel', 'subroleModel', 'backgroundModel', 'equipmentModel', 'featModel', 'powerModel', 'systemModel'].forEach(
      (model) => dist(`models/${model}`)
    );
    const Image = dist('models/imageModel');
    const Pdf = dist('models/pdfModel');
    const { IMAGE_MEDIA_DIR, PDF_LIBRARY_DIR } = dist('utils/mediaFiles');
    const { IMAGE_REFERENCES, PDF_REFERENCES } = dist('utils/mediaRefs');

    console.log(apply ? 'Applying corrections.\n' : 'Dry run: nothing will be written (use --apply).\n');
    let corrected = 0;
    let problems = 0;
    const problem = (text) => {
      problems++;
      console.log(`  ${text}`);
    };

    console.log('Images:');
    const images = await Image.find({}, 'filename originalName mimetype dimensions system').lean();
    for (const image of images) {
      const file = path.join(IMAGE_MEDIA_DIR, image.filename);
      const label = `${image.filename} (${image._id})`;
      if (!fs.existsSync(file)) {
        problem(`missing file: ${label}`);
        continue;
      }
      const read = await readImage(file);
      if (!read?.mimetype || !read.width || !read.height) {
        problem(`not an accepted image (${read?.format ?? 'unreadable'}): ${label}`);
        continue;
      }
      const { width, height } = image.dimensions ?? {};
      if (width === read.width && height === read.height && image.mimetype === read.mimetype) continue;
      console.log(`  ${label}: ${width} x ${height} ${image.mimetype} -> ${read.width} x ${read.height} ${read.mimetype}`);
      corrected++;
      if (apply) {
        await Image.updateOne(
          { _id: image._id },
          { $set: { 'dimensions.width': read.width, 'dimensions.height': read.height, mimetype: read.mimetype } }
        );
      }
    }

    console.log('\nPDFs:');
    const pdfs = await Pdf.find({}, 'filename system').lean();
    for (const pdf of pdfs) {
      const file = path.join(PDF_LIBRARY_DIR, pdf.filename);
      const label = `${pdf.filename} (${pdf._id})`;
      if (!fs.existsSync(file)) {
        problem(`missing file: ${label}`);
        continue;
      }
      const handle = await fs.promises.open(file, 'r');
      const start = Buffer.alloc(5);
      await handle.read(start, 0, 5, 0);
      await handle.close();
      if (start.toString('latin1') !== '%PDF-') problem(`not a PDF: ${label}`);
    }

    console.log('\nReferences:');
    // Images are referenced by id, PDFs by filename
    const systemOf = new Map([
      ...images.map((image) => [String(image._id), String(image.system)]),
      ...pdfs.map((pdf) => [pdf.filename, String(pdf.system)])
    ]);
    for (const [references, kind] of [
      [IMAGE_REFERENCES, 'image'],
      [PDF_REFERENCES, 'PDF']
    ]) {
      for (const { modelName, path: field, usedBy } of references) {
        const Model = mongoose.model(modelName);
        const docs = await Model.find({ [field]: { $exists: true, $nin: [null, ''] } }, `name system ${field}`)
          .setOptions({ skipPopulation: true })
          .lean();
        for (const doc of docs) {
          // A system's own images are its; everything else's are its system's
          const ownSystem = String(modelName === 'System' ? doc._id : doc.system);
          for (const id of valuesAt(doc, field)) {
            if (!systemOf.has(id)) problem(`${usedBy} "${doc.name}": no ${kind} ${id}`);
            else if (systemOf.get(id) !== ownSystem) problem(`${usedBy} "${doc.name}": ${kind} ${id} belongs to another system`);
          }
        }
      }
    }

    console.log(`\n${corrected} image record(s) ${apply ? 'corrected' : 'to correct'}; ${problems} problem(s) listed.`);
  } catch (error) {
    console.error('Checking image records failed:', error);
    process.exitCode = 1;
  } finally {
    await mongoose.disconnect();
  }
}

fixImageRecords();
