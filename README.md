# TailorFlow

Tailoring business management: customers, measurements, orders, payments, expenses and stock.

**Stack:** React + Tailwind CSS + Framer Motion (frontend), Node.js + Express + Sequelize (backend), PostgreSQL.

## Project structure

- `frontend/` — React + Vite UI. Application code lives in `frontend/src/`; production build is written to `frontend/dist/`.
- `backend/` — Express API, Sequelize models, migrations, routes, tests, and local uploads in `backend/uploads/`.
- Root — install/build/start scripts, `.env.example`, `Dockerfile`, and documentation.

Frontend configuration lives in `frontend/.env.local` (copy `frontend/.env.local.example`). `VITE_API_URL` is the API origin with no trailing `/api`; leave it blank to call the same Express service at `/api`. `VITE_API_PROXY_TARGET` sets the Vite dev proxy target, `VITE_APP_NAME` sets the browser title/description, and `VITE_APP_URL` is the public frontend URL used for canonical/Open Graph metadata. Only `VITE_*` values are exposed to the browser; backend secrets stay in `backend/.env`.

Deployed frontend: `https://tailor-flow-psi.vercel.app/`. On Vercel set `VITE_APP_URL=https://tailor-flow-psi.vercel.app/` and `VITE_API_URL=<backend API origin>` (no trailing `/api`). Because `VITE_*` values are inlined at build time, you must redeploy after changing them. A backend on `localhost:4000` is not reachable from Vercel; expose it publicly first, for example with `cloudflared tunnel --url http://localhost:4000`, then use the printed `https://*.trycloudflare.com` URL. Quick Tunnel URLs are temporary and change whenever the tunnel restarts, so use a permanent host or named tunnel for production. On the deployed backend set `APP_URL=https://tailor-flow-psi.vercel.app`, `NODE_ENV=production`, and `COOKIE_SAMESITE=none`, because the frontend and API are on different sites; the API cookie is Secure in production and CORS only allows the configured `APP_URL`. Add `APP_ALLOWED_ORIGINS=http://localhost:5173` while presenting from localhost too; leave it empty when only the Vercel frontend should be allowed.

## Run locally

1. Install Node 18+ and PostgreSQL, then create the database: `createdb tailorflow`.
2. Copy `.env.example` to `backend/.env` and set `DATABASE_URL` to your PostgreSQL connection string.
3. Run `npm run install:all`.
4. Open two terminals and run `npm run dev:backend` and `npm run dev:frontend`; open http://localhost:5173.

Tables are created automatically for the initial launch. Database changes are also recorded in `schema_migrations`; add future additive SQL migrations in `backend/src/migrations.js`. Migrations run at backend startup. Local development can set `DB_SYNC=true` for initial table creation; the default is `false` and production should keep it off so schema changes come only from reviewed migrations. Back up the database before applying production migrations.

## Email setup

Set `APP_URL` to the public app origin. Email delivery is required in both development and production; nothing is printed to the backend terminal. The backend uses the Brevo HTTPS API when `BREVO_API_KEY` is set (an existing Brevo `SMTP_KEY` is also accepted), otherwise it uses SMTP with `SMTP_HOST`, `SMTP_PORT`, `SMTP_SECURE`, `SMTP_USER` and `SMTP_PASSWORD`. `EMAIL_FROM` must be a sender verified in Brevo and may be written as `Name <email>`. Brevo rejects both API and SMTP requests from unrecognised IPs, so add the public IP of the server running the app in Brevo under **Security > Authorised IPs**; the backend error names the exact blocked IP when Brevo rejects a request. Verification codes expire after 10 minutes; reset links expire after one hour.

Run `npm --prefix backend run email:check` after configuring email. It sends a test message to the configured sender and reports the exact IP to authorize if Brevo blocks the request. Signup stores the code before delivery, so once the IP is authorized the **Resend code** button on the verification screen sends a fresh code without creating another account.

Registration creates the business owner. Production always requires email verification before sign-in. Local development also requires verification by default; set `REQUIRE_EMAIL_VERIFICATION=false` to skip it locally. New owners receive a 6-digit code by email and must enter it before signing in. If delivery fails, the account is still created and the verification screen offers **Resend code**, so a temporary Brevo problem does not force the user to sign up again. The owner can create staff accounts from **Staff**; staff accounts belong to that owner’s business and share its scoped customer/order workspace. Set an initial password and deliver it to staff securely.

