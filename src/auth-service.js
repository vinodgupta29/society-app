const crypto = require('node:crypto');

const SCRYPT_KEYLEN = 64;

function hashPassword(password) {
  const salt = crypto.randomBytes(16).toString('hex');
  const derived = crypto.scryptSync(String(password), salt, SCRYPT_KEYLEN).toString('hex');
  return `${salt}:${derived}`;
}

function verifyPassword(password, stored) {
  if (!stored || typeof stored !== 'string') return false;
  const parts = stored.split(':');
  if (parts.length !== 2) return false;
  const [salt, expectedHex] = parts;
  if (!salt || !expectedHex) return false;

  try {
    const derived = crypto.scryptSync(String(password), salt, SCRYPT_KEYLEN);
    const expected = Buffer.from(expectedHex, 'hex');
    if (derived.length !== expected.length) return false;
    return crypto.timingSafeEqual(derived, expected);
  } catch {
    return false;
  }
}

function hashSessionToken(token) {
  return crypto.createHash('sha256').update(String(token)).digest('hex');
}

function parseCookies(cookieHeader) {
  const cookies = {};
  if (!cookieHeader || typeof cookieHeader !== 'string') return cookies;

  cookieHeader.split(';').forEach((pair) => {
    const index = pair.indexOf('=');
    if (index === -1) return;
    const key = pair.slice(0, index).trim();
    const rawValue = pair.slice(index + 1).trim();
    if (!key) return;
    try {
      cookies[key] = decodeURIComponent(rawValue);
    } catch {
      cookies[key] = rawValue;
    }
  });
  return cookies;
}

function isSafeRedirectPath(target) {
  const value = String(target || '').trim();
  if (!value.startsWith('/')) return false;
  if (value.startsWith('//')) return false;
  if (value.includes('\\') || value.includes('\r') || value.includes('\n')) return false;
  return true;
}

class AuthService {
  constructor(db, options = {}) {
    this.db = db;
    this.sessionTtlMs = options.sessionTtlMs || 7 * 24 * 60 * 60 * 1000;
  }

  _mapUser(row) {
    if (!row) return null;
    return {
      id: Number(row.id),
      username: row.username,
      role: row.role,
      displayName: row.display_name,
    };
  }

  seedDefaultUsers({ adminUsername, adminPassword, residentUsername, residentPassword }) {
    const existing = this.db.prepare('SELECT COUNT(*) AS count FROM users').get();
    if (Number(existing.count) > 0) return 0;

    const now = new Date().toISOString();
    const insert = this.db.prepare(`
      INSERT INTO users (username, password_hash, role, display_name, created_at, updated_at)
      VALUES (?, ?, ?, ?, ?, ?)
    `);

    insert.run(
      String(adminUsername || 'admin').trim(),
      hashPassword(adminPassword || 'admin123'),
      'admin',
      'Society Admin',
      now,
      now,
    );
    insert.run(
      String(residentUsername || 'resident').trim(),
      hashPassword(residentPassword || 'resident123'),
      'resident',
      'Resident',
      now,
      now,
    );
    return 2;
  }

  authenticate(username, password) {
    const cleanUser = String(username || '').trim();
    const rawPass = String(password || '');
    if (!cleanUser || !rawPass) return null;

    const row = this.db
      .prepare('SELECT * FROM users WHERE username = ? COLLATE NOCASE')
      .get(cleanUser);
    if (!row) return null;
    if (!verifyPassword(rawPass, row.password_hash)) return null;

    return this._mapUser(row);
  }

  createSession(userId, ttlMs = this.sessionTtlMs) {
    const token = crypto.randomBytes(32).toString('base64url');
    const tokenHash = hashSessionToken(token);
    const now = Date.now();
    const createdAt = new Date(now).toISOString();
    const expiresAt = new Date(now + ttlMs).toISOString();

    this.db.prepare('DELETE FROM sessions WHERE expires_at <= ?').run(createdAt);
    this.db
      .prepare(
        `INSERT INTO sessions (token_hash, user_id, expires_at, created_at)
         VALUES (?, ?, ?, ?)`,
      )
      .run(tokenHash, Number(userId), expiresAt, createdAt);

    return { token, expiresAt };
  }

  getSessionUser(token) {
    if (!token || typeof token !== 'string' || token.length < 20) return null;
    const tokenHash = hashSessionToken(token);
    const row = this.db
      .prepare(
        `SELECT s.expires_at, u.id, u.username, u.role, u.display_name
         FROM sessions s
         INNER JOIN users u ON u.id = s.user_id
         WHERE s.token_hash = ?`,
      )
      .get(tokenHash);
    if (!row) return null;

    if (Date.parse(row.expires_at) <= Date.now()) {
      this.db.prepare('DELETE FROM sessions WHERE token_hash = ?').run(tokenHash);
      return null;
    }

    return this._mapUser(row);
  }

  destroySession(token) {
    if (!token || typeof token !== 'string') return false;
    const result = this.db
      .prepare('DELETE FROM sessions WHERE token_hash = ?')
      .run(hashSessionToken(token));
    return Number(result.changes) > 0;
  }
}

module.exports = {
  AuthService,
  hashPassword,
  verifyPassword,
  parseCookies,
  isSafeRedirectPath,
};
