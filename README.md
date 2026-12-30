> **This app is 100% vibe coded and has many vulnerabilities.**
> **USE AT YOUR OWN RISK**

# AssoPOS

Self-hosted, single-tenant point-of-sale system for bars and restaurants. React frontend, Express API backend, PostgreSQL database — one installation, one venue, one database, all services on a single Docker Compose host. Nginx serves plain HTTP on :80 and HTTPS on :443 with a self-signed certificate, enabling the offline service-worker shell on trusted devices.

This is the **self-hosted single-tenant** build of the codebase. The schema still carries `tenantId` columns from the shared codebase, but single-tenant middleware pins every request to tenant 1 — there is no company/tenant login, no subdomain routing, and no per-tenant data separation in this deployment. (The multi-tenant cloud deployment of the same codebase is a separate project.)

---

## Table of Contents

- [Features](#features)
- [Architecture](#architecture)
- [Single-Tenant](#single-tenant)
- [Tech Stack](#tech-stack)
- [Prerequisites](#prerequisites)
- [Deployment](#deployment)
- [Configuration](#configuration)
- [Usage](#usage)
- [API Overview](#api-overview)
- [Project Structure](#project-structure)
- [Development](#development)
- [Upgrading](#upgrading)
- [Troubleshooting](#troubleshooting)
- [License](#license)

---

## Features

### Point of Sale

- **Product grid** with category tabs, favourites, and colour-coded buttons
- **Drag-and-drop layout editor** for arranging product buttons per till, with shared layout templates
- **Order panel** with quantity adjustment, tax calculation, tips, and discounts
- **Multiple payment methods** (cash, card), with split payments
- **Idempotent payment processing** with atomic stock decrement and session cleanup

### Tab and Table Management

- **Open tabs** -- create, load, save, close, and transfer items between tabs
- **Rooms and tables** -- visual drag-drop table layout editor with status tracking, capacity, and a background image per room

### Inventory and Stock

- **Stock items** with purchasing units, standard cost tracking, and precision to 6 decimal places
- **Consumption recipes** linking product variants to stock ingredients
- **Manual adjustments** with reason tracking
- **Itemised consumption reports** with per-ingredient totals

### Receipts and Fiscal Compliance

- **Full receipt lifecycle**: draft, issued, voided, emailed
- **Sequential receipt numbering** with configurable prefix and year-based sequences
- **PDF generation** via headless Chromium with Handlebars templates
- **Email delivery** with queued processing, retry logic, and status tracking
- **Complete audit trail** for every receipt action

### Profitability Analytics

- **Cost management** -- ingredient cost tracking with history
- **Margin analysis** by category, product, and daily trend
- **Variance reports** comparing theoretical vs. actual cost
- **Inventory counts** with full, partial, and spot count support
- **Profit dashboard** with KPIs, comparison, and period analysis

### Business Operations

- **Daily closings** with end-of-day financial summaries (manual or automatic)
- **Business hours** -- configurable start time, midnight-crossing support, auto-close via cron
- **Customer management** with name, email, VAT number, and address book
- **Feature toggles** -- tables, tabs, invoices, customers, inventory and more can be turned on/off in settings

### Analytics

- **Sales trends** with hourly breakdown and date comparison
- **Top performers** and product performance metrics
- **Dashboard** with live sales feed, till status, and total sales ticker

### Security

- JWT authentication with token revocation (logout / revoke-all blacklist live tokens)
- Role-based access control (Admin / Cashier)
- Helmet security headers, rate limiting, and OWASP-compliant error handling
- Input validation with Zod, sanitisation with DOMPurify, bcrypt password hashing
- Correlation IDs on every request, structured logging with Winston

### Internationalisation

- English and Italian translations
- Auto-detection from browser language with manual switcher

### Additional

- **Virtual on-screen keyboard** for touchscreen devices
- **Fullscreen mode** for kiosk deployments
- **Offline shell** -- a service worker precaches the app shell so terminals keep working through LAN outages (requires the HTTPS origin to be trusted on the device)
- **Legacy browser support** (Chrome 77+, Firefox 68+, Android 10+)

---

## Architecture

All services run on one host via Docker Compose:

```
              http://<host>   /   https://<host>  (self-signed cert)
                              |
                   assopos_nginx (:80, :443)
                   TLS, security headers, rate limiting
                   /                \
                  v                  v
   assopos_frontend (:3000)      /api → assopos_backend (:3001)
   React SPA (static            Express API + Prisma ORM
   files served by nginx)       + headless Chromium for PDFs
                                     |
                                     v
                          assopos_backend_db (PostgreSQL 15)

   assopos_mailhog       Mock SMTP for development (internal network only)
   assopos_mega_sidecar  Offsite backup API wrapping mega-cmd
```

### Container Names

| Container | Image | Purpose |
|-----------|-------|---------|
| `assopos_nginx` | Custom build (nginx:alpine + openssl) | Reverse proxy, static assets, TLS, security headers, rate limiting |
| `assopos_frontend` | Custom build | React SPA served by Nginx |
| `assopos_backend` | Custom build | Express REST API with Prisma ORM |
| `assopos_backend_db` | `postgres:15` | PostgreSQL database |
| `assopos_mailhog` | `mailhog/mailhog:v1.0.1` | Mock SMTP for development (internal only) |
| `assopos_mega_sidecar` | Custom build | Offsite backups to Mega via mega-cmd |

---

## Single-Tenant

- **One venue per installation**: the login screen asks for staff credentials only — username + password, or a per-user 4-6 digit PIN when PIN login mode is enabled in settings.
- The schema still carries `tenantId` columns (shared codebase with the cloud version); single-tenant middleware pins every request to tenant 1. There is no subdomain or `Host`-header tenant routing in this build.
- `CLOUD_MODE` / `TENANT_SLUG` variables exist in `.env.example` for the cloud deployment of the same codebase — leave them unset here.
- In this build the admin panel's database backup download/restore surface is **enabled** (cloud mode gates it behind a 501 instead).

---

## Tech Stack

| Layer | Technology |
|-------|-----------|
| **Frontend** | React 18, TypeScript, Vite 6, Tailwind CSS 3 |
| **Backend** | Express 4, TypeScript, Prisma 5, Node.js 20 |
| **Database** | PostgreSQL 15 |
| **PDF Generation** | Puppeteer (system Chromium in Alpine) |
| **Email** | Nodemailer |
| **Reverse Proxy / SSL** | Nginx (self-signed TLS on :443) |
| **State Management** | React Context API |
| **i18n** | i18next with lazy-loaded JSON namespaces |
| **Containerisation** | Docker Compose |

---

## Prerequisites

- **Linux** (tested on Debian/Ubuntu; installer supports Fedora, Arch, openSUSE, Alpine)
- **Docker** 20.10+
- **Docker Compose** v2.0+
- **10 GB** minimum free disk space

---

## Deployment

Single-host, all-in-one:

```bash
sudo ./install.sh                 # automated
# or manual:
cp .env.example .env              # then set URL, NGINX_PORT, JWT_SECRET, POSTGRES_PASSWORD
docker compose up -d --build
```

`docker-compose.db.yml`, `docker-compose.backend.yml` and `docker-compose.frontend.yml` are split-deployment variants for the multi-tenant cloud build of this codebase — they are not used in this self-hosted deployment.

### First Access

- **URL**: `http://<host>` (the `URL` value from `.env`); HTTPS on `:443` with the self-signed certificate
- **Admin credentials**: seeding requires `SEED_ADMIN_PASSWORD` in the environment (no committed default — the seed refuses to run without it); log in as `admin` with that password
- Change the admin password immediately after first login
- **Trusting HTTPS / enabling offline**: download the certificate at `https://<host>/assopos-local.crt` and install it as a trusted CA on each device. Browsers refuse to register the service worker on an untrusted (cert-error) origin, so offline mode needs this one-time per-device step

---

## Configuration

All configuration is managed through a single `.env` file in the project root. Copy `.env.example` to get started.

### Core Variables

| Variable | Default | Description |
|----------|---------|-------------|
| `URL` | `http://localhost` | Application URL (LAN IP, domain, or localhost) |
| `NGINX_PORT` | `80` | Port exposed by Nginx |
| `JWT_SECRET` | -- | Secret for JWT signing (generate with `openssl rand -hex 64`) |
| `NODE_ENV` | `production` | `development` (detailed errors) or `production` (generic errors) |
| `POSTGRES_USER` | `assopos_user` | Database user |
| `POSTGRES_PASSWORD` | -- | Database password (required — compose fails without it) |
| `POSTGRES_DB` | `assopos` | Database name |
| `TZ` | `Europe/Rome` | Container local timezone (receipt/email timestamps, analytics bucketing) |

`CLOUD_MODE` / `TENANT_SLUG` / `TENANT_DOMAIN_SUFFIX` in `.env.example` apply to the cloud build of this codebase; leave them unset here.

### Application Settings (Admin Panel)

The following are configured from the **Settings** page inside the application, not from `.env`:

| Setting | Description |
|---------|-------------|
| Tax mode | Inclusive, exclusive, or none |
| Default tax rate | Applied to new products |
| Business day end hour | When the business day rolls over (default 06:00) |
| Auto-close | Automatically close the business day at the configured hour |
| Receipt prefix and numbering | Customisable receipt number format |
| Email (SMTP) | SMTP host, port, credentials, from address |
| Business information | Name, address, VAT number, logo |
| Feature toggles | Enable/disable tables, tabs, invoices, customers, inventory, etc. |
| Staff login mode | Password or PIN at the login screen |

### Development Port Exposure

The override ships as `docker-compose.override.yml.example` (it exposes db `:5432` and frontend `:3000`). Copy it to `docker-compose.override.yml` to enable it — Docker Compose then auto-merges it into every command. To keep production ports closed, either never create the file, or bypass it explicitly:

```bash
# Option 1: Remove the override file
rm docker-compose.override.yml

# Option 2: Explicitly use only the base file
docker compose -f docker-compose.yml up -d
```

---

## Usage

### Daily Operations

1. **Log in** with your staff username and password (or PIN).
2. **Select a till** (terminal) if prompted.
3. **Take orders** by tapping product buttons on the grid, adjusting quantities in the order panel.
4. **Open a tab** to hold an order for later, or assign it to a table.
5. **Process payment** with cash or card. Optionally issue a receipt.
6. **End the day** by running a daily closing from the admin panel.

### Admin Panel

Admin users can toggle the admin panel from the main POS screen. It provides access to:

- Dashboard with live sales
- Product, category, and stock item management
- User and till management
- Transaction history with void capability
- Receipt management and email queue
- Analytics and profit reports
- Cost management, inventory counts, and variance reports
- Daily closing summaries
- Customer management
- Business settings (tax, hours, receipts, email, business info, feature toggles)
- Database backup download/restore (enabled in this self-hosted build)

---

## API Overview

All API routes are served under `/api` and require JWT authentication unless noted.

### Authentication

| Method | Endpoint | Auth | Description |
|--------|----------|------|-------------|
| `POST` | `/api/users/login` | Public | Login, returns JWT |
| `POST` | `/api/users/auth/logout` | Token | Logout, revokes token |
| `POST` | `/api/users/auth/revoke-all` | Admin | Revoke all tokens for a user |

### Core Resources

| Resource | Endpoints | Description |
|----------|-----------|-------------|
| Products | `GET/POST /api/products`, `GET/PUT/DELETE /api/products/:id` | Product catalogue with variants |
| Categories | `GET/POST /api/categories`, `GET/PUT/DELETE /api/categories/:id` | Product categories |
| Transactions | `POST /api/transactions/process-payment`, `GET /api/transactions`, `POST /:id/void` | Atomic payment processing |
| Tabs | `CRUD /api/tabs` | Open tab management |
| Tills | `CRUD /api/tills` | POS terminal management |
| Tables | `CRUD /api/tables`, `CRUD /api/rooms` | Room and table management |
| Users | `CRUD /api/users` | User management (Admin for create/delete) |

### Inventory and Stock

| Resource | Endpoints | Description |
|----------|-----------|-------------|
| Stock Items | `CRUD /api/stock-items` | Inventory items and ingredients |
| Stock Adjustments | `GET/POST /api/stock-adjustments` | Manual stock adjustments |
| Consumption Reports | `GET /api/consumption-reports/itemised` | Consumption analytics |

### Receipts

| Resource | Endpoints | Description |
|----------|-----------|-------------|
| Receipts | `CRUD /api/receipts`, `POST /:id/issue`, `POST /:id/void` | Full receipt lifecycle |
| PDF | `GET /api/receipts/:id/pdf`, `GET .../download` | PDF generation and download |
| Email | `POST /api/receipts/:id/email`, `POST .../resend-email` | Email delivery |
| Audit | `GET /api/receipts/audit`, `GET /api/receipts/:id/audit` | Audit trail |

### Analytics and Profitability

| Resource | Endpoints | Description |
|----------|-----------|-------------|
| Analytics | `GET /api/analytics/product-performance`, `hourly-sales`, `top-performers`, `compare`, `profit-dashboard` | Sales analytics |
| Cost Management | `GET/POST /api/cost-management/ingredients`, `variants/:id/cost`, `variance-reports` | Cost tracking and variance |
| Daily Closings | `GET/POST /api/daily-closings` | End-of-day summaries |

### Settings and Configuration

| Resource | Endpoints | Description |
|----------|-----------|-------------|
| Tax Rates | `CRUD /api/tax-rates` | Configurable tax rates |
| Customers | `CRUD /api/customers` | Customer management |
| Layouts | `GET/PUT /api/layouts/till/:tillId/category/:categoryId`, `CRUD /api/layouts/shared` | Per-till and shared layouts |
| Settings | `GET/PUT /api/settings` | Application settings |

### Health and Utility

| Method | Endpoint | Description |
|--------|----------|-------------|
| `GET` | `/health` | Full health check (server + database + memory) |
| `GET` | `/api/health` | API health check |
| `GET` | `/api/version` | Version information |

---

## Project Structure

```
tev2/
├── backend/                    # Express API server
│   ├── Dockerfile              # Multi-stage build (Node 20 Alpine + Chromium)
│   ├── docker-entrypoint.sh    # DB wait, migrations, seed, start
│   ├── prisma/
│   │   ├── schema.prisma       # Database schema (44 models; tenantId columns retained, pinned to tenant 1)
│   │   ├── seed.ts             # Initial data seeding
│   │   └── migrations/         # Prisma migration files
│   ├── src/
│   │   ├── index.ts            # Express app bootstrap
│   │   ├── handlers/           # 27 route modules (mounted by src/router.ts)
│   │   ├── middleware/         # Auth (JWT + revocation), authorization, tenant pinning, rate limiting, uploads, error handling
│   │   ├── services/           # Business logic services (incl. tenantContext)
│   │   ├── tenancy/            # Prisma client extension: tenant scoping (inactive in single-tenant)
│   │   ├── utils/              # Helpers and utilities
│   │   └── types/              # TypeScript type definitions
│   ├── templates/              # Handlebars receipt/invoice/email templates
│   ├── locales/                # Backend i18n translation files
│   └── assets/fonts/           # Fonts for PDF generation
│
├── frontend/                   # React single-page application
│   ├── Dockerfile              # Multi-stage build (Node 20 -> Nginx Alpine)
│   ├── index.tsx               # Entry point with i18n bootstrap
│   ├── App.tsx                 # Root component with providers
│   ├── contexts/               # React Context state management
│   │   ├── AppContext.tsx      # Facade combining all contexts
│   │   ├── SessionContext.tsx  # Auth state, login/logout
│   │   ├── GlobalDataContext.tsx # Products, categories, settings, etc.
│   │   ├── OrderContext.tsx    # Cart/order items
│   │   ├── PaymentContext.tsx  # Payment processing
│   │   ├── UIStateContext.tsx  # Modal state
│   │   ├── TabManagementContext.tsx # Tab operations
│   │   └── ...                 # Toast, table assignment, etc.
│   ├── components/             # ~125 React components
│   │   ├── LoginScreen.tsx     # Staff login with virtual keyboard
│   │   ├── MainPOSInterface.tsx # Main POS screen
│   │   ├── admin/AdminPanel.tsx # Admin sidebar with 15 nav views
│   │   ├── PaymentModal.tsx    # Payment processing
│   │   └── ...                 # Product grid, tabs, tables, analytics, etc.
│   ├── services/               # API service layer (one module per resource)
│   ├── src/                    # Layout editor module, i18n bootstrap, platform console (cloud-only)
│   │   ├── components/layout/  # Drag-and-drop grid layout components (native pointer drag)
│   │   ├── contexts/           # LayoutContext: layout state, edit mode, dirty tracking (exports useLayout)
│   │   └── hooks/              # useViewport
│   └── public/locales/         # Translation JSON files (en/, it/)
│       ├── en/                 # English (common, admin, pos, auth, errors, validation, platform)
│       └── it/                 # Italian (same structure)
│
├── shared/                     # Shared TypeScript types
│   └── types.ts                # Data models used by both frontend and backend
│
├── nginx/                      # Nginx configuration
│   ├── nginx.conf              # Reverse proxy, CORS, security headers, rate limiting, :443 TLS
│   └── docker-entrypoint.sh    # Template variable substitution + self-signed cert generation on boot
│
├── mega-sidecar/               # Offsite backup API wrapping mega-cmd
│
├── scripts/                    # Utility scripts
│   ├── backup.sh               # Database backup
│   ├── restore.sh              # Database restore
│   ├── safe_restore.sh         # Safe restore with validation
│   └── fix_migrations.sh       # Migration repair utility
│
├── docs/                       # Project documentation
├── docker-compose.yml          # All-in-one service definitions (this deployment)
├── docker-compose.db.yml       # DB host only (cloud split deployment — unused here)
├── docker-compose.backend.yml  # Backend VM (cloud split deployment — unused here)
├── docker-compose.frontend.yml # Frontend VM (cloud split deployment — unused here)
├── docker-compose.override.yml.example # Dev port overrides (copy to docker-compose.override.yml to enable)
├── .env.example                # Environment variable template
├── install.sh                  # Automated installation and upgrade script
├── VERSION                     # Current version (1.3.0)
└── package.json                # Monorepo root with workspace config
```

---

## Development

### Running Locally with Docker

```bash
# Start all services
docker compose up -d --build

# Follow logs
docker compose logs -f

# Rebuild a single service
docker compose up -d --build backend
```

### Database Migrations

Schema changes use Prisma migrations exclusively. Never use `db push` or manual SQL.

```bash
# Create a migration (after modifying prisma/schema.prisma)
cd backend
npx prisma migrate dev --name your_migration_name

# Deploy migrations (used in production/Docker)
npx prisma migrate deploy
```

### Accessing the Database

```bash
# From the host (if DB port is exposed via docker-compose.override.yml)
docker exec -it assopos_backend_db psql -U <POSTGRES_USER> <POSTGRES_DB>

# One-off query (Prisma table names are case-sensitive in Postgres — quote them)
docker exec -it assopos_backend_db psql -U <POSTGRES_USER> <POSTGRES_DB> -c 'SELECT id, name FROM "Tenant";'
```

### Useful Commands

```bash
# Stop all services
docker compose down

# Stop and remove all data (fresh start)
docker compose down -v && docker compose up -d --build

# Check container status
docker compose ps

# View backend logs
docker compose logs -f backend

# Restart a single service
docker compose restart backend
```

---

## Upgrading

The `install.sh` script handles upgrades automatically:

```bash
sudo ./install.sh
```

Upgrade process:

1. Detects previous installation (even pre-versioning)
2. Creates a database backup
3. Stops containers
4. Merges new environment variables while preserving existing secrets
5. Rebuilds containers
6. Applies database migrations
7. Validates the upgrade

To restore from the last backup if something goes wrong:

```bash
sudo ./install.sh --restore-backup
```

---

## Troubleshooting

| Problem | Solution |
|---------|----------|
| Containers won't start | `docker compose logs <service>` to check logs |
| Database migration errors | `docker compose exec backend npx prisma migrate status` |
| Blank page on load | Check `URL` and `NGINX_PORT` in `.env` match your access URL |
| CORS errors | Ensure `URL` in `.env` matches the browser address exactly |
| PDF generation fails | Check backend logs; Chromium must be available in the container |
| Port already in use | Change `NGINX_PORT` in `.env` or stop the conflicting service |
| Cannot connect to DB | Verify `db` container is healthy: `docker compose ps` |
| 502 errors after recreating backend/frontend | `docker compose restart nginx` — it caches the upstream container IP |
| Device serves an old app version after a deploy | Hard-refresh once per device; the service worker precaches the shell |
| Browser HTTPS warning | By design (self-signed cert); install `https://<host>/assopos-local.crt` as a CA on the device |

### Fresh Install Reset

```bash
docker compose down -v    # Remove all containers and volumes
docker compose up -d --build  # Rebuild from scratch
```

---

## License

The repository root carries no LICENSE file; `backend/package.json` alone declares MIT for the backend package. No project-wide licence has been declared — contact the maintainer before reusing this code.
