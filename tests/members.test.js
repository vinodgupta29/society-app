'use strict';

const { describe, it, before, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const { createApp } = require('../src/app');

// ---------------------------------------------------------------------------
// Fixtures
// ---------------------------------------------------------------------------

// A real 1x1 transparent PNG.
const PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/p9sAAAAASUVORK5CYII=',
  'base64',
);
// Minimal byte signatures that pass the image sniffer (no decoder is involved).
const JPG = Buffer.from('ffd8ffe000104a46494600010100000100010000ffd9', 'hex');
const WEBP = Buffer.concat([
  Buffer.from('RIFF'),
  Buffer.from([0x1a, 0, 0, 0]),
  Buffer.from('WEBPVP8 '),
  Buffer.alloc(12),
]);
const NOT_AN_IMAGE = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>');
const TOO_BIG = Buffer.concat([JPG, Buffer.alloc(3 * 1024 * 1024 + 10, 1)]);

const DEFAULT_FIELDS = {
  flatNo: 'E-501',
  selfOccupied: '1',
  name: 'Test Member',
  mobile: '+91 98220 54321',
  whatsapp: '9822054321',
  email: 'test.member@example.com',
  occupation: 'Engineer',
  dob: '1985-06-15',
  bloodGroup: 'O+',
  careOf: 'Late Shri Test',
  address: 'E-501, Yamuna Krupa CHS\nSector 20, Airoli',
  familyId: [''],
  familyName: ['Asha Member'],
  familyRelation: ['Spouse'],
  familyDob: ['1987-02-02'],
  familyBloodGroup: ['A+'],
  familyOccupation: ['Doctor'],
  familyMobile: ['9822054322'],
  familyRemovePhoto: ['0'],
  vehicleId: [''],
  vehicleType: ['4W'],
  vehicleModel: ['Maruti Swift'],
  vehicleNumber: ['mh12 ab 1234'],
};

function fields(overrides = {}) {
  return { ...DEFAULT_FIELDS, ...overrides };
}

/**
 * Boot the app on an ephemeral port with its own database, uploads folder and
 * demo-data setting. Each suite gets an isolated world.
 */
function startTestServer({ seedDemo = true } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'yamuna-test-'));
  const dbPath = path.join(dir, 'society.db');
  const uploadDir = path.join(dir, 'uploads');
  const documentDir = path.join(dir, 'documents');
  const { app, db, documents } = createApp({ dbPath, uploadDir, documentDir, seedDemo });

  return new Promise((resolve, reject) => {
    const server = app.listen(0, '127.0.0.1', () => {
      const { port } = server.address();
      const base = `http://127.0.0.1:${port}`;

      const client = {
        base,
        db,
        documents,
        uploadDir,
        documentDir,
        dir,
        url(pathname) {
          return base + pathname;
        },
        async request(pathname, options = {}) {
          return fetch(base + pathname, { redirect: 'manual', ...options });
        },
        async get(pathname) {
          const response = await fetch(base + pathname, { redirect: 'manual' });
          return { response, html: await response.text() };
        },
        async postUrlEncoded(pathname, data) {
          const body = new URLSearchParams(data).toString();
          const response = await fetch(base + pathname, {
            method: 'POST',
            redirect: 'manual',
            headers: { 'content-type': 'application/x-www-form-urlencoded' },
            body,
          });
          return { response, html: await response.text() };
        },
        async submit(pathname, data = {}, files = {}) {
          const form = new FormData();
          for (const [key, value] of Object.entries(data)) {
            if (Array.isArray(value)) {
              value.forEach((item) => form.append(key, String(item)));
            } else if (value !== undefined) {
              form.append(key, String(value));
            }
          }
          for (const [key, file] of Object.entries(files)) {
            form.append(key, new Blob([file.bytes], { type: file.type }), file.name);
          }
          const response = await fetch(base + pathname, {
            method: 'POST',
            redirect: 'manual',
            body: form,
          });
          return { response, html: await response.text() };
        },
        uploads() {
          try {
            return fs.readdirSync(uploadDir).sort();
          } catch {
            return [];
          }
        },
        documentFiles() {
          try {
            return fs.readdirSync(documentDir).sort();
          } catch {
            return [];
          }
        },
        async close() {
          server.closeAllConnections?.();
          await new Promise((done) => server.close(done));
          try {
            db.close();
          } catch {
            // Already closed.
          }
          for (let attempt = 0; attempt < 5; attempt += 1) {
            try {
              fs.rmSync(dir, { recursive: true, force: true });
              break;
            } catch {
              // Windows can hold files briefly after close; retry below.
              await new Promise((done) => setTimeout(done, 50));
            }
          }
        },
      };

      resolve(client);
    });
    server.on('error', reject);
  });
}

function tokenFromHtml(html) {
  const match = /value="\/update\/([A-Za-z0-9_-]+)"/.exec(html);
  return match ? match[1] : '';
}

function countCards(html) {
  return (html.match(/class="member-card"/g) || []).length;
}

