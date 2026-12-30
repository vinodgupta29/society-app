const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const express = require('express');
const helmet = require('helmet');
const multer = require('multer');
const { getConfig } = require('./config');
const { initDatabase } = require('./db');
const {
  MemberService,
  DuplicateFlatError,
  buildParkingCsv,
  buildParkingPdf,
  buildMembersCsv,
  buildMembersImportTemplateCsv,
} = require('./member-service');
const { DocumentService, ALLOWED_DOCUMENT_MIME_TYPES } = require('./document-service');
const { AuthService, parseCookies, isSafeRedirectPath } = require('./auth-service');
const { ActivityService, ACTION_LABELS } = require('./activity-service');
const {
  parseMultipart,
  parseCsvUpload,
  parseUploads,
  writeUpload,
  removeStoredFile,
  MAX_IMAGE_BYTES,
} = require('./uploads');
const {
  parseFormBody,
  formFromMember,
  emptyForm,
  validateMemberForm,
} = require('./validation');
const {
  BLOOD_GROUPS,
  VEHICLE_TYPES,
  RELATION_SUGGESTIONS,
  MAX_FAMILY,
  MAX_VEHICLES,
} = require('./constants');
const { oneLine } = require('./normalize');
const { createStorage } = require('./storage');
const helpers = require('./view-helpers');
const { buildQuery, paginationItems } = helpers;

const FORM_COPY = {
  create: {
    title: 'Add a Unit',
    kicker: 'Membership form',
    lead: 'A few details about your flat or shop helps the society keep its records accurate and its neighbours connected.',
    submitLabel: 'Save membership details',
  },
  edit: {
    title: 'Edit membership details',
    kicker: 'Membership form',
    lead: 'Update the unit record. Changes appear in the member directory as soon as you save.',
    submitLabel: 'Save changes',
  },
  update: {
    title: 'Update your unit details',
    kicker: 'Self-service update',
    lead: 'Keep your contact, family and vehicle details current. Everything you change here is saved to the society register.',
    submitLabel: 'Save my details',
  },
};

