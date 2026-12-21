const crypto = require('node:crypto');
const { withTransaction } = require('./db');
const { normalizeFlatNo, normalizePhone, compactFlat } = require('./normalize');

class DuplicateFlatError extends Error {
  constructor(flatNo) {
    super(`Flat ${flatNo} is already registered.`);
    this.name = 'DuplicateFlatError';
    this.flatNo = flatNo;
  }
}

function isDuplicateFlatError(error) {
  return /UNIQUE constraint failed: members\.flat_no/i.test(String(error?.message || ''));
}

function escapeLike(value) {
  return String(value).replace(/[\\%_]/g, '\\$&');
}

// Flat numbers are stored in whatever punctuation the member typed (A-101,
// A 101, A/101). Comparing both sides with punctuation removed lets "a101"
// find "A-101" while staying a plain parameterised SQL comparison.
const COMPACT_FLAT_SQL = `UPPER(REPLACE(REPLACE(REPLACE(REPLACE(REPLACE(m.flat_no, '-', ''), ' ', ''), '/', ''), '.', ''), '_', ''))`;

function newToken() {
  return crypto.randomBytes(18).toString('base64url');
}

class MemberService {
  constructor(db) {
    this.db = db;
  }

  getStats() {
    const members = this.db
      .prepare(
        `SELECT COUNT(*) AS households, COALESCE(SUM(self_occupied), 0) AS self_occupied FROM members`,
      )
      .get();
    const family = this.db.prepare('SELECT COUNT(*) AS count FROM family_members').get();
    const vehicles = this.db.prepare('SELECT COUNT(*) AS count FROM vehicles').get();

    const households = Number(members.households);
    const familyMembers = Number(family.count);

    return {
      households,
      familyMembers,
      residents: households + familyMembers,
      selfOccupied: Number(members.self_occupied),
      rented: households - Number(members.self_occupied),
      vehicles: Number(vehicles.count),
    };
  }

  /**
   * Paginated directory query. Filter values are always bound as parameters.
   */
  listMembers({ q = '', occupancy = '', blood = '', page = 1, pageSize = 8 } = {}) {
    const conditions = [];
    const params = {};

    const search = String(q || '').trim().slice(0, 80);
    if (search) {
      params.like = `%${escapeLike(search)}%`;
      const searchConditions = [
        `m.name LIKE :like ESCAPE '\\'`,
        `m.flat_no LIKE :like ESCAPE '\\'`,
        `m.mobile LIKE :like ESCAPE '\\'`,
        `m.email LIKE :like ESCAPE '\\'`,
        `EXISTS (
          SELECT 1 FROM family_members f
          WHERE f.member_id = m.id AND f.name LIKE :like ESCAPE '\\'
        )`,
      ];

      const compact = compactFlat(search);
      if (compact) {
        params.flatSearch = compact;
        searchConditions.push(`INSTR(${COMPACT_FLAT_SQL}, :flatSearch) > 0`);
      }

      conditions.push(`(${searchConditions.join(' OR ')})`);
    }

    if (occupancy === 'self') conditions.push('m.self_occupied = 1');
    else if (occupancy === 'rented') conditions.push('m.self_occupied = 0');

    if (blood) {
      params.blood = blood;
      conditions.push('m.blood_group = :blood');
    }

    const where = conditions.length ? `WHERE ${conditions.join(' AND ')}` : '';

    const total = Number(
      this.db.prepare(`SELECT COUNT(*) AS total FROM members m ${where}`).get(params).total,
    );
    const totalPages = Math.max(1, Math.ceil(total / pageSize));
    const safePage = Math.min(Math.max(1, Number(page) || 1), totalPages);
    const offset = (safePage - 1) * pageSize;

    const members = this.db
      .prepare(
        `SELECT m.*,
          (SELECT COUNT(*) FROM family_members f WHERE f.member_id = m.id) AS family_count,
          (SELECT COUNT(*) FROM vehicles v WHERE v.member_id = m.id) AS vehicle_count
        FROM members m
        ${where}
        ORDER BY m.flat_no COLLATE NOCASE ASC, m.id ASC
        LIMIT :limit OFFSET :offset`,
      )
      .all({ ...params, limit: pageSize, offset });

    return {
      members: members.map((member) => ({
        ...member,
        family_count: Number(member.family_count),
        vehicle_count: Number(member.vehicle_count),
        self_occupied: Number(member.self_occupied),
      })),
      total,
      page: safePage,
      pageSize,
      totalPages,
      filters: { q: search, occupancy, blood },
    };
  }

