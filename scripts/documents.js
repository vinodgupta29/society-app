#!/usr/bin/env node
/**
 * Backend-only document manager for Yamuna Krupa CHS.
 *
 * Documents are pushed from the server (never uploaded from the public site).
 * Usage:
 *   node scripts/documents.js list
 *   node scripts/documents.js push --title "Occupancy Certificate" --file ./occupancy.pdf \
 *     [--description "..."] [--category "Society records"] [--date YYYY-MM-DD] \
 *     [--order 1] [--name "Occupancy Certificate.pdf"] [--replace 3]
 *   node scripts/documents.js remove --id 3
 */
const fs = require('node:fs');
const { getConfig } = require('../src/config');
const { openDatabase } = require('../src/db');
const { DocumentService, DocumentError } = require('../src/document-service');

function parseArgs(argv) {
  const args = { _: [] };
  for (let i = 0; i < argv.length; i += 1) {
    const token = argv[i];
    if (!token.startsWith('--')) {
      args._.push(token);
      continue;
    }
    const equals = token.indexOf('=');
    if (equals !== -1) {
      args[token.slice(2, equals)] = token.slice(equals + 1);
      continue;
    }
    const key = token.slice(2);
    if (i + 1 < argv.length && !argv[i + 1].startsWith('--')) {
      args[key] = argv[i + 1];
      i += 1;
    } else {
      args[key] = true;
    }
  }
  return args;
}

function printUsage() {
  console.log(
    [
      'Usage:',
      '  node scripts/documents.js list',
      '  node scripts/documents.js push --title "Title" --file ./document.pdf [options]',
      '  node scripts/documents.js remove --id <id>',
      '',
      'Push options:',
      '  --description "..."        Short description shown on the documents page',
      '  --category "..."           Category label (default: Society records)',
      '  --date YYYY-MM-DD          Published date (default: today)',
      '  --order <number>           Sort order, lower numbers first (default: 0)',
      '  --name "File name.pdf"     Download file name (default: source file name)',
      '  --replace <id>             Replace an existing document and its file',
      '',
      'Accepted files: PDF, JPG, PNG or WebP up to 25 MB.',
    ].join('\n'),
  );
}

function formatSize(bytes) {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

function main() {
  const args = parseArgs(process.argv.slice(2));
  const command = args._[0] || 'list';

  if (command === 'help' || args.help) {
    printUsage();
    return;
  }

  const config = getConfig();
  const db = openDatabase(config.dbPath);
  const documents = new DocumentService(db, { documentDir: config.documentDir });

  try {
    if (command === 'list') {
      const rows = db.prepare('SELECT * FROM documents ORDER BY sort_order ASC, id ASC').all();
      if (rows.length === 0) {
        console.log('No documents published yet.');
        return;
      }
      rows.forEach((row) => {
        const status = row.is_published ? 'published' : 'hidden';
        console.log(
          `${String(row.id).padStart(3)}  ${row.title}  [${status}]  ${formatSize(row.size_bytes)}  ${row.filename}`,
        );
      });
      return;
    }

    if (command === 'push') {
      if (!args.title || args.title === true) {
        throw new DocumentError('Provide a title with --title "Document title".');
      }
      if (!args.file || args.file === true) {
        throw new DocumentError('Provide a file to publish with --file ./path/to/file.pdf.');
      }
      const sourcePath = String(args.file);
      if (!fs.existsSync(sourcePath)) {
        throw new DocumentError(`File not found: ${sourcePath}`);
      }
      const published = documents.publishDocument({
        title: String(args.title),
        description: args.description === true ? '' : args.description,
        category: args.category === true ? '' : args.category,
        publishedAt: args.date === true ? '' : args.date,
        sortOrder: args.order === true ? 0 : args.order,
        sourcePath,
        originalName: args.name === true ? undefined : args.name,
        replaceId: args.replace === true ? '' : args.replace,
      });
      console.log(`Published document #${published.id}: ${published.title} (${published.original_name})`);
      return;
    }

    if (command === 'remove') {
      if (!args.id || args.id === true) {
        throw new DocumentError('Provide the document id with --id <id>.');
      }
      if (!documents.removeDocument(args.id)) {
        throw new DocumentError(`Document ${args.id} was not found.`);
      }
      console.log(`Removed document #${args.id}.`);
      return;
    }

    printUsage();
    throw new DocumentError(`Unknown command: ${command}`);
  } finally {
    try {
      db.close();
    } catch {
      // Already closed.
    }
  }
}

try {
  main();
} catch (error) {
  if (error instanceof DocumentError) {
    console.error(error.message);
  } else {
    console.error(error);
  }
  process.exitCode = 1;
}
