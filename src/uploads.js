const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const multer = require('multer');
const { MAX_IMAGE_BYTES } = require('./constants');

const upload = multer({
  storage: multer.memoryStorage(),
  limits: {
    fileSize: MAX_IMAGE_BYTES,
    files: 12,
    fields: 250,
    fieldSize: 32 * 1024,
  },
});

const MIME_BY_TYPE = {
  jpg: 'image/jpeg',
  png: 'image/png',
  webp: 'image/webp',
};

/**
 * Multer middleware which never throws straight into Express. Upload errors
 * are placed on `req.uploadError` so the route can re-render the form with a
 * friendly message and the values the person already typed.
 */
function parseMultipart(req, res, next) {
  upload.any()(req, res, (error) => {
    if (error) {
      req.files = [];
      if (error.code === 'LIMIT_FILE_SIZE') {
        req.uploadError = `Each photo must be ${Math.round(MAX_IMAGE_BYTES / (1024 * 1024))} MB or smaller. Please re-select your photos.`;
      } else if (error.code === 'LIMIT_FILE_COUNT') {
        req.uploadError = 'Too many photos were uploaded at once. Please add fewer items and try again.';
      } else if (error.code === 'LIMIT_FIELD_VALUE' || error.code === 'LIMIT_FIELD_COUNT') {
        req.uploadError = 'The form contained more information than expected. Please shorten long answers and try again.';
      } else {
        req.uploadError = 'We could not read the uploaded photos. Please try submitting the form again.';
      }
    }
    next();
  });
}

/**
 * Identify an image by its magic bytes rather than trusting the browser's
 * filename or MIME type. SVG uploads are intentionally not accepted.
 */
function sniffImage(buffer) {
  if (!buffer || buffer.length < 12) return null;

  if (buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff) return 'jpg';
  if (
    buffer[0] === 0x89 &&
    buffer[1] === 0x50 &&
    buffer[2] === 0x4e &&
    buffer[3] === 0x47 &&
    buffer[4] === 0x0d &&
    buffer[5] === 0x0a &&
    buffer[6] === 0x1a &&
    buffer[7] === 0x0a
  ) {
    return 'png';
  }
  if (
    buffer.subarray(0, 4).toString('ascii') === 'RIFF' &&
    buffer.subarray(8, 12).toString('ascii') === 'WEBP'
  ) {
    return 'webp';
  }
  return null;
}

/**
 * Validate uploaded files and group them by purpose.
 * Supported field names: "photo" (owner) and "familyPhoto_<rowIndex>".
 */
function parseUploads(req) {
  const result = {
    photo: null,
    familyPhotos: new Map(),
    errors: [],
  };

  if (req.uploadError) result.errors.push(req.uploadError);

  for (const file of req.files || []) {
    const isOwner = file.fieldname === 'photo';
    const familyMatch = /^familyPhoto_(\d+)$/.exec(file.fieldname);
    if (!isOwner && !familyMatch) continue;
    if (!file.buffer || file.buffer.length === 0) continue;

    const type = sniffImage(file.buffer);
    if (!type) {
      result.errors.push(
        `"${file.originalname || 'One of the photos'}" is not a supported image. Use a JPG, PNG or WebP file.`,
      );
      continue;
    }

    const prepared = {
      buffer: file.buffer,
      ext: type,
      mime: MIME_BY_TYPE[type],
      size: file.size,
    };

    if (isOwner) {
      if (result.photo) result.errors.push('Only one primary photo can be uploaded.');
      else result.photo = prepared;
    } else {
      const rowIndex = Number(familyMatch[1]);
      if (result.familyPhotos.has(rowIndex)) {
        result.errors.push('Only one photo can be uploaded per family member.');
      } else {
        result.familyPhotos.set(rowIndex, prepared);
      }
    }
  }

  return result;
}

function uploadFilePath(uploadDir, filename) {
  const safeName = path.basename(String(filename || ''));
  return path.join(uploadDir, safeName);
}

/**
 * Persist one in-memory image with an unguessable filename.
 */
async function writeUpload(uploadDir, file, prefix, storage = null) {
  const filename = `${prefix}-${crypto.randomUUID()}.${file.ext}`;
  if (storage && storage.isR2Enabled) {
    await storage.putObject('photos', filename, file.buffer, file.mime || 'application/octet-stream');
    return filename;
  }
  fs.mkdirSync(uploadDir, { recursive: true });
  fs.writeFileSync(uploadFilePath(uploadDir, filename), file.buffer, { flag: 'wx' });
  return filename;
}

/**
 * Best-effort delete for replaced/removed images. Only basenames are accepted
 * so a database value can never point outside the uploads directory.
 */
function removeStoredFile(uploadDir, filename, storage = null) {
  if (!filename) return;
  const safeName = path.basename(String(filename));
  if (safeName !== String(filename)) return;
  if (storage && storage.isR2Enabled) {
    storage.deleteObject('photos', safeName).catch((error) => {
      console.error(`Could not remove upload ${safeName}:`, error.message);
    });
    return;
  }
  try {
    fs.unlinkSync(uploadFilePath(uploadDir, safeName));
  } catch (error) {
    if (error.code !== 'ENOENT') {
      console.error(`Could not remove upload ${safeName}:`, error.message);
    }
  }
}

const MAX_CSV_BYTES = 5 * 1024 * 1024;
const csvUpload = multer({
  storage: multer.memoryStorage(),
  limits: {
    fileSize: MAX_CSV_BYTES,
    files: 1,
    fields: 10,
  },
});

function parseCsvUpload(req, res, next) {
  csvUpload.single('csvFile')(req, res, (error) => {
    if (error) {
      if (error.code === 'LIMIT_FILE_SIZE') {
        req.csvUploadError = 'CSV file must be 5 MB or smaller.';
      } else {
        req.csvUploadError = 'Could not read the uploaded CSV file. Please try again.';
      }
    }
    next();
  });
}

module.exports = {
  MAX_IMAGE_BYTES,
  MAX_CSV_BYTES,
  MIME_BY_TYPE,
  parseMultipart,
  parseCsvUpload,
  parseUploads,
  sniffImage,
  writeUpload,
  removeStoredFile,
};
