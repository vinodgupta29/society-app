const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { withTransaction } = require('./db');
const { oneLine, isValidDateOnly } = require('./normalize');
const { sniffImage, MIME_BY_TYPE } = require('./uploads');

const MAX_DOCUMENT_BYTES = 25 * 1024 * 1024;
const DEFAULT_CATEGORY = 'Society records';
const ALLOWED_DOCUMENT_MIME_TYPES = new Set(['application/pdf', ...Object.values(MIME_BY_TYPE)]);

// Demo documents used the first time the documents table is empty. Real
// documents are published from the backend with scripts/documents.js or the
// DocumentService API; there is no public upload route.
const SEED_DOCUMENTS = [
  {
    title: 'Occupancy Certificate',
    category: 'Society records',
    description: 'Sample occupancy certificate published by the society office for demonstration.',
    sort_order: 1,
    daysAgo: 210,
  },
  {
    title: 'Lease Deed',
    category: 'Society records',
    description: 'Sample lease deed record held by the society office for demonstration.',
    sort_order: 2,
    daysAgo: 120,
  },
  {
    title: 'Society Registration Certificate',
    category: 'Society records',
    description: 'Sample registration certificate for Yamuna Krupa CHS.',
    sort_order: 3,
    daysAgo: 300,
  },
];

class DocumentError extends Error {
  constructor(message) {
    super(message);
    this.name = 'DocumentError';
  }
}

function slugify(value) {
  return String(value ?? '')
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
}

