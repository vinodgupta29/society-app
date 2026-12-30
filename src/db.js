const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { createClient } = require('@libsql/client');

const SCHEMA = `
  CREATE TABLE IF NOT EXISTS members (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    flat_no TEXT NOT NULL COLLATE NOCASE UNIQUE,
    self_occupied INTEGER NOT NULL CHECK (self_occupied IN (0, 1)),
    photo TEXT,
    name TEXT NOT NULL,
    address TEXT,
    care_of TEXT,
    mobile TEXT NOT NULL,
    whatsapp TEXT,
    email TEXT,
    occupation TEXT,
    dob TEXT,
    blood_group TEXT,
    salutation TEXT,
    joint_owner_salutation TEXT,
    joint_owner_name TEXT,
    carpet_area TEXT,
    share_certificate_no TEXT,
    update_token TEXT NOT NULL UNIQUE,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  );

  CREATE INDEX IF NOT EXISTS idx_members_name ON members(name COLLATE NOCASE);
  CREATE INDEX IF NOT EXISTS idx_members_mobile ON members(mobile);
  CREATE INDEX IF NOT EXISTS idx_members_blood_group ON members(blood_group);
  CREATE INDEX IF NOT EXISTS idx_members_occupancy_flat ON members(self_occupied, flat_no);

  CREATE TABLE IF NOT EXISTS family_members (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    member_id INTEGER NOT NULL REFERENCES members(id) ON DELETE CASCADE,
    name TEXT NOT NULL,
    relation TEXT NOT NULL,
    dob TEXT,
    blood_group TEXT,
    occupation TEXT,
    mobile TEXT,
    photo TEXT,
    position INTEGER NOT NULL DEFAULT 0
  );

  CREATE INDEX IF NOT EXISTS idx_family_member_position ON family_members(member_id, position);
  CREATE INDEX IF NOT EXISTS idx_family_name ON family_members(name COLLATE NOCASE);

  CREATE TABLE IF NOT EXISTS vehicles (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    member_id INTEGER NOT NULL REFERENCES members(id) ON DELETE CASCADE,
    type TEXT NOT NULL,
    model TEXT,
    number TEXT NOT NULL,
    position INTEGER NOT NULL DEFAULT 0
  );

  CREATE INDEX IF NOT EXISTS idx_vehicles_member_position ON vehicles(member_id, position);

  CREATE TABLE IF NOT EXISTS notices (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    type TEXT NOT NULL DEFAULT 'Notice',
    title TEXT NOT NULL,
    body TEXT NOT NULL,
    created_by TEXT,
    created_at TEXT NOT NULL
  );

  CREATE INDEX IF NOT EXISTS idx_notices_created ON notices(created_at DESC, id DESC);

  CREATE TABLE IF NOT EXISTS notice_reads (
    user_id INTEGER NOT NULL,
    notice_id INTEGER NOT NULL REFERENCES notices(id) ON DELETE CASCADE,
    read_at TEXT NOT NULL,
    PRIMARY KEY (user_id, notice_id)
  );

  CREATE TABLE IF NOT EXISTS member_documents (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    member_id INTEGER NOT NULL REFERENCES members(id) ON DELETE CASCADE,
    title TEXT NOT NULL,
    file_name TEXT NOT NULL,
    stored_name TEXT NOT NULL,
    mime_type TEXT,
    file_size INTEGER,
    uploaded_by TEXT,
    created_at TEXT NOT NULL
  );

  CREATE INDEX IF NOT EXISTS idx_member_documents_member ON member_documents(member_id, created_at DESC);

  CREATE TABLE IF NOT EXISTS documents (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    title TEXT NOT NULL,
    category TEXT NOT NULL DEFAULT 'Society records',
    description TEXT,
    filename TEXT NOT NULL,
    original_name TEXT NOT NULL,
    mime_type TEXT NOT NULL,
    size_bytes INTEGER NOT NULL,
    published_at TEXT NOT NULL,
    sort_order INTEGER NOT NULL DEFAULT 0,
    is_published INTEGER NOT NULL DEFAULT 1 CHECK (is_published IN (0, 1)),
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  );

  CREATE INDEX IF NOT EXISTS idx_documents_published ON documents(is_published, sort_order, id);

  CREATE TABLE IF NOT EXISTS users (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    username TEXT NOT NULL COLLATE NOCASE UNIQUE,
    password_hash TEXT NOT NULL,
    role TEXT NOT NULL CHECK (role IN ('admin', 'resident')),
    display_name TEXT NOT NULL,
    member_id INTEGER REFERENCES members(id) ON DELETE SET NULL,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS sessions (
    token_hash TEXT PRIMARY KEY,
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    expires_at TEXT NOT NULL,
    created_at TEXT NOT NULL
  );

  CREATE INDEX IF NOT EXISTS idx_sessions_user ON sessions(user_id);
  CREATE INDEX IF NOT EXISTS idx_sessions_expires ON sessions(expires_at);

  CREATE TABLE IF NOT EXISTS activity_logs (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
    username TEXT,
    role TEXT,
    flat_no TEXT,
    action TEXT NOT NULL,
    target_type TEXT,
    target_label TEXT,
    details TEXT,
    created_at TEXT NOT NULL
  );

  CREATE INDEX IF NOT EXISTS idx_activity_created ON activity_logs(created_at DESC, id DESC);
  CREATE INDEX IF NOT EXISTS idx_activity_action ON activity_logs(action);

  CREATE TABLE IF NOT EXISTS document_categories (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    name TEXT NOT NULL COLLATE NOCASE UNIQUE,
    created_at TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS complaints (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
    flat_no TEXT,
    name TEXT NOT NULL,
    email TEXT,
    mobile TEXT,
    type TEXT NOT NULL CHECK (type IN ('Complaint', 'Suggestion')),
    category TEXT NOT NULL,
    subject TEXT NOT NULL,
    details TEXT NOT NULL,
    status TEXT NOT NULL DEFAULT 'Submitted',
    created_at TEXT NOT NULL
  );
`;

