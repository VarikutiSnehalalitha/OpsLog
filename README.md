# OpsLog Pro — Operations Intelligence & Issue Management Platform

OpsLog Pro is a production-minded operations intelligence and issue management platform designed for a 12-person operations team. It replaces scattered ad-hoc problem logs with a structured, auditable, SLA-aware workspace while keeping the core workflow simple:

1. **Report a problem** (with live duplicate detection and optional attachments)
2. **Review reported problems** (search, multi-criteria filtering, saved filters, bulk export)
3. **Track progress** (status transitions, assignment, SLA countdowns, audit timeline)
4. **Resolve the problem** (resolution notes, reopening with preserved history)
5. **Analyze recurring operational issues** (executive dashboard, 5 interactive charts, recurring pattern clusters, CSV/PDF reports)

---

## Architecture

OpsLog Pro uses a modular layered architecture separating configuration, database persistence, middleware, domain services, API routes, and a vanilla JavaScript single-page frontend:

```
├── server.js                  # HTTP + Socket.IO server entrypoint and graceful shutdown
├── app.js                     # Express app factory, Helmet CSP, session, Socket.IO wiring
├── config/
│   ├── constants.js           # Roles, priorities, statuses, default categories, SLA defaults
│   ├── database.js            # SQLite connection, migration runner, defaults seeder, hot backup
│   ├── environment.js         # Environment variable parsing and validation
│   ├── logger.js              # Pino structured logger with sensitive-field redaction
│   └── sessionStore.js        # Persistent SQLite-backed express-session store
├── database/
│   ├── schema.sql             # Normalized relational SQLite schema with foreign keys & indexes
│   ├── migrations/            # Ordered schema migrations
│   └── backups/               # Hot SQLite backup destination
├── middleware/
│   ├── auth.js                # Session auth, RBAC guards, timing-safe CSRF verification
│   ├── errorHandler.js        # AppError class and safe JSON error normalization
│   ├── rateLimiter.js         # General API and strict auth rate limiters
│   └── validation.js          # Zod schema validation middleware
├── routes/                    # Express routers (auth, problems, analytics, reports, team, notifications, settings)
├── services/                  # Business logic (problem, analytics, duplicate, notification, report, audit, attachment)
├── public/                    # Vanilla HTML5/CSS3/JS frontend (Galaxy & Nature themes)
├── scripts/backup.js          # CLI database backup script
├── uploads/                   # Private attachment storage (not served statically)
└── tests/                     # Node.js test runner + Supertest integration test suites
```

---

## Technology Stack

- **Backend**: Node.js, Express.js, Socket.IO
- **Database**: SQLite via `better-sqlite3` (WAL mode, foreign keys enabled)
- **Validation**: `zod`
- **Security**: `helmet`, `express-rate-limit`, `bcrypt`, `express-session` (SQLite store), custom timing-safe CSRF token verification
- **Exports & Uploads**: `pdfkit` (PDF), `csv-stringify` (CSV), `multer` (memory-buffered validated uploads)
- **Logging**: `pino`
- **Frontend**: HTML5, CSS3 (CSS Variables), Vanilla JavaScript, Fetch API, Chart.js, Lucide Icons (vendored locally)
- **Testing**: Node.js built-in test runner (`node --test`) and `supertest`

---

## Installation

### Prerequisites
- Node.js 20+ (tested on Node.js v26.7.0)
- npm 10+

### Setup Steps

```bash
npm install
```

Optionally copy `.env.example` to `.env` and customize environment variables:

```bash
cp .env.example .env
```

---

## Environment Variables

| Variable | Default | Description |
| --- | --- | --- |
| `NODE_ENV` | `development` | Runtime mode (`development`, `production`, `test`) |
| `PORT` | `3000` | HTTP server port |
| `HOST` | `127.0.0.1` | Bind host interface |
| `SESSION_SECRET` | Ephemeral in dev | **Required** strong 32+ char secret in `production` |
| `COOKIE_SECURE` | `false` | Set `true` behind HTTPS/TLS termination |
| `TRUST_PROXY` | `false` | Set `true` when deployed behind a reverse proxy |
| `DB_PATH` | `./database/opslog.db` | Path to SQLite database file |
| `BACKUP_DIR` | `./database/backups` | Directory for SQLite backups |
| `UPLOAD_DIR` | `./uploads` | Directory for private problem attachments |
| `MAX_FILE_SIZE_MB` | `5` | Maximum upload size per file in MB |
| `RATE_LIMIT_WINDOW_MS` | `900000` | Rate limiter window in milliseconds |
| `RATE_LIMIT_MAX_REQUESTS` | `300` | Max API requests per IP per window |
| `AUTH_RATE_LIMIT_MAX` | `25` | Max failed auth attempts per IP per 15 min |
| `LOG_LEVEL` | `info` | Pino log level |

---

## Database Initialization

The database initializes automatically on server startup:
1. `config/database.js` opens `DB_PATH` with `journal_mode = WAL` and `foreign_keys = ON`.
2. Any unapplied migrations in `database/migrations/` are executed inside a transaction and recorded in `schema_migrations`.
3. Default categories (`Equipment`, `Facilities`, `IT & Software`, `People & Scheduling`, `Process`, `Supplies`, `Safety`, `Other`), default SLA targets (`Critical: 4h`, `High: 24h`, `Medium: 72h`, `Low: 168h`), and baseline `application_settings` are seeded idempotently using `INSERT OR IGNORE` / empty-table checks so existing data is never overwritten on restart.

---

## Administrator Setup

