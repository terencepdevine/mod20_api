import { Request, Response, NextFunction } from 'express';
import multer from 'multer';
import path from 'path';
import fs from 'fs';

const Pdf = require('../models/pdfModel');
const System = require('../models/systemModel');
const AppError = require('../utils/appError');
const catchAsync = require('../utils/catchAsync');
import { PDF_LIBRARY_DIR, removePdfFile, uploadBaseName } from '../utils/mediaFiles';
import { findMediaUsers, PDF_REFERENCES } from '../utils/mediaRefs';
import { isHexId } from '../utils/objectId';
import { sendItem, sendDeleted } from '../utils/respond';
import { findList, ListOptions, parseListQuery, sendListResult } from '../utils/listQuery';

const PDF_LIST: ListOptions = {
  sortFields: { uploadedAt: 'uploadedAt', originalName: 'originalName' },
  defaultSort: { uploadedAt: -1 },
  searchFields: ['originalName', 'filename']
};

interface RequestWithFile extends Request {
  file?: Express.Multer.File;
}

// Every PDF starts with this, whatever its name or the type the browser sent
const PDF_SIGNATURE = Buffer.from('%PDF-');

// Uploads stay in memory until every check passes
const upload = multer({
  storage: multer.memoryStorage(),
  limits: {
    fileSize: 50 * 1024 * 1024 // 50MB limit
  }
});

exports.uploadPdfMiddleware = upload.single('pdf');

/**
 * Uploads a PDF to a system's library. The content must start like a PDF and
 * the system must exist before anything is written; it's always saved as .pdf.
 */
exports.uploadPdf = catchAsync(
  async (req: RequestWithFile, res: Response, next: NextFunction) => {
    if (!req.file) {
      return next(new AppError('Please upload a PDF file', 400));
    }
    const { system, alt } = req.body;
    if (!isHexId(system) || !(await System.exists({ _id: system }))) {
      return next(new AppError('No System found with that ID', 404));
    }
    const { buffer, originalname } = req.file;
    if (!buffer.subarray(0, PDF_SIGNATURE.length).equals(PDF_SIGNATURE)) {
      return next(new AppError('Not a PDF! Please upload only PDF files.', 400));
    }

    const filename = `${uploadBaseName(originalname)}.pdf`;
    const pdf = new Pdf({
      filename,
      originalName: originalname,
      system,
      fileSize: buffer.length,
      alt: alt || originalname,
      uploadedAt: new Date()
    });
    await pdf.validate();

    await fs.promises.mkdir(PDF_LIBRARY_DIR, { recursive: true });
    try {
      await fs.promises.writeFile(path.join(PDF_LIBRARY_DIR, filename), buffer);
      await pdf.save();
    } catch (error) {
      await removePdfFile(filename);
      throw error;
    }

    sendItem(res, pdf, 201);
  }
);

// Get all PDFs for a system
exports.getPdfsBySystem = catchAsync(
  async (req: Request, res: Response, next: NextFunction) => {
    const { systemId } = req.params;

    if (!systemId) {
      return next(new AppError('System ID is required', 400));
    }

    // Newest first, with ?search= (file names), ?sort=, ?limit= and ?page=
    const list = parseListQuery(req.query as Record<string, unknown>, PDF_LIST);
    const result = await findList(Pdf, { system: systemId }, list, (where) => Pdf.find(where));

    sendListResult(res, result);
  }
);

// Delete PDF from library
exports.deletePdf = catchAsync(
  async (req: Request, res: Response, next: NextFunction) => {
    const { pdfId } = req.params;

    const pdf = await Pdf.findById(pdfId);

    if (!pdf) {
      return next(new AppError('No PDF found with that ID', 404));
    }

    // Refused while a character sheet still offers it
    const users = await findMediaUsers(PDF_REFERENCES, pdf.filename);
    if (users.length) {
      return next(new AppError(`"${pdf.originalName}" can't be deleted: it is used by ${users.join('; ')}`, 400));
    }

    // Delete file from filesystem
    await removePdfFile(pdf.filename);

    // Delete from database
    await Pdf.findByIdAndDelete(pdfId);

    sendDeleted(res);
  }
);

// Update PDF metadata
exports.updatePdf = catchAsync(
  async (req: Request, res: Response, next: NextFunction) => {
    const { pdfId } = req.params;
    const { alt } = req.body;

    const pdf = await Pdf.findByIdAndUpdate(
      pdfId,
      { alt },
      { new: true, runValidators: true }
    );

    if (!pdf) {
      return next(new AppError('No PDF found with that ID', 404));
    }

    sendItem(res, pdf);
  }
);