  _hydrateMember(row) {
    if (!row) return null;
    const family = this.db
      .prepare('SELECT * FROM family_members WHERE member_id = ? ORDER BY position ASC, id ASC')
      .all(row.id);
    const vehicles = this.db
      .prepare('SELECT * FROM vehicles WHERE member_id = ? ORDER BY position ASC, id ASC')
      .all(row.id);

    return {
      ...row,
      self_occupied: Number(row.self_occupied),
      family,
      vehicles,
    };
  }

  getMember(id) {
    const numericId = Number(id);
    if (!Number.isInteger(numericId) || numericId <= 0) return null;
    const row = this.db.prepare('SELECT * FROM members WHERE id = ?').get(numericId);
    return this._hydrateMember(row);
  }

  getMemberByToken(token) {
    const value = String(token || '');
    if (value.length < 16 || value.length > 128) return null;
    const row = this.db.prepare('SELECT * FROM members WHERE update_token = ?').get(value);
    return this._hydrateMember(row);
  }

  isFlatTaken(flatNo, excludeId = null) {
    const normalized = normalizeFlatNo(flatNo);
    if (!normalized) return false;
    const row = excludeId
      ? this.db
          .prepare('SELECT id FROM members WHERE flat_no = ? COLLATE NOCASE AND id <> ?')
          .get(normalized, Number(excludeId))
      : this.db.prepare('SELECT id FROM members WHERE flat_no = ? COLLATE NOCASE').get(normalized);
    return Boolean(row);
  }

  /**
   * Match a household for self-service updates using the flat number and the
   * registered mobile number (compared on the last 10 digits).
   */
  findForUpdate(flatNo, mobile) {
    const normalizedFlat = normalizeFlatNo(flatNo);
    const normalizedMobile = normalizePhone(mobile);
    if (!normalizedFlat || normalizedMobile.length < 10) return null;

    const row = this.db
      .prepare('SELECT id, mobile, update_token FROM members WHERE flat_no = ? COLLATE NOCASE')
      .get(normalizedFlat);
    if (!row) return null;

    const registered = normalizePhone(row.mobile);
    if (registered.slice(-10) !== normalizedMobile.slice(-10)) return null;

    return { id: Number(row.id), updateToken: row.update_token };
  }

