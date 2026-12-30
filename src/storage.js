const fs = require('node:fs');
const path = require('node:path');
const {
  S3Client,
  PutObjectCommand,
  GetObjectCommand,
  DeleteObjectCommand,
} = require('@aws-sdk/client-s3');

/**
 * Storage helper supporting Cloudflare R2 (when R2_* env vars are set)
 * with automatic fallback to local disk directories for development.
 */
function createStorage(config) {
  const r2 = config.r2 || {};
  const isR2Enabled = Boolean(
    config.isProduction && r2.accountId && r2.accessKeyId && r2.secretAccessKey && r2.bucket,
  );

  const client = isR2Enabled
    ? new S3Client({
        region: 'auto',
        endpoint: `https://${r2.accountId}.r2.cloudflarestorage.com`,
        credentials: {
          accessKeyId: r2.accessKeyId,
          secretAccessKey: r2.secretAccessKey,
        },
      })
    : null;

  function localDirFor(prefix) {
    if (prefix === 'photos') return config.uploadDir;
    if (prefix === 'member-docs') return path.join(config.documentDir, 'members');
    return config.documentDir;
  }

  function objectKey(prefix, filename) {
    return `${prefix}/${path.basename(String(filename))}`;
  }

  async function putObject(prefix, filename, buffer, contentType = 'application/octet-stream') {
    const safeName = path.basename(String(filename));
    if (isR2Enabled) {
      await client.send(
        new PutObjectCommand({
          Bucket: r2.bucket,
          Key: objectKey(prefix, safeName),
          Body: buffer,
          ContentType: contentType,
        }),
      );
      return;
    }
    const dir = localDirFor(prefix);
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, safeName), buffer);
  }

  async function getObjectBuffer(prefix, filename) {
    const safeName = path.basename(String(filename));
    if (isR2Enabled) {
      try {
        const res = await client.send(
          new GetObjectCommand({
            Bucket: r2.bucket,
            Key: objectKey(prefix, safeName),
          }),
        );
        const bytes = await res.Body.transformToByteArray();
        return { buffer: Buffer.from(bytes), contentType: res.ContentType || null };
      } catch (err) {
        if (err?.name === 'NoSuchKey' || err?.$metadata?.httpStatusCode === 404) {
          return null;
        }
        throw err;
      }
    }
    const filePath = path.join(localDirFor(prefix), safeName);
    if (!fs.existsSync(filePath)) return null;
    return { buffer: fs.readFileSync(filePath), contentType: null };
  }

  async function deleteObject(prefix, filename) {
    const safeName = path.basename(String(filename));
    if (isR2Enabled) {
      try {
        await client.send(
          new DeleteObjectCommand({
            Bucket: r2.bucket,
            Key: objectKey(prefix, safeName),
          }),
        );
      } catch {
        // Ignore missing object
      }
      return;
    }
    const filePath = path.join(localDirFor(prefix), safeName);
    try {
      if (fs.existsSync(filePath)) fs.unlinkSync(filePath);
    } catch {
      // Ignore missing file
    }
  }

  return {
    isR2Enabled,
    putObject,
    getObjectBuffer,
    deleteObject,
  };
}

module.exports = { createStorage };
