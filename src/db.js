const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { DatabaseSync } = require('node:sqlite');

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

function openDatabase(dbPath) {
  if (dbPath !== ':memory:') {
    fs.mkdirSync(path.dirname(dbPath), { recursive: true });
  }

  const db = new DatabaseSync(dbPath);
  db.exec('PRAGMA foreign_keys = ON;');
  db.exec('PRAGMA busy_timeout = 5000;');
  if (dbPath !== ':memory:') {
    db.exec('PRAGMA journal_mode = WAL;');
    db.exec('PRAGMA synchronous = NORMAL;');
  }
  db.exec(SCHEMA);
  const userCols = db.prepare('PRAGMA table_info(users)').all();
  if (!userCols.some((col) => col.name === 'member_id')) {
    db.exec('ALTER TABLE users ADD COLUMN member_id INTEGER REFERENCES members(id) ON DELETE SET NULL;');
  }
  const memberCols = db.prepare('PRAGMA table_info(members)').all();
  if (!memberCols.some((col) => col.name === 'salutation')) {
    db.exec('ALTER TABLE members ADD COLUMN salutation TEXT;');
  }
  if (!memberCols.some((col) => col.name === 'joint_owner_salutation')) {
    db.exec('ALTER TABLE members ADD COLUMN joint_owner_salutation TEXT;');
  }
  if (!memberCols.some((col) => col.name === 'joint_owner_name')) {
    db.exec('ALTER TABLE members ADD COLUMN joint_owner_name TEXT;');
  }
  if (!memberCols.some((col) => col.name === 'carpet_area')) {
    db.exec('ALTER TABLE members ADD COLUMN carpet_area TEXT;');
  }
  return db;
}