  _insertChildren(memberId, data) {
    const insertFamily = this.db.prepare(`
      INSERT INTO family_members (
        member_id, name, relation, dob, blood_group, occupation, mobile, photo, position
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);
    const insertVehicle = this.db.prepare(`
      INSERT INTO vehicles (member_id, type, model, number, position) VALUES (?, ?, ?, ?, ?)
    `);

    (data.family || []).forEach((relative, position) => {
      insertFamily.run(
        memberId,
        relative.name,
        relative.relation,
        relative.dob || null,
        relative.blood_group || null,
        relative.occupation || null,
        relative.mobile || null,
        relative.photo || null,
        position,
      );
    });

    (data.vehicles || []).forEach((vehicle, position) => {
      insertVehicle.run(memberId, vehicle.type, vehicle.model || null, vehicle.number, position);
    });
  }

  createMember(data, { token } = {}) {
    const now = new Date().toISOString();
    const updateToken = token || newToken();

    try {
      return withTransaction(this.db, () => {
        const result = this.db
          .prepare(
            `INSERT INTO members (
              flat_no, self_occupied, photo, name, address, care_of, mobile, whatsapp,
              email, occupation, dob, blood_group, update_token, created_at, updated_at
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          )
          .run(
            normalizeFlatNo(data.flat_no),
            data.self_occupied ? 1 : 0,
            data.photo || null,
            data.name,
            data.address || null,
            data.care_of || null,
            data.mobile,
            data.whatsapp || null,
            data.email || null,
            data.occupation || null,
            data.dob || null,
            data.blood_group || null,
            updateToken,
            now,
            now,
          );

        const memberId = Number(result.lastInsertRowid);
        this._insertChildren(memberId, data);
        return memberId;
      });
    } catch (error) {
      if (isDuplicateFlatError(error)) throw new DuplicateFlatError(normalizeFlatNo(data.flat_no));
      throw error;
    }
  }

  updateMember(id, data) {
    const numericId = Number(id);
    const now = new Date().toISOString();

    try {
      return withTransaction(this.db, () => {
        const result = this.db
          .prepare(
            `UPDATE members SET
              flat_no = ?, self_occupied = ?, photo = ?, name = ?, address = ?, care_of = ?,
              mobile = ?, whatsapp = ?, email = ?, occupation = ?, dob = ?, blood_group = ?,
              updated_at = ?
            WHERE id = ?`,
          )
          .run(
            normalizeFlatNo(data.flat_no),
            data.self_occupied ? 1 : 0,
            data.photo || null,
            data.name,
            data.address || null,
            data.care_of || null,
            data.mobile,
            data.whatsapp || null,
            data.email || null,
            data.occupation || null,
            data.dob || null,
            data.blood_group || null,
            now,
            numericId,
          );

        if (Number(result.changes) === 0) return false;

        this.db.prepare('DELETE FROM family_members WHERE member_id = ?').run(numericId);
        this.db.prepare('DELETE FROM vehicles WHERE member_id = ?').run(numericId);
        this._insertChildren(numericId, data);
        return true;
      });
    } catch (error) {
      if (isDuplicateFlatError(error)) throw new DuplicateFlatError(normalizeFlatNo(data.flat_no));
      throw error;
    }
  }

  /**
   * Parking and non-occupancy report for society admins.
   */
  getParkingReport({ q = '', nonOccupancyOnly = false } = {}) {
    const conditions = [];
    const params = {};

    const search = String(q || '').trim().slice(0, 80);
    if (search) {
      params.like = `%${escapeLike(search)}%`;
      const searchConditions = [
        `m.name LIKE :like ESCAPE '\\'`,
        `m.flat_no LIKE :like ESCAPE '\\'`,
        `EXISTS (
          SELECT 1 FROM vehicles v
          WHERE v.member_id = m.id AND (
            v.number LIKE :like ESCAPE '\\'
            OR COALESCE(v.model, '') LIKE :like ESCAPE '\\'
          )
        )`,
      ];

      const compact = compactFlat(search);
      if (compact) {
        params.flatSearch = compact;
        searchConditions.push(`INSTR(${COMPACT_FLAT_SQL}, :flatSearch) > 0`);
      }

      conditions.push(`(${searchConditions.join(' OR ')})`);
    }

    if (nonOccupancyOnly) {
      conditions.push('m.self_occupied = 0');
    }

    const where = conditions.length ? `WHERE ${conditions.join(' AND ')}` : '';
    const memberRows = this.db
      .prepare(
        `SELECT m.id, m.flat_no, m.name, m.self_occupied, m.mobile, m.updated_at
         FROM members m
         ${where}
         ORDER BY m.flat_no COLLATE NOCASE ASC, m.id ASC`,
      )
      .all(params);

    const vehicleRows = memberRows.length
      ? this.db
          .prepare(
            `SELECT id, member_id, type, model, number, position
             FROM vehicles
             WHERE member_id IN (${memberRows.map(() => '?').join(', ')})
             ORDER BY type ASC, position ASC, id ASC`,
          )
          .all(...memberRows.map((row) => row.id))
      : [];

    const vehiclesByMember = new Map();
    vehicleRows.forEach((vehicle) => {
      const key = Number(vehicle.member_id);
      if (!vehiclesByMember.has(key)) vehiclesByMember.set(key, []);
      vehiclesByMember.get(key).push({
        id: Number(vehicle.id),
        member_id: key,
        type: String(vehicle.type || '').toUpperCase(),
        model: vehicle.model || null,
        number: String(vehicle.number || '').toUpperCase(),
      });
    });

    let total2W = 0;
    let total4W = 0;
    let nonOccupancyCount = 0;

    const rows = memberRows.map((member) => {
      const memberId = Number(member.id);
      const vehicles = vehiclesByMember.get(memberId) || [];
      const twoWheelers = vehicles.filter((v) => v.type === '2W');
      const fourWheelers = vehicles.filter((v) => v.type === '4W');
      const selfOccupied = Number(member.self_occupied) === 1;
      const nonOccupancy = !selfOccupied;

      total2W += twoWheelers.length;
      total4W += fourWheelers.length;
      if (nonOccupancy) nonOccupancyCount += 1;

      return {
        id: memberId,
        flat_no: member.flat_no,
        name: member.name,
        mobile: member.mobile,
        self_occupied: selfOccupied ? 1 : 0,
        non_occupancy: nonOccupancy,
        two_wheeler_count: twoWheelers.length,
        four_wheeler_count: fourWheelers.length,
        two_wheelers: twoWheelers,
        four_wheelers: fourWheelers,
        vehicles,
        updated_at: member.updated_at,
      };
    });

    return {
      rows,
      filters: { q: search, nonOccupancyOnly: Boolean(nonOccupancyOnly) },
      summary: {
        totalFlats: rows.length,
        total2W,
        total4W,
        totalVehicles: total2W + total4W,
        nonOccupancyCount,
      },
    };
  }

  getVehicle(vehicleId) {
    const id = Number(vehicleId);
    if (!Number.isInteger(id) || id <= 0) return null;
    const row = this.db.prepare('SELECT * FROM vehicles WHERE id = ?').get(id);
    if (!row) return null;
    return {
      ...row,
      id: Number(row.id),
      member_id: Number(row.member_id),
    };
  }

  updateVehicle(vehicleId, { number, type, model } = {}) {
    const id = Number(vehicleId);
    if (!Number.isInteger(id) || id <= 0) return null;
    const existing = this.getVehicle(id);
    if (!existing) return null;

    const cleanNumber = String(number ?? existing.number).trim().toUpperCase();
    const cleanType = type ? String(type).trim().toUpperCase() : existing.type;
    const cleanModel =
      model === undefined ? existing.model : String(model || '').trim() || null;
    const now = new Date().toISOString();

    withTransaction(this.db, () => {
      this.db
        .prepare('UPDATE vehicles SET type = ?, model = ?, number = ? WHERE id = ?')
        .run(cleanType, cleanModel, cleanNumber, id);
      this.db
        .prepare('UPDATE members SET updated_at = ? WHERE id = ?')
        .run(now, existing.member_id);
    });

    return this.getVehicle(id);
  }

  addVehicle(memberId, { type, model = null, number } = {}) {
    const id = Number(memberId);
    if (!Number.isInteger(id) || id <= 0) return null;
    const member = this.db.prepare('SELECT id FROM members WHERE id = ?').get(id);
    if (!member) return null;

    const cleanType = String(type || '').trim().toUpperCase();
    const cleanModel = String(model || '').trim() || null;
    const cleanNumber = String(number || '').trim().toUpperCase();
    const now = new Date().toISOString();

    return withTransaction(this.db, () => {
      const row = this.db
        .prepare('SELECT COALESCE(MAX(position), -1) AS max_pos FROM vehicles WHERE member_id = ?')
        .get(id);
      const nextPos = Number(row.max_pos) + 1;
      const result = this.db
        .prepare(
          'INSERT INTO vehicles (member_id, type, model, number, position) VALUES (?, ?, ?, ?, ?)',
        )
        .run(id, cleanType, cleanModel, cleanNumber, nextPos);
      this.db.prepare('UPDATE members SET updated_at = ? WHERE id = ?').run(now, id);
      return Number(result.lastInsertRowid);
    });
  }

  deleteVehicle(vehicleId) {
    const id = Number(vehicleId);
    if (!Number.isInteger(id) || id <= 0) return false;
    const existing = this.getVehicle(id);
    if (!existing) return false;
    const now = new Date().toISOString();

    return withTransaction(this.db, () => {
      const result = this.db.prepare('DELETE FROM vehicles WHERE id = ?').run(id);
      if (Number(result.changes) === 0) return false;
      this.db
        .prepare('UPDATE members SET updated_at = ? WHERE id = ?')
        .run(now, existing.member_id);
      return true;
    });
  }
}