OpsLog Pro never hardcodes default production passwords.
1. Start the application and navigate to `http://localhost:3000`.
2. When no `Administrator` account exists in the `users` table, `/login` automatically presents the **Initial Administrator Setup** form.
3. Submit your organization name, administrator name, email, and password (minimum 8 characters).
4. Once the first Administrator is created, `/api/auth/setup` permanently locks (`409 Conflict`), and additional team members are invited/created by Administrators inside the **Team Workspace**.

---

## Running the Application

```bash
npm start
```

Open your browser to:

`http://localhost:3000`

For development with file watching:

```bash
npm run dev
```

---

## Testing

Run the full isolated test suite:

```bash
npm test
```

Tests run with `NODE_ENV=test` against isolated temporary SQLite databases and temporary upload/backup directories created in the OS temp folder and cleaned up after each test.

---

## Backup and Restore

### Creating a Backup
- **In-App (Admin)**: Open **Settings & SLA** -> click **Create Hot Backup**.
- **Via CLI**:
  ```bash
  npm run backup
  ```
Both methods use `better-sqlite3`'s native online `.backup()` API to create a transactionally consistent `.db` snapshot in `database/backups/`.

### Restoring a Backup
1. Stop the running OpsLog Pro server (`Ctrl+C`).
2. Copy the desired backup file over your configured `DB_PATH` (and remove any stale `-wal` / `-shm` files from the previous database):
   ```bash
   cp database/backups/opslog-manual-YYYY-MM-DDTHH-MM-SS-SSSZ.db database/opslog.db
   rm -f database/opslog.db-wal database/opslog.db-shm
   ```
3. Start the server again with `npm start`.

---

## API Overview

All API responses follow `{ success: true, data: ... }` or `{ success: false, error: { code, message } }`. State-changing authenticated endpoints require a valid session cookie and `X-CSRF-Token` header.

- **Auth**: `GET /api/auth/setup-status`, `POST /api/auth/setup`, `POST /api/auth/login`, `POST /api/auth/logout`, `GET /api/auth/me`, `GET /api/auth/csrf-token`
- **Problems**: `GET /api/problems`, `POST /api/problems`, `POST /api/problems/check-duplicates`, `GET /api/problems/:id`, `PATCH /api/problems/:id`, `PATCH /api/problems/:id/status`, `PATCH /api/problems/:id/assign`, `POST /api/problems/:id/notes`, `GET /api/problems/:id/activity`, `POST /api/problems/:id/attachments`, `GET /api/problems/:id/attachments/:attachmentId`
- **Saved Filters**: `GET/POST /api/problems/filters/saved`, `DELETE /api/problems/filters/saved/:filterId`
- **Analytics**: `GET /api/analytics/overview`, `GET /api/analytics/categories`, `GET /api/analytics/trends`, `GET /api/analytics/resolution`, `GET /api/analytics/recurring`
- **Team**: `GET /api/team`, `POST /api/team`, `PATCH /api/team/:id`, `DELETE /api/team/:id`
- **Notifications**: `GET /api/notifications`, `PATCH /api/notifications/:id/read`, `PATCH /api/notifications/read-all`
- **Reports**: `GET /api/reports/summary`, `GET /api/reports/csv`, `GET /api/reports/pdf`
- **Settings & Backups**: `GET/PATCH /api/settings`, `GET/PATCH /api/settings/sla`, `GET/POST/PATCH /api/settings/categories`, `GET/POST /api/settings/backups`

---

## Security Considerations

- **Password Hashing**: `bcrypt` with cost factor 12 in development/production (4 in test).
- **Session Management**: `httpOnly`, `sameSite: 'lax'` cookies backed by SQLite; `req.session.regenerate()` on login and setup prevents session fixation.
- **CSRF Protection**: Per-session random 256-bit token verified via `crypto.timingSafeEqual` on all authenticated state-changing requests.
- **Input & Query Safety**: Zod schemas validate request params, query parameters, and JSON bodies; all SQL queries use parameterized statements via `better-sqlite3`.
- **Upload Safety**: Uploads are buffered in memory, checked for extension/MIME alignment, verified by file magic bytes (and binary/executable header rejection for text/CSV), stored with UUID filenames outside `public/`, and served only to authenticated users with `X-Content-Type-Options: nosniff` and `Content-Disposition: attachment`.
- **XSS & Headers**: Helmet enforces strict Content Security Policy (`script-src 'self'`) and all client-side HTML rendering escapes dynamic values.

---

## Limitations

- Single-node SQLite database: suitable for a 12-person operations team and moderate concurrency, not intended for multi-region horizontal write scaling.
- In-app notifications are delivered via Socket.IO and persisted in SQLite; external email/SMS/Slack delivery is intentionally excluded to avoid external credential dependencies.
- Duplicate detection uses deterministic normalized token matching rather than semantic embeddings, which is fast and transparent but will not match completely disjoint synonyms without shared terms.

---

## Deployment Instructions

1. Provision a Linux/Windows host or container with Node.js 20+ and persistent storage for `database/` and `uploads/`.
2. Set `NODE_ENV=production`, a strong random `SESSION_SECRET`, `COOKIE_SECURE=true` (when behind TLS), and `TRUST_PROXY=true` (if behind Nginx/Caddy/ALB).
3. Run `npm ci --omit=dev` and manage the process with `systemd` or `pm2` (`node server.js`).
4. Place a TLS-terminating reverse proxy (e.g., Nginx) in front of port `3000` with WebSocket upgrade support enabled for Socket.IO (`/socket.io/`).
5. Schedule periodic backups via cron running `npm run backup` and replicate `database/backups/` off-host.

---

## One Improvement for Another Day

Add scheduled automated weekly digest PDF/CSV generation with optional webhook/SMTP dispatch so operations leads receive an executive summary every Monday morning without needing to log in to export it manually.