function withTransaction(db, work) {
  db.exec('BEGIN IMMEDIATE');
  try {
    const result = work();
    db.exec('COMMIT');
    return result;
  } catch (error) {
    try {
      db.exec('ROLLBACK');
    } catch {
      // Ignore rollback errors and surface the original failure.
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
    flat_no: 'A-203',
    self_occupied: 1,
    name: 'Imran Qureshi',
    address: 'A-203, Yamuna Krupa CHS, Sector 20, Airoli, Navi Mumbai 400708',
    care_of: 'Mr. Salim Qureshi',
    mobile: '9824012345',
    whatsapp: '9824012345',
    email: 'imran.qureshi@example.com',
    occupation: 'Regional Sales Manager',
    dob: '1978-12-05',
    blood_group: 'B+',
    family: [
      { name: 'Farah Qureshi', relation: 'Spouse', dob: '1982-05-22', blood_group: 'B+', occupation: 'Home Chef', mobile: '9824012346' },
      { name: 'Zoya Qureshi', relation: 'Daughter', dob: '2010-09-17', blood_group: 'B+', occupation: 'Student', mobile: null },
      { name: 'Ayaan Qureshi', relation: 'Son', dob: '2014-02-02', blood_group: 'O+', occupation: 'Student', mobile: null },
    ],
    vehicles: [
      { type: '4W', model: 'Toyota Innova Crysta', number: 'MH12 GH 2210' },
      { type: '2W', model: 'Hero Splendor Plus', number: 'MH12 KL 8842' },
    ],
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
      { name: 'Myra Deshmukh', relation: 'Daughter', dob: '2021-10-11', blood_group: 'O+', occupation: null, mobile: null },
    ],
    vehicles: [{ type: '2W', model: 'TVS Jupiter', number: 'MH12 MN 4517' }],
  },
  {
    flat_no: 'B-102',
    self_occupied: 1,
    name: 'Dr. Anil Kulkarni',
    address: 'B-102, Yamuna Krupa CHS, Sector 20, Airoli, Navi Mumbai 400708',
    care_of: 'Late Shri Dattatray Kulkarni',
    mobile: '9826012345',
    whatsapp: '9826012345',
    email: 'anil.kulkarni@example.com',
    occupation: 'Consultant Physician, Sahyadri Clinic',
    dob: '1969-11-30',
    blood_group: 'A+',
    family: [
      { name: 'Dr. Sunita Kulkarni', relation: 'Spouse', dob: '1972-02-14', blood_group: 'A+', occupation: 'Professor of Botany', mobile: '9826012346' },
      { name: 'Nikhil Kulkarni', relation: 'Son', dob: '2001-06-25', blood_group: 'O+', occupation: 'Medical Intern', mobile: '9826012347' },
    ],
    vehicles: [
      { type: '4W', model: 'Honda City', number: 'MH12 PQ 1108' },
      { type: '4W', model: 'Maruti Suzuki Swift', number: 'MH12 RS 5633' },
    ],
  },
  {
    flat_no: 'B-204',
    self_occupied: 1,
    name: 'Suresh Patil',
    address: 'B-204, Yamuna Krupa CHS, Sector 20, Airoli, Navi Mumbai 400708',
    care_of: 'Shri Bhausaheb Patil',
    mobile: '9827012345',
    whatsapp: '9827012345',
    email: 'suresh.patil@example.com',
    occupation: 'Bank Branch Manager',
    dob: '1974-03-09',
    blood_group: 'B+',
    family: [
      { name: 'Kavita Patil', relation: 'Spouse', dob: '1977-10-20', blood_group: 'B+', occupation: 'School Teacher', mobile: '9827012346' },
      { name: 'Om Patil', relation: 'Son', dob: '2007-01-19', blood_group: 'B+', occupation: 'Student', mobile: null },
    ],
    vehicles: [{ type: '2W', model: 'Bajaj Pulsar 150', number: 'MH12 TU 3376' }],
  },
  {
    flat_no: 'C-101',
    self_occupied: 0,
    name: 'Neha Mehta',
    address: 'C-101, Yamuna Krupa CHS, Sector 20, Airoli, Navi Mumbai 400708',
    care_of: 'Mrs. R. Shah (Owner)',
    mobile: '9828012345',
    whatsapp: '9828012345',
    email: 'neha.mehta@example.com',
    occupation: 'Marketing Consultant',
    dob: '1988-06-11',
    blood_group: 'AB+',
    family: [
      { name: 'Vikram Mehta', relation: 'Spouse', dob: '1986-09-28', blood_group: 'AB+', occupation: 'Software Architect', mobile: '9828012346' },
    ],
    vehicles: [{ type: '4W', model: 'Tata Nexon EV', number: 'MH12 VW 9042' }],
  },
  {
    flat_no: 'C-202',
    self_occupied: 1,
    name: 'Mohammed Salim',
    address: 'C-202, Yamuna Krupa CHS, Sector 20, Airoli, Navi Mumbai 400708',
    care_of: 'Late Shri Abdul Karim',
    mobile: '9829012345',
    whatsapp: '9829012345',
    email: 'mohammed.salim@example.com',
    occupation: 'Proprietor, Salim Textiles',
    dob: '1966-02-25',
    blood_group: 'O+',
    family: [
      { name: 'Rukhsana Salim', relation: 'Spouse', dob: '1970-08-12', blood_group: 'O+', occupation: 'Homemaker', mobile: '9829012346' },
      { name: 'Sara Salim', relation: 'Daughter', dob: '2003-12-01', blood_group: 'A+', occupation: 'Law Student', mobile: null },
      { name: 'Rehan Salim', relation: 'Son', dob: '2006-04-15', blood_group: 'O+', occupation: 'Student', mobile: null },
    ],
    vehicles: [{ type: '4W', model: 'Skoda Slavia', number: 'MH12 XY 6159' }],
  },
  {
    flat_no: 'C-304',
    self_occupied: 1,
    name: 'Lakshmi Narayanan',
    address: 'C-304, Yamuna Krupa CHS, Sector 20, Airoli, Navi Mumbai 400708',
    care_of: 'Late Shri R. Narayanan',
    mobile: '9830012345',
    whatsapp: null,
    email: 'lakshmi.narayanan@example.com',
    occupation: 'Retired School Principal',
    dob: '1958-09-05',
    blood_group: 'A+',
    family: [
      { name: 'Ramesh Narayanan', relation: 'Spouse', dob: '1956-01-18', blood_group: 'A+', occupation: 'Retired Bank Officer', mobile: '9830012346' },
    ],
    vehicles: [],
  },
  {
    flat_no: 'D-101',
    self_occupied: 1,
    name: 'Harpreet Singh',
    address: 'D-101, Yamuna Krupa CHS, Sector 20, Airoli, Navi Mumbai 400708',
    care_of: 'Sardar Mohan Singh',
    mobile: '9831012345',
    whatsapp: '9831012345',
    email: 'harpreet.singh@example.com',
    occupation: 'Logistics Entrepreneur',
    dob: '1980-04-23',
    blood_group: 'B+',
    family: [
      { name: 'Simran Kaur', relation: 'Spouse', dob: '1984-11-09', blood_group: 'B+', occupation: 'Interior Designer', mobile: '9831012346' },
      { name: 'Gurman Singh', relation: 'Son', dob: '2008-07-30', blood_group: 'B+', occupation: 'Student', mobile: null },
      { name: 'Japji Kaur', relation: 'Daughter', dob: '2013-12-21', blood_group: 'O+', occupation: 'Student', mobile: null },
    ],
    vehicles: [
      { type: '4W', model: 'Mahindra XUV700', number: 'MH12 ZA 4408' },
      { type: '2W', model: 'Royal Enfield Classic 350', number: 'MH12 BC 9305' },
    ],
  },
  {
    flat_no: 'D-203',
    self_occupied: 0,
    name: 'Aditi Bose',
    address: 'D-203, Yamuna Krupa CHS, Sector 20, Airoli, Navi Mumbai 400708',
    care_of: 'Mr. A. Chatterjee (Owner)',
    mobile: '9832012345',
    whatsapp: '9832012345',
    email: 'aditi.bose@example.com',
    occupation: 'Content Strategist',
    dob: '1994-02-17',
    blood_group: 'AB-',
    family: [],
    vehicles: [{ type: '2W', model: 'Ola S1 Pro', number: 'MH12 DE 2071' }],
  },
  {
    flat_no: 'D-402',
    self_occupied: 1,
    name: "Joseph D'Souza",
    address: "D-402, Yamuna Krupa CHS, Sector 20, Airoli, Navi Mumbai 400708",
    care_of: "Late Shri Anthony D'Souza",
    mobile: '9833012345',
    whatsapp: '9833012345',
    email: 'joseph.dsouza@example.com',
    occupation: "Chief Accountant, St. Mary's College",
    dob: '1971-12-08',
    blood_group: 'O-',
    family: [
      { name: "Mary D'Souza", relation: 'Spouse', dob: '1975-06-30', blood_group: 'O-', occupation: 'Librarian', mobile: '9833012346' },
      { name: "Aaron D'Souza", relation: 'Son', dob: '2004-09-12', blood_group: 'O+', occupation: 'Student', mobile: null },
    ],
    vehicles: [{ type: '4W', model: 'Volkswagen Virtus', number: 'MH12 FG 7283' }],
  },
];