function contentDisposition(type, filename) {
  const raw = String(filename || 'document')
    .replace(/[\r\n]/g, ' ')
    .trim() || 'document';
  const fallback = raw.replace(/[^\x20-\x7e]/g, '_').replace(/["\\]/g, '_');
  const encoded = encodeURIComponent(raw).replace(/['()*]/g, (char) =>
    `%${char.charCodeAt(0).toString(16).toUpperCase()}`,
  );
  return `${type}; filename="${fallback}"; filename*=UTF-8''${encoded}`;
}

function setSessionCookie(res, config, token) {
  const maxAge = Math.floor(config.auth.sessionTtlMs / 1000);
  const parts = [
    `${config.auth.cookieName}=${encodeURIComponent(token)}`,
    'Path=/',
    'HttpOnly',
    'SameSite=Lax',
    `Max-Age=${maxAge}`,
  ];
  if (config.isProduction) parts.push('Secure');
  res.setHeader('Set-Cookie', parts.join('; '));
}

function clearSessionCookie(res, config) {
  const parts = [
    `${config.auth.cookieName}=`,
    'Path=/',
    'HttpOnly',
    'SameSite=Lax',
    'Max-Age=0',
  ];
  if (config.isProduction) parts.push('Secure');
  res.setHeader('Set-Cookie', parts.join('; '));
}

async function createApp(overrides = {}) {
  const config = getConfig(overrides);
  const db = await initDatabase(config);
  const service = new MemberService(db);
  const storage = createStorage(config);
  console.info(`[storage] Mode: ${storage.isR2Enabled ? `Cloudflare R2 (${config.r2?.bucket})` : 'Local disk'}`);
  const documents = new DocumentService(db, { documentDir: config.documentDir, storage });
  const auth = new AuthService(db, { sessionTtlMs: config.auth.sessionTtlMs });
  const activity = new ActivityService(db);
  const app = express();

  await auth.seedDefaultUsers(config.auth);

  if (config.seedDemo) {
    try {
      await documents.seedIfEmpty();
    } catch (error) {
      console.error('Could not seed sample documents:', error.message);
    }
  }

  const viewsDir = path.join(config.rootDir, 'views');
  const publicDir = path.join(config.rootDir, 'public');

  app.disable('x-powered-by');
  app.set('view engine', 'ejs');
  app.set('views', viewsDir);

  app.get('/healthz', (req, res) => {
    res.status(204).end();
  });

  app.use(
    helmet({
      contentSecurityPolicy: {
        directives: {
          defaultSrc: ["'self'"],
          baseUri: ["'self'"],
          fontSrc: ["'self'", 'data:'],
          formAction: ["'self'"],
          frameAncestors: ["'none'"],
          imgSrc: ["'self'", 'data:', 'blob:'],
          objectSrc: ["'none'"],
          scriptSrc: ["'self'"],
          scriptSrcAttr: ["'none'"],
          styleSrc: ["'self'", "'unsafe-inline'"],
          upgradeInsecureRequests: null,
        },
      },
      crossOriginEmbedderPolicy: false,
    }),
  );

  // Populate template locals before anything that can fail (body parsers, route
  // handlers), so even early errors can render the shared error page.
  function attachLocals(req, res) {
    // Views rely on these helpers for formatting and safe URL building.
    Object.assign(res.locals, helpers);
    res.locals.society = config.society;
    res.locals.bloodGroups = BLOOD_GROUPS;
    res.locals.vehicleTypes = VEHICLE_TYPES;
    res.locals.relations = RELATION_SUGGESTIONS;
    res.locals.maxFamily = MAX_FAMILY;
    res.locals.maxVehicles = MAX_VEHICLES;
    res.locals.maxImageMb = Math.round(MAX_IMAGE_BYTES / (1024 * 1024));
    res.locals.currentYear = new Date().getFullYear();
    res.locals.activeNav = '';
    res.locals.bodyClass = '';
    const [pathname, search = ''] = req.originalUrl.split('?');
    res.locals.query = Object.fromEntries(new URLSearchParams(search));
    res.locals.currentPath = pathname;
    res.locals.currentUser = req.user || null;
    res.locals.isAuthenticated = Boolean(req.user);
    res.locals.isAdmin = Boolean(req.user && req.user.role === 'admin');
    res.locals.isCommittee = Boolean(
      req.user &&
      (req.user.role === 'admin' ||
        ['Chairman', 'Secretary', 'Treasurer', 'Committee Member'].includes(req.user.societyRole)),
    );
    res.locals.isResident = Boolean(req.user && req.user.role === 'resident');
  }

  function isCommitteeUser(user) {
    return Boolean(
      user &&
      (user.role === 'admin' ||
        ['Chairman', 'Secretary', 'Treasurer', 'Committee Member'].includes(user.societyRole)),
    );
  }

  function requireCommittee(req, res, next) {
    if (!req.user) {
      const nextUrl = isSafeRedirectPath(req.originalUrl) ? req.originalUrl : '/';
      return res.redirect(303, `/login?next=${encodeURIComponent(nextUrl)}`);
    }
    if (!isCommitteeUser(req.user)) {
      return res.status(403).send('Committee or admin access required.');
    }
    return next();
  }

  app.use(async (req, res, next) => {
    const cookies = parseCookies(req.headers.cookie || '');
    req.sessionToken = cookies[config.auth.cookieName] || null;
    req.user = req.sessionToken ? await auth.getSessionUser(req.sessionToken) : null;
    attachLocals(req, res);
    if (req.user) {
      const unreadRow = await db.get(
        `SELECT COUNT(*) AS count
         FROM notices n
         LEFT JOIN notice_reads r ON r.notice_id = n.id AND r.user_id = ?
         WHERE r.notice_id IS NULL`,
        [req.user.id],
      );
      const recentRows = await db.all(
        `SELECT n.id, n.type, n.title, n.body, n.created_by, n.created_at,
                CASE WHEN r.notice_id IS NOT NULL THEN 1 ELSE 0 END AS is_read
         FROM notices n
         LEFT JOIN notice_reads r ON r.notice_id = n.id AND r.user_id = ?
         ORDER BY n.created_at DESC, n.id DESC
         LIMIT 8`,
        [req.user.id],
      );
      res.locals.unreadNoticeCount = Number(unreadRow?.count || 0);
      res.locals.recentNotices = recentRows || [];
    } else {
      res.locals.unreadNoticeCount = 0;
      res.locals.recentNotices = [];
    }
    next();
  });

  function requireAuth(req, res, next) {
    if (req.user) return next();
    const nextUrl = isSafeRedirectPath(req.originalUrl) ? req.originalUrl : '/';
    return res.redirect(303, `/login?next=${encodeURIComponent(nextUrl)}`);
  }

  function canEditMember(user, member) {
    if (!user || !member) return false;
    if (user.role === 'admin') return true;
    return Boolean(user.memberId && Number(user.memberId) === Number(member.id));
  }

  function renderForbidden(res, message) {
    return res.status(403).render('errors/error', {
      pageTitle: 'Access denied',
      metaDescription: message,
      activeNav: '',
      bodyClass: 'page-error',
      statusCode: 403,
      message,
    });
  }

  function requireAdmin(req, res, next) {
    if (!req.user) {
      const nextUrl = isSafeRedirectPath(req.originalUrl) ? req.originalUrl : '/admin/parking';
      return res.redirect(303, `/login?next=${encodeURIComponent(nextUrl)}`);
    }
    if (req.user.role !== 'admin') {
      return renderForbidden(
        res,
        'This page is available only to society administrators. Please sign in with an admin account if you need access.',
      );
    }
    return next();
  }

  app.use(express.urlencoded({ extended: false, limit: '100kb' }));
  app.use(express.json({ limit: '100kb' }));

  app.use(
    express.static(publicDir, {
      index: false,
      maxAge: config.isProduction ? '7d' : 0,
    }),
  );
  app.use(
    '/uploads',
    express.static(config.uploadDir, {
      index: false,
      dotfiles: 'deny',
      fallthrough: true,
      maxAge: config.isProduction ? '30d' : 0,
      setHeaders(res) {
        res.setHeader('X-Content-Type-Options', 'nosniff');
        res.setHeader('Content-Disposition', 'inline');
      },
    }),
  );
  app.get('/uploads/:filename', async (req, res, next) => {
    if (!storage.isR2Enabled) return next();
    const fileObj = await storage.getObjectBuffer('photos', req.params.filename);
    if (!fileObj) return next();
    res.setHeader('Content-Type', fileObj.contentType || 'application/octet-stream');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Content-Disposition', 'inline');
    if (config.isProduction) {
      res.setHeader('Cache-Control', 'public, max-age=2592000');
    }
    return res.send(fileObj.buffer);
  });

  // Member update, admin, and login pages carry personal or session details.
  // Keep them out of search engines and shared caches.
  app.use((req, res, next) => {
    if (
      req.path === '/update' ||
      req.path.startsWith('/update/') ||
      req.path === '/login' ||
      req.path.startsWith('/admin/')
    ) {
      res.setHeader('Cache-Control', 'no-store');
      res.setHeader('X-Robots-Tag', 'noindex, nofollow');
    }
    next();
  });

  // ---------------------------------------------------------------------------
  // Authentication (single login entry for Admin & Resident)
  // ---------------------------------------------------------------------------
  app.get('/login', (req, res) => {
    const rawNext = req.query.next;
    const nextUrl = isSafeRedirectPath(rawNext) ? String(rawNext) : '';

    if (req.user) {
      const dest = nextUrl || '/';
      return res.redirect(303, dest);
    }

    return res.render('login', {
      pageTitle: 'Sign in',
      metaDescription: `Sign in to ${config.society.name} as a resident or society administrator.`,
      activeNav: 'login',
      bodyClass: 'page-login',
      nextUrl,
      username: '',
      error: null,
      showDemoHint: !config.isProduction,
      demoAdminUser: config.auth.adminUsername,
      demoAdminPass: config.auth.adminPassword,
      demoResidentUser: config.auth.residentUsername,
      demoResidentPass: config.auth.residentPassword,
    });
  });

  app.post('/login', async (req, res) => {
    const username = oneLine(req.body?.username || '');
    const password = String(req.body?.password || '');
    const rawNext = req.body?.next || '';
    const nextUrl = isSafeRedirectPath(rawNext) ? String(rawNext) : '';

    const user = await auth.authenticate(username, password);
    if (!user) {
      return res.status(401).render('login', {
        pageTitle: 'Sign in',
        metaDescription: `Sign in to ${config.society.name} as a resident or society administrator.`,
        activeNav: 'login',
        bodyClass: 'page-login',
        nextUrl,
        username,
        error: 'Invalid username or password. Please try again.',
        showDemoHint: !config.isProduction,
        demoAdminUser: config.auth.adminUsername,
        demoAdminPass: config.auth.adminPassword,
        demoResidentUser: config.auth.residentUsername,
        demoResidentPass: config.auth.residentPassword,
      });
    }

    if (req.sessionToken) await auth.destroySession(req.sessionToken);
    const { token } = await auth.createSession(user.id);
    setSessionCookie(res, config, token);
    await activity.log({
      user,
      action: 'LOGIN',
      flatNo: user.flatNo,
      targetType: 'session',
      targetLabel: user.username,
      details: `Signed in as ${user.role}`,
    });

    const dest = nextUrl || '/';
    return res.redirect(303, dest);
  });

  app.post('/logout', async (req, res) => {
    if (req.user) {
      await activity.log({
        user: req.user,
        action: 'LOGOUT',
        flatNo: req.user.flatNo,
        targetType: 'session',
        targetLabel: req.user.username,
        details: 'Signed out',
      });
    }
    if (req.sessionToken) await auth.destroySession(req.sessionToken);
    clearSessionCookie(res, config);
    return res.redirect(303, '/');
  });

  app.get('/change-password', requireAuth, (req, res) => {
    return res.render('change-password', {
      pageTitle: 'Change password',
      metaDescription: `Change your login password for ${config.society.name}.`,
      activeNav: 'password',
      errorMessage: null,
    });
  });

  app.post('/change-password', requireAuth, async (req, res) => {
    const currentPassword = String(req.body.current_password || '');
    const newPassword = String(req.body.new_password || '');
    const confirmPassword = String(req.body.confirm_password || '');

    if (newPassword !== confirmPassword) {
      return res.status(400).render('change-password', {
        pageTitle: 'Change password',
        metaDescription: `Change your login password for ${config.society.name}.`,
        activeNav: 'password',
        errorMessage: 'New password and confirmation do not match.',
      });
    }

    const result = await auth.changePassword(req.user.id, currentPassword, newPassword);
    if (!result.ok) {
      return res.status(400).render('change-password', {
        pageTitle: 'Change password',
        metaDescription: `Change your login password for ${config.society.name}.`,
        activeNav: 'password',
        errorMessage: result.error,
      });
    }

    await activity.log({
      user: req.user,
      action: 'PASSWORD_CHANGE',
      flatNo: req.user.flatNo,
      targetType: 'user',
      targetLabel: req.user.username,
      details: 'Changed own login password',
    });

    setFlash(res, 'success', 'Your password has been updated.');
    return res.redirect(303, '/change-password');
  });

  app.post('/admin/members/:id/reset-password', requireAdmin, async (req, res) => {
    const memberId = Number(req.params.id);
    if (!Number.isInteger(memberId) || memberId <= 0) {
      return res.status(400).send('Invalid member id.');
    }
    const result = await auth.resetResidentPassword(memberId, req.body.new_password);
    if (!result.ok) {
      setFlash(res, 'error', result.error || 'Could not reset password.');
      return res.redirect(303, `/members/${memberId}`);
    }

    await activity.log({
      user: req.user,
      action: 'PASSWORD_RESET',
      flatNo: result.flatNo,
      targetType: 'member',
      targetLabel: `Flat ${result.flatNo}`,
      details: `Admin reset resident password for ${result.username}`,
    });

    setFlash(
      res,
      'success',
      `Resident password for Flat ${result.flatNo} reset to ${result.password}.`,
    );
    return res.redirect(303, `/members/${memberId}`);
  });

  app.post('/admin/members/:id/role', requireAdmin, async (req, res) => {
    const memberId = Number(req.params.id);
    if (!Number.isInteger(memberId) || memberId <= 0) {
      return res.status(400).send('Invalid member id.');
    }
    const rawRole = String(req.body.society_role || '').trim();
    const societyRole = constants.SOCIETY_ROLES.includes(rawRole) ? rawRole : '';
    const member = await db.get('SELECT id, flat_no FROM members WHERE id = ?', [memberId]);
    if (!member) {
      setFlash(res, 'error', 'Member not found.');
      return res.redirect(303, '/members');
    }
    await db.run('UPDATE members SET society_role = ?, updated_at = ? WHERE id = ?', [
      societyRole,
      new Date().toISOString(),
      memberId,
    ]);
    await activity.log({
      user: req.user,
      action: 'MEMBER_ROLE_UPDATE',
      flatNo: member.flat_no,
      targetType: 'member',
      targetLabel: `Flat ${member.flat_no}`,
      details: societyRole ? `Assigned role: ${societyRole}` : 'Cleared society role',
    });
    setFlash(
      res,
      'success',
      societyRole
        ? `Updated role for Flat ${member.flat_no} to ${societyRole}.`
        : `Cleared society role for Flat ${member.flat_no}.`,
    );
    const returnTo = isSafeRedirectPath(req.body.returnTo) ? req.body.returnTo : '/members';
    return res.redirect(303, returnTo);
  });

  app.get('/', async (req, res) => {
    const stats = await service.getStats();
    const allDocuments = req.user ? await documents.listPublished() : [];
    res.render('home', {
      pageTitle: 'A closer-knit community, beautifully organised',
      metaDescription: `The digital home of ${config.society.name} — society documents, office details and household updates in Sector 20, Airoli.`,
      activeNav: 'home',
      bodyClass: 'page-home',
      stats,
      documents: allDocuments.slice(0, 3),
      documentCount: allDocuments.length,
    });
  });

  // ---------------------------------------------------------------------------
  // Society documents (login required; read-only, published from backend)
  // ---------------------------------------------------------------------------
  app.get('/documents', requireAuth, async (req, res) => {
    res.render('documents/index', {
      pageTitle: 'Society Documents',
      metaDescription: `View and download official documents published by ${config.society.name}, Sector 20, Airoli.`,
      activeNav: 'documents',
      bodyClass: 'page-documents',
      documents: await documents.listPublished(),
    });
  });

  async function serveDocument(req, res, next, disposition) {
    if (!/^\d+$/.test(req.params.id)) return next();
    const doc = await documents.getPublished(req.params.id);
    if (!doc) return next();

    const mimeType = ALLOWED_DOCUMENT_MIME_TYPES.has(doc.mime_type)
      ? doc.mime_type
      : 'application/octet-stream';

    activity.log({
      user: req.user,
      action: disposition === 'attachment' ? 'DOCUMENT_DOWNLOAD' : 'DOCUMENT_VIEW',
      flatNo: req.user?.flatNo,
      targetType: 'document',
      targetLabel: doc.title,
      details: doc.original_name,
    });

    res.setHeader('Content-Type', mimeType);
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Content-Disposition', contentDisposition(disposition, doc.original_name));
    res.setHeader('Cache-Control', 'private, no-store');

    if (storage.isR2Enabled) {
      const fileObj = await storage.getObjectBuffer('society-docs', doc.stored_name || doc.filename);
      if (!fileObj) return next();
      return res.send(fileObj.buffer);
    }

    const filePath = documents.filePath(doc);
    if (!filePath || !fs.existsSync(filePath)) return next();

    res.sendFile(filePath, (error) => {
      if (!error) return;
      if (res.headersSent) {
        res.destroy?.();
        return;
      }
      if (error.code === 'ENOENT') return next();
      return next(error);
    });
  }

  app.get('/documents/:id/view', requireAuth, (req, res, next) => {
    serveDocument(req, res, next, 'inline');
  });

  app.get('/documents/:id/download', requireAuth, (req, res, next) => {
    serveDocument(req, res, next, 'attachment');
  });

  // ---------------------------------------------------------------------------
  // Admin: Settings -> Config (Document categories & uploads)
  // ---------------------------------------------------------------------------
  const parseDocUpload = multer({
    storage: multer.memoryStorage(),
    limits: { fileSize: 25 * 1024 * 1024, files: 1 },
  }).single('documentFile');

  async function renderConfigPage(res, { notice = null, errorMessage = null, status = 200 } = {}) {
    return res.status(status).render('admin/config', {
      pageTitle: 'Settings · Config',
      metaDescription: `Manage document categories and uploads for ${config.society.name}.`,
      activeNav: 'config',
      bodyClass: 'page-documents',
      categories: await documents.listCategories(),
      documents: await documents.listAll(),
      notice,
      errorMessage,
    });
  }

  app.get('/admin/settings/config', requireCommittee, async (req, res) => {
    await renderConfigPage(res, {
      notice: req.query.notice ? oneLine(req.query.notice).slice(0, 140) : null,
      errorMessage: req.query.error ? oneLine(req.query.error).slice(0, 180) : null,
    });
  });

  app.post('/admin/settings/config/categories', requireAdmin, async (req, res) => {
    try {
      const name = await documents.addCategory(req.body?.name);
      await activity.log({
        user: req.user,
        action: 'DOCUMENT_CATEGORY_ADD',
        targetType: 'document_category',
        targetLabel: name,
        details: 'Added document category',
      });
      return res.redirect(303, `/admin/settings/config?notice=${encodeURIComponent(`Category "${name}" added.`)}`);
    } catch (error) {
      return renderConfigPage(res, { errorMessage: error.message, status: 422 });
    }
  });

  app.post('/admin/settings/config/documents', requireCommittee, (req, res) => {
    parseDocUpload(req, res, async (uploadErr) => {
      if (uploadErr) {
        return renderConfigPage(res, { errorMessage: uploadErr.message || 'Could not upload file.', status: 422 });
      }
      if (!req.file || !req.file.buffer) {
        return renderConfigPage(res, { errorMessage: 'Please select a file to upload.', status: 422 });
      }
      try {
        const doc = await documents.publishDocument({
          title: req.body?.title,
          category: req.body?.category,
          description: req.body?.description,
          buffer: req.file.buffer,
          originalName: req.file.originalname,
        });
        await activity.log({
          user: req.user,
          action: 'DOCUMENT_UPLOAD',
          targetType: 'document',
          targetLabel: doc.title,
          details: `Category: ${doc.category}`,
        });
        return res.redirect(303, `/admin/settings/config?notice=${encodeURIComponent(`Document "${doc.title}" uploaded and published.`)}`);
      } catch (error) {
        return renderConfigPage(res, { errorMessage: error.message, status: 422 });
      }
    });
  });

  app.post('/admin/settings/config/documents/:id/delete', requireAdmin, async (req, res) => {
    const removed = await documents.removeDocument(req.params.id);
    if (removed) {
      await activity.log({
        user: req.user,
        action: 'DOCUMENT_DELETE',
        targetType: 'document',
        targetLabel: `#${req.params.id}`,
        details: 'Deleted document from Config',
      });
      return res.redirect(303, '/admin/settings/config?notice=Document%20deleted.');
    }
    return res.redirect(303, '/admin/settings/config?error=Document%20not%20found.');
  });

  // ---------------------------------------------------------------------------
  // Resident: Raise a Complaint / Suggestion
  // ---------------------------------------------------------------------------
  async function defaultComplaintForm(user) {
    const own = user?.memberId ? await service.getMember(user.memberId) : null;
    return {
      type: 'Complaint',
      category: 'Maintenance',
      flatNo: own ? own.flat_no : (user?.flatNo || ''),
      name: own ? own.name : (user?.displayName || ''),
      mobile: own?.mobile || '',
      email: own?.email || '',
      subject: '',
      details: '',
    };
  }

  // ---------------------------------------------------------------------------
  // Society Notices & Circulars
  // ---------------------------------------------------------------------------
  app.get('/notices', requireAuth, async (req, res) => {
    const notices = await db.all(
      `SELECT id, type, title, body, created_by, created_at
       FROM notices
       ORDER BY created_at DESC, id DESC`,
    );
    return res.render('notices', {
      pageTitle: 'Notices & Circulars',
      metaDescription: `Official notices, circulars and news from ${config.society.name}.`,
      activeNav: 'notices',
      bodyClass: 'page-update',
      notices,
      errorMessage: req.query.error ? String(req.query.error) : null,
      noticeMsg: req.query.notice ? String(req.query.notice) : null,
    });
  });

  app.post('/notices', requireCommittee, async (req, res) => {
    try {
      const bodyObj = req.body || {};
      const rawType = oneLine(bodyObj.type);
      const type = ['Notice', 'Circular', 'News'].includes(rawType) ? rawType : 'Notice';
      const title = oneLine(bodyObj.title).slice(0, 140);
      const body = String(bodyObj.body || '').trim().slice(0, 4000);
      if (!title || !body) {
        return res.redirect(303, `/notices?error=${encodeURIComponent('Please enter both a title and details.')}`);
      }
      await db.run(
        `INSERT INTO notices (type, title, body, created_by, created_at) VALUES (?, ?, ?, ?, ?)`,
        [type, title, body, req.user.societyRole || req.user.displayName || req.user.username, new Date().toISOString()],
      );
      await activity.log({
        user: req.user,
        action: 'NOTICE_CREATE',
        targetType: 'notice',
        targetLabel: `${type}: ${title}`,
        details: `Published by ${req.user.username}`,
      });
      return res.redirect(303, `/notices?notice=${encodeURIComponent(`${type} published.`)}`);
    } catch (err) {
      console.error('[notices] publish failed:', err);
      return res.redirect(303, `/notices?error=${encodeURIComponent(err.message || 'Could not publish notice.')}`);
    }
  });

  app.post('/notices/:id/read', requireAuth, async (req, res) => {
    const noticeId = Number(req.params.id);
    if (!Number.isInteger(noticeId) || noticeId <= 0) {
      return res.status(400).json({ ok: false });
    }
    await db.run(
      `INSERT OR IGNORE INTO notice_reads (user_id, notice_id, read_at) VALUES (?, ?, ?)`,
      [req.user.id, noticeId, new Date().toISOString()],
    );
    const unreadRow = await db.get(
      `SELECT COUNT(*) AS count
       FROM notices n
       LEFT JOIN notice_reads r ON r.notice_id = n.id AND r.user_id = ?
       WHERE r.notice_id IS NULL`,
      [req.user.id],
    );
    return res.json({ ok: true, unreadCount: Number(unreadRow?.count || 0) });
  });

  app.post('/notices/read-all', requireAuth, async (req, res) => {
    const now = new Date().toISOString();
    await db.run(
      `INSERT OR IGNORE INTO notice_reads (user_id, notice_id, read_at)
       SELECT ?, n.id, ? FROM notices n`,
      [req.user.id, now],
    );
    if (req.headers['x-requested-with'] === 'fetch') {
      return res.json({ ok: true, unreadCount: 0 });
    }
    return res.redirect(303, '/notices');
  });

  app.post('/notices/:id/delete', requireCommittee, async (req, res) => {
    const noticeId = Number(req.params.id);
    if (!Number.isInteger(noticeId) || noticeId <= 0) {
      return res.redirect(303, '/notices');
    }
    const existing = await db.get('SELECT id, title, type FROM notices WHERE id = ?', [noticeId]);
    if (existing) {
      await db.run('DELETE FROM notices WHERE id = ?', [noticeId]);
      await activity.log({
        user: req.user,
        action: 'NOTICE_DELETE',
        targetType: 'notice',
        targetLabel: `${existing.type}: ${existing.title}`,
        details: `Deleted by ${req.user.username}`,
      });
    }
    return res.redirect(303, `/notices?notice=${encodeURIComponent('Deleted.')}`);
  });

  app.get('/complaints', requireAuth, async (req, res) => {
    res.render('complaints', {
      pageTitle: 'Complaints & Suggestions',
      metaDescription: `Raise a complaint or suggestion for ${config.society.name}.`,
      activeNav: 'complaints',
      bodyClass: 'page-update',
      form: await defaultComplaintForm(req.user),
      submitted: null,
      errorMessage: null,
    });
  });

  app.post('/complaints', requireAuth, async (req, res) => {
    const type = req.body?.type === 'Suggestion' ? 'Suggestion' : 'Complaint';
    const category = oneLine(req.body?.category || 'Other').slice(0, 60) || 'Other';
    const flatNo = oneLine(req.body?.flatNo || '').slice(0, 20) || null;
    const name = oneLine(req.body?.name || '').slice(0, 100);
    const mobile = oneLine(req.body?.mobile || '').slice(0, 18) || null;
    const email = oneLine(req.body?.email || '').slice(0, 254) || null;
    const subject = oneLine(req.body?.subject || '').slice(0, 160);
    const details = String(req.body?.details || '').trim().slice(0, 2000);

    const form = { type, category, flatNo: flatNo || '', name, mobile: mobile || '', email: email || '', subject, details };
    if (!name || !subject || !details) {
      return res.status(422).render('complaints', {
        pageTitle: 'Complaints & Suggestions',
        metaDescription: `Raise a complaint or suggestion for ${config.society.name}.`,
        activeNav: 'complaints',
        bodyClass: 'page-update',
        form,
        submitted: null,
        errorMessage: 'Please fill in your name, subject, and details.',
      });
    }

    const now = new Date().toISOString();
    const result = await db.run(
      `INSERT INTO complaints (user_id, flat_no, name, email, mobile, type, category, subject, details, status, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'Submitted', ?)`,
      [req.user.id, flatNo, name, email, mobile, type, category, subject, details, now],
    );

    const id = result.lastInsertRowid;
    await activity.log({
      user: req.user,
      action: 'COMPLAINT_SUBMIT',
      flatNo,
      targetType: 'complaint',
      targetLabel: `#${id} · ${type}`,
      details: `To: ${config.society.email} | ${subject}`,
    });
    console.info(`[EMAIL TRIGGER] To: ${config.society.email} | [${type} #${id}] ${subject} (Flat: ${flatNo || 'N/A'}, From: ${name})`);

    return res.render('complaints', {
      pageTitle: 'Complaints & Suggestions',
      metaDescription: `Raise a complaint or suggestion for ${config.society.name}.`,
      activeNav: 'complaints',
      bodyClass: 'page-update',
      form: await defaultComplaintForm(req.user),
      submitted: { id, type },
      errorMessage: null,
    });
  });

  // ---------------------------------------------------------------------------
  // Admin: Parking Details & Non-Occupancy Report
  // ---------------------------------------------------------------------------
  function parkingRedirectUrl(body = {}, extra = {}) {
    const params = {};
    const q = oneLine(body.returnQ || '').slice(0, 80);
    if (q) params.q = q;
    if (body.returnNonOccupancy === '1') params.nonOccupancy = '1';
    Object.assign(params, extra);
    return `/admin/parking${buildQuery(params)}`;
  }

  app.get('/admin/parking', requireAdmin, async (req, res) => {
    const q = String(req.query.q || '').trim().slice(0, 80);
    const nonOccupancyOnly = req.query.nonOccupancy === '1';
    const hasVehiclesOnly = req.query.hasVehicles === '1';
    const report = await service.getParkingReport({ q, nonOccupancyOnly, hasVehiclesOnly });

    const noticeMap = {
      updated: 'Vehicle details updated in the society register.',
      added: 'New vehicle added to the household record.',
      deleted: 'Vehicle removed from the household record.',
    };
    const notice = noticeMap[req.query.notice] || null;
    const errorMessage = req.query.error ? oneLine(req.query.error).slice(0, 180) : null;

    res.render('admin/parking', {
      pageTitle: 'Parking & Non-Occupancy Report',
      metaDescription: `Admin parking details and non-occupancy report for ${config.society.name}.`,
      activeNav: 'parking',
      bodyClass: 'page-parking',
      report,
      filters: report.filters,
      exportUrl: `/admin/parking/export${buildQuery({
        q: report.filters.q || null,
        nonOccupancy: report.filters.nonOccupancyOnly ? '1' : null,
        hasVehicles: report.filters.hasVehiclesOnly ? '1' : null,
      })}`,
      notice,
      errorMessage,
    });
  });

  app.get('/admin/parking/export', requireAdmin, async (req, res) => {
    const report = await service.getParkingReport();
    const pdfBuffer = buildParkingPdf(report.rows, report.summary);

    await activity.log({
      user: req.user,
      action: 'PARKING_EXPORT',
      targetType: 'report',
      targetLabel: 'Parking & non-occupancy PDF',
      details: `${report.rows.length} flats exported`,
    });

    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader(
      'Content-Disposition',
      contentDisposition('attachment', 'yamuna-krupa-parking-report.pdf'),
    );
    res.setHeader('Cache-Control', 'no-store');
    res.send(pdfBuffer);
  });

  app.post('/admin/parking/members/:memberId/vehicles/save', requireAdmin, async (req, res, next) => {
    if (!/^\d+$/.test(req.params.memberId)) return next();
    const memberId = Number(req.params.memberId);
    const owner = await service.getMember(memberId);
    if (!owner) return res.status(404).json({ ok: false, error: 'Flat not found.' });

    const rawTypes = req.body?.['type[]'] ?? req.body?.type ?? [];
    const rawNumbers = req.body?.['number[]'] ?? req.body?.number ?? [];
    const rawModels = req.body?.['model[]'] ?? req.body?.model ?? [];

    const types = Array.isArray(rawTypes) ? rawTypes : [rawTypes];
    const numbers = Array.isArray(rawNumbers) ? rawNumbers : [rawNumbers];
    const models = Array.isArray(rawModels) ? rawModels : [rawModels];

    const vehicles = [];
    for (let i = 0; i < numbers.length; i += 1) {
      const num = oneLine(numbers[i] || '').toUpperCase().slice(0, 20);
      if (!num) continue;
      const type = oneLine(types[i] || '4W').toUpperCase();
      if (!VEHICLE_TYPES.includes(type)) {
        return res.status(422).json({ ok: false, error: 'Vehicle type must be 2W or 4W.' });
      }
      const model = oneLine(models[i] || '').slice(0, 80) || null;
      vehicles.push({ type, model, number: num });
    }

    const now = new Date().toISOString();
    const { withTransaction } = require('./db');
    await withTransaction(db, async (tx) => {
      await tx.run('DELETE FROM vehicles WHERE member_id = ?', [memberId]);
      for (let idx = 0; idx < vehicles.length; idx += 1) {
        const v = vehicles[idx];
        await tx.run('INSERT INTO vehicles (member_id, type, model, number, position) VALUES (?, ?, ?, ?, ?)', [
          memberId,
          v.type,
          v.model,
          v.number,
          idx,
        ]);
      }
      await tx.run('UPDATE members SET updated_at = ? WHERE id = ?', [now, memberId]);
    });

    await activity.log({
      user: req.user,
      action: 'VEHICLE_UPDATE',
      flatNo: owner.flat_no,
      targetType: 'member',
      targetLabel: owner.flat_no,
      details: `Saved ${vehicles.length} vehicle(s)`,
    });

    if (req.accepts('json') && !req.accepts('html')) {
      return res.json({ ok: true, count: vehicles.length });
    }
    if (req.headers['x-requested-with'] === 'fetch') {
      return res.json({ ok: true, count: vehicles.length });
    }
    return res.redirect(303, parkingRedirectUrl(req.body, { notice: 'updated' }));
  });

  app.post('/admin/parking/vehicles/:vehicleId', requireAdmin, async (req, res, next) => {
    if (!/^\d+$/.test(req.params.vehicleId)) return next();
    const vehicleId = Number(req.params.vehicleId);
    const number = oneLine(req.body?.number || '').toUpperCase();
    const type = oneLine(req.body?.type || '').toUpperCase();
    const model = oneLine(req.body?.model || '');

    if (!number || number.length > 20) {
      return res.redirect(
        303,
        parkingRedirectUrl(req.body, {
          error: 'Enter a valid vehicle number (1–20 characters).',
        }),
      );
    }
    if (type && !VEHICLE_TYPES.includes(type)) {
      return res.redirect(
        303,
        parkingRedirectUrl(req.body, { error: 'Vehicle type must be 2W or 4W.' }),
      );
    }
    if (model.length > 80) {
      return res.redirect(
        303,
        parkingRedirectUrl(req.body, { error: 'Model must be 80 characters or fewer.' }),
      );
    }

    const updated = await service.updateVehicle(vehicleId, {
      number,
      type: type || undefined,
      model: model || null,
    });
    if (!updated) return next();

    const owner = await service.getMember(updated.member_id);
    await activity.log({
      user: req.user,
      action: 'VEHICLE_UPDATE',
      flatNo: owner?.flat_no || null,
      targetType: 'vehicle',
      targetLabel: updated.number,
      details: `${updated.type}${updated.model ? ` · ${updated.model}` : ''}`,
    });

    return res.redirect(303, parkingRedirectUrl(req.body, { notice: 'updated' }));
  });

  app.post('/admin/parking/members/:memberId/vehicles', requireAdmin, async (req, res, next) => {
    if (!/^\d+$/.test(req.params.memberId)) return next();
    const memberId = Number(req.params.memberId);
    const number = oneLine(req.body?.number || '').toUpperCase();
    const type = oneLine(req.body?.type || '4W').toUpperCase();
    const model = oneLine(req.body?.model || '');

    if (!number || number.length > 20) {
      return res.redirect(
        303,
        parkingRedirectUrl(req.body, {
          error: 'Enter a valid vehicle number (1–20 characters).',
        }),
      );
    }
    if (!VEHICLE_TYPES.includes(type)) {
      return res.redirect(
        303,
        parkingRedirectUrl(req.body, { error: 'Vehicle type must be 2W or 4W.' }),
      );
    }
    if (model.length > 80) {
      return res.redirect(
        303,
        parkingRedirectUrl(req.body, { error: 'Model must be 80 characters or fewer.' }),
      );
    }

    const createdId = await service.addVehicle(memberId, { type, model: model || null, number });
    if (!createdId) return next();

    const owner = await service.getMember(memberId);
    await activity.log({
      user: req.user,
      action: 'VEHICLE_ADD',
      flatNo: owner?.flat_no || null,
      targetType: 'vehicle',
      targetLabel: number,
      details: `${type}${model ? ` · ${model}` : ''}`,
    });

    return res.redirect(303, parkingRedirectUrl(req.body, { notice: 'added' }));
  });

  app.post('/admin/parking/vehicles/:vehicleId/delete', requireAdmin, async (req, res, next) => {
    if (!/^\d+$/.test(req.params.vehicleId)) return next();
    const vehicleId = Number(req.params.vehicleId);
    const existingVehicle = await service.getVehicle(vehicleId);
    if (!existingVehicle) return next();
    const owner = await service.getMember(existingVehicle.member_id);
    const deleted = await service.deleteVehicle(vehicleId);
    if (!deleted) return next();

    await activity.log({
      user: req.user,
      action: 'VEHICLE_DELETE',
      flatNo: owner?.flat_no || null,
      targetType: 'vehicle',
      targetLabel: existingVehicle.number,
      details: `Removed ${existingVehicle.type}`,
    });

    return res.redirect(303, parkingRedirectUrl(req.body, { notice: 'deleted' }));
  });

  // ---------------------------------------------------------------------------
  // Admin: Import / Export members (inline on /members)
  // ---------------------------------------------------------------------------
  app.get('/admin/members/export', requireAdmin, async (req, res) => {
    const members = await service.listAllForExport();
    const csv = `\uFEFF${buildMembersCsv(members)}`;

    await activity.log({
      user: req.user,
      action: 'MEMBERS_EXPORT',
      targetType: 'members',
      targetLabel: 'Members CSV export',
      details: `${members.length} households exported`,
    });

    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader(
      'Content-Disposition',
      contentDisposition('attachment', 'yamuna-krupa-members.csv'),
    );
    res.setHeader('Cache-Control', 'no-store');
    res.send(csv);
  });

  app.get('/admin/members/import-template', requireAdmin, (req, res) => {
    const csv = `\uFEFF${buildMembersImportTemplateCsv()}`;
    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader(
      'Content-Disposition',
      contentDisposition('attachment', 'members-import-template.csv'),
    );
    res.send(csv);
  });

  app.post('/admin/members/import', requireAdmin, parseCsvUpload, async (req, res) => {
    if (req.csvUploadError) {
      return res.redirect(303, `/members?importError=${encodeURIComponent(req.csvUploadError)}`);
    }

    if (!req.file || !req.file.buffer || req.file.buffer.length === 0) {
      return res.redirect(303, `/members?importError=${encodeURIComponent('Please choose a CSV file to import.')}`);
    }

    const csvText = req.file.buffer.toString('utf8');
    const importResult = await service.bulkImportMembers(csvText);

    await activity.log({
      user: req.user,
      action: 'MEMBERS_IMPORT',
      targetType: 'members',
      targetLabel: req.file.originalname || 'members.csv',
      details: `Inserted ${importResult.inserted}, skipped ${importResult.skipped}`,
    });

    return res.redirect(303, `/members?imported=${importResult.inserted}&skipped=${importResult.skipped}`);
  });

  // ---------------------------------------------------------------------------
  // Admin: Compact Activity Log
  // ---------------------------------------------------------------------------
  app.get('/admin/activity', requireAdmin, async (req, res) => {
    const q = String(req.query.q || '').trim().slice(0, 80);
    const action = String(req.query.action || '').trim().toUpperCase();
    const requestedPage = Number.parseInt(req.query.page, 10);
    const page = Number.isFinite(requestedPage) && requestedPage > 0 ? requestedPage : 1;

    const result = await activity.listLogs({ q, action, page, pageSize: 25 });
    const pageHref = (number) =>
      `/admin/activity${buildQuery({
        q: result.filters.q || null,
        action: result.filters.action || null,
        page: number === 1 ? null : number,
      })}`;

    const pageItems = paginationItems(result.page, result.totalPages).map((item) =>
      item === 'ellipsis'
        ? { ellipsis: true }
        : { number: item, current: item === result.page, url: pageHref(item) },
    );

    res.render('admin/activity', {
      pageTitle: 'Activity Log',
      metaDescription: `Compact resident and admin activity log for ${config.society.name}.`,
      activeNav: 'activity',
      bodyClass: 'page-activity',
      result,
      filters: result.filters,
      actionOptions: Object.entries(ACTION_LABELS),
      pageItems,
      prevUrl: result.page > 1 ? pageHref(result.page - 1) : null,
      nextUrl: result.page < result.totalPages ? pageHref(result.page + 1) : null,
    });
  });

  // ---------------------------------------------------------------------------
  // Member directory (requires login)
  // ---------------------------------------------------------------------------
  app.get('/members', requireAuth, async (req, res) => {
    const rawWing = String(req.query.wing || '').trim().toUpperCase();
    const filters = {
      q: String(req.query.q || '').trim().slice(0, 80),
      wing: rawWing === 'A' || rawWing === 'B' ? rawWing : '',
      occupancy: ['self', 'rented'].includes(req.query.occupancy) ? req.query.occupancy : '',
      unitType: ['flat', 'shop'].includes(req.query.unitType) ? req.query.unitType : '',
      committeeOnly: req.query.committeeOnly === '1',
      blood: BLOOD_GROUPS.includes(req.query.blood) ? req.query.blood : '',
    };
    const view = req.query.view === 'list' ? 'list' : 'grid';
    const page = 1;

    const result = await service.listMembers({
      ...filters,
      page,
      pageSize: 10000,
    });

    const queryForLinks = {
      q: result.filters.q,
      wing: result.filters.wing,
      occupancy: result.filters.occupancy,
      blood: result.filters.blood,
      view: view === 'list' ? 'list' : null,
    };
    const pageHref = (number) =>
      `/members${buildQuery(queryForLinks, { page: number === 1 ? null : number })}`;
    const viewHref = (nextView) =>
      `/members${buildQuery({
        q: result.filters.q,
        wing: result.filters.wing,
        occupancy: result.filters.occupancy,
        blood: result.filters.blood,
        view: nextView === 'list' ? 'list' : null,
      })}`;

    const pageItems = paginationItems(result.page, result.totalPages).map((item) =>
      item === 'ellipsis'
        ? { ellipsis: true }
        : { number: item, current: item === result.page, url: pageHref(item) },
    );

    const hasFilters = Boolean(filters.q || filters.wing || filters.occupancy || filters.blood);
    const firstResult = result.total === 0 ? 0 : (result.page - 1) * result.pageSize + 1;
    const lastResult = Math.min(result.page * result.pageSize, result.total);

    res.render('members/index', {
      pageTitle: 'Member Directory',
      metaDescription: `Browse households in ${config.society.name}. View family, contact and vehicle details for every registered member.`,
      activeNav: 'members',
      bodyClass: 'page-directory',
      result,
      filters: result.filters,
      hasFilters,
      view,
      gridViewUrl: viewHref('grid'),
      listViewUrl: viewHref('list'),
      firstResult,
      lastResult,
      pageItems,
      prevUrl: result.page > 1 ? pageHref(result.page - 1) : null,
      nextUrl: result.page < result.totalPages ? pageHref(result.page + 1) : null,
      resetUrl: '/members',
      deleted: req.query.deleted === '1' ? 1 : Number.parseInt(req.query.deleted, 10) || 0,
      imported: req.query.imported !== undefined ? Number.parseInt(req.query.imported, 10) || 0 : null,
      skipped: Number.parseInt(req.query.skipped, 10) || 0,
      importError: req.query.importError ? oneLine(req.query.importError).slice(0, 180) : null,
    });
  });

  // ---------------------------------------------------------------------------
  // Membership form helpers
  // ---------------------------------------------------------------------------
  function renderMemberForm(
    res,
    { mode, form, errors = {}, existing = null, memberDocuments = [], status = 200, hadUploads = false },
  ) {
    const copy = FORM_COPY[mode];
    const errorList = Object.values(errors);

    let action = '/members';
    let cancelUrl = '/members';
    if (mode === 'edit' && existing) {
      action = `/members/${existing.id}`;
      cancelUrl = `/members/${existing.id}`;
    } else if (mode === 'update' && existing) {
      action = `/update/${existing.update_token}`;
      cancelUrl = `/members/${existing.id}`;
    }

    return res.status(status).render('members/form', {
      pageTitle: copy.title,
      memberDocuments,
      metaDescription: copy.lead,
      activeNav: 'members',
      bodyClass: 'page-form',
      mode,
      copy,
      form,
      errors,
      errorList,
      existing,
      action,
      cancelUrl,
      hadUploads,
    });
  }

  function renderFormError(res, options) {
    // New photos stay in memory until validation passes, so after an error the
    // person simply needs to re-select them.
    const hadUploads = Boolean(options.hadUploads);
    return renderMemberForm(res, { ...options, status: 422, hadUploads });
  }

  async function persistUploads(uploads, uploadDir) {
    const saved = { ownerPhoto: null, family: new Map(), created: [] };
    try {
      if (uploads.photo) {
        saved.ownerPhoto = await writeUpload(uploadDir, uploads.photo, 'owner', storage);
        saved.created.push(saved.ownerPhoto);
      }
      for (const [rowIndex, file] of uploads.familyPhotos.entries()) {
        const filename = await writeUpload(uploadDir, file, 'family', storage);
        saved.family.set(rowIndex, filename);
        saved.created.push(filename);
      }
      return saved;
    } catch (error) {
      saved.created.forEach((filename) => removeStoredFile(uploadDir, filename, storage));
      throw error;
    }
  }

  /**
   * Merge newly saved uploads with photos that should be kept, and work out
   * which old files can be removed after the database commit succeeds.
   */
  function finalizePhotos(data, saved, existing) {
    const ownerKept = data.removePhoto ? null : existing?.photo || null;
    data.photo = saved.ownerPhoto || ownerKept || null;

    data.family.forEach((row, index) => {
      const newPhoto = saved.family.get(index) || null;
      const keptPhoto = row.photo || null;
      row.photo = newPhoto || keptPhoto || null;
      delete row.upload;
    });

    const newPhotos = new Set(
      [data.photo, ...data.family.map((row) => row.photo)].filter(Boolean),
    );
    const oldPhotos = [
      existing?.photo,
      ...((existing?.family || []).map((row) => row.photo)),
    ].filter(Boolean);
    const obsolete = [...new Set(oldPhotos.filter((filename) => !newPhotos.has(filename)))];

    return { data, obsolete };
  }

  // ---------------------------------------------------------------------------
  // Add a household
  // ---------------------------------------------------------------------------
  app.get('/members/new', requireAdmin, (req, res) => {
    renderMemberForm(res, {
      mode: 'create',
      form: emptyForm(),
      errors: {},
      existing: null,
    });
  });

  app.post('/members', requireAdmin, parseMultipart, async (req, res, next) => {
    const uploads = parseUploads(req);
    const form = parseFormBody(req.body || {}, null);
    const hadUploads = Boolean(uploads.photo || uploads.familyPhotos.size > 0);
    const { errors, data } = validateMemberForm(form, uploads, null);

    if (!errors.flatNo && data.flat_no && (await service.isFlatTaken(data.flat_no))) {
      errors.flatNo = `Flat ${data.flat_no} is already registered. Open that household from the directory to update it instead.`;
    }

    if (Object.keys(errors).length > 0) {
      return renderFormError(res, { mode: 'create', form, errors, existing: null, hadUploads });
    }

    let saved;
    try {
      saved = await persistUploads(uploads, config.uploadDir);
    } catch (error) {
      return next(error);
    }

    try {
      const { data: finalData, obsolete } = finalizePhotos(data, saved, null);
      const id = await service.createMember(finalData);
      obsolete.forEach((filename) => removeStoredFile(config.uploadDir, filename, storage));
      await activity.log({
        user: req.user,
        action: 'MEMBER_CREATE',
        flatNo: finalData.flat_no,
        targetType: 'member',
        targetLabel: `${finalData.flat_no} · ${finalData.name}`,
        details: 'Added household record',
      });
      return res.redirect(303, `/members/${id}?created=1`);
    } catch (error) {
      saved.created.forEach((filename) => removeStoredFile(config.uploadDir, filename, storage));
      if (error instanceof DuplicateFlatError) {
        errors.flatNo = `Flat ${error.flatNo} is already registered. Open that household from the directory to update it instead.`;
        return renderFormError(res, { mode: 'create', form, errors, existing: null, hadUploads });
      }
      return next(error);
    }
  });

  // ---------------------------------------------------------------------------
  // View a household
  // ---------------------------------------------------------------------------
  app.get('/members/:id', requireAuth, async (req, res, next) => {
    if (!/^\d+$/.test(req.params.id)) return next();
    const member = await service.getMember(req.params.id);
    if (!member) return next();

    // The page includes the household's private update link, so keep it out of
    // shared caches even though the profile itself is public.
    res.setHeader('Cache-Control', 'no-store');

    const updatePath = `/update/${member.update_token}`;
    const canEdit = canEditMember(req.user, member);
    const memberDocuments = await db.all(
      `SELECT id, title, file_name, mime_type, file_size, uploaded_by, created_at
       FROM member_documents
       WHERE member_id = ?
       ORDER BY created_at DESC, id DESC`,
      [member.id],
    );

    res.render('members/show', {
      pageTitle: `${member.name} · ${member.flat_no}`,
      metaDescription: `Membership details for ${member.name}, ${member.unit_type === 'shop' ? 'Shop' : 'Flat'} ${member.flat_no}.`,
      activeNav: 'members',
      bodyClass: 'page-profile',
      member,
      memberDocuments,
      updatePath,
      canEdit,
      created: req.query.created === '1',
      updated: req.query.updated === '1',
    });
  });

  // ---------------------------------------------------------------------------
  // Per-member unit documents (Agreement copy, Share Certificate, etc.)
  // ---------------------------------------------------------------------------
  const memberDocsDir = path.join(config.documentDir, 'members');
  const ALLOWED_MEMBER_DOC_EXTS = new Set(['.pdf', '.jpg', '.jpeg', '.png', '.webp', '.doc', '.docx']);
  const parseMemberDocUpload = multer({
    storage: multer.memoryStorage(),
    limits: { fileSize: 15 * 1024 * 1024, files: 1 },
  }).single('memberDocFile');

  app.post('/members/:id/documents', requireAuth, async (req, res, next) => {
    if (!/^\d+$/.test(req.params.id)) return next();
    const member = await service.getMember(Number(req.params.id));
    if (!member) return next();
    if (!canEditMember(req.user, member)) {
      return res.status(403).send('You do not have permission to upload documents for this unit.');
    }

    parseMemberDocUpload(req, res, async (err) => {
      if (err) {
        return res.redirect(303, `/members/${member.id}?docError=${encodeURIComponent(err.message || 'Upload failed.')}#documents`);
      }
      const title = oneLine(req.body.title).slice(0, 120);
      if (!title) {
        return res.redirect(303, `/members/${member.id}?docError=${encodeURIComponent('Document title is required.')}#documents`);
      }
      if (!req.file || !req.file.buffer) {
        return res.redirect(303, `/members/${member.id}?docError=${encodeURIComponent('Please choose a file to upload.')}#documents`);
      }
      const origName = path.basename(String(req.file.originalname || 'document'));
      const ext = path.extname(origName).toLowerCase();
      if (!ALLOWED_MEMBER_DOC_EXTS.has(ext)) {
        return res.redirect(303, `/members/${member.id}?docError=${encodeURIComponent('Allowed file types: PDF, JPG, PNG, WebP, DOC, DOCX.')}#documents`);
      }

      const storedName = `${crypto.randomUUID()}${ext}`;
      await storage.putObject('member-docs', storedName, req.file.buffer, req.file.mimetype || 'application/octet-stream');

      await db.run(
        `INSERT INTO member_documents (member_id, title, file_name, stored_name, mime_type, file_size, uploaded_by, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
        [
          member.id,
          title,
          origName,
          storedName,
          req.file.mimetype || 'application/octet-stream',
          req.file.size || req.file.buffer.length,
          req.user.username,
          new Date().toISOString(),
        ],
      );

      await activity.log({
        user: req.user,
        action: 'MEMBER_DOC_UPLOAD',
        flatNo: member.flat_no,
        targetType: 'member_document',
        targetLabel: title,
        details: `Uploaded ${origName} for ${member.flat_no}`,
      });

      return res.redirect(303, isSafeRedirectPath(req.body.returnTo) ? req.body.returnTo : `/members/${member.id}#documents`);
    });
  });

  app.get('/members/:id/documents/:docId', requireAuth, async (req, res, next) => {
    if (!/^\d+$/.test(req.params.id) || !/^\d+$/.test(req.params.docId)) return next();
    const member = await service.getMember(Number(req.params.id));
    if (!member) return next();
    if (!canEditMember(req.user, member)) {
      return res.status(403).send('You do not have permission to view this document.');
    }
    const doc = await db.get(
      `SELECT id, title, file_name, stored_name, mime_type FROM member_documents WHERE id = ? AND member_id = ?`,
      [Number(req.params.docId), member.id],
    );
    if (!doc) return next();
    const fileObj = await storage.getObjectBuffer('member-docs', doc.stored_name);
    if (!fileObj) return next();

    const isInline = req.query.download !== '1' && /^(application\/pdf|image\/)/.test(doc.mime_type || '');
    res.setHeader('Content-Type', doc.mime_type || fileObj.contentType || 'application/octet-stream');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Content-Disposition', contentDisposition(isInline ? 'inline' : 'attachment', doc.file_name));
    res.setHeader('Cache-Control', 'private, no-store');
    return res.send(fileObj.buffer);
  });

  app.post('/members/:id/documents/:docId/delete', requireAuth, async (req, res, next) => {
    if (!/^\d+$/.test(req.params.id) || !/^\d+$/.test(req.params.docId)) return next();
    const member = await service.getMember(Number(req.params.id));
    if (!member) return next();
    if (!canEditMember(req.user, member)) {
      return res.status(403).send('You do not have permission to delete this document.');
    }
    const doc = await db.get(
      `SELECT id, title, stored_name FROM member_documents WHERE id = ? AND member_id = ?`,
      [Number(req.params.docId), member.id],
    );
    if (!doc) return next();
    await storage.deleteObject('member-docs', doc.stored_name);
    await db.run('DELETE FROM member_documents WHERE id = ? AND member_id = ?', [doc.id, member.id]);
    await activity.log({
      user: req.user,
      action: 'MEMBER_DOC_DELETE',
      flatNo: member.flat_no,
      targetType: 'member_document',
      targetLabel: doc.title,
      details: `Deleted document for ${member.flat_no}`,
    });
    return res.redirect(303, isSafeRedirectPath(req.body.returnTo) ? req.body.returnTo : `/members/${member.id}#documents`);
  });

  // ---------------------------------------------------------------------------
  // Edit a household
  // ---------------------------------------------------------------------------
  app.get('/members/:id/edit', requireAdmin, async (req, res, next) => {
    if (!/^\d+$/.test(req.params.id)) return next();
    const existing = await service.getMember(req.params.id);
    if (!existing) return next();

    res.setHeader('Cache-Control', 'no-store');
    const memberDocuments = await db.all(
      `SELECT id, title, file_name, mime_type, file_size, uploaded_by, created_at
       FROM member_documents
       WHERE member_id = ?
       ORDER BY created_at DESC, id DESC`,
      [existing.id],
    );

    renderMemberForm(res, {
      mode: 'edit',
      form: formFromMember(existing),
      errors: {},
      existing,
      memberDocuments,
    });
  });

  app.post('/members/:id', requireAdmin, parseMultipart, async (req, res, next) => {
    if (!/^\d+$/.test(req.params.id)) return next();
    const existing = await service.getMember(req.params.id);
    if (!existing) return next();

    const uploads = parseUploads(req);
    const form = parseFormBody(req.body || {}, existing);
    const hadUploads = Boolean(uploads.photo || uploads.familyPhotos.size > 0);
    const { errors, data } = validateMemberForm(form, uploads, existing);

    if (!errors.flatNo && data.flat_no && (await service.isFlatTaken(data.flat_no, existing.id))) {
      errors.flatNo = `Flat ${data.flat_no} already has a membership record. Use a different flat number.`;
    }

    if (Object.keys(errors).length > 0) {
      return renderFormError(res, { mode: 'edit', form, errors, existing, hadUploads });
    }

    let saved;
    try {
      saved = await persistUploads(uploads, config.uploadDir);
    } catch (error) {
      return next(error);
    }

    try {
      const { data: finalData, obsolete } = finalizePhotos(data, saved, existing);
      const updated = await service.updateMember(existing.id, finalData);
      if (!updated) {
        saved.created.forEach((filename) => removeStoredFile(config.uploadDir, filename, storage));
        return next();
      }
      obsolete.forEach((filename) => removeStoredFile(config.uploadDir, filename, storage));
      await activity.log({
        user: req.user,
        action: 'MEMBER_UPDATE',
        flatNo: finalData.flat_no,
        targetType: 'member',
        targetLabel: `${finalData.flat_no} · ${finalData.name}`,
        details: 'Updated household details (admin edit)',
      });
      return res.redirect(303, `/members/${existing.id}?updated=1`);
    } catch (error) {
      saved.created.forEach((filename) => removeStoredFile(config.uploadDir, filename, storage));
      if (error instanceof DuplicateFlatError) {
        errors.flatNo = `Flat ${error.flatNo} already has a membership record. Use a different flat number.`;
        return renderFormError(res, { mode: 'edit', form, errors, existing, hadUploads });
      }
      return next(error);
    }
  });

  app.post('/members/bulk-delete', requireAdmin, async (req, res) => {
    const rawIds = req.body && req.body.memberIds;
    const list = Array.isArray(rawIds) ? rawIds : rawIds ? [rawIds] : [];
    const ids = [...new Set(list.filter((id) => /^\d+$/.test(String(id))).map((id) => Number(id)))];

    if (ids.length === 0) {
      return res.redirect(303, '/members');
    }

    let deletedCount = 0;
    const deletedFlats = [];

    for (const id of ids) {
      const removed = await service.deleteMember(id);
      if (!removed) continue;
      removed.photos.forEach((filename) => removeStoredFile(config.uploadDir, filename, storage));
      deletedCount += 1;
      deletedFlats.push(removed.member.flat_no);
    }

    if (deletedCount > 0) {
      await activity.log({
        user: req.user,
        action: 'MEMBER_BULK_DELETE',
        targetType: 'members',
        targetLabel: `${deletedCount} household${deletedCount === 1 ? '' : 's'}`,
        details: `Bulk deleted by admin: ${deletedFlats.join(', ')}`,
      });
    }

    return res.redirect(303, `/members?deleted=${deletedCount}`);
  });

  app.post('/members/:id/delete', requireAdmin, async (req, res, next) => {
    if (!/^\d+$/.test(req.params.id)) return next();
    const removed = await service.deleteMember(req.params.id);
    if (!removed) return next();

    removed.photos.forEach((filename) => removeStoredFile(config.uploadDir, filename, storage));

    await activity.log({
      user: req.user,
      action: 'MEMBER_DELETE',
      targetType: 'member',
      targetId: removed.member.id,
      targetLabel: `Flat ${removed.member.flat_no}`,
      details: `${removed.member.name} deleted by admin`,
    });

    return res.redirect(303, '/members?deleted=1');
  });

  // ---------------------------------------------------------------------------
  // Self-service update flow (scoped to own flat for residents)
  // ---------------------------------------------------------------------------
  app.get('/update', requireAuth, async (req, res) => {
    if (req.user.role === 'resident' && req.user.memberId) {
      const ownMember = await service.getMember(req.user.memberId);
      if (ownMember) {
        return res.redirect(303, `/update/${ownMember.update_token}`);
      }
    }
    return res.redirect(303, '/members');
  });

  app.post('/update/lookup', requireAuth, async (req, res) => {
    const lookup = {
      flatNo: oneLine(req.body?.flatNo || ''),
      mobile: oneLine(req.body?.mobile || ''),
    };
    const match = await service.findForUpdate(lookup.flatNo, lookup.mobile);
    if (match) {
      if (req.user.role === 'resident' && req.user.memberId && match.id !== req.user.memberId) {
        return renderForbidden(
          res,
          'You can only edit details for your own flat. Contact the society admin to update another flat.',
        );
      }
      return res.redirect(303, `/update/${match.updateToken}`);
    }

    return res.status(422).render('update-lookup', {
      pageTitle: 'Update your details',
      metaDescription:
        'Find your household with your flat and mobile number to update your society membership details.',
      activeNav: 'update',
      bodyClass: 'page-update',
      lookup,
      lookupError:
        'We could not match those details to a household. Check your flat number and the mobile number registered with the society office.',
    });
  });

  app.get('/update/:token', requireAuth, async (req, res, next) => {
    const existing = await service.getMemberByToken(req.params.token);
    if (!existing) return next();

    if (!canEditMember(req.user, existing)) {
      return renderForbidden(
        res,
        'You can only edit details for your own flat. Contact the society admin to update another flat.',
      );
    }

    renderMemberForm(res, {
      mode: 'update',
      form: formFromMember(existing),
      errors: {},
      existing,
    });
  });

  app.post('/update/:token', requireAuth, parseMultipart, async (req, res, next) => {
    const existing = await service.getMemberByToken(req.params.token);
    if (!existing) return next();

    if (!canEditMember(req.user, existing)) {
      return renderForbidden(
        res,
        'You can only edit details for your own flat. Contact the society admin to update another flat.',
      );
    }

    const uploads = parseUploads(req);
    const form = parseFormBody(req.body || {}, existing);
    // Residents cannot move their record to a different flat number.
    if (req.user.role !== 'admin') {
      form.flatNo = existing.flat_no;
    }
    const hadUploads = Boolean(uploads.photo || uploads.familyPhotos.size > 0);
    const { errors, data } = validateMemberForm(form, uploads, existing);

    if (!errors.flatNo && data.flat_no && (await service.isFlatTaken(data.flat_no, existing.id))) {
      errors.flatNo = `Flat ${data.flat_no} already has a membership record. Check the flat number or contact the society office.`;
    }

    if (Object.keys(errors).length > 0) {
      return renderFormError(res, { mode: 'update', form, errors, existing, hadUploads });
    }

    let saved;
    try {
      saved = await persistUploads(uploads, config.uploadDir);
    } catch (error) {
      return next(error);
    }

    try {
      const { data: finalData, obsolete } = finalizePhotos(data, saved, existing);
      const updated = await service.updateMember(existing.id, finalData);
      if (!updated) {
        saved.created.forEach((filename) => removeStoredFile(config.uploadDir, filename, storage));
        return next();
      }
      obsolete.forEach((filename) => removeStoredFile(config.uploadDir, filename, storage));
      await activity.log({
        user: req.user,
        action: 'MEMBER_UPDATE',
        flatNo: finalData.flat_no,
        targetType: 'member',
        targetLabel: `${finalData.flat_no} · ${finalData.name}`,
        details: 'Updated household details (self-service)',
      });
      return res.redirect(303, `/members/${existing.id}?updated=1`);
    } catch (error) {
      saved.created.forEach((filename) => removeStoredFile(config.uploadDir, filename, storage));
      if (error instanceof DuplicateFlatError) {
        errors.flatNo = `Flat ${error.flatNo} already has a membership record. Check the flat number or contact the society office.`;
        return renderFormError(res, { mode: 'update', form, errors, existing, hadUploads });
      }
      return next(error);
    }
  });

  // ---------------------------------------------------------------------------
  // 404 and error handling
  // ---------------------------------------------------------------------------
  app.use((req, res) => {
    res.status(404).render('errors/404', {
      pageTitle: 'Page not found',
      metaDescription: 'The page you were looking for could not be found.',
      activeNav: '',
      bodyClass: 'page-error',
      requestedPath: req.path,
    });
  });

  // eslint-disable-next-line no-unused-vars
  app.use((error, req, res, next) => {
    if (res.headersSent) return next(error);
    if (!res.locals.society) attachLocals(req, res);

    // Expected client-side problems (for example an oversized body) are not
    // server faults, so they are answered without noisy stack traces.
    if (error?.type === 'entity.too.large') {
      return res.status(413).render('errors/error', {
        pageTitle: 'That was a little too large',
        metaDescription: 'The information sent was too large.',
        activeNav: '',
        bodyClass: 'page-error',
        statusCode: 413,
        message: 'The information sent was too large. Please go back, shorten long answers and try again.',
      });
    }

    console.error(error);
    return res.status(500).render('errors/error', {
      pageTitle: 'Something went wrong',
      metaDescription: 'An unexpected error occurred.',
      activeNav: '',
      bodyClass: 'page-error',
      statusCode: 500,
      message: 'Something went wrong on our side. Please try again in a moment.',
    });
  });

  return { app, db, service, documents, auth, activity, config };
}

module.exports = { createApp };