## WhatsApp order notifications

When an order is created, TailorFlow sends the customer a WhatsApp message with the garments and the agreed delivery date. If money is still owed, the remaining balance (total minus payments) is included; if the order is fully paid, the message omits the balance entirely. The message uses the Meta WhatsApp Cloud API and an approved template, so the customer must have opted in to receive WhatsApp messages and their saved phone number must include the correct country code (local numbers are prefixed with `WHATSAPP_DEFAULT_COUNTRY_CODE`).

In Meta Business Manager, create a WhatsApp Business number, get its Phone Number ID and a temporary/long-lived access token, then create and approve both templates below with the language in `WHATSAPP_TEMPLATE_LANGUAGE`:

`order_confirmation` (or `WHATSAPP_TEMPLATE_NAME`) for orders with a balance:

> Hi {{1}}, your order {{2}} is confirmed. Garments: {{3}}. Balance: {{4}}. Delivery date: {{5}}.

`order_paid_confirmation` (or `WHATSAPP_PAID_TEMPLATE_NAME`) for fully paid orders:

> Hi {{1}}, your order {{2}} is confirmed. Garments: {{3}}. Delivery date: {{4}}.

Set `WHATSAPP_ACCESS_TOKEN` and `WHATSAPP_PHONE_NUMBER_ID` in `backend/.env`. Without them, development prints the message to the backend terminal; production logs that delivery is not configured. Delivery is fire-and-forget: a provider failure, missing phone number or missing credentials never blocks or rolls back the order. There is no retry queue yet, so failed messages must be resent manually.

Lifecycle messages use the same Cloud API. Approve these templates with the language in `WHATSAPP_TEMPLATE_LANGUAGE` and set the matching env var; while a name is blank that message is skipped and development prints a preview:

- `WHATSAPP_FITTING_TEMPLATE_NAME` — `Hi {{1}}, order {{2}} is ready for fitting. Delivery date: {{3}}.` (sent when a garment moves to Fitting).
- `WHATSAPP_READY_TEMPLATE_NAME` — `Hi {{1}}, order {{2}} is ready for collection. Balance: {{3}}. Delivery date: {{4}}.` (sent when a garment moves to Ready).
- `WHATSAPP_DELIVERED_TEMPLATE_NAME` — `Hi {{1}}, order {{2}} has been delivered. Thank you for choosing TailorFlow.` (sent when the whole order is delivered).

`WHATSAPP_BALANCE_TEMPLATE_NAME` uses `Hi {{1}}, order {{2}} still has a balance of {{3}}. Delivery date: {{4}}.` and powers the **Remind by WhatsApp** button on an order and **Remind unpaid customers** on the dashboard; the dashboard sends at most 20 reminders per click. `WHATSAPP_DUE_SOON_TEMPLATE_NAME` uses `Hi {{1}}, order {{2}} is due on {{3}}. Balance: {{4}}.`. A background pass runs every six hours (`WHATSAPP_REMINDER_INTERVAL_MS`, minimum one hour) and messages open orders due within `WHATSAPP_DUE_WINDOW_DAYS` (default 7); each order and due date is messaged only once, and `WHATSAPP_REMINDERS_ENABLED=false` turns the pass off.

## Measurement design images

When taking measurements, the tailor can attach up to three JPEG, PNG or WebP images (2 MB each) to that measurement version. Images are stored on disk under `UPLOAD_DIR` (default `backend/uploads`) and are only downloadable through authenticated, business-scoped routes. Saved images can be viewed or removed from the customer’s measurement history. Point `UPLOAD_DIR` at a persistent volume in production; local uploads are ignored by Git.

## Security notes