function sanitizeDisplayName(rawName, title, ext) {
  const raw = String(rawName ?? '').replace(/\\/g, '/');
  const base = raw
    .split('/')
    .pop()
    .replace(/[\u0000-\u001f\u007f<>:"|?*]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
  const stem = base.replace(/\.[^.]+$/, '').trim();
  const fallback = slugify(title) || 'document';
  return `${(stem || fallback).slice(0, 100)}.${ext}`;
}

function sniffDocument(buffer) {
  if (!buffer || buffer.length === 0) return null;
  if (buffer.length >= 5 && buffer.subarray(0, 5).toString('ascii') === '%PDF-') {
    return { ext: 'pdf', mime: 'application/pdf' };
  }
  const image = sniffImage(buffer);
  if (image) return { ext: image, mime: MIME_BY_TYPE[image] };
  return null;
}

function parseDocumentId(value) {
  const text = oneLine(value);
  if (!/^\d+$/.test(text)) return null;
  const id = Number(text);
  return Number.isSafeInteger(id) && id > 0 ? id : null;
}

function pdfString(value) {
  return String(value ?? '')
    .replace(/[^\x20-\x7e]/g, '?')
    .replace(/\\/g, '\\\\')
    .replace(/\(/g, '\\(')
    .replace(/\)/g, '\\)');
}

/**
 * Build a small, valid one-page PDF for the demo documents so the view and
 * download routes work on a fresh database without shipping binary assets.
 */
function buildSimplePdf(title, lines = []) {
  const content = ['BT', '/F1 22 Tf', '56 760 Td', `(${pdfString(title)}) Tj`, '/F1 11 Tf', '0 -32 Td'];
  lines.forEach((line) => {
    content.push(`(${pdfString(line)}) Tj`, '0 -18 Td');
  });
  content.push('ET');
  const stream = content.join('\n');

  const objects = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Resources << /Font << /F1 4 0 R >> >> /Contents 5 0 R >>',
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>',
    `<< /Length ${Buffer.byteLength(stream, 'ascii')} >>\nstream\n${stream}\nendstream`,
  ];

  let pdf = '%PDF-1.4\n';
  const offsets = [0];
  objects.forEach((body, index) => {
    offsets.push(Buffer.byteLength(pdf, 'ascii'));
    pdf += `${index + 1} 0 obj\n${body}\nendobj\n`;
  });

  const xrefOffset = Buffer.byteLength(pdf, 'ascii');
  pdf += `xref\n0 ${objects.length + 1}\n`;
  pdf += '0000000000 65535 f \n';
  offsets.slice(1).forEach((offset) => {
    pdf += `${String(offset).padStart(10, '0')} 00000 n \n`;
  });
  pdf += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xrefOffset}\n%%EOF\n`;
  return Buffer.from(pdf, 'ascii');
}

class DocumentService {
  constructor(db, { documentDir, storage = null }) {
    if (!documentDir) throw new Error('DocumentService requires a documentDir');
    this.db = db;
    this.documentDir = path.resolve(documentDir);
    this.storage = storage;
  }

  _mapRow(row) {
    if (!row) return null;
    return {
      ...row,
      id: Number(row.id),
      size_bytes: Number(row.size_bytes),
      sort_order: Number(row.sort_order),
      is_published: Number(row.is_published),
    };
  }

  async listPublished() {
    const rows = await this.db.all(
      `SELECT * FROM documents WHERE is_published = 1 ORDER BY sort_order ASC, id ASC`,
    );
    return rows.map((row) => this._mapRow(row));
  }

  async listAll() {
    const rows = await this.db.all(
      `SELECT * FROM documents ORDER BY category ASC, sort_order ASC, id DESC`,
    );
    return rows.map((row) => this._mapRow(row));
  }

  async listCategories() {
    const customRows = await this.db.all(
      'SELECT name FROM document_categories ORDER BY name COLLATE NOCASE ASC',
    );
    const inUseRows = await this.db.all(
      "SELECT DISTINCT category FROM documents WHERE category IS NOT NULL AND category <> '' ORDER BY category COLLATE NOCASE ASC",
    );
    return [...new Set([DEFAULT_CATEGORY, ...customRows.map((r) => r.name), ...inUseRows.map((r) => r.category)])];
  }

  async addCategory(name) {
    const clean = oneLine(name).slice(0, 80);
    if (!clean) throw new DocumentError('Category name is required.');
    await this.db.run(
      'INSERT OR IGNORE INTO document_categories (name, created_at) VALUES (?, ?)',
      [clean, new Date().toISOString()],
    );
    return clean;
  }

  async countPublished() {
    const row = await this.db.get('SELECT COUNT(*) AS count FROM documents WHERE is_published = 1');
    return Number(row.count);
  }

  async getById(id) {
    const documentId = parseDocumentId(id);
    if (!documentId) return null;
    return this._mapRow(await this.db.get('SELECT * FROM documents WHERE id = ?', [documentId]));
  }

  async getPublished(id) {
    const documentId = parseDocumentId(id);
    if (!documentId) return null;
    return this._mapRow(
      await this.db.get('SELECT * FROM documents WHERE id = ? AND is_published = 1', [documentId]),
    );
  }

  /**
   * Safe absolute path for a stored document, or null for anything that is not
   * a plain filename inside the configured document directory.
   */
  filePath(doc) {
    const filename = String(doc?.filename ?? '');
    if (
      !filename ||
      filename === '.' ||
      filename === '..' ||
      path.basename(filename) !== filename
    ) {
      return null;
    }
    const resolved = path.resolve(this.documentDir, filename);
    if (!resolved.startsWith(`${this.documentDir}${path.sep}`)) return null;
    return resolved;
  }

  async _writeFile(buffer, ext, mimeType = 'application/octet-stream') {
    const filename = `doc-${crypto.randomUUID()}.${ext}`;
    if (this.storage && this.storage.isR2Enabled) {
      await this.storage.putObject('society-docs', filename, buffer, mimeType);
      return filename;
    }
    fs.mkdirSync(this.documentDir, { recursive: true });
    const target = path.join(this.documentDir, filename);
    fs.writeFileSync(target, buffer, { flag: 'wx' });
    return filename;
  }

  _removeFile(filename) {
    const safeName = path.basename(String(filename || ''));
    if (!safeName || safeName !== String(filename)) return;
    if (this.storage && this.storage.isR2Enabled) {
      this.storage.deleteObject('society-docs', safeName).catch((error) => {
        console.error(`Could not remove document ${safeName}:`, error.message);
      });
      return;
    }
    try {
      fs.unlinkSync(path.join(this.documentDir, safeName));
    } catch (error) {
      if (error.code !== 'ENOENT') {
        console.error(`Could not remove document ${safeName}:`, error.message);
      }
    }
  }

  _parsePublishedAt(value) {
    if (value === undefined || value === null || value === '') {
      return new Date().toISOString().slice(0, 10);
    }
    const text = oneLine(value);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(text) || !isValidDateOnly(text)) {
      throw new DocumentError('Published date must be a real date in YYYY-MM-DD format.');
    }
    return text;
  }

  async publishDocument(input = {}) {
    const title = oneLine(input.title).slice(0, 140);
    if (!title) throw new DocumentError('A document title is required.');

    const description = oneLine(input.description || '').slice(0, 600) || null;
    const category = oneLine(input.category || DEFAULT_CATEGORY).slice(0, 80) || DEFAULT_CATEGORY;
    const publishedAt = this._parsePublishedAt(input.publishedAt ?? input.published_at);
    const rawOrder = Number(input.sortOrder ?? input.sort_order ?? 0);
    const sortOrder = Number.isFinite(rawOrder) ? Math.trunc(rawOrder) : 0;

    let buffer = input.buffer;
    if (!buffer) {
      if (!input.sourcePath) throw new DocumentError('Provide a file to publish.');
      try {
        buffer = fs.readFileSync(input.sourcePath);
      } catch (error) {
        throw new DocumentError(`Could not read ${input.sourcePath}: ${error.message}`);
      }
    }
    if (!Buffer.isBuffer(buffer)) buffer = Buffer.from(buffer);
    if (buffer.length === 0) throw new DocumentError('The document file is empty.');
    if (buffer.length > MAX_DOCUMENT_BYTES) {
      throw new DocumentError(
        `Documents must be ${Math.round(MAX_DOCUMENT_BYTES / (1024 * 1024))} MB or smaller.`,
      );
    }

    const kind = sniffDocument(buffer);
    if (!kind) {
      throw new DocumentError('Unsupported document. Use a PDF, JPG, PNG or WebP file.');
    }
    if (!ALLOWED_DOCUMENT_MIME_TYPES.has(kind.mime)) {
      throw new DocumentError('Unsupported document type.');
    }

    const originalName = sanitizeDisplayName(
      input.originalName || input.sourcePath,
      title,
      kind.ext,
    );

    let existing = null;
    if (input.replaceId !== undefined && input.replaceId !== null && input.replaceId !== '') {
      const replaceId = parseDocumentId(input.replaceId);
      if (!replaceId) throw new DocumentError('Invalid document id to replace.');
      existing = await this.getById(replaceId);
      if (!existing) throw new DocumentError(`Document ${replaceId} does not exist.`);
    }

    const now = new Date().toISOString();
    const filename = await this._writeFile(buffer, kind.ext, kind.mimeType || 'application/octet-stream');

    try {
      if (existing) {
        await this.db.run(
          `UPDATE documents SET
            title = ?, category = ?, description = ?, filename = ?, original_name = ?,
            mime_type = ?, size_bytes = ?, published_at = ?, sort_order = ?,
            is_published = 1, updated_at = ?
           WHERE id = ?`,
          [
            title,
            category,
            description,
            filename,
            originalName,
            kind.mime,
            buffer.length,
            publishedAt,
            sortOrder,
            now,
            existing.id,
          ],
        );
        if (existing.filename && existing.filename !== filename) {
          this._removeFile(existing.filename);
        }
        return this.getById(existing.id);
      }

      const result = await this.db.run(
        `INSERT INTO documents (
          title, category, description, filename, original_name, mime_type,
          size_bytes, published_at, sort_order, is_published, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?)`,
        [
          title,
          category,
          description,
          filename,
          originalName,
          kind.mime,
          buffer.length,
          publishedAt,
          sortOrder,
          now,
          now,
        ],
      );
      return this.getById(result.lastInsertRowid);
    } catch (error) {
      this._removeFile(filename);
      throw error;
    }
  }

  async removeDocument(id) {
    const documentId = parseDocumentId(id);
    if (!documentId) return false;
    const existing = await this.getById(documentId);
    if (!existing) return false;

    const result = await this.db.run('DELETE FROM documents WHERE id = ?', [documentId]);
    if (Number(result.changes) > 0) {
      this._removeFile(existing.filename);
      return true;
    }
    return false;
  }

  /**
   * Seed a few clearly marked sample documents when the table is empty.
   * Never overwrites real documents.
   */
  async seedIfEmpty() {
    const existing = await this.db.get('SELECT COUNT(*) AS count FROM documents');
    if (Number(existing.count) > 0) return 0;

    const now = Date.now();
    const day = 24 * 60 * 60 * 1000;
    const createdFiles = [];

    try {
      await withTransaction(this.db, async (tx) => {
        for (const doc of SEED_DOCUMENTS) {
          const buffer = buildSimplePdf(doc.title, [
            'Yamuna Krupa CHS',
            'Sector 20, Airoli, Navi Mumbai 400708',
            'Reg. no. N.B.O.M/CIDCO/HSG (TC) 3415 / JTR / 2010-2011',
            '',
            'Sample document for the society website.',
            'Replace this copy with the official document from the society office.',
          ]);
          const filename = await this._writeFile(buffer, 'pdf', 'application/pdf');
          createdFiles.push(filename);
          const timestamp = new Date(now - doc.daysAgo * day).toISOString();
          const publishedAt = timestamp.slice(0, 10);

          await tx.run(
            `INSERT INTO documents (
              title, category, description, filename, original_name, mime_type,
              size_bytes, published_at, sort_order, is_published, created_at, updated_at
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?)`,
            [
              doc.title,
              doc.category,
              doc.description,
              filename,
              `${slugify(doc.title) || 'document'}.pdf`,
              'application/pdf',
              buffer.length,
              publishedAt,
              doc.sort_order,
              timestamp,
              timestamp,
            ],
          );
        }
      });
      return createdFiles.length;
    } catch (error) {
      createdFiles.forEach((filename) => this._removeFile(filename));
      throw error;
    }
  }
}

module.exports = {
  DocumentService,
  DocumentError,
  MAX_DOCUMENT_BYTES,
  ALLOWED_DOCUMENT_MIME_TYPES,
  SEED_DOCUMENTS,
  buildSimplePdf,
  sniffDocument,
};
