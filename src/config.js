const path = require('node:path');

const ROOT_DIR = path.resolve(__dirname, '..');

const DEFAULT_SOCIETY = {
  name: 'Yamuna Krupa CHS',
  nameLocal: 'यमुना कृपा सहकारी गृहनिर्माण संस्था मर्यादित',
  shortName: 'Yamuna Krupa',
  tagline: 'Trust, Unity, Progress',
  taglineLocal: 'विश्वास , एकता , प्रगती',
  addressLines: ['Sector 20, Airoli', 'Navi Mumbai 400708'],
  locality: 'Sector 20. Airoli',
  address: 'Sector 20, Airoli, Navi Mumbai 400708',
  registrationNo: 'N.B.O.M/CIDCO/HSG (TC) 3415 / JTR / 2010-2011',
  phone: '',
  phoneHref: '',
  email: 'yamunakrupasociety@gmail.com',
  officeHours: 'Sat – Sun · 10:00 am – 12:00 pm',
};

/**
 * Build runtime configuration. Any value can be overridden, which keeps the
 * app easy to test with temporary database and upload directories.
 */
function getConfig(overrides = {}) {
  const env = process.env;
  const phoneOverride = env.SOCIETY_PHONE ? String(env.SOCIETY_PHONE).trim() : '';

  return {
    rootDir: ROOT_DIR,
    port: Number(env.PORT) || 3000,
    dbPath: env.DATABASE_PATH || path.join(ROOT_DIR, 'data', 'society.db'),
    tursoUrl: env.TURSO_DATABASE_URL ? String(env.TURSO_DATABASE_URL).trim() : '',
    tursoAuthToken: env.TURSO_AUTH_TOKEN ? String(env.TURSO_AUTH_TOKEN).trim() : '',
    uploadDir: env.UPLOAD_DIR || path.join(ROOT_DIR, 'data', 'uploads'),
    documentDir: env.DOCUMENT_DIR || path.join(ROOT_DIR, 'data', 'documents'),
    r2: {
      accountId: env.R2_ACCOUNT_ID ? String(env.R2_ACCOUNT_ID).trim() : '',
      accessKeyId: env.R2_ACCESS_KEY_ID ? String(env.R2_ACCESS_KEY_ID).trim() : '',
      secretAccessKey: env.R2_SECRET_ACCESS_KEY ? String(env.R2_SECRET_ACCESS_KEY).trim() : '',
      bucket: env.R2_BUCKET ? String(env.R2_BUCKET).trim() : '',
    },
    seedDemo: env.SEED_DEMO !== 'false',
    isProduction: env.NODE_ENV === 'production',
    pageSize: 8,
    auth: {
      adminUsername: env.ADMIN_USERNAME || 'admin',
      adminPassword: env.ADMIN_PASSWORD || 'admin123',
      residentUsername: env.RESIDENT_USERNAME || 'resident',
      residentPassword: env.RESIDENT_PASSWORD || 'resident123',
      cookieName: 'yk_session',
      sessionTtlMs: 7 * 24 * 60 * 60 * 1000,
    },
    society: {
      ...DEFAULT_SOCIETY,
      ...(env.SOCIETY_NAME ? { name: env.SOCIETY_NAME } : {}),
      ...(env.SOCIETY_ADDRESS ? { address: env.SOCIETY_ADDRESS } : {}),
      ...(env.SOCIETY_EMAIL ? { email: env.SOCIETY_EMAIL } : {}),
      ...(phoneOverride
        ? { phone: phoneOverride, phoneHref: `tel:${phoneOverride.replace(/[^\d+]/g, '')}` }
        : {}),
    },
    ...overrides,
  };
}

module.exports = { getConfig, DEFAULT_SOCIETY, ROOT_DIR };
