import { Schema } from 'mongoose';

// A downloadable character sheet (DownloadableFileType): a name, a position
// and one PDF, either a media library PDF (mediaId) or an old PDF library
// file (fileId, its file name). Checked by parseCharacterSheets and
// assertMediaInSystem before saving.
export const characterSheetSchema = new Schema({
  name: { type: String, required: true },
  fileId: String,
  mediaId: String,
  orderby: { type: Number, required: true, default: 0 }
});

characterSheetSchema.pre('validate', function () {
  // Sheets moved into the media library keep their old fileId beside their mediaId
  if (!this.fileId && !this.mediaId) this.invalidate('mediaId', 'A character sheet needs a mediaId or a fileId');
});