The backend validates every write with strict Zod schemas regardless of frontend checks: real calendar dates, phone/WhatsApp numbers, payment and inventory amounts, passwords (letter + number, common-password denylist, bcrypt's 72-byte limit), measurement values, and bounded date ranges for the calendar. Query strings and uploaded image counts are bounded too. Search terms escape SQL `LIKE` wildcards, all queries use Sequelize with scoped `businessId` filters, raw SQL is limited to static statements, and upload filenames are generated server-side.

Sessions use HS256 JWTs with issuer/audience claims, an access-token type, a 24-hour lifetime (`SESSION_TTL_MS`), no hardcoded fallback secret, and a backend-side token version rotated on logout and password reset. Verification and reset tokens are purpose-bound, single-use, and stored as HMAC hashes; six-digit codes are compared in constant time, and reset tokens travel in a URL fragment instead of a query string. Email failures never reveal provider details to clients, and an unverified account gets the same sign-in error as a bad password. Failed sign-ins are limited per IP and email plus a per-IP auth ceiling; manual WhatsApp reminders have their own hourly limit, and other API routes use a separate limit. Authenticated responses are `no-store`, state-changing requests with a cookie require a matching `Origin`, and security-relevant events are written to the audit log.

Production requires `NODE_ENV=production`, a strong random `JWT_SECRET`, an HTTPS `APP_URL`, and database TLS with certificate verification (set `DATABASE_SSL_CA` if you use a private CA). A missing or weak secret, invalid `APP_URL`, `TRUST_PROXY` outside 0–5, or `SESSION_TTL_MS` outside 5 minutes–7 days stops startup. Request bodies are capped at 16 KB for auth, 64 KB for other JSON, and 10 MB for image uploads; URLs are capped at 4 KB with at most 20 query parameters, and the HTTP server applies request/header/keep-alive timeouts. Local development generates an ephemeral secret when `JWT_SECRET` is unset, so sessions are invalidated on restart.

## Aiven PostgreSQL setup

Download the project CA certificate from the Aiven service overview and save it as `backend/certs/aiven-ca.pem`. Set `DATABASE_SSL=true` and `DATABASE_SSL_CA=certs/aiven-ca.pem`; keep `sslmode` out of `DATABASE_URL` so the Node client uses the configured CA instead of overriding it.

For a fresh database, run the backend once with `DB_SYNC=true` to create base tables, then set `DB_SYNC=false` permanently. Migrations are tracked in `schema_migrations` and run automatically on startup; reruns only apply migrations that have not been recorded. The backend resolves IPv4 first and retries the initial database connection five times, because Aiven connections can be slow to establish; if the database is unreachable during a request, the API returns 503 instead of a generic 500. For small Aiven plans, keep `DB_POOL_MAX` low (default 3), use PgBouncer/pooler URLs when running multiple app instances, and keep `DB_STATEMENT_TIMEOUT_MS`/`DB_IDLE_TX_TIMEOUT_MS` enabled to shed runaway or idle transactions before they exhaust service memory.

## Deployment (single service)

`npm run install:all && npm run build && npm start` serves the API and built site from one Express process. Or use the included `Dockerfile`.

Set `NODE_ENV=production`, a random `JWT_SECRET` of at least 32 characters (see security notes), `DATABASE_URL`, an HTTPS `APP_URL`, `DB_SYNC=false`, SMTP settings, WhatsApp settings if order notifications are enabled, `DATABASE_SSL=true` with `DATABASE_SSL_CA` if needed, `UPLOAD_DIR` on a persistent volume, and `TRUST_PROXY` to the exact number of trusted proxy hops (0–5). Review `SESSION_TTL_MS`, `AUTH_RATE_LIMIT`, `AUTH_IP_RATE_LIMIT` and `WHATSAPP_NOTIFICATION_LIMIT` for your traffic. Serve over HTTPS (login cookies are secure in production).

## Tests

Run the backend unit suite with `npm --prefix backend test`. It uses Node’s built-in test runner and needs no separate test framework.

## Features

- One owner account per business, email verification, password reset, and owner-managed staff accounts.
- Customers, search, archive/restore, and male/female measurement templates with immutable dated versions and up to three design images per version.
- Orders with multiple garments, due dates, payments, production stages, and printable receipts (browser **Print / Save PDF**), with optional WhatsApp order confirmations.
- Month calendar for order due dates, expense tracking, and inventory with reorder thresholds.
- Dashboard insights with 6- and 12-month charts for transactions, expenses, orders, and customers gained.
- Tenant-scoped records, password hashing, httpOnly cookie sessions, input validation, rate-limited auth, security headers, cross-site write blocking, and audit log.

## Before collecting customer information

The Privacy and Terms pages are included in the app. They are launch drafts: replace the operator identity and contact placeholders, confirm retention/deletion and hosting details, and have the terms checked for the jurisdictions where you operate before collecting customer details.
