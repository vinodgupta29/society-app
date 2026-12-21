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
      memberId: row.member_id ? Number(row.member_id) : null,
      flatNo: row.flat_no || null,
    };
  }

  _defaultResidentMemberId() {
    const a101 = this.db
      .prepare("SELECT id FROM members WHERE flat_no = 'A-101' COLLATE NOCASE LIMIT 1")
      .get();
    if (a101) return Number(a101.id);
    const first = this.db.prepare('SELECT id FROM members ORDER BY id ASC LIMIT 1').get();
    return first ? Number(first.id) : null;
  }

  seedDefaultUsers({ adminUsername, adminPassword, residentUsername, residentPassword }) {
    const existing = this.db.prepare('SELECT COUNT(*) AS count FROM users').get();
    const residentMemberId = this._defaultResidentMemberId();

    if (Number(existing.count) > 0) {
      // Ensure existing demo resident user is linked to a flat when upgraded from an older DB.
      if (residentMemberId) {
        this.db
          .prepare(
            "UPDATE users SET member_id = ? WHERE role = 'resident' AND member_id IS NULL AND username = ? COLLATE NOCASE",
          )
          .run(residentMemberId, String(residentUsername || 'resident').trim());
      }
      return 0;
    }

    const now = new Date().toISOString();
    const insert = this.db.prepare(`
      INSERT INTO users (username, password_hash, role, display_name, member_id, created_at, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, ?)
    `);

    insert.run(
      String(adminUsername || 'admin').trim(),
      hashPassword(adminPassword || 'admin123'),
      'admin',
      'Society Admin',
      null,
      now,
      now,
    );
    insert.run(
      String(residentUsername || 'resident').trim(),
      hashPassword(residentPassword || 'resident123'),
      'resident',
      'Resident',
      residentMemberId,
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
      .prepare(
        `SELECT u.*, m.flat_no
         FROM users u
         LEFT JOIN members m ON m.id = u.member_id
         WHERE u.username = ? COLLATE NOCASE`,
      )
      .get(cleanUser);
    if (row && verifyPassword(rawPass, row.password_hash)) {
      return this._mapUser(row);
    }

    // Temporary flat-number login: allow residents to sign in with their flat no.
    // (e.g. B202, b202, B-202) and the same value as password.
    const compactInput = cleanUser.toUpperCase().replace(/[^A-Z0-9]/g, '');
    const compactPass = rawPass.trim().toUpperCase().replace(/[^A-Z0-9]/g, '');
    if (!compactInput || compactInput !== compactPass) return null;

    const memberRow = this.db
      .prepare(
        `SELECT id, flat_no, name
         FROM members
         WHERE UPPER(REPLACE(REPLACE(REPLACE(REPLACE(REPLACE(flat_no, '-', ''), ' ', ''), '/', ''), '.', ''), '_', '')) = ?
         LIMIT 1`,
      )
      .get(compactInput);
    if (!memberRow) return null;

    let residentUser = this.db
      .prepare(
        `SELECT u.*, m.flat_no
         FROM users u
         LEFT JOIN members m ON m.id = u.member_id
         WHERE u.member_id = ? AND u.role = 'resident'
         LIMIT 1`,
      )
      .get(Number(memberRow.id));

    if (!residentUser) {
      const now = new Date().toISOString();
      const username = compactInput.toLowerCase();
      const existingByName = this.db
        .prepare('SELECT id FROM users WHERE username = ? COLLATE NOCASE')
        .get(username);
      if (existingByName) {
        this.db
          .prepare('UPDATE users SET member_id = ?, updated_at = ? WHERE id = ?')
          .run(Number(memberRow.id), now, Number(existingByName.id));
        residentUser = this.db
          .prepare(
            `SELECT u.*, m.flat_no
             FROM users u
             LEFT JOIN members m ON m.id = u.member_id
             WHERE u.id = ?`,
          )
          .get(Number(existingByName.id));
      } else {
        const result = this.db
          .prepare(
            `INSERT INTO users (username, password_hash, role, display_name, member_id, created_at, updated_at)
             VALUES (?, ?, 'resident', ?, ?, ?, ?)`,
          )
          .run(
            username,
            hashPassword(compactInput),
            memberRow.name || `Flat ${memberRow.flat_no}`,
            Number(memberRow.id),
            now,
            now,
          );
        residentUser = this.db
          .prepare(
            `SELECT u.*, m.flat_no
             FROM users u
             LEFT JOIN members m ON m.id = u.member_id
             WHERE u.id = ?`,
          )
          .get(Number(result.lastInsertRowid));
      }
    }

    return this._mapUser(residentUser);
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
        `SELECT s.expires_at, u.id, u.username, u.role, u.display_name, u.member_id, m.flat_no
         FROM sessions s
         INNER JOIN users u ON u.id = s.user_id
         LEFT JOIN members m ON m.id = u.member_id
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