function wrapExecutor(execObj, rawClient = null) {
  return {
    raw: rawClient || execObj,
    async get(sql, args = []) {
      const res = await execObj.execute({ sql, args });
      return res.rows[0] || null;
    },
    async all(sql, args = []) {
      const res = await execObj.execute({ sql, args });
      return res.rows;
    },
    async run(sql, args = []) {
      const res = await execObj.execute({ sql, args });
      return {
        lastInsertRowid: res.lastInsertRowid != null ? Number(res.lastInsertRowid) : 0,
        changes: Number(res.rowsAffected || 0),
      };
    },
    async exec(sql) {
      if (typeof execObj.executeMultiple === 'function') {
        return execObj.executeMultiple(sql);
      }
      return execObj.execute(sql);
    },
    close() {
      if (rawClient && typeof rawClient.close === 'function') {
        rawClient.close();
      }
    },
  };
}

async function openDatabase(dbPath, { tursoUrl = '', tursoAuthToken = '' } = {}) {
  let client;
  if (tursoUrl) {
    client = createClient({
      url: tursoUrl,
      authToken: tursoAuthToken || undefined,
    });
  } else if (dbPath === ':memory:') {
    client = createClient({ url: ':memory:' });
  } else {
    fs.mkdirSync(path.dirname(dbPath), { recursive: true });
    const fileUrl = `file:${path.resolve(dbPath).replace(/\\/g, '/')}`;
    client = createClient({ url: fileUrl });
  }

  const db = wrapExecutor(client, client);
  await db.exec('PRAGMA foreign_keys = ON;');
  await db.exec(SCHEMA);

  const userCols = await db.all('PRAGMA table_info(users)');
  if (!userCols.some((col) => col.name === 'member_id')) {
    await db.exec('ALTER TABLE users ADD COLUMN member_id INTEGER REFERENCES members(id) ON DELETE SET NULL;');
  }
  const memberCols = await db.all('PRAGMA table_info(members)');
  for (const colName of ['salutation', 'joint_owner_salutation', 'joint_owner_name', 'carpet_area', 'share_certificate_no', 'society_role', 'unit_type']) {
    if (!memberCols.some((col) => col.name === colName)) {
      await db.exec(`ALTER TABLE members ADD COLUMN ${colName} TEXT;`);
    }
  }
  return db;
}

async function withTransaction(db, work) {
  const tx = await db.raw.transaction('write');
  const txDb = wrapExecutor(tx, db.raw);
  try {
    const result = await work(txDb);
    await tx.commit();
    return result;
  } catch (error) {
    try {
      await tx.rollback();
    } catch {
      // Ignore rollback errors
    }
    throw error;
  }
}

