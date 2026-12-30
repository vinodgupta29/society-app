const crypto = require('node:crypto');
const { withTransaction } = require('./db');
const {
  normalizeFlatNo,
  normalizePhone,
  compactFlat,
  normalizeEmail,
  isValidMobile,
  isValidEmail,
  isValidDateOnly,
  oneLine,
  cleanText,
} = require('./normalize');
const { BLOOD_GROUPS } = require('./constants');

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

  async getStats() {
    const members = await this.db.get(
      `SELECT COUNT(*) AS households,
        COALESCE(SUM(self_occupied), 0) AS self_occupied,
        COALESCE(SUM(CASE WHEN unit_type = 'shop' THEN 1 ELSE 0 END), 0) AS shops
       FROM members`,
    );
    const family = await this.db.get('SELECT COUNT(*) AS count FROM family_members');
    const vehicles = await this.db.get('SELECT COUNT(*) AS count FROM vehicles');

    const households = Number(members.households);
    const shops = Number(members.shops);
    const flats = households - shops;
    const familyMembers = Number(family.count);

    return {
      households,
      flats,
      shops,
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
  async listMembers({ q = '', wing = '', occupancy = '', blood = '', unitType = '', committeeOnly = false, page = 1, pageSize = 8 } = {}) {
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

    const cleanWing = String(wing || '').trim().toUpperCase();
    if (cleanWing === 'A' || cleanWing === 'B') {
      params.wingPrefix = `${cleanWing}%`;
      conditions.push(`${COMPACT_FLAT_SQL} LIKE :wingPrefix`);
    }

    if (occupancy === 'self') conditions.push('m.self_occupied = 1');
    else if (occupancy === 'rented') conditions.push('m.self_occupied = 0');

    if (blood) {
      params.blood = blood;
      conditions.push(`(
        m.blood_group = :blood
        OR EXISTS (
          SELECT 1 FROM family_members f
          WHERE f.member_id = m.id AND f.blood_group = :blood
        )
      )`);
    }

    if (unitType === 'flat' || unitType === 'shop') {
      params.unitType = unitType;
      conditions.push(`COALESCE(m.unit_type, 'flat') = :unitType`);
    }

    if (committeeOnly) {
      conditions.push(`m.society_role IN ('Chairman', 'Secretary', 'Treasurer', 'Committee Member')`);
    }

    const orderBy = committeeOnly
      ? `ORDER BY CASE m.society_role
          WHEN 'Chairman' THEN 1
          WHEN 'Secretary' THEN 2
          WHEN 'Treasurer' THEN 3
          WHEN 'Committee Member' THEN 4
          ELSE 5
        END ASC, m.flat_no COLLATE NOCASE ASC, m.id ASC`
      : `ORDER BY m.flat_no COLLATE NOCASE ASC, m.id ASC`;

    const where = conditions.length ? `WHERE ${conditions.join(' AND ')}` : '';

    const countRow = await this.db.get(`SELECT COUNT(*) AS total FROM members m ${where}`, params);
    const total = Number(countRow.total);
    const totalPages = Math.max(1, Math.ceil(total / pageSize));
    const safePage = Math.min(Math.max(1, Number(page) || 1), totalPages);
    const offset = (safePage - 1) * pageSize;

    const members = await this.db.all(
      `SELECT m.*,
        (SELECT COUNT(*) FROM family_members f WHERE f.member_id = m.id) AS family_count,
        (SELECT COUNT(*) FROM vehicles v WHERE v.member_id = m.id) AS vehicle_count,
        (SELECT COUNT(*) FROM vehicles v WHERE v.member_id = m.id AND v.type = '2W') AS two_wheeler_count,
        (SELECT COUNT(*) FROM vehicles v WHERE v.member_id = m.id AND v.type = '4W') AS four_wheeler_count
      FROM members m
      ${where}
      ${orderBy}
      LIMIT :limit OFFSET :offset`,
      { ...params, limit: pageSize, offset },
    );

    const matchedFamilyByMember = new Map();
    if (blood && members.length > 0) {
      const ids = members.map((m) => m.id);
      const famRows = await this.db.all(
        `SELECT member_id, name, relation, blood_group, mobile
         FROM family_members
         WHERE blood_group = ? AND member_id IN (${ids.map(() => '?').join(', ')})
         ORDER BY position ASC, id ASC`,
        [blood, ...ids],
      );
      famRows.forEach((row) => {
        const key = Number(row.member_id);
        if (!matchedFamilyByMember.has(key)) matchedFamilyByMember.set(key, []);
        matchedFamilyByMember.get(key).push(row);
      });
    }

    return {
      members: members.map((member) => ({
        ...member,
        family_count: Number(member.family_count),
        vehicle_count: Number(member.vehicle_count),
        two_wheeler_count: Number(member.two_wheeler_count),
        four_wheeler_count: Number(member.four_wheeler_count),
        self_occupied: Number(member.self_occupied),
        matched_family: matchedFamilyByMember.get(Number(member.id)) || [],
      })),
      total,
      page: safePage,
      pageSize,
      totalPages,
      filters: { q: search, wing: cleanWing === 'A' || cleanWing === 'B' ? cleanWing : '', occupancy, blood },
    };
  }

  async _hydrateMember(row) {
    if (!row) return null;
    const family = await this.db.all(
      'SELECT * FROM family_members WHERE member_id = ? ORDER BY position ASC, id ASC',
      [row.id],
    );
    const vehicles = await this.db.all(
      'SELECT * FROM vehicles WHERE member_id = ? ORDER BY position ASC, id ASC',
      [row.id],
    );

    return {
      ...row,
      self_occupied: Number(row.self_occupied),
      family,
      vehicles,
    };
  }

  async getMember(id) {
    const numericId = Number(id);
    if (!Number.isInteger(numericId) || numericId <= 0) return null;
    const row = await this.db.get('SELECT * FROM members WHERE id = ?', [numericId]);
    return this._hydrateMember(row);
  }

  async getMemberByToken(token) {
    const value = String(token || '');
    if (value.length < 16 || value.length > 128) return null;
    const row = await this.db.get('SELECT * FROM members WHERE update_token = ?', [value]);
    return this._hydrateMember(row);
  }

  async isFlatTaken(flatNo, excludeId = null) {
    const normalized = normalizeFlatNo(flatNo);
    if (!normalized) return false;
    const row = excludeId
      ? await this.db.get('SELECT id FROM members WHERE flat_no = ? COLLATE NOCASE AND id <> ?', [
          normalized,
          Number(excludeId),
        ])
      : await this.db.get('SELECT id FROM members WHERE flat_no = ? COLLATE NOCASE', [normalized]);
    return Boolean(row);
  }

  async findForUpdate(flatNo, mobile) {
    const normalizedFlat = normalizeFlatNo(flatNo);
    const normalizedMobile = normalizePhone(mobile);
    if (!normalizedFlat || normalizedMobile.length < 10) return null;

    const row = await this.db.get(
      'SELECT id, mobile, update_token FROM members WHERE flat_no = ? COLLATE NOCASE',
      [normalizedFlat],
    );
    if (!row) return null;

    const registered = normalizePhone(row.mobile);
    if (registered.slice(-10) !== normalizedMobile.slice(-10)) return null;

    return { id: Number(row.id), updateToken: row.update_token };
  }

  async _insertChildren(dbOrTx, memberId, data) {
    const famList = data.family || [];
    for (let position = 0; position < famList.length; position += 1) {
      const relative = famList[position];
      await dbOrTx.run(
        `INSERT INTO family_members (
          member_id, name, relation, dob, blood_group, occupation, mobile, photo, position
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [
          memberId,
          relative.name,
          relative.relation,
          relative.dob || null,
          relative.blood_group || null,
          relative.occupation || null,
          relative.mobile || null,
          relative.photo || null,
          position,
        ],
      );
    }

    const vehList = data.vehicles || [];
    for (let position = 0; position < vehList.length; position += 1) {
      const vehicle = vehList[position];
      await dbOrTx.run(
        `INSERT INTO vehicles (member_id, type, model, number, position) VALUES (?, ?, ?, ?, ?)`,
        [memberId, vehicle.type, vehicle.model || null, vehicle.number, position],
      );
    }
  }

  async createMember(data, { token } = {}) {
    const now = new Date().toISOString();
    const updateToken = token || newToken();

    try {
      return await withTransaction(this.db, async (tx) => {
        const result = await tx.run(
          `INSERT INTO members (
            flat_no, carpet_area, share_certificate_no, self_occupied, photo, salutation, name, joint_owner_salutation, joint_owner_name, address, care_of, mobile, whatsapp,
            email, occupation, dob, blood_group, society_role, unit_type, update_token, created_at, updated_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          [
            normalizeFlatNo(data.flat_no),
            data.carpet_area || null,
            data.share_certificate_no || null,
            data.self_occupied ? 1 : 0,
            data.photo || null,
            data.salutation || null,
            data.name,
            data.joint_owner_salutation || null,
            data.joint_owner_name || null,
            data.address || null,
            data.care_of || null,
            data.mobile,
            data.whatsapp || null,
            data.email || null,
            data.occupation || null,
            data.dob || null,
            data.blood_group || null,
            data.societyRole || '',
            data.unit_type || 'flat',
            updateToken,
            now,
            now,
          ],
        );

        const memberId = result.lastInsertRowid;
        await this._insertChildren(tx, memberId, data);
        return memberId;
      });
    } catch (error) {
      if (isDuplicateFlatError(error)) throw new DuplicateFlatError(normalizeFlatNo(data.flat_no));
      throw error;
    }
  }

  async updateMember(id, data) {
    const numericId = Number(id);
    const now = new Date().toISOString();

    try {
      return await withTransaction(this.db, async (tx) => {
        const result = await tx.run(
          `UPDATE members SET
            flat_no = ?, carpet_area = ?, share_certificate_no = ?, self_occupied = ?, photo = ?, salutation = ?, name = ?, joint_owner_salutation = ?, joint_owner_name = ?, address = ?, care_of = ?,
            mobile = ?, whatsapp = ?, email = ?, occupation = ?, dob = ?, blood_group = ?, society_role = ?, unit_type = ?,
            updated_at = ?
          WHERE id = ?`,
          [
            normalizeFlatNo(data.flat_no),
            data.carpet_area || null,
            data.share_certificate_no || null,
            data.self_occupied ? 1 : 0,
            data.photo || null,
            data.salutation || null,
            data.name,
            data.joint_owner_salutation || null,
            data.joint_owner_name || null,
            data.address || null,
            data.care_of || null,
            data.mobile,
            data.whatsapp || null,
            data.email || null,
            data.occupation || null,
            data.dob || null,
            data.blood_group || null,
            data.societyRole || '',
            data.unit_type || 'flat',
            now,
            numericId,
          ],
        );

        if (Number(result.changes) === 0) return false;

        await tx.run('DELETE FROM family_members WHERE member_id = ?', [numericId]);
        await tx.run('DELETE FROM vehicles WHERE member_id = ?', [numericId]);
        await this._insertChildren(tx, numericId, data);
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
  async getParkingReport({ q = '', nonOccupancyOnly = false, hasVehiclesOnly = false } = {}) {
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

    if (hasVehiclesOnly) {
      conditions.push('EXISTS (SELECT 1 FROM vehicles v WHERE v.member_id = m.id)');
    }

    const where = conditions.length ? `WHERE ${conditions.join(' AND ')}` : '';
    const memberRows = await this.db.all(
      `SELECT m.id, m.flat_no, m.salutation, m.name, m.joint_owner_salutation, m.joint_owner_name, m.self_occupied, m.mobile, m.updated_at
       FROM members m
       ${where}
       ORDER BY m.flat_no COLLATE NOCASE ASC, m.id ASC`,
      params,
    );

    const vehicleRows = memberRows.length
      ? await this.db.all(
          `SELECT id, member_id, type, model, number, position
           FROM vehicles
           WHERE member_id IN (${memberRows.map(() => '?').join(', ')})
           ORDER BY type ASC, position ASC, id ASC`,
          memberRows.map((row) => row.id),
        )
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
        name: formatFullMemberName(member),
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
      filters: { q: search, nonOccupancyOnly: Boolean(nonOccupancyOnly), hasVehiclesOnly: Boolean(hasVehiclesOnly) },
      summary: {
        totalFlats: rows.length,
        total2W,
        total4W,
        totalVehicles: total2W + total4W,
        nonOccupancyCount,
      },
    };
  }

  async getVehicle(vehicleId) {
    const id = Number(vehicleId);
    if (!Number.isInteger(id) || id <= 0) return null;
    const row = await this.db.get('SELECT * FROM vehicles WHERE id = ?', [id]);
    if (!row) return null;
    return {
      ...row,
      id: Number(row.id),
      member_id: Number(row.member_id),
    };
  }

  async updateVehicle(vehicleId, { number, type, model } = {}) {
    const id = Number(vehicleId);
    if (!Number.isInteger(id) || id <= 0) return null;
    const existing = await this.getVehicle(id);
    if (!existing) return null;

    const cleanNumber = String(number ?? existing.number).trim().toUpperCase();
    const cleanType = type ? String(type).trim().toUpperCase() : existing.type;
    const cleanModel =
      model === undefined ? existing.model : String(model || '').trim() || null;
    const now = new Date().toISOString();

    await withTransaction(this.db, async (tx) => {
      await tx.run('UPDATE vehicles SET type = ?, model = ?, number = ? WHERE id = ?', [
        cleanType,
        cleanModel,
        cleanNumber,
        id,
      ]);
      await tx.run('UPDATE members SET updated_at = ? WHERE id = ?', [now, existing.member_id]);
    });

    return this.getVehicle(id);
  }

  async addVehicle(memberId, { type, model = null, number } = {}) {
    const id = Number(memberId);
    if (!Number.isInteger(id) || id <= 0) return null;
    const member = await this.db.get('SELECT id FROM members WHERE id = ?', [id]);
    if (!member) return null;

    const cleanType = String(type || '').trim().toUpperCase();
    const cleanModel = String(model || '').trim() || null;
    const cleanNumber = String(number || '').trim().toUpperCase();
    const now = new Date().toISOString();

    return withTransaction(this.db, async (tx) => {
      const row = await tx.get(
        'SELECT COALESCE(MAX(position), -1) AS max_pos FROM vehicles WHERE member_id = ?',
        [id],
      );
      const nextPos = Number(row.max_pos) + 1;
      const result = await tx.run(
        'INSERT INTO vehicles (member_id, type, model, number, position) VALUES (?, ?, ?, ?, ?)',
        [id, cleanType, cleanModel, cleanNumber, nextPos],
      );
      await tx.run('UPDATE members SET updated_at = ? WHERE id = ?', [now, id]);
      return result.lastInsertRowid;
    });
  }

  async deleteVehicle(vehicleId) {
    const id = Number(vehicleId);
    if (!Number.isInteger(id) || id <= 0) return false;
    const existing = await this.getVehicle(id);
    if (!existing) return false;
    const now = new Date().toISOString();

    return withTransaction(this.db, async (tx) => {
      const result = await tx.run('DELETE FROM vehicles WHERE id = ?', [id]);
      if (Number(result.changes) === 0) return false;
      await tx.run('UPDATE members SET updated_at = ? WHERE id = ?', [now, existing.member_id]);
      return true;
    });
  }

  async deleteMember(id) {
    const existing = await this.getMember(id);
    if (!existing) return null;

    const photos = [];
    if (existing.photo) photos.push(existing.photo);
    (existing.family || []).forEach((relative) => {
      if (relative.photo) photos.push(relative.photo);
    });

    await this.db.run('DELETE FROM members WHERE id = ?', [existing.id]);
    return { member: existing, photos };
  }

  async listAllForExport() {
    const memberRows = await this.db.all('SELECT * FROM members ORDER BY flat_no COLLATE NOCASE ASC, id ASC');
    return Promise.all(memberRows.map((row) => this._hydrateMember(row)));
  }

  async bulkImportMembers(csvText) {
    const rows = parseCsv(csvText);
    if (rows.length < 2) {
      return {
        inserted: 0,
        skipped: 0,
        errors: [{ row: 1, flatNo: '', message: 'CSV file must contain a header row and at least one member row.' }],
      };
    }

    const headers = rows[0].map((header) => normalizeCsvHeader(header));
    const colIndex = (...aliases) => {
      for (const alias of aliases) {
        const idx = headers.indexOf(normalizeCsvHeader(alias));
        if (idx !== -1) return idx;
      }
      return -1;
    };

    const idxFlat = colIndex('flat_no', 'flat', 'flat no', 'flatno');
    const idxUnitType = colIndex('unit_type', 'unit type');
    const idxSalutation = colIndex('salutation');
    const idxName = colIndex('name', 'full_name', 'owner_name', 'owner');
    const idxJointSalutation = colIndex('joint_owner_salutation', 'joint salutation');
    const idxJointName = colIndex('joint_owner_name', 'joint owner', 'co_member');
    const idxCarpetArea = colIndex('carpet_area', 'carpet area', 'carpet');
    const idxShareCert = colIndex('share_certificate_no', 'share certificate no', 'share_certificate');
    const idxSocietyRole = colIndex('society_role', 'committee_role', 'role');
    const idxMobile = colIndex('mobile', 'phone', 'contact');
    const idxSelf = colIndex('self_occupied', 'self occupied', 'selfoccupied');
    const idxNonOcc = colIndex('non-occupancy', 'non_occupancy', 'non occupancy', 'nonoccupancy');
    const idxWhatsapp = colIndex('whatsapp', 'whatsapp_no');
    const idxEmail = colIndex('email', 'email_id');
    const idxOccupation = colIndex('occupation', 'profession');
    const idxDob = colIndex('dob', 'date_of_birth');
    const idxBlood = colIndex('blood_group', 'blood group', 'blood');
    const idxCareOf = colIndex('care_of', 'c/o', 'care of');
    const idxAddress = colIndex('address', 'residential_address');
    const idxVehicles = colIndex('vehicles', 'vehicle_numbers', 'vehicle numbers');
    const idx2W = colIndex('2w_numbers', 'vehicle_number_2w', '2w');
    const idx4W = colIndex('4w_numbers', 'vehicle_number_4w', '4w');

    if (idxFlat === -1 || idxName === -1 || idxMobile === -1) {
      return {
        inserted: 0,
        skipped: rows.length - 1,
        errors: [
          {
            row: 1,
            flatNo: '',
            message: 'Missing required columns. Include at least: flat_no, name, mobile.',
          },
        ],
      };
    }

    const cell = (row, idx) => (idx >= 0 && idx < row.length ? String(row[idx] ?? '').trim() : '');
    let inserted = 0;
    let skipped = 0;
    const errors = [];

    for (let i = 1; i < rows.length; i += 1) {
      const row = rows[i];
      const lineNo = i + 1;
      if (row.every((value) => String(value ?? '').trim() === '')) continue;

      const flatNo = normalizeFlatNo(cell(row, idxFlat));
      const name = oneLine(cell(row, idxName)).slice(0, 100);
      const rawMobile = cell(row, idxMobile);
      const mobile = normalizePhone(rawMobile);

      if (!flatNo || !/^[A-Z0-9][A-Z0-9\-/ ]*$/.test(flatNo) || flatNo.length > 20) {
        skipped += 1;
        errors.push({ row: lineNo, flatNo, message: 'Invalid or missing flat number.' });
        continue;
      }
      if (!name) {
        skipped += 1;
        errors.push({ row: lineNo, flatNo, message: 'Member name is required.' });
        continue;
      }
      if (!isValidMobile(mobile)) {
        skipped += 1;
        errors.push({ row: lineNo, flatNo, message: `Invalid 10-digit mobile number (${rawMobile || 'blank'}).` });
        continue;
      }
      if (await this.isFlatTaken(flatNo)) {
        skipped += 1;
        errors.push({ row: lineNo, flatNo, message: `Flat ${flatNo} already exists.` });
        continue;
      }

      let selfOccupied = 0;
      if (idxSelf !== -1) {
        const val = cell(row, idxSelf).trim().toLowerCase();
        selfOccupied = ['yes', 'true', '1', 'y', 'owner'].includes(val) ? 1 : 0;
      } else if (idxNonOcc !== -1 && cell(row, idxNonOcc) !== '') {
        const val = cell(row, idxNonOcc).trim().toLowerCase();
        selfOccupied = ['yes', 'true', '1', 'y'].includes(val) ? 0 : 1;
      }

      const rawWhatsapp = cell(row, idxWhatsapp);
      const whatsapp = rawWhatsapp ? normalizePhone(rawWhatsapp) : null;
      const email = normalizeEmail(cell(row, idxEmail)) || null;
      const occupation = oneLine(cell(row, idxOccupation)).slice(0, 100) || null;
      const dobRaw = oneLine(cell(row, idxDob));
      const dob = dobRaw && isValidDateOnly(dobRaw) ? dobRaw : null;
      const bloodRaw = oneLine(cell(row, idxBlood)).toUpperCase();
      const bloodGroup = BLOOD_GROUPS.includes(bloodRaw) ? bloodRaw : null;
      const careOf = oneLine(cell(row, idxCareOf)).slice(0, 150) || null;
      const address = cleanText(cell(row, idxAddress)).slice(0, 300) || null;

      if (email && !isValidEmail(email)) {
        skipped += 1;
        errors.push({ row: lineNo, flatNo, message: `Invalid email address (${email}).` });
        continue;
      }

      const vehicles = [];
      const addParsedVehicle = (entry, fallbackType = '4W') => {
        const text = oneLine(entry);
        if (!text) return;
        const match = /^(2W|4W)\s*:\s*(.+)$/i.exec(text);
        const type = match ? match[1].toUpperCase() : fallbackType;
        const number = oneLine(match ? match[2] : text).toUpperCase().slice(0, 20);
        if (number) vehicles.push({ type, model: null, number });
      };

      const rawVehicles = cell(row, idxVehicles);
      if (rawVehicles) {
        rawVehicles.split(/[|;]/).forEach((entry) => addParsedVehicle(entry, '4W'));
      } else {
        const raw2W = cell(row, idx2W);
        const raw4W = cell(row, idx4W);
        if (raw2W && !/^\d+$/.test(raw2W)) {
          raw2W.split(/[|;]/).forEach((entry) => addParsedVehicle(entry, '2W'));
        }
        if (raw4W && !/^\d+$/.test(raw4W)) {
          raw4W.split(/[|;]/).forEach((entry) => addParsedVehicle(entry, '4W'));
        }
      }

      try {
        const unitTypeRaw = oneLine(cell(row, idxUnitType)).toLowerCase();
        const salutationRaw = oneLine(cell(row, idxSalutation)).slice(0, 20) || null;
        const jointSalutationRaw = oneLine(cell(row, idxJointSalutation)).slice(0, 20) || null;
        const jointNameRaw = oneLine(cell(row, idxJointName)).slice(0, 120) || null;
        const carpetAreaRaw = oneLine(cell(row, idxCarpetArea)).slice(0, 20) || null;
        const shareCertRaw = oneLine(cell(row, idxShareCert)).slice(0, 40) || null;
        const societyRoleRaw = oneLine(cell(row, idxSocietyRole)).slice(0, 40) || '';
        await this.createMember({
          unit_type: unitTypeRaw === 'shop' ? 'shop' : 'flat',
          flat_no: flatNo,
          carpet_area: carpetAreaRaw,
          share_certificate_no: shareCertRaw,
          self_occupied: selfOccupied,
          photo: null,
          salutation: salutationRaw,
          name,
          joint_owner_salutation: jointNameRaw ? jointSalutationRaw : null,
          joint_owner_name: jointNameRaw,
          societyRole: societyRoleRaw,
          address,
          care_of: careOf,
          mobile,
          whatsapp: whatsapp && isValidMobile(whatsapp) ? whatsapp : null,
          email,
          occupation,
          dob,
          blood_group: bloodGroup,
          family: [],
          vehicles: vehicles.slice(0, 10),
        });
        inserted += 1;
      } catch (error) {
        skipped += 1;
        errors.push({ row: lineNo, flatNo, message: error.message || 'Could not insert row.' });
      }
    }

    return { inserted, skipped, errors };
  }
}

function normalizeCsvHeader(value) {
  return String(value ?? '')
    .replace(/^\uFEFF/, '')
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]/g, '');
}

/**
 * RFC 4180 CSV parser supporting quoted fields, embedded commas and CRLF/LF.
 */
function parseCsv(text) {
  const input = String(text ?? '').replace(/^\uFEFF/, '');
  const rows = [];
  let row = [];
  let field = '';
  let inQuotes = false;

  for (let i = 0; i < input.length; i += 1) {
    const ch = input[i];
    if (inQuotes) {
      if (ch === '"') {
        if (input[i + 1] === '"') {
          field += '"';
          i += 1;
        } else {
          inQuotes = false;
        }
      } else {
        field += ch;
      }
    } else if (ch === '"') {
      inQuotes = true;
    } else if (ch === ',') {
      row.push(field);
      field = '';
    } else if (ch === '\r') {
      if (input[i + 1] === '\n') i += 1;
      row.push(field);
      rows.push(row);
      row = [];
      field = '';
    } else if (ch === '\n') {
      row.push(field);
      rows.push(row);
      row = [];
      field = '';
    } else {
      field += ch;
    }
  }

  if (field.length > 0 || row.length > 0) {
    row.push(field);
    rows.push(row);
  }
  return rows;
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

function buildMembersCsv(members = []) {
  const header = [
    'unit_type',
    'flat_no',
    'self_occupied',
    'salutation',
    'name',
    'joint_owner_salutation',
    'joint_owner_name',
    'society_role',
    'carpet_area',
    'share_certificate_no',
    'mobile',
    'whatsapp',
    'email',
    'occupation',
    'dob',
    'blood_group',
    'care_of',
    'address',
    'vehicles',
  ];
  const lines = [header.map(csvCell).join(',')];

  members.forEach((member) => {
    const vehicles = (member.vehicles || []).map((v) => `${v.type}:${v.number}`).join('; ');
    lines.push(
      [
        member.unit_type || 'flat',
        member.flat_no,
        member.self_occupied ? 'Yes' : 'No',
        member.salutation || '',
        member.name,
        member.joint_owner_salutation || '',
        member.joint_owner_name || '',
        member.society_role || '',
        member.carpet_area || '',
        member.share_certificate_no || '',
        member.mobile,
        member.whatsapp || '',
        member.email || '',
        member.occupation || '',
        member.dob || '',
        member.blood_group || '',
        member.care_of || '',
        member.address || '',
        vehicles,
      ]
        .map(csvCell)
        .join(','),
    );
  });

  return `${lines.join('\r\n')}\r\n`;
}

function buildMembersImportTemplateCsv() {
  const header = [
    'flat_no',
    'self_occupied',
    'name',
    'mobile',
    'whatsapp',
    'email',
    'occupation',
    'dob',
    'blood_group',
    'care_of',
    'address',
    'vehicles',
  ];
  const sample1 = [
    'E-101',
    'Yes',
    'Sample Resident',
    '9876543210',
    '9876543210',
    'sample@example.com',
    'Engineer',
    '1985-05-15',
    'O+',
    'Shri Sample Parent',
    'E-101, Yamuna Krupa CHS, Sector 20, Airoli, Navi Mumbai 400708',
    '4W:MH43 AB 1234; 2W:MH43 CD 5678',
  ];
  return `${[header, sample1].map((line) => line.map(csvCell).join(',')).join('\r\n')}\r\n`;
}

function pdfEsc(value) {
  return String(value ?? '')
    .replace(/[^\x20-\x7e]/g, '?')
    .replace(/\\/g, '\\\\')
    .replace(/\(/g, '\\(')
    .replace(/\)/g, '\\)');
}

function formatFullMemberName(member) {
  if (!member) return '';
  const primary = [member.salutation, member.name].filter(Boolean).join(' ').trim();
  if (!member.joint_owner_name) return primary;
  const secondary = [member.joint_owner_salutation, member.joint_owner_name]
    .filter(Boolean)
    .join(' ')
    .trim();
  return secondary ? `${primary} / ${secondary}` : primary;
}

function wrapPdfText(text, maxChars = 42) {
  const str = String(text || '');
  if (str.length <= maxChars) return [str];
  const lines = [];
  let remaining = str;
  while (remaining.length > maxChars) {
    let splitAt = remaining.lastIndexOf(', ', maxChars);
    if (splitAt > 0) {
      splitAt += 1; // keep comma on current line
    } else {
      splitAt = remaining.lastIndexOf(' ', maxChars);
    }
    if (splitAt <= 0) splitAt = maxChars;
    lines.push(remaining.slice(0, splitAt).trim());
    remaining = remaining.slice(splitAt).trim();
  }
  if (remaining) lines.push(remaining);
  return lines;
}

function buildParkingPdf(rows = [], summary = {}) {
  const pageW = 595;
  const pageH = 842;
  const margin = 36;
  const baseRowH = 18;
  const lineStep = 11;
  const headerY = pageH - 46;
  const dateStr = new Date().toLocaleDateString('en-IN', {
    day: '2-digit',
    month: 'short',
    year: 'numeric',
  });
  const cols = [
    { label: 'Flat', x: margin + 4, w: 56 },
    { label: 'Owner', x: margin + 62, w: 124 },
    { label: '2W', x: margin + 188, w: 26 },
    { label: '4W', x: margin + 216, w: 26 },
    { label: 'Non-Occ', x: margin + 244, w: 48 },
    { label: 'Vehicles', x: margin + 294, w: 228 },
  ];

  const pages = [];
  let cmds = [];
  let y = headerY;

  const startPage = (isFirst) => {
    cmds = [];
    y = headerY;
    cmds.push('BT', '/F2 13 Tf', `${margin} ${y} Td`, `(Yamuna Krupa CHS - Parking & Non-Occupancy Report) Tj`, 'ET');
    cmds.push('BT', '/F1 8.5 Tf', `${pageW - margin - 108} ${y + 2} Td`, `(Date: ${pdfEsc(dateStr)}) Tj`, 'ET');
    y -= 16;
    if (isFirst) {
      const sumText = `Flats: ${summary.totalFlats ?? rows.length}  |  2W: ${summary.total2W ?? 0}  |  4W: ${summary.total4W ?? 0}  |  Non-occupancy: ${summary.nonOccupancyCount ?? 0}  |  * = Tenant`;
      cmds.push('BT', '/F1 9 Tf', `${margin} ${y} Td`, `(${pdfEsc(sumText)}) Tj`, 'ET');
      y -= 18;
    }
    // Table header background
    cmds.push('0.92 0.94 0.92 rg', `${margin} ${y - 4} ${pageW - margin * 2} 16 re f`, '0 0 0 rg');
    cols.forEach((c) => {
      cmds.push('BT', '/F2 8.5 Tf', `${c.x} ${y} Td`, `(${pdfEsc(c.label)}) Tj`, 'ET');
    });
    y -= baseRowH;
  };

  startPage(true);

  rows.forEach((row, idx) => {
    const vehText = (row.vehicles || []).map((v) => `${v.type}:${v.number}`).join(', ') || '-';
    const vehLines = wrapPdfText(vehText, 42);
    const nameLines = wrapPdfText(String(row.name || ''), 24);
    const maxLines = Math.max(vehLines.length, nameLines.length);
    const currentRowH = Math.max(baseRowH, 7 + maxLines * lineStep);

    if (y - currentRowH < margin + 12) {
      pages.push(cmds.join('\n'));
      startPage(false);
    }
    if (idx % 2 === 1) {
      cmds.push('0.97 0.97 0.96 rg', `${margin} ${y - currentRowH + 14} ${pageW - margin * 2} ${currentRowH} re f`, '0 0 0 rg');
    }
    const flatLabel = `${String(row.flat_no || '').slice(0, 10)}${row.non_occupancy ? ' *' : ''}`;
    cmds.push('BT', '/F1 8 Tf', `${cols[0].x} ${y} Td`, `(${pdfEsc(flatLabel)}) Tj`, 'ET');
    nameLines.forEach((line, lineIdx) => {
      cmds.push('BT', '/F1 8 Tf', `${cols[1].x} ${y - lineIdx * lineStep} Td`, `(${pdfEsc(line)}) Tj`, 'ET');
    });
    const otherVals = [
      String(row.two_wheeler_count ?? 0),
      String(row.four_wheeler_count ?? 0),
      row.non_occupancy ? 'Yes' : 'No',
    ];
    otherVals.forEach((val, i) => {
      cmds.push('BT', '/F1 8 Tf', `${cols[i + 2].x} ${y} Td`, `(${pdfEsc(val)}) Tj`, 'ET');
    });
    vehLines.forEach((line, lineIdx) => {
      cmds.push('BT', '/F1 8 Tf', `${cols[5].x} ${y - lineIdx * lineStep} Td`, `(${pdfEsc(line)}) Tj`, 'ET');
    });
    const borderY = y - currentRowH + 14;
    cmds.push('0.85 0.85 0.85 RG 0.5 w', `${margin} ${borderY} m ${pageW - margin} ${borderY} l S`, '0 0 0 RG');
    y -= currentRowH;
  });

  pages.push(cmds.join('\n'));

  // Build PDF objects: 1=Catalog, 2=Pages, 3=Helvetica, 4=Helvetica-Bold, then Page+Content pairs
  const objects = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    '', // placeholder for Pages
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>',
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold >>',
  ];
  const pageRefs = [];
  pages.forEach((stream) => {
    const pageObjNum = objects.length + 1;
    const contentObjNum = objects.length + 2;
    pageRefs.push(`${pageObjNum} 0 R`);
    objects.push(`<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${pageW} ${pageH}] /Resources << /Font << /F1 3 0 R /F2 4 0 R >> >> /Contents ${contentObjNum} 0 R >>`);
    objects.push(`<< /Length ${Buffer.byteLength(stream, 'ascii')} >>\nstream\n${stream}\nendstream`);
  });
  objects[1] = `<< /Type /Pages /Kids [${pageRefs.join(' ')}] /Count ${pageRefs.length} >>`;

  let pdf = '%PDF-1.4\n';
  const offsets = [0];
  objects.forEach((body, idx) => {
    offsets.push(Buffer.byteLength(pdf, 'ascii'));
    pdf += `${idx + 1} 0 obj\n${body}\nendobj\n`;
  });
  const xrefOffset = Buffer.byteLength(pdf, 'ascii');
  pdf += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`;
  offsets.slice(1).forEach((off) => {
    pdf += `${String(off).padStart(10, '0')} 00000 n \n`;
  });
  pdf += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xrefOffset}\n%%EOF\n`;
  return Buffer.from(pdf, 'ascii');
}

module.exports = {
  MemberService,
  DuplicateFlatError,
  buildParkingCsv,
  buildParkingPdf,
  buildMembersCsv,
  buildMembersImportTemplateCsv,
  parseCsv,
};
