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
      societyRole: row.society_role || '',
    };
  }

  async _defaultResidentMemberId() {
    const a101 = await this.db.get("SELECT id FROM members WHERE flat_no = 'A-101' COLLATE NOCASE LIMIT 1");
    if (a101) return Number(a101.id);
    const first = await this.db.get('SELECT id FROM members ORDER BY id ASC LIMIT 1');
    return first ? Number(first.id) : null;
  }

  async seedDefaultUsers({ adminUsername, adminPassword, residentUsername, residentPassword }) {
    const existing = await this.db.get('SELECT COUNT(*) AS count FROM users');
    const residentMemberId = await this._defaultResidentMemberId();

    if (Number(existing.count) > 0) {
      if (residentMemberId) {
        await this.db.run(
          "UPDATE users SET member_id = ? WHERE role = 'resident' AND member_id IS NULL AND username = ? COLLATE NOCASE",
          [residentMemberId, String(residentUsername || 'resident').trim()],
        );
      }
      return 0;
    }

    const now = new Date().toISOString();
    const insertSql = `
      INSERT INTO users (username, password_hash, role, display_name, member_id, created_at, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, ?)
    `;

    await this.db.run(insertSql, [
      String(adminUsername || 'admin').trim(),
      hashPassword(adminPassword || 'admin123'),
      'admin',
      'Society Admin',
      null,
      now,
      now,
    ]);
    await this.db.run(insertSql, [
      String(residentUsername || 'resident').trim(),
      hashPassword(residentPassword || 'resident123'),
      'resident',
      'Resident',
      residentMemberId,
      now,
      now,
    ]);
    return 2;
  }

  async authenticate(username, password) {
    const cleanUser = String(username || '').trim();
    const rawPass = String(password || '');
    if (!cleanUser || !rawPass) return null;

    const row = await this.db.get(
      `SELECT u.*, m.flat_no, m.society_role
       FROM users u
       LEFT JOIN members m ON m.id = u.member_id
       WHERE u.username = ? COLLATE NOCASE`,
      [cleanUser],
    );
    if (row && verifyPassword(rawPass, row.password_hash)) {
      return this._mapUser(row);
    }

    const compactInput = cleanUser.toUpperCase().replace(/[^A-Z0-9]/g, '');
    const compactPass = rawPass.trim().toUpperCase().replace(/[^A-Z0-9]/g, '');
    if (!compactInput || compactInput !== compactPass) return null;

    const memberRow = await this.db.get(
      `SELECT id, flat_no, name
       FROM members
       WHERE UPPER(REPLACE(REPLACE(REPLACE(REPLACE(REPLACE(flat_no, '-', ''), ' ', ''), '/', ''), '.', ''), '_', '')) = ?
       LIMIT 1`,
      [compactInput],
    );
    if (!memberRow) return null;

    let residentUser = await this.db.get(
      `SELECT u.*, m.flat_no
       FROM users u
       LEFT JOIN members m ON m.id = u.member_id
       WHERE u.member_id = ? AND u.role = 'resident'
       LIMIT 1`,
      [Number(memberRow.id)],
    );

    if (!residentUser) {
      const now = new Date().toISOString();
      const uname = compactInput.toLowerCase();
      const existingByName = await this.db.get('SELECT id FROM users WHERE username = ? COLLATE NOCASE', [uname]);
      if (existingByName) {
        await this.db.run('UPDATE users SET member_id = ?, updated_at = ? WHERE id = ?', [
          Number(memberRow.id),
          now,
          Number(existingByName.id),
        ]);
        residentUser = await this.db.get(
          `SELECT u.*, m.flat_no FROM users u LEFT JOIN members m ON m.id = u.member_id WHERE u.id = ?`,
          [Number(existingByName.id)],
        );
      } else {
        const result = await this.db.run(
          `INSERT INTO users (username, password_hash, role, display_name, member_id, created_at, updated_at)
           VALUES (?, ?, 'resident', ?, ?, ?, ?)`,
          [uname, hashPassword(compactInput), memberRow.name || `Flat ${memberRow.flat_no}`, Number(memberRow.id), now, now],
        );
        residentUser = await this.db.get(
          `SELECT u.*, m.flat_no FROM users u LEFT JOIN members m ON m.id = u.member_id WHERE u.id = ?`,
          [result.lastInsertRowid],
        );
      }
    }

    return this._mapUser(residentUser);
  }

  async createSession(userId, ttlMs = this.sessionTtlMs) {
    const token = crypto.randomBytes(32).toString('base64url');
    const tokenHash = hashSessionToken(token);
    const now = Date.now();
    const createdAt = new Date(now).toISOString();
    const expiresAt = new Date(now + ttlMs).toISOString();

    await this.db.run('DELETE FROM sessions WHERE expires_at <= ?', [createdAt]);
    await this.db.run(
      `INSERT INTO sessions (token_hash, user_id, expires_at, created_at) VALUES (?, ?, ?, ?)`,
      [tokenHash, Number(userId), expiresAt, createdAt],
    );

    return { token, expiresAt };
  }

  async getSessionUser(token) {
    if (!token || typeof token !== 'string' || token.length < 20) return null;
    const tokenHash = hashSessionToken(token);
    const row = await this.db.get(
      `SELECT s.expires_at, u.id, u.username, u.role, u.display_name, u.member_id, m.flat_no, m.society_role
       FROM sessions s
       INNER JOIN users u ON u.id = s.user_id
       LEFT JOIN members m ON m.id = u.member_id
       WHERE s.token_hash = ?`,
      [tokenHash],
    );
    if (!row) return null;

    if (Date.parse(row.expires_at) <= Date.now()) {
      await this.db.run('DELETE FROM sessions WHERE token_hash = ?', [tokenHash]);
      return null;
    }

    return this._mapUser(row);
  }

  async destroySession(token) {
    if (!token || typeof token !== 'string') return false;
    const result = await this.db.run('DELETE FROM sessions WHERE token_hash = ?', [hashSessionToken(token)]);
    return Number(result.changes) > 0;
  }

  async changePassword(userId, currentPassword, newPassword) {
    const row = await this.db.get('SELECT id, password_hash FROM users WHERE id = ?', [Number(userId)]);
    if (!row) {
      return { ok: false, error: 'Account not found.' };
    }
    if (!verifyPassword(String(currentPassword || ''), row.password_hash)) {
      return { ok: false, error: 'Current password is incorrect.' };
    }
    const cleanNew = String(newPassword || '');
    if (cleanNew.length < 6) {
      return { ok: false, error: 'New password must be at least 6 characters.' };
    }
    const now = new Date().toISOString();
    await this.db.run('UPDATE users SET password_hash = ?, updated_at = ? WHERE id = ?', [
      hashPassword(cleanNew),
      now,
      Number(userId),
    ]);
    return { ok: true };
  }

  async resetResidentPassword(memberId, newPassword = '') {
    const member = await this.db.get('SELECT id, flat_no, name FROM members WHERE id = ?', [Number(memberId)]);
    if (!member) {
      return { ok: false, error: 'Member not found.' };
    }
    const compactFlat = String(member.flat_no || '').toUpperCase().replace(/[^A-Z0-9]/g, '');
    const targetPassword = String(newPassword || '').trim() || compactFlat;
    if (targetPassword.length < 3) {
      return { ok: false, error: 'Password must be at least 3 characters.' };
    }
    const now = new Date().toISOString();
    const existing = await this.db.get(
      "SELECT id, username FROM users WHERE member_id = ? AND role = 'resident' LIMIT 1",
      [Number(member.id)],
    );
    if (existing) {
      await this.db.run('UPDATE users SET password_hash = ?, updated_at = ? WHERE id = ?', [
        hashPassword(targetPassword),
        now,
        Number(existing.id),
      ]);
      return { ok: true, flatNo: member.flat_no, username: existing.username, password: targetPassword };
    }
    const uname = compactFlat.toLowerCase();
    await this.db.run(
      `INSERT INTO users (username, password_hash, role, display_name, member_id, created_at, updated_at)
       VALUES (?, ?, 'resident', ?, ?, ?, ?)`,
      [uname, hashPassword(targetPassword), member.name || `Flat ${member.flat_no}`, Number(member.id), now, now],
    );
    return { ok: true, flatNo: member.flat_no, username: uname, password: targetPassword };
  }
}

module.exports = {
  AuthService,
  hashPassword,
  verifyPassword,
  parseCookies,
  isSafeRedirectPath,
};