const SEED_MEMBERS = [
  {
    flat_no: 'A-101',
    self_occupied: 1,
    name: 'Rajesh Sharma',
    address: 'A-101, Yamuna Krupa CHS, Sector 20, Airoli, Navi Mumbai 400708',
    care_of: 'Late Shri Ramesh Sharma',
    mobile: '9822012345',
    whatsapp: '9822012345',
    email: 'rajesh.sharma@example.com',
    occupation: 'Senior Civil Engineer',
    dob: '1976-04-12',
    blood_group: 'O+',
    family: [
      { name: 'Anita Sharma', relation: 'Spouse', dob: '1979-09-03', blood_group: 'B+', occupation: 'Homemaker', mobile: '9822012346' },
      { name: 'Arjun Sharma', relation: 'Son', dob: '2005-11-21', blood_group: 'O+', occupation: 'Student', mobile: '9822012347' },
      { name: 'Ishita Sharma', relation: 'Daughter', dob: '2009-06-14', blood_group: 'O+', occupation: 'Student', mobile: null },
    ],
    vehicles: [
      { type: '4W', model: 'Hyundai Creta', number: 'MH12 AB 4821' },
      { type: '2W', model: 'Honda Activa 6G', number: 'MH12 CD 1190' },
    ],
  },
  {
    flat_no: 'A-102',
    self_occupied: 1,
    name: 'Meera Iyer',
    address: 'A-102, Yamuna Krupa CHS, Sector 20, Airoli, Navi Mumbai 400708',
    care_of: 'Late Shri Krishnan Iyer',
    mobile: '9823012345',
    whatsapp: '9823012345',
    email: 'meera.iyer@example.com',
    occupation: 'Architect & Partner, Studio Aangan',
    dob: '1983-01-27',
    blood_group: 'A+',
    family: [
      { name: 'Karthik Iyer', relation: 'Spouse', dob: '1981-08-19', blood_group: 'A+', occupation: 'Chartered Accountant', mobile: '9823012346' },
      { name: 'Diya Iyer', relation: 'Daughter', dob: '2012-03-08', blood_group: 'O+', occupation: 'Student', mobile: null },
    ],
    vehicles: [{ type: '4W', model: 'Maruti Suzuki Baleno', number: 'MH12 EF 7734' }],
  },
  {
    flat_no: 'B-101',
    self_occupied: 0,
    name: 'Priya Deshmukh',
    address: 'B-101, Yamuna Krupa CHS, Sector 20, Airoli, Navi Mumbai 400708',
    care_of: 'Mr. S. Kulkarni (Owner)',
    mobile: '9825012345',
    whatsapp: '9825012345',
    email: 'priya.deshmukh@example.com',
    occupation: 'Product Designer',
    dob: '1991-07-16',
    blood_group: 'O+',
    family: [
      { name: 'Rohan Deshmukh', relation: 'Spouse', dob: '1989-04-02', blood_group: 'A+', occupation: 'Data Analyst', mobile: '9825012346' },
    ],
    vehicles: [{ type: '2W', model: 'TVS Jupiter', number: 'MH12 MN 4517' }],
  },
];

async function seedDatabase(db) {
  const existing = await db.get('SELECT COUNT(*) AS count FROM members');
  if (Number(existing.count) > 0) return 0;

  const now = Date.now();
  const day = 24 * 60 * 60 * 1000;

  await withTransaction(db, async (tx) => {
    for (let index = 0; index < SEED_MEMBERS.length; index += 1) {
      const member = SEED_MEMBERS[index];
      const created = new Date(now - (160 - index * 9) * day).toISOString();
      const updated = new Date(now - (index % 5) * day - 3600 * 1000).toISOString();
      const result = await tx.run(
        `INSERT INTO members (
          flat_no, self_occupied, photo, name, address, care_of, mobile, whatsapp,
          email, occupation, dob, blood_group, update_token, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [
          member.flat_no,
          member.self_occupied,
          null,
          member.name,
          member.address,
          member.care_of,
          member.mobile,
          member.whatsapp,
          member.email,
          member.occupation,
          member.dob,
          member.blood_group,
          crypto.randomBytes(18).toString('base64url'),
          created,
          updated,
        ],
      );

      const memberId = result.lastInsertRowid;
      for (let pos = 0; pos < member.family.length; pos += 1) {
        const relative = member.family[pos];
        await tx.run(
          `INSERT INTO family_members (
            member_id, name, relation, dob, blood_group, occupation, mobile, photo, position
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          [memberId, relative.name, relative.relation, relative.dob, relative.blood_group, relative.occupation, relative.mobile, null, pos],
        );
      }
      for (let pos = 0; pos < member.vehicles.length; pos += 1) {
        const vehicle = member.vehicles[pos];
        await tx.run(
          `INSERT INTO vehicles (member_id, type, model, number, position) VALUES (?, ?, ?, ?, ?)`,
          [memberId, vehicle.type, vehicle.model, vehicle.number, pos],
        );
      }
    }
  });

  return SEED_MEMBERS.length;
}

async function initDatabase(config) {
  const db = await openDatabase(config.dbPath, {
    tursoUrl: config.tursoUrl,
    tursoAuthToken: config.tursoAuthToken,
  });
  if (config.seedDemo) await seedDatabase(db);
  return db;
}

module.exports = {
  openDatabase,
  initDatabase,
  seedDatabase,
  withTransaction,
};
