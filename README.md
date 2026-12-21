# Yamuna Krupa CHS

A complete, self-contained society website for **Yamuna Krupa CHS, Sector 20. Airoli, Navi Mumbai**: a digital home for the society with read-only official documents, office details, a searchable member directory, full household profile pages, and a digital membership form that mirrors the society's paper register — backed by SQLite. The branding follows the society's letterhead, with a maroon, gold and cream palette, a bilingual identity (English and Devanagari) and the society seal.

It runs as one small Node.js app with no build step:

- **Express 5 + EJS** server-rendered pages
- **SQLite** through Node's built-in `node:sqlite` (no native module to compile)
- **Multer** in-memory uploads validated by magic bytes, stored on disk with random names
- **Vanilla CSS + JavaScript** for the responsive layout, nested menus, repeating form rows and photo previews

---

## Quick start

Requirements: **Node.js 22.5 or newer** (developed and tested on Node 26). No database server is needed.

```bash
npm install
npm start
```

Open <http://localhost:3000>. On first run the app creates `data/society.db`, populates it with 12 demo households and publishes three sample documents (Occupancy Certificate, Lease Deed and Society Registration Certificate) in `data/documents/`. Photos uploaded through the forms are stored in `data/uploads/` (created on the first upload). If port 3000 is already in use on your machine, start with another port: `PORT=3001 npm start` (PowerShell: `$env:PORT=3001; npm start`).