/**
 * Insert realistic demo households the first time the database is created.
 * Pass seed=false (or SEED_DEMO=false) for an empty database.
 */
function seedDatabase(db) {
  const existing = db.prepare('SELECT COUNT(*) AS count FROM members').get();
  if (existing.count > 0) return 0;

  const insertMember = db.prepare(`
    INSERT INTO members (
      flat_no, self_occupied, photo, name, address, care_of, mobile, whatsapp,
      email, occupation, dob, blood_group, update_token, created_at, updated_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `);
  const insertFamily = db.prepare(`
    INSERT INTO family_members (
      member_id, name, relation, dob, blood_group, occupation, mobile, photo, position
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
  `);
  const insertVehicle = db.prepare(`
    INSERT INTO vehicles (member_id, type, model, number, position) VALUES (?, ?, ?, ?, ?)
  `);

  const now = Date.now();
  const day = 24 * 60 * 60 * 1000;

  withTransaction(db, () => {
    SEED_MEMBERS.forEach((member, index) => {
      const created = new Date(now - (160 - index * 9) * day).toISOString();
      const updated = new Date(now - (index % 5) * day - 3600 * 1000).toISOString();
      const result = insertMember.run(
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
      );

      const memberId = Number(result.lastInsertRowid);
      member.family.forEach((relative, position) => {
        insertFamily.run(
          memberId,
          relative.name,
          relative.relation,
          relative.dob,
          relative.blood_group,
          relative.occupation,
          relative.mobile,
          null,
          position,
        );
      });
      member.vehicles.forEach((vehicle, position) => {
        insertVehicle.run(memberId, vehicle.type, vehicle.model, vehicle.number, position);
      });
    });
  });

  return SEED_MEMBERS.length;
}

function initDatabase(config) {
  const db = openDatabase(config.dbPath);
  if (config.seedDemo) seedDatabase(db);
  return db;
}

module.exports = {
  openDatabase,
  initDatabase,
  seedDatabase,
  withTransaction,
};