function csvCell(value) {
  const text = String(value ?? '');
  if (/[",\r\n]/.test(text)) {
    return `"${text.replace(/"/g, '""')}"`;
  }
  return text;
}

function buildParkingCsv(rows = []) {
  const header = [
    'Flat',
    'Owner Name',
    '2W',
    '4W',
    'Non-occupancy',
    'Vehicle Number (2W)',
    'Vehicle Number (4W)',
    'Vehicle Numbers (All)',
  ];
  const lines = [header.map(csvCell).join(',')];

  rows.forEach((row) => {
    const twoNumbers = (row.two_wheelers || []).map((v) => v.number).join('; ');
    const fourNumbers = (row.four_wheelers || []).map((v) => v.number).join('; ');
    const allNumbers = (row.vehicles || []).map((v) => `${v.type}: ${v.number}`).join('; ');

    lines.push(
      [
        row.flat_no,
        row.name,
        row.two_wheeler_count,
        row.four_wheeler_count,
        row.non_occupancy ? 'Yes' : 'No',
        twoNumbers,
        fourNumbers,
        allNumbers,
      ]
        .map(csvCell)
        .join(','),
    );
  });

  return `${lines.join('\r\n')}\r\n`;
}

module.exports = { MemberService, DuplicateFlatError, buildParkingCsv };