// ---------------------------------------------------------------------------
// Public site, directory and profile
// ---------------------------------------------------------------------------
describe('public pages and directory (seeded data)', () => {
  let s;
  before(async () => {
    s = await startTestServer({ seedDemo: true });
  });
  after(async () => s.close());

  it('renders the home page with the Yamuna Krupa identity, header, menus, footer and security headers', async () => {
    const { response, html } = await s.get('/');
    assert.equal(response.status, 200);
    assert.match(html, /A closer-knit community/);
    assert.match(html, /Yamuna Krupa CHS/);
    assert.match(
      html,
      /<span class="brand-name">Yamuna Krupa CHS<\/span>\s*<span class="brand-sub">Sector 20\. Airoli<\/span>/,
      'brand shows the society name with Sector 20. Airoli directly beneath',
    );
    assert.match(html, /यमुना कृपा सहकारी गृहनिर्माण संस्था मर्यादित/);
    assert.match(html, /Sector 20, Airoli/);
    assert.match(html, /Sat – Sun · 10:00 am – 12:00 pm/);
    assert.match(html, /yamunakrupasociety@gmail\.com/);
    assert.match(html, /N\.B\.O\.M\/CIDCO\/HSG \(TC\) 3415 \/ JTR \/ 2010-2011/);
    // The home page leads with society documents and updates, not a member list.
    assert.match(html, /href="\/documents"/);
    assert.match(html, /Society documents/);
    assert.match(html, /Occupancy Certificate/);
    assert.match(html, /feature-card--documents/);
    assert.match(html, /href="\/documents\/1\/view"/);
    assert.ok(!html.includes('feature-card--directory'), 'directory showcase removed from home');
    assert.ok(!html.includes('mock-directory'), 'directory mockup removed from home');
    assert.ok(!html.includes('Browse the directory'));
    assert.ok(!html.includes('Open the directory'));
    // The home page points members at updates, not at adding a member.
    assert.ok(!html.includes('Add member'), 'no Add member button on the main page');
    assert.ok(!html.includes('header-cta'), 'header CTA removed');
    assert.ok(!html.includes('Fill in the form'), 'no add-member CTA in the home features');
    assert.ok(!html.includes('How it works'), 'How it works section removed');
    assert.ok(!html.includes('how-it-works'), 'no dangling How it works links');
    assert.ok(!html.includes('Greenwood'));
    assert.match(html, /href="\/update"/);
    assert.match(html, /class="primary-nav"/);
    assert.match(html, /submenu-society/);
    assert.match(html, /submenu-members/);
    assert.match(html, /class="site-footer"/);
    assert.match(html, /\/js\/main\.js/);
    assert.ok(!html.includes('/js/form.js'), 'form script must only load on the form page');
    assert.equal(response.headers.get('x-powered-by'), null);
    assert.equal(response.headers.get('x-content-type-options'), 'nosniff');
    assert.match(response.headers.get('content-security-policy') || '', /script-src 'self'/);
    assert.match(response.headers.get('content-security-policy') || '', /script-src-attr 'none'/);
  });

  it('shares the branded header and footer on the directory without the old add-member buttons', async () => {
    const { html } = await s.get('/members');
    assert.match(html, /src="\/logo\.svg"/);
    assert.match(
      html,
      /<span class="brand-name">Yamuna Krupa CHS<\/span>\s*<span class="brand-sub">Sector 20\. Airoli<\/span>/,
      'society name with the locality directly beneath it',
    );
    assert.match(html, /class="footer-local" lang="mr">यमुना कृपा सहकारी गृहनिर्माण संस्था मर्यादित/);
    assert.ok(!html.includes('CHS · Sector 20, Airoli'), 'old compact brand subtitle is gone');
    assert.ok(!html.includes('header-cta'));
    assert.ok(!html.includes('nav-mobile-cta'));
    assert.ok(html.includes('href="/update"'));
  });

  it('shows the seeded households in the directory, eight per page, sorted by flat', async () => {
    const { response, html } = await s.get('/members');
    assert.equal(response.status, 200);
    assert.equal(countCards(html), 8);
    assert.match(html, /Showing 1–8 of 12 households/);
    assert.ok(html.includes('page=2'));
    assert.ok(html.indexOf('A-101') < html.indexOf('A-102'));
    // Summary details, not the full profile.
    assert.ok(html.includes('Rajesh Sharma'));
    assert.ok(html.includes('+91 98220 12345'));
    assert.ok(html.includes('More info'));
    assert.ok(!html.includes('Late Shri Ramesh Sharma'), 'C/O details belong on the profile page');
  });

  it('paginates to the remaining households', async () => {
    const { response, html } = await s.get('/members?page=2');
    assert.equal(response.status, 200);
    assert.equal(countCards(html), 4);
    assert.match(html, /Showing 9–12 of 12 households/);
    assert.ok(!html.includes('page=3'));
  });

  it('switches registered households between grid view and list view on click', async () => {
    const grid = await s.get('/members');
    assert.equal(grid.response.status, 200);
    assert.match(grid.html, /<div class="member-grid" data-view="grid">/);
    assert.ok(grid.html.includes('href="/members?view=list"'));
    assert.match(grid.html, /class="view-switch-btn is-active" href="\/members" aria-current="true" title="Grid view"/);
    assert.match(grid.html, /class="view-switch-btn" href="\/members\?view=list" title="List view"/);
    assert.equal(countCards(grid.html), 8, 'both views list the same households');

    const list = await s.get('/members?view=list');
    assert.equal(list.response.status, 200);
    assert.match(list.html, /<div class="member-grid member-grid--list" data-view="list">/);
    assert.match(list.html, /class="view-switch-btn" href="\/members" title="Grid view"/);
    assert.match(list.html, /class="view-switch-btn is-active" href="\/members\?view=list" aria-current="true" title="List view"/);
    assert.equal(countCards(list.html), 8);

    // An unknown view falls back to the grid.
    const unknown = await s.get('/members?view=columns');
    assert.match(unknown.html, /<div class="member-grid" data-view="grid">/);
    assert.match(unknown.html, /class="view-switch-btn is-active" href="\/members" aria-current="true" title="Grid view"/);
  });

  it('keeps the chosen view across filters, search, clearing filters and pagination', async () => {
    const filtered = await s.get('/members?occupancy=rented&view=list');
    assert.equal(countCards(filtered.html), 3);
    assert.match(filtered.html, /<div class="member-grid member-grid--list" data-view="list">/);
    assert.ok(filtered.html.includes('name="view" value="list"'), 'filters submit the list view');
    // Toggle links keep the active filters and reset to page one.
    assert.match(filtered.html, /class="view-switch-btn" href="\/members\?occupancy=rented" title="Grid view"/);
    assert.match(filtered.html, /class="view-switch-btn is-active" href="\/members\?occupancy=rented&amp;view=list" aria-current="true" title="List view"/);
    // Removing a filter chip keeps list view.
    assert.match(filtered.html, /aria-label="Remove occupancy filter"/);
    assert.ok(filtered.html.includes('href="/members?view=list"'));
    // "View all households" keeps the layout.
    assert.match(filtered.html, /href="\/members\?view=list">\s*View all households/);

    const combined = await s.get('/members?q=Sharma&blood=O%2B&view=list');
    assert.ok(combined.html.includes('name="q"') && combined.html.includes('name="view" value="list"'));
    assert.match(combined.html, /class="view-switch-btn" href="\/members\?q=Sharma&amp;blood=O%2B" title="Grid view"/);
    assert.match(combined.html, /class="view-switch-btn is-active" href="\/members\?q=Sharma&amp;blood=O%2B&amp;view=list" aria-current="true" title="List view"/);

    const pageOne = await s.get('/members?view=list');
    assert.ok(pageOne.html.includes('href="/members?view=list&amp;page=2"'), 'next page keeps list view');

    const pageTwo = await s.get('/members?view=list&page=2');
    assert.equal(countCards(pageTwo.html), 4);
    assert.match(pageTwo.html, /<div class="member-grid member-grid--list" data-view="list">/);
    assert.ok(pageTwo.html.includes('href="/members?view=list"'), 'previous page keeps list view');
    assert.ok(!pageTwo.html.includes('view=list&amp;page=2'), 'next page gone on last page');
  });

  it('searches by member name, flat, mobile, email and family member name', async () => {
    for (const query of ['Sharma', 'A-101', '9822012345', 'rajesh.sharma@example.com', 'Arjun']) {
      const { html } = await s.get(`/members?q=${encodeURIComponent(query)}`);
      assert.equal(countCards(html), 1, `expected one household for "${query}"`);
      assert.ok(html.includes('Rajesh Sharma'), `expected Rajesh Sharma for "${query}"`);
    }
  });

  it('matches names and flats case-insensitively in any spacing, hyphen or prefix format', async () => {
    for (const query of ['a101', 'A101', 'a-101', 'A-101', 'a 101', 'A 101', '101']) {
      const { html } = await s.get(`/members?q=${encodeURIComponent(query)}`);
      assert.ok(html.includes('Rajesh Sharma'), `expected A-101 for "${query}"`);
      assert.ok(html.includes('A-101'), `expected the A-101 flat pill for "${query}"`);
    }
    for (const query of ['rajesh', 'RAJESH', 'sHaRmA', 'arjun']) {
      const { html } = await s.get(`/members?q=${encodeURIComponent(query)}`);
      assert.ok(html.includes('Rajesh Sharma'), `expected a case-insensitive match for "${query}"`);
    }
  });

  it('exposes no-JS search plus the hooks for instant, in-place results', async () => {
    const { html } = await s.get('/members?q=Sharma&occupancy=self&view=list');
    assert.match(html, /data-directory-search/);
    assert.match(html, /data-instant-search/);
    assert.match(html, /id="directory-results"[^>]*data-directory-results/);
    assert.match(html, /data-active-filters/);
    assert.match(html, /data-clear-filters/);
    assert.match(html, /name="view" value="list"/);
    assert.match(html, /Flat tip:/);
    assert.match(html, /<form class="filter-form"[^>]*method="get"[^>]*action="\/members"/);
    assert.ok(!/\son[a-z]+\s*=/i.test(html), 'no inline event handlers');
    assert.ok(!/<script(?![^>]*\ssrc=)[^>]*>/i.test(html), 'no inline scripts');

    const jsResponse = await s.request('/js/main.js');
    assert.equal(jsResponse.status, 200);
    const js = await jsResponse.text();
    assert.match(js, /data-directory-search/);
    assert.match(js, /data-instant-search/);
    assert.match(js, /AbortController/);
    assert.match(js, /replaceState/);
  });

  it('treats LIKE wildcards in the search box literally', async () => {
    for (const query of ['%', '_', '%%%']) {
      const { html } = await s.get(`/members?q=${encodeURIComponent(query)}`);
      assert.equal(countCards(html), 0, `"${query}" must not match everything`);
      assert.match(html, /We couldn’t find a household like that/);
    }
  });

  it('filters by occupancy and blood group, ignoring unknown filter values', async () => {
    const rented = await s.get('/members?occupancy=rented');
    assert.equal(countCards(rented.html), 3);
    assert.ok(!rented.html.includes('Rajesh Sharma'));

    const self = await s.get('/members?occupancy=self');
    assert.equal(countCards(self.html), 8);
    assert.match(self.html, /Showing 1–8 of 9 households/);

    const blood = await s.get('/members?blood=AB%2B');
    assert.equal(countCards(blood.html), 1);
    assert.ok(blood.html.includes('Neha Mehta'));

    // Unknown values are dropped rather than reflected.
    const unknown = await s.get('/members?occupancy=anything&blood=ZZZ&q=');
    assert.equal(countCards(unknown.html), 8);
  });

  it('clamps out-of-range pages instead of failing', async () => {
    const beyond = await s.get('/members?page=999');
    assert.equal(beyond.response.status, 200);
    assert.equal(countCards(beyond.html), 4);

    const negative = await s.get('/members?page=-4');
    assert.equal(negative.response.status, 200);
    assert.equal(countCards(negative.html), 8);
  });

  it('renders a full member profile with every section and a relative update link', async () => {
    const { response, html } = await s.get('/members/1');
    assert.equal(response.status, 200);
    assert.match(response.headers.get('cache-control') || '', /no-store/);
    for (const text of [
      'Rajesh Sharma',
      'A-101',
      'Self-occupied',
      '+91 98220 12345',
      'Rajesh.Sharma@example.com',
      'Late Shri Ramesh Sharma',
      'Anita Sharma',
      'Arjun Sharma',
      'Ishita Sharma',
      'Hyundai Creta',
      'MH12 AB 4821',
      'Honda Activa',
    ]) {
      // Emails are stored lower-cased; compare everything case-insensitively.
      assert.ok(html.toLowerCase().includes(text.toLowerCase()), `profile should include "${text}"`);
    }
    assert.ok(tokenFromHtml(html), 'profile should expose the personal update path');
    assert.ok(!html.includes(`${s.base}/update/`), 'token path must stay relative in the markup');
    assert.ok(!html.includes('Household added successfully.'));
  });

  it('returns a styled 404 page for missing pages, members and bad ids', async () => {
    for (const pathname of ['/no-such-page', '/members/99999', '/members/abc', '/update/not-a-real-token-1234567890']) {
      const { response, html } = await s.get(pathname);
      assert.equal(response.status, 404, pathname);
      assert.match(html, /This door doesn’t open\./);
      assert.match(html, /class="site-header"/, '404 page keeps the header');
      assert.match(html, /class="site-footer"/, '404 page keeps the footer');
      assert.match(html, /href="\/documents"/, '404 page points to society documents');
    }
  });

  it('serves static assets and the update lookup page', async () => {
    const css = await s.request('/css/styles.css');
    assert.equal(css.status, 200);
    assert.ok((await css.text()).length > 50000);

    const js = await s.request('/js/form.js');
    assert.equal(js.status, 200);
    assert.match(js.headers.get('content-type') || '', /javascript/);

    const sprite = await (await s.request('/icons.svg')).text();
    const ids = new Set([...sprite.matchAll(/<symbol[^>]*id="([^"]+)"/g)].map((m) => m[1]));
    const home = (await s.get('/')).html;
    const used = new Set([...home.matchAll(/\/icons\.svg#([a-zA-Z0-9_-]+)/g)].map((m) => m[1]));
    const missing = [...used].filter((id) => !ids.has(id));
    assert.deepEqual(missing, [], 'every icon referenced on the home page exists in the sprite');

    const lookup = await s.get('/update');
    assert.equal(lookup.response.status, 200);
    assert.match(lookup.html, /data-lookup-form/);
    assert.match(lookup.response.headers.get('cache-control') || '', /no-store/);
    assert.match(lookup.response.headers.get('x-robots-tag') || '', /noindex/);
  });

  it('answers the health check', async () => {
    const { response, html } = await s.get('/healthz');
    assert.equal(response.status, 200);
    assert.deepEqual(JSON.parse(html), { ok: true });
  });
});

// ---------------------------------------------------------------------------
// Form pages and lookup
// ---------------------------------------------------------------------------
describe('membership form pages and update lookup', () => {
  let s;
  before(async () => {
    s = await startTestServer({ seedDemo: true });
  });
  after(async () => s.close());

  it('renders the blank membership form with every field from the paper form', async () => {
    const { response, html } = await s.get('/members/new');
    assert.equal(response.status, 200);
    for (const name of [
      'flatNo',
      'selfOccupied',
      'photo',
      'name',
      'address',
      'careOf',
      'mobile',
      'whatsapp',
      'email',
      'occupation',
      'dob',
      'bloodGroup',
      'familyName[]',
      'familyRelation[]',
      'familyDob[]',
      'familyBloodGroup[]',
      'familyOccupation[]',
      'familyMobile[]',
      'vehicleType[]',
      'vehicleModel[]',
      'vehicleNumber[]',
    ]) {
      assert.ok(html.includes(`name="${name}"`), `missing field ${name}`);
    }
    assert.match(html, /id="family-row-template"/);
    assert.match(html, /id="vehicle-row-template"/);
    assert.match(html, /name="familyPhoto___INDEX__"/);
    assert.match(html, /name="familyPhoto_0"/);
    assert.match(html, /data-member-form/);
    assert.match(html, /enctype="multipart\/form-data"/);
    assert.match(html, /action="\/members"/);
    assert.match(html, /\/js\/form\.js/);
    assert.match(html, /\/js\/main\.js/);
    // No inline scripts or inline event handlers (strict CSP).
    assert.ok(!/<script(?![^>]*\ssrc=)[^>]*>/i.test(html), 'no inline <script> blocks');
    assert.ok(!/\son[a-z]+\s*=/i.test(html), 'no inline event handler attributes');
  });

  it('renders the edit form pre-filled with existing details', async () => {
    const { response, html } = await s.get('/members/1/edit');
    assert.equal(response.status, 200);
    assert.match(response.headers.get('cache-control') || '', /no-store/);
    assert.match(html, /action="\/members\/1"/);
    assert.ok(html.includes('Rajesh Sharma'));
    assert.ok(html.includes('Hyundai Creta'));
    assert.ok(html.includes('Anita Sharma'));
    assert.ok(html.includes('value="1976-04-12"'));
    assert.ok(!html.includes('name="removePhoto"'), 'no remove-photo option when no photo exists');
  });

  it('redirects a valid flat + mobile lookup to the personal update form', async () => {
    const { response } = await s.postUrlEncoded('/update/lookup', {
      flatNo: 'a-101',
      mobile: '+91 98220 12345',
    });
    assert.equal(response.status, 303);
    assert.match(response.headers.get('location') || '', /^\/update\/[A-Za-z0-9_-]{16,}$/);
  });

  it('rejects a wrong mobile or unknown flat with a friendly 422', async () => {
    const wrongMobile = await s.postUrlEncoded('/update/lookup', {
      flatNo: 'A-101',
      mobile: '9999999999',
    });
    assert.equal(wrongMobile.response.status, 422);
    assert.match(wrongMobile.html, /We could not match those details/);
    assert.match(wrongMobile.response.headers.get('cache-control') || '', /no-store/);
    assert.ok(wrongMobile.html.includes('value="A-101"'), 'typed flat is kept');

    const unknownFlat = await s.postUrlEncoded('/update/lookup', {
      flatNo: 'Q-000',
      mobile: '9822012345',
    });
    assert.equal(unknownFlat.response.status, 422);
  });

  it('escapes user input reflected by the lookup form', async () => {
    const { response, html } = await s.postUrlEncoded('/update/lookup', {
      flatNo: '"><script>alert(1)</script>',
      mobile: '<img src=x onerror=alert(2)>',
    });
    assert.equal(response.status, 422);
    assert.ok(!html.includes('<script>alert(1)</script>'));
    assert.ok(!html.includes('<img src=x onerror=alert(2)>'));
    assert.ok(html.includes('&lt;script&gt;alert(1)&lt;/script&gt;'));
  });

  it('renders the token update form with the household pre-filled and private headers', async () => {
    const profile = await s.get('/members/1');
    const token = tokenFromHtml(profile.html);
    const { response, html } = await s.get(`/update/${token}`);
    assert.equal(response.status, 200);
    assert.match(html, /data-mode="update"/);
    assert.match(html, new RegExp(`action="/update/${token}"`));
    assert.match(response.headers.get('cache-control') || '', /no-store/);
    assert.match(response.headers.get('x-robots-tag') || '', /noindex/);
    assert.ok(html.includes('Rajesh Sharma'));
    assert.ok(html.includes('Hyundai Creta'));
  });
});

// ---------------------------------------------------------------------------
// Creating households
// ---------------------------------------------------------------------------
describe('creating households', () => {
  let s;
  before(async () => {
    s = await startTestServer({ seedDemo: false });
  });
  after(async () => s.close());

  it('shows an inviting empty state when no households exist yet', async () => {
    const { response, html } = await s.get('/members');
    assert.equal(response.status, 200);
    assert.match(html, /No households found/);
    assert.match(html, /The register is empty for now/);
    assert.equal(countCards(html), 0);
  });

  it('shows a read-only empty state when no society documents are published', async () => {
    const { response, html } = await s.get('/documents');
    assert.equal(response.status, 200);
    assert.match(html, /No documents published yet/);
    assert.match(html, /Read-only/);
    assert.equal((html.match(/class="document-card"/g) || []).length, 0);
    assert.deepEqual(s.documentFiles(), [], 'no sample files created when demo seeding is off');
  });

  it('saves a household with owner photo, family photo and vehicle', async () => {
    const { response, html } = await s.submit('/members', fields(), {
      photo: { bytes: JPG, type: 'image/jpeg', name: 'owner.jpg' },
      familyPhoto_0: { bytes: PNG, type: 'image/png', name: 'asha.png' },
    });
    assert.equal(response.status, 303, html.slice(0, 400));
    const location = response.headers.get('location');
    assert.equal(location, '/members/1?created=1');

    const member = s.db.prepare('SELECT * FROM members WHERE id = 1').get();
    assert.equal(member.flat_no, 'E-501');
    assert.equal(member.name, 'Test Member');
    assert.equal(member.self_occupied, 1);
    assert.equal(member.mobile, '9822054321', 'mobile stored as canonical 10 digits');
    assert.equal(member.whatsapp, '9822054321');
    assert.equal(member.email, 'test.member@example.com');
    assert.equal(member.dob, '1985-06-15');
    assert.equal(member.blood_group, 'O+');
    assert.equal(member.care_of, 'Late Shri Test');
    assert.match(member.photo, /^owner-[0-9a-f-]+\.jpg$/);
    assert.ok(member.update_token.length >= 24);

    const family = s.db.prepare('SELECT * FROM family_members WHERE member_id = 1').all();
    assert.equal(family.length, 1);
    assert.equal(family[0].name, 'Asha Member');
    assert.equal(family[0].relation, 'Spouse');
    assert.equal(family[0].blood_group, 'A+');
    assert.equal(family[0].mobile, '9822054322');
    assert.match(family[0].photo, /^family-[0-9a-f-]+\.png$/);

    const vehicles = s.db.prepare('SELECT * FROM vehicles WHERE member_id = 1').all();
    assert.equal(vehicles.length, 1);
    assert.equal(vehicles[0].type, '4W');
    assert.equal(vehicles[0].model, 'Maruti Swift');
    assert.equal(vehicles[0].number, 'MH12 AB 1234');

    assert.deepEqual(s.uploads(), [member.photo, family[0].photo].sort());
  });

  it('redirects to the new profile, which shows the saved photo, sections and update link', async () => {
    const { response, html } = await s.get('/members/1?created=1');
    assert.equal(response.status, 200);
    assert.match(html, /Household added successfully\./);
    assert.match(html, /src="\/uploads\/owner-[0-9a-f-]+\.jpg"/);
    assert.match(html, /src="\/uploads\/family-[0-9a-f-]+\.png"/);
    assert.ok(html.includes('Test Member'));
    assert.ok(html.includes('Asha Member'));
    assert.ok(html.includes('Maruti Swift'));
    assert.ok(html.includes('MH12 AB 1234'));
    assert.ok(tokenFromHtml(html));
  });

  it('serves uploaded photos with the sniffed content type and nosniff', async () => {
    const member = s.db.prepare('SELECT photo FROM members WHERE id = 1').get();
    const family = s.db.prepare('SELECT photo FROM family_members WHERE member_id = 1').get();

    const owner = await s.request(`/uploads/${member.photo}`);
    assert.equal(owner.status, 200);
    assert.equal(owner.headers.get('content-type'), 'image/jpeg');
    assert.equal(owner.headers.get('x-content-type-options'), 'nosniff');
    assert.ok(Buffer.from(await owner.arrayBuffer()).equals(JPG));

    const relative = await s.request(`/uploads/${family.photo}`);
    assert.equal(relative.status, 200);
    assert.equal(relative.headers.get('content-type'), 'image/png');
    assert.ok(Buffer.from(await relative.arrayBuffer()).equals(PNG));
  });

  it('finds the new household by name, flat, family member and mobile in the directory', async () => {
    for (const query of ['E-501', 'Asha', '54321']) {
      const { html } = await s.get(`/members?q=${encodeURIComponent(query)}`);
      assert.equal(countCards(html), 1, query);
      assert.ok(html.includes('Test Member'));
      assert.match(html, /src="\/uploads\/owner-[0-9a-f-]+\.jpg"/);
    }
  });

  it('rejects a duplicate flat regardless of case and stores nothing', async () => {
    const before = s.uploads();
    const { response, html } = await s.submit(
      '/members',
      fields({ flatNo: 'e-501', name: 'Someone Else' }),
      { photo: { bytes: PNG, type: 'image/png', name: 'dup.png' } },
    );
    assert.equal(response.status, 422);
    assert.match(html, /Flat E-501 is already registered/);
    assert.ok(html.includes('Someone Else'), 'typed values are kept for correction');
    assert.ok(html.includes('Please check one detail'));
    assert.deepEqual(s.uploads(), before, 'no orphaned upload files');
    assert.equal(s.db.prepare('SELECT COUNT(*) AS n FROM members').get().n, 1);
  });

  it('re-renders with field-level errors when required or invalid values are submitted', async () => {
    const before = s.uploads();
    const { response, html } = await s.submit(
      '/members',
      fields({
        flatNo: '',
        name: '',
        mobile: '12345',
        whatsapp: 'abc',
        email: 'not-an-email',
        dob: '2999-01-01',
        bloodGroup: 'ZZ',
        familyName: ['Only Name'],
        familyRelation: [''],
        familyDob: ['2020-13-40'],
        familyMobile: ['123'],
        vehicleModel: ['No Number Car'],
        vehicleNumber: [''],
      }),
      { photo: { bytes: JPG, type: 'image/jpeg', name: 'x.jpg' } },
    );
    assert.equal(response.status, 422);
    for (const message of [
      'Flat number is required.',
      'Full name is required.',
      'Enter a valid 10-digit Indian mobile number.',
      'Enter a valid 10-digit WhatsApp number',
      'Enter a valid email address',
      'Enter a valid date of birth (it cannot be in the future).',
      'Choose a valid blood group.',
      'Relation is required.',
      'Enter a valid date of birth.',
      'Vehicle number is required.',
    ]) {
      assert.ok(html.includes(message), `missing error: ${message}`);
    }
    assert.ok(html.includes('Only Name'), 'submitted family name is kept');
    assert.ok(html.includes('No Number Car'), 'submitted vehicle model is kept');
    assert.ok(html.includes('not-an-email'), 'submitted email is kept');
    assert.match(html, /Photos you selected weren’t saved/);
    assert.match(html, /data-error-summary/);
    assert.deepEqual(s.uploads(), before, 'no files saved for an invalid form');
    assert.equal(s.db.prepare('SELECT COUNT(*) AS n FROM members').get().n, 1);
  });

  it('rejects a self-occupied choice that is missing or tampered with', async () => {
    const missing = await s.submit('/members', fields({ flatNo: 'E-601', selfOccupied: '' }));
    assert.equal(missing.response.status, 422);
    assert.ok(missing.html.includes('Please choose whether the flat is self-occupied.'));

    const tampered = await s.submit('/members', fields({ flatNo: 'E-601', selfOccupied: 'yes' }));
    assert.equal(tampered.response.status, 422);
  });

  it('ignores completely blank family and vehicle rows', async () => {
    const { response } = await s.submit(
      '/members',
      fields({
        flatNo: 'E-602',
        name: 'Solo Resident',
        familyId: [''],
        familyName: [''],
        familyRelation: [''],
        familyDob: [''],
        familyBloodGroup: [''],
        familyOccupation: [''],
        familyMobile: [''],
        familyRemovePhoto: ['0'],
        vehicleId: [''],
        vehicleType: ['4W'],
        vehicleModel: [''],
        vehicleNumber: [''],
      }),
    );
    assert.equal(response.status, 303);
    const member = s.db.prepare("SELECT * FROM members WHERE flat_no = 'E-602'").get();
    assert.equal(
      s.db.prepare('SELECT COUNT(*) AS n FROM family_members WHERE member_id = ?').get(member.id).n,
      0,
    );
    assert.equal(
      s.db.prepare('SELECT COUNT(*) AS n FROM vehicles WHERE member_id = ?').get(member.id).n,
      0,
    );
  });

  it('rejects non-image bytes even when the filename and MIME type look right', async () => {
    const before = s.uploads();
    const { response, html } = await s.submit(
      '/members',
      fields({ flatNo: 'E-603' }),
      { photo: { bytes: NOT_AN_IMAGE, type: 'image/png', name: 'evil.png' } },
    );
    assert.equal(response.status, 422);
    assert.match(html, /is not a supported image/);
    assert.ok(html.includes('evil.png'));
    assert.deepEqual(s.uploads(), before);
  });

  it('rejects a family photo attached to a row that does not exist', async () => {
    const before = s.uploads();
    const { response, html } = await s.submit(
      '/members',
      fields({ flatNo: 'E-604' }),
      { familyPhoto_4: { bytes: PNG, type: 'image/png', name: 'orphan.png' } },
    );
    assert.equal(response.status, 422);
    assert.match(html, /row that no longer exists/);
    assert.deepEqual(s.uploads(), before);
  });

  it('rejects photos larger than 3 MB without saving anything', async () => {
    const before = s.uploads();
    const { response, html } = await s.submit(
      '/members',
      fields({ flatNo: 'E-605' }),
      { photo: { bytes: TOO_BIG, type: 'image/jpeg', name: 'huge.jpg' } },
    );
    assert.equal(response.status, 422);
    assert.match(html, /3 MB or smaller/);
    assert.deepEqual(s.uploads(), before);
    assert.equal(s.db.prepare("SELECT COUNT(*) AS n FROM members WHERE flat_no = 'E-605'").get().n, 0);
  });

  it('rejects more family members than the configured limit', async () => {
    const count = 11;
    const { response, html } = await s.submit(
      '/members',
      fields({
        flatNo: 'E-606',
        familyId: Array(count).fill(''),
        familyName: Array.from({ length: count }, (_, i) => `Relative ${i + 1}`),
        familyRelation: Array(count).fill('Cousin'),
        familyDob: Array(count).fill(''),
        familyBloodGroup: Array(count).fill(''),
        familyOccupation: Array(count).fill(''),
        familyMobile: Array(count).fill(''),
        familyRemovePhoto: Array(count).fill('0'),
      }),
    );
    assert.equal(response.status, 422);
    assert.match(html, /You can add up to 10 family members\./);
  });

  it('accepts WebP uploads and stores them with a .webp extension', async () => {
    const { response } = await s.submit(
      '/members',
      fields({
        flatNo: 'E-607',
        name: 'Webp Owner',
        familyName: [''],
        familyRelation: [''],
        familyDob: [''],
        familyBloodGroup: [''],
        familyOccupation: [''],
        familyMobile: [''],
        vehicleModel: [''],
        vehicleNumber: [''],
      }),
      { photo: { bytes: WEBP, type: 'image/webp', name: 'owner.webp' } },
    );
    assert.equal(response.status, 303);
    const member = s.db.prepare("SELECT photo FROM members WHERE flat_no = 'E-607'").get();
    assert.match(member.photo, /^owner-[0-9a-f-]+\.webp$/);
    const served = await s.request(`/uploads/${member.photo}`);
    assert.equal(served.headers.get('content-type'), 'image/webp');
  });
});

// ---------------------------------------------------------------------------
// Society documents (backend-published, read-only)
// ---------------------------------------------------------------------------
describe('society documents (backend-published, read-only)', () => {
  let s;
  before(async () => {
    s = await startTestServer({ seedDemo: true });
  });
  after(async () => s.close());

  it('lists published documents with view and download links and no upload controls', async () => {
    const { response, html } = await s.get('/documents');
    assert.equal(response.status, 200);
    assert.match(html, /<title>Society Documents · Yamuna Krupa CHS<\/title>/);
    assert.match(html, /Official records,/);
    assert.match(html, /Occupancy Certificate/);
    assert.match(html, /Lease Deed/);
    assert.match(html, /Read-only/);
    assert.match(html, /class="nav-link is-current" href="\/documents" aria-current="page">Documents<\/a>/);
    assert.equal((html.match(/class="document-card"/g) || []).length, 3);
    assert.match(html, /href="\/documents\/1\/view"/);
    assert.match(html, /href="\/documents\/1\/download"/);
    assert.match(html, /PDF/);
    assert.ok(!html.includes('type="file"'), 'no upload control on the documents page');
    assert.ok(!/<form[^>]*method="post"/i.test(html), 'no mutation form on the documents page');
    assert.ok(!/\son[a-z]+\s*=/i.test(html), 'no inline event handlers');
    assert.equal(s.documentFiles().length, 3, 'sample PDFs were written to the document directory');
  });

  it('serves published documents inline for viewing and as attachments for download', async () => {
    const view = await s.request('/documents/1/view');
    assert.equal(view.status, 200);
    assert.equal(view.headers.get('content-type'), 'application/pdf');
    assert.equal(view.headers.get('x-content-type-options'), 'nosniff');
    assert.match(view.headers.get('content-disposition') || '', /^inline;/);
    const viewed = Buffer.from(await view.arrayBuffer());
    assert.equal(viewed.subarray(0, 5).toString('ascii'), '%PDF-');
    assert.ok(viewed.toString('latin1').includes('Occupancy Certificate'));

    const download = await s.request('/documents/1/download');
    assert.equal(download.status, 200);
    assert.equal(download.headers.get('content-type'), 'application/pdf');
    assert.equal(download.headers.get('x-content-type-options'), 'nosniff');
    assert.match(download.headers.get('content-disposition') || '', /^attachment; filename="[^"]+\.pdf"/);
    const downloaded = Buffer.from(await download.arrayBuffer());
    assert.equal(downloaded.subarray(0, 5).toString('ascii'), '%PDF-');
  });

  it('returns the styled 404 page for unknown, malformed or unpublished documents', async () => {
    for (const pathname of ['/documents/abc/view', '/documents/9999/download', '/documents/0/view']) {
      const { response, html } = await s.get(pathname);
      assert.equal(response.status, 404, pathname);
      assert.match(html, /This door doesn’t open\./);
    }

    const published = s.documents.getPublished(2);
    s.db.prepare('UPDATE documents SET is_published = 0 WHERE id = ?').run(published.id);
    try {
      const list = await s.get('/documents');
      assert.ok(!list.html.includes(published.title), 'hidden documents are not listed');
      const view = await s.request(`/documents/${published.id}/view`);
      assert.equal(view.status, 404);
      const download = await s.request(`/documents/${published.id}/download`);
      assert.equal(download.status, 404);
    } finally {
      s.db.prepare('UPDATE documents SET is_published = 1 WHERE id = ?').run(published.id);
    }
  });

  it('refuses escaping file paths and has no public upload or mutation routes', async () => {
    const doc = s.documents.getPublished(3);
    const original = doc.filename;
    s.db.prepare('UPDATE documents SET filename = ? WHERE id = ?').run('../society.db', doc.id);
    try {
      const escaped = await s.request(`/documents/${doc.id}/view`);
      assert.equal(escaped.status, 404, 'stored paths outside the document directory are never served');
    } finally {
      s.db.prepare('UPDATE documents SET filename = ? WHERE id = ?').run(original, doc.id);
    }

    for (const pathname of ['/documents', '/documents/1']) {
      const posted = await s.request(pathname, {
        method: 'POST',
        headers: { 'content-type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({ title: 'Upload from the public site' }).toString(),
      });
      assert.equal(posted.status, 404, `POST ${pathname}`);
    }
    for (const pathname of ['/documents/new', '/documents-files/1']) {
      const { response } = await s.get(pathname);
      assert.equal(response.status, 404, pathname);
    }
  });

  it('lets the backend publish, replace and remove documents with validation', async () => {
    const first = s.documents.publishDocument({
      title: 'Fire Safety NOC',
      category: 'Safety records',
      description: 'Annual fire safety no-objection certificate.',
      publishedAt: '2024-05-15',
      sortOrder: 4,
      buffer: Buffer.from('%PDF-1.4\n% test document\n'),
      originalName: 'Fire Safety NOC.pdf',
    });
    assert.equal(first.title, 'Fire Safety NOC');
    assert.equal(first.mime_type, 'application/pdf');
    assert.equal(first.published_at, '2024-05-15');
    assert.ok(s.documentFiles().includes(first.filename));

    const list = await s.get('/documents');
    assert.ok(list.html.includes('Fire Safety NOC'));
    assert.ok(list.html.includes(`href="/documents/${first.id}/download"`));
    assert.equal((await s.request(`/documents/${first.id}/view`)).status, 200);
    assert.equal((await s.request(`/documents/${first.id}/download`)).status, 200);

    const pngDoc = s.documents.publishDocument({
      title: 'Office Notice',
      buffer: PNG,
      originalName: 'notice.png',
    });
    assert.equal(pngDoc.mime_type, 'image/png');
    assert.equal(pngDoc.original_name, 'notice.png');
    const pngView = await s.request(`/documents/${pngDoc.id}/view`);
    assert.equal(pngView.status, 200);
    assert.equal(pngView.headers.get('content-type'), 'image/png');

    const replaced = s.documents.publishDocument({
      title: 'Fire Safety NOC (2024-25)',
      buffer: Buffer.from('%PDF-1.4\n% updated\n'),
      originalName: 'Fire Safety NOC 2024-25.pdf',
      replaceId: first.id,
      publishedAt: '2024-06-01',
      sortOrder: 4,
    });
    assert.equal(replaced.id, first.id);
    assert.equal(replaced.title, 'Fire Safety NOC (2024-25)');
    assert.ok(!s.documentFiles().includes(first.filename), 'old file removed on replace');
    assert.ok(s.documentFiles().includes(replaced.filename));

    assert.throws(
      () =>
        s.documents.publishDocument({
          title: 'Bad file',
          buffer: Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>'),
        }),
      /Unsupported document/,
    );
    assert.throws(
      () => s.documents.publishDocument({ title: '', buffer: Buffer.from('%PDF-1.4\n') }),
      /title is required/,
    );
    assert.throws(() => s.documents.publishDocument({ title: 'No file' }), /Provide a file/);
    assert.throws(
      () =>
        s.documents.publishDocument({
          title: 'Bad date',
          buffer: Buffer.from('%PDF-1.4\n'),
          publishedAt: '2024-02-30',
        }),
      /real date/,
    );

    assert.equal(s.documents.removeDocument(pngDoc.id), true);
    assert.ok(!s.documentFiles().includes(pngDoc.filename));
    assert.equal(s.documents.removeDocument(pngDoc.id), false);
    assert.equal((await s.request(`/documents/${pngDoc.id}/view`)).status, 404);
  });
});

// ---------------------------------------------------------------------------
// Editing, photo cleanup and self-service updates
// ---------------------------------------------------------------------------
describe('editing households, photo cleanup and self-service updates', () => {
  let s;
  let id;
  let token;
  let ids;

  before(async () => {
    s = await startTestServer({ seedDemo: true });
  });
  after(async () => s.close());

  it('creates a household with two family members, one vehicle and three photos', async () => {
    const { response, html } = await s.submit(
      '/members',
      fields({
        flatNo: 'E-501',
        familyId: ['', ''],
        familyName: ['Asha Member', 'Rohan Member'],
        familyRelation: ['Spouse', 'Son'],
        familyDob: ['1987-02-02', '2015-04-04'],
        familyBloodGroup: ['A+', 'O+'],
        familyOccupation: ['Doctor', 'Student'],
        familyMobile: ['9822054322', ''],
        familyRemovePhoto: ['0', '0'],
      }),
      {
        photo: { bytes: JPG, type: 'image/jpeg', name: 'owner.jpg' },
        familyPhoto_0: { bytes: PNG, type: 'image/png', name: 'asha.png' },
        familyPhoto_1: { bytes: WEBP, type: 'image/webp', name: 'rohan.webp' },
      },
    );
    assert.equal(response.status, 303, html.slice(0, 300));
    id = Number(/^\/members\/(\d+)/.exec(response.headers.get('location'))[1]);
    const profile = await s.get(`/members/${id}`);
    token = tokenFromHtml(profile.html);
    assert.ok(token);
    assert.equal(s.uploads().length, 3);
  });

  it('shows editing affordances on the edit form once photos exist', async () => {
    const { html } = await s.get(`/members/${id}/edit`);
    assert.ok(html.includes('name="removePhoto"'));
    assert.equal((html.match(/data-remove-photo-checkbox/g) || []).length, 2);
    assert.ok(html.includes('data-photo-image'));
    assert.ok(html.includes('name="familyPhoto_0"'));
    assert.ok(html.includes('name="familyPhoto_1"'));
  });

  function currentRows() {
    const member = s.db.prepare('SELECT * FROM members WHERE id = ?').get(id);
    const family = s.db.prepare('SELECT * FROM family_members WHERE member_id = ? ORDER BY position, id').all(id);
    const vehicles = s.db.prepare('SELECT * FROM vehicles WHERE member_id = ? ORDER BY position, id').all(id);
    return { member, family, vehicles };
  }

  it('replacing the owner photo deletes the old file after the update succeeds', async () => {
    const { member, family, vehicles } = currentRows();
    const oldOwnerPhoto = member.photo;

    const { response } = await s.submit(
      `/members/${id}`,
      fields({
        name: 'Test Member Updated',
        mobile: '9822054399',
        email: '',
        whatsapp: '',
        removePhoto: undefined,
        familyId: family.map((row) => row.id),
        familyName: family.map((row) => row.name),
        familyRelation: family.map((row) => row.relation),
        familyDob: family.map((row) => row.dob || ''),
        familyBloodGroup: family.map((row) => row.blood_group || ''),
        familyOccupation: family.map((row) => row.occupation || ''),
        familyMobile: family.map((row) => row.mobile || ''),
        familyRemovePhoto: ['0', '0'],
        vehicleId: vehicles.map((row) => row.id),
        vehicleType: ['2W'],
        vehicleModel: ['Honda Activa'],
        vehicleNumber: ['mh12 xy 9999'],
      }),
      { photo: { bytes: PNG, type: 'image/png', name: 'owner-new.png' } },
    );
    assert.equal(response.status, 303);
    assert.equal(response.headers.get('location'), `/members/${id}?updated=1`);

    const after = currentRows();
    assert.equal(after.member.name, 'Test Member Updated');
    assert.equal(after.member.mobile, '9822054399');
    assert.equal(after.member.email, null);
    assert.equal(after.member.whatsapp, null);
    assert.equal(after.member.update_token, token, 'token never changes');
    assert.match(after.member.photo, /^owner-[0-9a-f-]+\.png$/);
    assert.notEqual(after.member.photo, oldOwnerPhoto);

    const files = s.uploads();
    assert.ok(!files.includes(oldOwnerPhoto), 'old owner photo is removed from disk');
    assert.ok(files.includes(after.member.photo));
    // Family photos were not touched by this edit.
    assert.equal(after.family.length, 2);
    assert.deepEqual(
      after.family.map((row) => row.photo),
      family.map((row) => row.photo),
    );
    assert.equal(after.vehicles.length, 1);
    assert.equal(after.vehicles[0].type, '2W');
    assert.equal(after.vehicles[0].model, 'Honda Activa');
    assert.equal(after.vehicles[0].number, 'MH12 XY 9999');
  });

  it('keeps everything untouched when an edit fails validation', async () => {
    const { member, family, vehicles } = currentRows();
    const before = s.uploads();

    const { response, html } = await s.submit(
      `/members/${id}`,
      fields({
        flatNo: 'A-101', // already belongs to the seeded Rajesh Sharma household
        name: 'Should Not Save',
        familyId: family.map((row) => row.id),
        familyName: family.map((row) => row.name),
        familyRelation: family.map((row) => row.relation),
        familyDob: family.map((row) => row.dob || ''),
        familyBloodGroup: family.map((row) => row.blood_group || ''),
        familyOccupation: family.map((row) => row.occupation || ''),
        familyMobile: family.map((row) => row.mobile || ''),
        familyRemovePhoto: ['1', '1'],
        vehicleId: vehicles.map((row) => row.id),
      }),
      {
        photo: { bytes: JPG, type: 'image/jpeg', name: 'replacement.jpg' },
        familyPhoto_0: { bytes: PNG, type: 'image/png', name: 'replacement.png' },
      },
    );
    assert.equal(response.status, 422);
    assert.match(html, /Flat A-101 already has a membership record/);
    assert.match(html, /Photos you selected weren’t saved/);
    assert.deepEqual(s.uploads(), before, 'existing and new photos are all untouched');
    assert.deepEqual(currentRows(), { member, family, vehicles });
  });

  it('supports removing photos, dropping a family row and replacing a kept family photo', async () => {
    const { family, vehicles } = currentRows();
    const [first, second] = family;
    const oldOwnerPhoto = currentRows().member.photo;

    // Remove the owner photo and the first family member (with their photo);
    // replace the second family member's photo with a fresh upload.
    const { response, html } = await s.submit(
      `/members/${id}`,
      fields({
        name: 'Test Member Updated',
        mobile: '9822054399',
        email: 'updated@example.com',
        removePhoto: '1',
        familyId: [second.id],
        familyName: [second.name],
        familyRelation: ['Son'],
        familyDob: [second.dob],
        familyBloodGroup: [second.blood_group],
        familyOccupation: [second.occupation || ''],
        familyMobile: [second.mobile || ''],
        familyRemovePhoto: ['0'],
        vehicleId: vehicles.map((row) => row.id),
        vehicleType: ['2W'],
        vehicleModel: ['Honda Activa'],
        vehicleNumber: ['mh12 xy 9999'],
      }),
      { familyPhoto_0: { bytes: JPG, type: 'image/jpeg', name: 'rohan-new.jpg' } },
    );
    assert.equal(response.status, 303, html.slice(0, 300));

    const after = currentRows();
    assert.equal(after.member.photo, null);
    assert.equal(after.family.length, 1);
    // Child rows are re-inserted on save, so the id is new but the person is kept.
    assert.equal(after.family[0].name, 'Rohan Member');
    assert.match(after.family[0].photo, /^family-[0-9a-f-]+\.jpg$/);
    assert.notEqual(after.family[0].photo, second.photo);
    assert.equal(after.member.email, 'updated@example.com');

    const files = s.uploads();
    assert.ok(!files.includes(oldOwnerPhoto), 'removed owner photo deleted');
    assert.ok(!files.includes(first.photo), 'dropped family photo deleted');
    assert.ok(!files.includes(second.photo), 'replaced family photo deleted');
    assert.ok(files.includes(after.family[0].photo), 'new family photo kept');
    assert.equal(files.length, 1);
  });

  it('removes a family photo when its remove checkbox is ticked, keeping the row', async () => {
    const { member, family, vehicles } = currentRows();
    const oldPhoto = family[0].photo;

    const { response } = await s.submit(`/members/${id}`, fields({
      name: 'Test Member Updated',
      mobile: '9822054399',
      email: 'updated@example.com',
      familyId: [family[0].id],
      familyName: [family[0].name],
      familyRelation: ['Son'],
      familyDob: [family[0].dob],
      familyBloodGroup: [family[0].blood_group],
      familyOccupation: [family[0].occupation || ''],
      familyMobile: [family[0].mobile || ''],
      familyRemovePhoto: ['1'],
      vehicleId: vehicles.map((row) => row.id),
      vehicleType: ['2W'],
      vehicleModel: ['Honda Activa'],
      vehicleNumber: ['mh12 xy 9999'],
    }));
    assert.equal(response.status, 303);
    const after = currentRows();
    assert.equal(after.member.photo, null);
    assert.equal(after.family.length, 1);
    assert.equal(after.family[0].name, 'Rohan Member');
    assert.equal(after.family[0].photo, null);
    assert.ok(!s.uploads().includes(oldPhoto));
    assert.deepEqual(s.uploads(), []);
  });

  it('adds a new family row and vehicle on a later edit and renders them on the profile', async () => {
    const { family, vehicles } = currentRows();
    const { response } = await s.submit(`/members/${id}`, fields({
      name: 'Test Member Updated',
      mobile: '9822054399',
      email: 'updated@example.com',
      familyId: [family[0].id, ''],
      familyName: ['Rohan Member', 'New Child'],
      familyRelation: ['Son', 'Daughter'],
      familyDob: ['2015-04-04', '2020-01-01'],
      familyBloodGroup: ['O+', 'A+'],
      familyOccupation: ['Student', ''],
      familyMobile: ['', ''],
      familyRemovePhoto: ['0', '0'],
      vehicleId: [vehicles[0].id, ''],
      vehicleType: ['2W', '4W'],
      vehicleModel: ['Honda Activa', 'Tata Nexon'],
      vehicleNumber: ['mh12 xy 9999', 'mh12 zz 0001'],
    }));
    assert.equal(response.status, 303);

    const after = currentRows();
    assert.deepEqual(after.family.map((row) => row.name), ['Rohan Member', 'New Child']);
    assert.deepEqual(after.family.map((row) => row.position), [0, 1]);
    assert.deepEqual(after.vehicles.map((row) => row.model), ['Honda Activa', 'Tata Nexon']);
    assert.deepEqual(after.vehicles.map((row) => row.position), [0, 1]);

    const { html } = await s.get(`/members/${id}?updated=1`);
    assert.match(html, /Details updated\./);
    assert.ok(html.includes('New Child'));
    assert.ok(html.includes('Tata Nexon'));
    assert.ok(html.includes('MH12 ZZ 0001'));
    assert.ok(!html.includes('/uploads/'), 'no stale photo references remain');
  });

  it('updates the household through the personal token form', async () => {
    const { family, vehicles } = currentRows();
    const { response, html } = await s.submit(`/update/${token}`, fields({
      flatNo: 'E-501',
      selfOccupied: '0',
      name: 'Self Service Name',
      mobile: '+91 90000 11111',
      whatsapp: '9000011111',
      email: 'self@example.com',
      familyId: [family[0].id, family[1].id, ''],
      familyName: ['Rohan Member', 'New Child', 'Newest Child'],
      familyRelation: ['Son', 'Daughter', 'Daughter'],
      familyDob: ['2015-04-04', '2020-01-01', '2024-06-06'],
      familyBloodGroup: ['O+', 'A+', 'B+'],
      familyOccupation: ['Student', '', ''],
      familyMobile: ['', '', ''],
      familyRemovePhoto: ['0', '0', '0'],
      vehicleId: [''],
      vehicleType: ['4W'],
      vehicleModel: ['Kia Seltos'],
      vehicleNumber: ['mh14 kk 7777'],
    }));
    assert.equal(response.status, 303, html.slice(0, 300));
    assert.equal(response.headers.get('location'), `/members/${id}?updated=1`);

    const after = currentRows();
    assert.equal(after.member.name, 'Self Service Name');
    assert.equal(after.member.self_occupied, 0);
    assert.equal(after.member.mobile, '9000011111');
    assert.equal(after.member.email, 'self@example.com');
    assert.equal(after.member.update_token, token);
    assert.deepEqual(after.family.map((row) => row.name), ['Rohan Member', 'New Child', 'Newest Child']);
    assert.deepEqual(after.vehicles.map((row) => row.model), ['Kia Seltos']);
  });

  it('blocks the token form from taking over another household’s flat number', async () => {
    const { response, html } = await s.submit(`/update/${token}`, fields({ flatNo: 'A-102', name: 'Hijack' }));
    assert.equal(response.status, 422);
    assert.match(html, /already has a membership record/);
    assert.equal(currentRows().member.name, 'Self Service Name');
  });

  it('looks up the household using the newly registered mobile and not the old one', async () => {
    const ok = await s.postUrlEncoded('/update/lookup', { flatNo: 'e-501', mobile: '9000011111' });
    assert.equal(ok.response.status, 303);
    assert.equal(ok.response.headers.get('location'), `/update/${token}`);

    const formatted = await s.postUrlEncoded('/update/lookup', {
      flatNo: 'E-501',
      mobile: '+91 90000 11111',
    });
    assert.equal(formatted.response.status, 303);

    const stale = await s.postUrlEncoded('/update/lookup', { flatNo: 'E-501', mobile: '9822054399' });
    assert.equal(stale.response.status, 422);
  });

  it('rejects a stale token after the household token is rotated in the database', async () => {
    const newToken = 'rotated-token-for-tests-000001';
    s.db.prepare('UPDATE members SET update_token = ? WHERE id = ?').run(newToken, id);
    const old = await s.get(`/update/${token}`);
    assert.equal(old.response.status, 404);
    const fresh = await s.get(`/update/${newToken}`);
    assert.equal(fresh.response.status, 200);
    assert.match(fresh.html, /data-mode="update"/);
  });

  it('returns a 404 for editing or posting to a member that does not exist', async () => {
    const edit = await s.get('/members/99999/edit');
    assert.equal(edit.response.status, 404);
    const update = await s.submit('/members/99999', fields({ flatNo: 'Q-1' }));
    assert.equal(update.response.status, 404);
  });
});

// ---------------------------------------------------------------------------
// Validation edges, escaping and error handling
// ---------------------------------------------------------------------------
describe('validation edges, escaping and error handling', () => {
  let s;
  before(async () => {
    s = await startTestServer({ seedDemo: false });
  });
  after(async () => s.close());

  it('defaults the form to the same blank family and vehicle row layout as the paper form', async () => {
    const { html } = await s.get('/members/new');
    assert.equal((html.match(/data-family-row/g) || []).length, 2, 'one real row + one template');
    assert.equal((html.match(/data-vehicle-row/g) || []).length, 2, 'one real row + one template');
    assert.match(html, /name="selfOccupied" value="1" checked/);
    assert.doesNotMatch(html, /name="selfOccupied" value="0" checked/);
    assert.match(html, /data-max-family="10"/);
    assert.match(html, /data-max-image-mb="3"/);
  });

  it('escapes malicious values in the profile, directory and edit form', async () => {
    const payload = '<script>alert("xss")</script>';
    const { response } = await s.submit('/members', fields({
      flatNo: 'Z-999',
      name: `Evil ${payload}`,
      occupation: '"><img src=x onerror=alert(1)>',
      address: '<b>bold?</b>',
      familyName: ['<img src=x onerror=alert(2)>'],
      familyRelation: ['<svg onload=alert(3)>'],
      familyDob: [''],
      familyBloodGroup: [''],
      familyOccupation: [''],
      familyMobile: [''],
      vehicleModel: ['<script>alert(4)</script>'],
      vehicleNumber: ['"><b>BAD</b>'],
    }));
    assert.equal(response.status, 303);
    const id = Number(/^\/members\/(\d+)/.exec(response.headers.get('location'))[1]);

    const profile = await s.get(`/members/${id}`);
    assert.equal(profile.response.status, 200);
    for (const raw of [
      '<script>alert("xss")</script>',
      '<img src=x onerror=alert(1)>',
      '<img src=x onerror=alert(2)>',
      '<svg onload=alert(3)>',
      '<script>alert(4)</script>',
      '<b>BAD</b>',
      '<b>bold?</b>',
    ]) {
      assert.ok(!profile.html.includes(raw), `profile must not contain raw ${raw}`);
    }
    assert.ok(profile.html.includes('&lt;script&gt;alert(&#34;xss&#34;)&lt;/script&gt;'));

    const directory = await s.get('/members?q=Z-999');
    assert.ok(directory.html.includes('Z-999'));
    assert.ok(!directory.html.includes('<script>alert("xss")</script>'));
    assert.ok(!directory.html.includes('<img src=x onerror=alert(1)>'));

    const edit = await s.get(`/members/${id}/edit`);
    assert.equal(edit.response.status, 200);
    assert.ok(!edit.html.includes('<script>alert("xss")</script>'));
    assert.ok(!edit.html.includes('<img src=x onerror=alert(2)>'));
    assert.ok(!edit.html.includes('<script>alert(4)</script>'));
  });

  it('renders the friendly error page when a JSON body is too large', async () => {
    const response = await s.request('/update/lookup', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ flatNo: 'x'.repeat(150 * 1024), mobile: '9' }),
    });
    const html = await response.text();
    assert.equal(response.status, 413);
    assert.match(html, /That was a little too large/);
    assert.match(html, /class="site-header"/);
    assert.match(html, /class="site-footer"/);
    assert.match(html, /href="\/css\/styles\.css"/);
  });

  it('handles malformed multipart requests without crashing', async () => {
    const membersBefore = s.db.prepare('SELECT COUNT(*) AS n FROM members').get().n;
    const response = await s.request('/members', {
      method: 'POST',
      headers: { 'content-type': 'multipart/form-data; boundary=broken' },
      body: '--broken\r\nContent-Disposition: form-data; name="name"\r\n\r\nNo end boundary',
    });
    const html = await response.text();
    assert.equal(response.status, 422, 'broken uploads re-render the form rather than throwing');
    assert.match(html, /data-member-form/);
    assert.match(html, /We could not read the uploaded photos/);
    assert.equal(s.db.prepare('SELECT COUNT(*) AS n FROM members').get().n, membersBefore);
  });
});