The sample documents are clearly marked as demonstration copies; replace them with the official files using the backend publish command described under [Society documents](#society-documents-backend-published).

Other commands:

| Command | What it does |
| --- | --- |
| `npm start` | Start the site on port 3000 |
| `npm run dev` | Start with `node --watch` (restarts on file changes) |
| `npm test` | Run the automated test suite (`node --test`, 58 tests) |
| `npm run documents -- list` | List documents known to the backend |
| `npm run documents -- push --title "…" --file ./file.pdf` | Publish or replace a document from the server |
| `npm run documents -- remove --id 3` | Remove a document and its stored file |

The site starts empty except for demo data. To try it without sample households or sample documents, run with `SEED_DEMO=false` (see below).

---

## What's included

| Page | Route | Notes |
| --- | --- | --- |
| Home | `/` | Society overview, bilingual identity, live stats, office details and recently published documents |
| Society documents | `/documents` | Read-only list of documents published by the office; view or download |
| Document view / download | `/documents/:id/view`, `/documents/:id/download` | Serves only published documents; inline view or attachment download |
| Member directory | `/members` | Smart case-insensitive search by member name, flat, mobile, email or family member name; filter by occupancy and blood group; switch between **Grid view** and **List view**; 8 households per page |
| Household profile | `/members/:id` | Every detail from the register: owner/primary member, family members (with photos), vehicles, and the household's personal update link |
| Add household | `/members/new` | The digital membership form |
| Edit household | `/members/:id/edit` → `POST /members/:id` | Pre-filled form, including adding/removing family and vehicles and replacing/removing photos |
| Update lookup | `/update` → `POST /update/lookup` | Find a household by flat number + registered mobile; redirects to its update form |
| Self-service update | `/update/:token` → `POST /update/:token` | Pre-filled form reached from the personal link; needs no login |
| Health check | `/healthz` | Returns `{ "ok": true }` |

Every page shares the same header (with nested **Society** and **Members** dropdown menus plus a direct **Documents** link), mobile slide-in navigation, and footer. The main page leads with society documents and household updates; the member directory remains available from the Members menu and footer. Unknown routes and bad ids show a styled 404 page.

### Directory search

The directory search runs on the server against SQLite and is case-insensitive. Flat matching removes punctuation on both sides, so `a101`, `A101`, `a-101`, `A-101`, `a 101` and `101` all surface **A-101**. With JavaScript enabled, results update in place while you type (debounced fetch, with `AbortController` to ignore stale responses and `history.replaceState` to keep the URL shareable) and active-filter chips update with them. Without JavaScript the same form still submits as a normal GET request, and view/filter/pagination state is preserved.

### Directory views

The member directory opens in **Grid view** by default. The **Grid view / List view** switch in the results header is a plain link (`?view=list`), so it works without JavaScript, is bookmarkable and keeps the active search, occupancy/blood filters and page size in sync. List view shows the same households as compact horizontal cards; pagination, filter chips, the search form and "View all households" all preserve the chosen view.

### Society documents (backend-published)

Documents are **read-only on the website** — there is no public upload form, POST route or edit/delete control. The society office publishes files from the server, which writes the file to `DOCUMENT_DIR` (default `data/documents/`) and records it in the `documents` table:

```bash
npm run documents -- push \
  --title "Occupancy Certificate" \
  --file ./official/occupancy-certificate.pdf \
  --description "Occupancy certificate issued for the society building." \
  --category "Society records" \
  --date 2024-06-01 \
  --order 1

# Replace an existing document and its stored file
npm run documents -- push --title "Occupancy Certificate" --file ./new.pdf --replace 1

# List or remove
npm run documents -- list
npm run documents -- remove --id 3
```

Push options: `--title`, `--file`, `--description`, `--category`, `--date YYYY-MM-DD`, `--order`, `--name "Download name.pdf"` and `--replace <id>`. Accepted formats are PDF, JPG, PNG and WebP (detected by magic bytes), up to 25 MB. `DocumentService` in `src/document-service.js` exposes the same `publishDocument`, `removeDocument`, `listPublished` and `getPublished` methods for integration with other backend tooling. Files are served only from `/documents/:id/view` and `/documents/:id/download` for published rows, with a validated filename, `nosniff` and safe `Content-Disposition` headers.

### Membership form ↔ paper form

The digital form covers the same fields as the attached register page:

| Paper form section | Website fields |
| --- | --- |
| Flat No, Self Occupied (Yes/No), Photo | `flatNo`, `selfOccupied` (Yes = `1`, No = `0`), owner `photo` |
| Owner details | `name`, `address`, `careOf` (C/O address), `mobile`, `occupation`, `dob`, `whatsapp`, `email`, `bloodGroup` |
| Family details (table) | Repeating rows: `name`, `relation`, `dob`, `bloodGroup`, `occupation`, `mobile`, optional photo per member |
| Vehicle details (table) | Repeating rows: `type` (`2W` / `4W`), `model`, `number` (registration number) |

Form behaviour:

- A blank family or vehicle row is ignored, so the form can be submitted with none.
- **Add family member** / **Add vehicle** rows are capped at 10 each; the add button disables at the limit and the note beside it explains why.
- Each family member can have one photo. On edit/update, an existing photo can be kept, replaced (upload a new one) or removed (tick *Remove photo*).
- Choosing a photo shows an instant preview, checks type (JPG, PNG or WebP) and size (3 MB max) in the browser, and the server validates the same rules again by inspecting the file's bytes.
- When anything fails validation the form is re-rendered with the typed values, inline messages, and an error summary at the top (which receives focus). Newly selected photos cannot be kept across the round trip, and the summary says so.

---

## Updating an existing household

There are two self-service ways in:

1. **Personal update link** — every profile page shows a readonly link such as `/update/<token>` with a **Copy** button. Opening it loads the pre-filled form; saving updates the household in place. The token is 24 random URL-safe characters and never changes when the household is updated.
2. **Lookup** — on `/update`, a member enters their flat number and registered mobile number. A match redirects to the same `/update/<token>` form; a mismatch shows a friendly "could not match" message.

`/members/:id/edit` and `POST /members/:id` provide direct editing from a profile (handy for the society office). Both token and direct-edit routes are knowledge-based only in this prototype — see [Security and production notes](#security-and-production-notes).

### Data rules

- **Flat numbers** are trimmed and upper-cased; uniqueness is case-insensitive (`a-101` collides with `A-101`). Allowed characters: letters, digits, spaces, hyphens and slashes.
- **Mobile numbers** accept common Indian formats (`+91 98220 12345`, `098220-12345`, `9822012345`) and are stored as 10 digits starting 6–9. The lookup form compares the same way.
- **Emails** are lower-cased and format-checked; optional fields left blank are stored as `NULL`.
- **Dates of birth** must be real calendar dates (`YYYY-MM-DD`) on or before today.
- **Blood groups** are restricted to the standard list (A+, A−, B+, B−, AB+, AB−, O+, O−); stored values are upper-cased.
- **Vehicle registration numbers** are upper-cased.
- A family row with any value (or photo) needs at least a name and relation; a vehicle row with any value needs a registration number.
- Limits: 10 family members, 10 vehicles, 12 uploaded files per submission, 3 MB per photo, 100 kB per text body.

---

## Photo uploads

- Accepted formats: **JPEG, PNG, WebP** — detected from file magic bytes, not the client's MIME type or extension. SVG and other formats are rejected.
- Stored in `UPLOAD_DIR` (default `data/uploads/`) as `<owner|family>-<uuid>.<jpg|png|webp>`.
- Photos are kept in memory while the form is validated. Nothing is written to disk until validation passes, so rejected submissions leave no files behind.
- New files are written before the database transaction; if the transaction fails, the newly written files are removed.
- When a photo is replaced or removed, the old file is deleted from disk **after** the database commit succeeds, and only files that are no longer referenced by the household are removed.
- Uploads are served from `/uploads/...` with `X-Content-Type-Options: nosniff`, `Content-Disposition: inline`, dotfiles denied, and no directory listing.

---

## Configuration

Environment variables:

| Variable | Default | Purpose |
| --- | --- | --- |
| `PORT` | `3000` | HTTP port |
| `DATABASE_PATH` | `data/society.db` | SQLite database file (created if missing) |
| `UPLOAD_DIR` | `data/uploads` | Folder for member photos |
| `DOCUMENT_DIR` | `data/documents` | Folder for backend-published society documents |
| `SEED_DEMO` | `true` | Set to `false` to skip seeding the 12 demo households and three sample documents when the database is empty |
| `NODE_ENV` | unset | `production` enables long-lived static caching and hides stack traces behind the error page |
| `SOCIETY_NAME` | `Yamuna Krupa CHS` | Society name shown in titles and copy |
| `SOCIETY_ADDRESS` | `Sector 20, Airoli, Navi Mumbai 400708` | Address line in the footer and glance card |
| `SOCIETY_PHONE` | _(empty — phone shown only when set)_ | Office phone (the `tel:` link is derived from it); when empty, helper text points to the office email instead |
| `SOCIETY_EMAIL` | `yamunakrupasociety@gmail.com` | Office email |

Other identity defaults live in `src/config.js`: short name `Yamuna Krupa`, local name `यमुना कृपा सहकारी गृहनिर्माण संस्था मर्यादित`, tagline `Strength · Unity · Peace` / `शक्ति · एकता · शांति`, office hours `Sat – Sun · 10:00 am – 12:00 pm` and registration no. `N.B.O.M/CIDCO/HSG (TC) 3415 / JTR / 2010-2011`.

The theme colours, society seal and hero illustration live in `public/css/styles.css`, `public/logo.svg` (header/footer), `public/favicon.svg` (browser tab) and `views/partials/hero-art.ejs`; the default society identity and demo data live in `src/config.js` and `src/db.js`.

---

## Data model (SQLite)

WAL mode is enabled, foreign keys are enforced, and lookups use indexes. The database is created and migrated automatically on boot (`CREATE TABLE IF NOT EXISTS`).

**`members`** — one row per household:

`id`, `flat_no` (unique, case-insensitive), `self_occupied` (0/1), `photo`, `name`, `address`, `care_of`, `mobile`, `whatsapp`, `email`, `occupation`, `dob`, `blood_group`, `update_token` (unique), `created_at`, `updated_at`

**`family_members`** — `id`, `member_id` → `members.id` (cascade delete), `name`, `relation`, `dob`, `blood_group`, `occupation`, `mobile`, `photo`, `position`

**`vehicles`** — `id`, `member_id` → `members.id` (cascade delete), `type` (`2W`/`4W`), `model`, `number`, `position`

**`documents`** — `id`, `title`, `category`, `description`, `filename`, `original_name`, `mime_type`, `size_bytes`, `published_at`, `sort_order`, `is_published` (0/1), `created_at`, `updated_at`

A household save (member row plus all family and vehicle rows) runs in one transaction. Directory search is a parameterised `LIKE` over member name, flat, mobile, email and family member names, with `%`, `_` and `\` escaped so they match literally. The search phrase is also compacted to letters and digits and compared against the punctuation-stripped `flat_no`, which makes `a101`, `a-101`, `a 101` and `101` all match a flat stored as `A-101`.

---

## Security and production notes

The prototype takes the usual web-hardening basics seriously:

- **Output escaping** — every dynamic value in EJS uses `<%= %>`; tests cover script/attribute injection in profiles, directory cards, edit forms and the lookup form.
- **SQL injection** — all queries use bound parameters.
- **CSP and headers** via Helmet: scripts are limited to `'self'` (no inline scripts or inline event handlers anywhere in the markup), frames are blocked, `object-src 'none'`, form actions limited to same origin. Additional headers: `X-Content-Type-Options: nosniff`, `Referrer-Policy`, etc.
- **Upload safety** — magic-byte sniffing, size/count limits, random filenames, no user-controlled paths, `nosniff` on the uploads route.
- **Document safety** — documents are never publicly writable; only the backend CLI/service can publish or remove them. Files live outside the static `public/` and `/uploads` roots, are served only for published rows, MIME types are restricted to PDF/JPG/PNG/WebP, stored filenames are reduced to basenames inside `DOCUMENT_DIR`, and responses carry `nosniff` plus safe inline/attachment `Content-Disposition` headers. Uploads of SVG/HTML/scripts are rejected by magic-byte sniffing.
- **Privacy of update pages** — `/update`, `/update/*`, member profiles and edit pages send `Cache-Control: no-store`; update pages also send `X-Robots-Tag: noindex, nofollow`. Uploaded photos are only reachable through their unguessable filenames.
- **Oversized bodies** get a friendly 413 page; malformed multipart uploads re-render the form with a message instead of crashing.
- **Secrets** — `update_token` is generated with `crypto.randomBytes(18)` and is never derived from the member id.

Before putting real residents' personal data on the public internet, add:

1. **Authentication/authorisation** for `/members/new`, `/members/:id/edit`, `POST /members/:id` and `POST /members` if the office is the only one who should add or directly edit records. Those routes are intentionally open here so the whole flow can be demonstrated without a login.
2. **Abuse controls** (rate limiting on `/update/lookup` and token pages, bot protection). The lookup endpoint reveals whether a flat + mobile pair matches; a match requires knowing both.
3. **TLS** behind a reverse proxy, secure cookies if sessions are added, and a real secret store for any keys.
4. **Backups** of the SQLite file (use SQLite's online backup or copy while the app is stopped), `UPLOAD_DIR` and `DOCUMENT_DIR`. Note that published documents are visible to anyone who can reach the site; check that each file is appropriate for public viewing before pushing it.
5. A **privacy review** of which fields (photos, dates of birth, blood groups, mobile numbers) should be public on the directory/profile versus visible only to office staff. The current pages show the same details as the paper register.
6. For scale beyond a single society or process, SQLite in WAL mode handles a neighbourhood comfortably; a multi-instance deployment would move the database to a client/server engine and photos/documents to object storage. The service layers (`src/member-service.js`, `src/document-service.js`) isolate the SQL and file storage.

---

## Project structure

```
society-app/
├── server.js                  # Entry point (starts the app, handles shutdown)
├── src/
│   ├── app.js                 # createApp(): Express wiring, routes, upload persistence, error pages
│   ├── config.js              # DEFAULT_SOCIETY + env/override configuration
│   ├── constants.js           # Blood groups, vehicle types, limits, relation suggestions
│   ├── db.js                  # Schema, migrations, WAL setup, demo seed data
│   ├── member-service.js      # Queries and transactional writes (create, update, search, lookup)
│   ├── document-service.js    # Backend document publishing, replacement, removal and file path safety
│   ├── normalize.js           # Flat/mobile/email/date normalisation and validation helpers
│   ├── validation.js          # parseFormBody / formFromMember / validateMemberForm
│   ├── uploads.js             # Multer wrapper, magic-byte sniffing, safe file write/delete
│   └── view-helpers.js        # Date/phone/file formatting, initials, query building, pagination
├── scripts/
│   └── documents.js           # Backend CLI to list, push/replace and remove society documents
├── views/
│   ├── partials/              # head, header, footer, foot scripts, hero illustration, form rows
│   ├── members/               # index (directory), show (profile), form (create/edit/update)
│   ├── documents/             # index (read-only documents list)
│   ├── errors/                # 404 + generic error page
│   ├── home.ejs
│   └── update-lookup.ejs
├── public/
│   ├── css/styles.css         # All styles (responsive, reduced-motion aware)
│   ├── js/main.js             # Header, nested/mobile nav, auto-submit filters, instant directory search, copy update link, toast
│   ├── js/form.js             # Repeating rows, counters/limits, photo previews and remove toggles
│   ├── fonts/                 # Self-hosted Fraunces + Manrope (woff2)
│   ├── icons.svg              # Inline SVG icon sprite
│   ├── logo.svg               # Society seal (header/footer brand mark)
│   ├── favicon.svg            # Simplified seal for the browser tab
│   └── robots.txt
├── tests/
│   └── members.test.js        # node:test suite against real HTTP + temporary SQLite/uploads/documents
├── data/                      # Created at runtime (ignored by git): society.db, uploads/, documents/
├── package.json
└── README.md
```

---

## Testing

```bash
npm test
```

The suite (`tests/members.test.js`) boots the real app on an ephemeral port with a temporary database, upload folder and document folder for each of its six suites. It covers:

- public pages, the Yamuna Krupa CHS identity and brand (`Yamuna Krupa CHS` with `Sector 20. Airoli` directly beneath, Devanagari name, address, office hours, email, registration number), shared header/footer, CSP and other security headers, icon sprite integrity; and that the home page leads with documents rather than a member-directory showcase or "Add member" button;
- read-only society documents: seeded listing, view/download headers and file bytes, hidden/missing/malformed document 404s, path-escape refusal, absence of public upload or mutation routes, empty state, and backend publish/replace/remove validation;
- directory listing, pagination, clamping out-of-range pages, case-insensitive search and smart flat formats (`a101`, `a-101`, `a 101`, `101`), literal `%`/`_` handling, instant-search hooks and no-JS form fallback, occupancy/blood filters;
- the Grid/List view toggle, including fallback for an unknown view and preserving the chosen view through filters, search, filter-chip removal and pagination;
- profile pages and the relative personal update link;
- form rendering for create/edit/update, and the update lookup (success, mismatch, escaping);
- creating households with real image bytes, magic-byte rejection, oversized photos, row limits, blank rows, orphaned family photo indices;
- duplicate flat handling, validation errors keeping typed values, no files left behind on any failure;
- replacing, removing and keeping photos with old-file cleanup after commit;
- token self-service updates, flat-takeover protection, lookup with the updated mobile, token rotation;
- XSS escaping, friendly 413 and malformed-multipart handling, 404s.

Tests use only Node built-ins (`node:test`, `fetch`, `FormData`, `Blob`) plus the app's own dependencies — no browser or test framework to install.

---

## Demo data

With `SEED_DEMO` left at its default, a fresh database gets 12 households (flats across A, B, C and D blocks, a mix of self-occupied and rented, with family members, vehicles and blood groups) and three sample documents with generated one-page PDFs. Seeded households have no photos, so their avatars show initials; upload a photo through an edit or update form to see image handling. Seeding only happens when the relevant table is empty, so it never overwrites real records or real documents.

To start clean at any time, stop the server and delete `data/` (or point `DATABASE_PATH`, `UPLOAD_DIR` and `DOCUMENT_DIR` somewhere else).
