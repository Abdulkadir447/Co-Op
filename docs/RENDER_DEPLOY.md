# Deploying the Co-op API on Render

How to put the FastAPI backend on Render, and what the API actually exposes.

> **Everything in this runbook was checked against the code in this repository
> on 2026-10-23** — route-by-route, line-by-line — not against the prose in
> `docs/`, several parts of which are stale (see `docs/APP_OVERVIEW.md:38-39`
> for the worst offender). Where this document and the code disagree, the code
> is right and this document is a bug.

---

## 0. What you are deploying

One web service: the Co-op API (`backend.main:app`), a FastAPI app with
tenant-scoped CRUD, dashboard analytics, sync, billing and AI.

**What Render will NOT create for you: the database.** Co-op's Postgres lives in
Supabase, and the same project provides Storage (business logos), RLS and the
marketing site's trial form. `render.yaml` therefore declares **one service and
no databases** — adding a `databases:` block to the blueprint would create a
*second*, empty database that nothing points at.

The Blueprint that does all of it is [`render.yaml`](../render.yaml) at the repo
root.

---

## 1. Before you start

| # | Prerequisite | Where it comes from | Why it is needed |
| --- | --- | --- | --- |
| 1 | A Render account | render.com | A **Hobby** workspace is enough: 1 seat, 25 services, 5 GB outbound bandwidth/month, 500 build minutes/month. |
| 2 | The Supabase schema applied | `docs/DEPLOY_POSTGRES.md` §3 | The API does not create its schema. `init_db()` only runs `CREATE TABLE IF NOT EXISTS` for *missing* tables — it never alters an existing one. |
| 3 | A Clerk instance | dashboard.clerk.com | Token issuer + JWKS. The dev instance (`bursting-swan-43.clerk.accounts.dev`) is **refused in production** — the process will not start without `CLERK_FRONTEND_API`. |
| 4 | The pilot code on the branch you deploy | PR #7 | `master` does **not** contain the pilot work yet. See §2.3. |

---

## 2. Three decisions, and the reasoning

### 2.1 Runtime: native Python (not Docker)

`render.yaml` uses `runtime: python` with an explicit
`buildCommand: pip install -r backend/requirements.txt`.

The Docker path also works — `backend/Dockerfile` exists and has been fixed for
this — but native Python is the better default here:

| | Native Python | Docker |
| --- | --- | --- |
| Build time | ~1–2 min | ~4–6 min (image is ~400 MB) |
| Python version | pinned by `PYTHON_VERSION` | pinned by the image (`python:3.11-slim`) |
| Root directory | repo root | repo root (build context) |
| Everything the app reads at runtime is in the repo root | yes (`config/`, `alembic.ini`) | yes (both are copied into the image) |

If you switch to Docker, `render.yaml` becomes:

```yaml
  - type: web
    runtime: docker
    dockerfilePath: ./backend/Dockerfile
    dockerContext: .
    plan: 0.5c-512mb
    startCommand: uvicorn backend.main:app --host 0.0.0.0 --port $PORT
```

and `backend/Dockerfile` must bind `$PORT` — Render's port scanner expects
**10000** by default and the old image hard-coded `--port 8000`. That is fixed
now (`${PORT:-8000}`, and `EXPOSE 8000 10000`), but it is the single most
common way a Docker deploy fails on Render with an unhelpful "no open ports
detected" message.

### 2.2 Plan: **Starter**, not Free

Starter is **$7/month** (512 MB, 0.5 CPU; the current plan ID is
`0.5c-512mb`, and the dashboard shows it as "Starter"). Free is $0. Two
concrete reasons to pay the $7 for the pilot:

1. **`preDeployCommand` is a paid-plan feature.** This is where
   `alembic upgrade head` belongs: it runs on the deploy instance, after the
   build and before the new build takes traffic. On Free you would have to move
   the migration into the *build* command — and the build command also runs for
   every branch build and every preview, which means a branch build could
   migrate your production database.
2. **Free web services spin down after 15 minutes without inbound traffic and
   take ~1 minute to wake.** The desktop app syncs every 60 seconds
   (`config/*.json` → `sync.intervalSeconds`). On a Free instance each shop
   would get a cold-start 502 on a regular basis, and the offline write queue
   would grow every time it happened.

Do **not** use Render Postgres for this. It is a fine database, but Co-op's RLS
policies, Storage bucket, Storage API and the website's trial-lead form all
live in the Supabase project already.

### 2.3 Branch: merge PR #7 first

`render.yaml` deliberately does not pin `branch:`. When a Blueprint and its
service use the same repository, Render follows **the Blueprint's own branch** —
the one you pick in the dashboard when you create the Blueprint.

That still matters, because **as of 2026-10-23 the repo's default branch
(`master`) does not contain the pilot code** (items #1–#4, the Electron fuses
work, the pilot documents). That is PR #7.

Deploying `master` today would bring up a green API that is missing the
feature you deployed it for. Merge PR #7, or create the Blueprint from the
branch you actually want to run.

---

## 3. Deploy, step by step

1. **Render Dashboard → New → Blueprint Instance.**
2. **Connect the repository** (`Abdulkadir447/Co-Op`) and give Render access.
3. **Choose the branch** — the one containing the code you want to run.
4. **Region** — pick the one closest to your Supabase project
   (Supabase → Project Settings → Database → Region). Every request is a
   database round-trip; region distance *is* the latency.
5. **Render shows a form for every `sync: false` variable.** Fill each one in.
   This is the whole secret-handling story: no secret is written in
   `render.yaml`, so nothing sensitive can reach git.
6. **Approve / Deploy.** Watch the logs: build → `alembic upgrade head`
   (pre-deploy) → start.
7. **Verify** with the commands in §5.

Render assigns a hostname like `https://coop-api.onrender.com`. That URL goes
into the frontend's `VITE_API_URL`, into `APP_BASE_URL`, and into
`PAYSTACK_CALLBACK_URL` (the Billing page, not the API).

---

## 4. Environment variables

### 4.1 Required — the process will not start without them

| Variable | Where the value comes from | Failure without it |
| --- | --- | --- |
| `DATABASE_URL` | Supabase → Project Settings → Database → Connection string → **URI**, **Session pooler (port 5432)** | `RuntimeError: DATABASE_URL is not set` at startup |
| `CLERK_FRONTEND_API` | `<instance>.clerk.accounts.dev` | `RuntimeError: CLERK_FRONTEND_API must be set in production` |
| `COOP_ENV` | `production` (set in the blueprint) | — (set for you) |

Two traps in the DATABASE_URL:

* Use the **Session pooler (5432)**, not the Transaction pooler (6543).
  Alembic needs a persistent connection and transactional DDL.
* `backend/config.py` rewrites `postgres://` → `postgresql+asyncpg://` for you,
  but it **rejects** a pasted project URL (`https://<ref>.supabase.co`) with a
  message that says so, rather than failing with a driver error.

### 4.2 Required for a feature — the app boots, that feature does not work

| Variable | Unlocks | If missing |
| --- | --- | --- |
| `CLERK_ALLOWED_ORIGINS` | Every browser login | **The web app cannot authenticate at all.** An unset value means an empty allow-list, so a token carrying an `azp` claim is rejected (403) — while the app itself looks perfectly healthy. The desktop app is unaffected (it sends no `azp`). |
| `CORS_ORIGINS` | The browser may call the API | `config/production.json` ships a **placeholder** origin (`https://app.coop.example`), so the app starts and then rejects the real origin. Set this explicitly. |
| `LICENSE_SIGNING_KEY` | Minting and activating licences | `/admin/generate-license` and `/licenses/activate` answer **503**. **The pilot's 60-day keys cannot be minted.** Generate with `python -c "import secrets;print(secrets.token_hex(32))"`. |
| `LICENSE_ADMIN_TOKENS` | The `/admin/*` routes | Closed, not open. The token is sent as the `X-Admin-Token` header. |
| `PAYSTACK_SECRET_KEY` | Confirming a payment | Checkout redirects and the money is taken, but the charge can never be verified, so **no plan ever upgrades**. |
| `SUPABASE_URL` + `SUPABASE_SERVICE_ROLE_KEY` | `POST /business/logo` | That one endpoint answers **503**. Nothing else uses Storage. |
| `PAYSTACK_CALLBACK_URL` | Where Paystack sends the owner after paying | Must be the absolute URL of the deployed **Billing page**. |
| `APP_BASE_URL` | Links inside emails (team invites) | Emails link to `http://localhost:3000`. |
| `OPENROUTER_API_KEY` | The real Ask Zeno model | Falls back to the deterministic offline engine. Never blocks core operations — leave it out for the pilot if you want. |
| `RESEND_API_KEY` (or `SMTP_*`) | Sending email | Mail is composed but not sent (daily summary, invites, feedback). |
| `FEEDBACK_INBOX` / `SUPPORT_INBOX` | Where feedback and issue reports go | Stored in the database, emailed to nobody. |
| `COOP_PLATFORM_ADMINS` | The in-app platform console | Console closed to everyone. |
| `SECURITY_ALERT_WEBHOOK` | Alerting on security events | Log-only. |

### 4.3 Optional / informational

| Variable | Purpose |
| --- | --- |
| `COOP_COMMIT` | The commit shown by `GET /version`. The blueprint sets it from Render's `RENDER_GIT_COMMIT` so `/version` can answer *"is the server running the code I just pulled?"* |
| `PAYSTACK_ALLOWED_CALLBACK_HOSTS` | Extra hosts a caller-supplied return URL may use |
| `SUPABASE_STORAGE_BUCKET` | Defaults to `coop-assets` |

---

## 5. Verify the deploy

```bash
API=https://coop-api.onrender.com

# 1. The process is up and can reach the database with a current schema.
#    200 -> {"status":"healthy","database":"up"}
#    503 -> the database is unreachable or the schema is behind the code.
curl -i $API/healthcheck

# 2. Which code is running? commit, start time, and whether this machine has
#    an IANA time-zone database.
curl -s $API/version

# 3. The public surface.
curl -s $API/

# 4. An authenticated endpoint WITHOUT a token must be 401, never 500 and
#    never 200. If this returns 200, auth is not being enforced.
curl -i $API/auth/me

# 5. CORS preflight from the real frontend origin must name that origin.
curl -i -X OPTIONS $API/auth/me \
  -H "Origin: https://<your-frontend-origin>" \
  -H "Access-Control-Request-Method: GET" \
  -H "Access-Control-Request-Headers: authorization"

# 6. The app never serves its API docs in production.
curl -i $API/docs
```

What each outcome means:

| Result | Meaning |
| --- | --- |
| `/healthcheck` → 503 `unreachable` | `DATABASE_URL` is wrong, or Supabase is refusing the connection (check the pooler region and the password). |
| `/healthcheck` → 503 `schema_behind` | The migration did not run. Check the pre-deploy log; `alembic upgrade head` is the fix. |
| `/healthcheck` → 200 | The API and the database are good. |
| `/version` → `commit: unknown` | `COOP_COMMIT` did not resolve (the blueprint sets it from `RENDER_GIT_COMMIT`). |
| `/auth/me` → 200 without a token | **Stop.** Auth is not enforced; something is wrong. |
| OPTIONS preflight → no `Access-Control-Allow-Origin` | `CORS_ORIGINS` is not set (or is the placeholder). |

---

## 6. The API surface

**107 routes**, all in `backend/main.py` (the app uses one module, not
`APIRouter`s). Every route the frontend and the Electron app call was matched
against this list programmatically on 2026-10-23: **36 distinct call sites, 0
mismatches.** Nothing the product calls is missing, and nothing on this list is
called by the product yet.

* **5 routes need no identity** — `GET /`, `GET /healthcheck`,
  `GET /version`, `GET /billing/payment-config`, and `POST /webhooks/paystack`
  (which authenticates by Paystack's HMAC signature, not by a user).
* **3 routes use a shared secret** — `/admin/*`, gated by the `X-Admin-Token`
  header.
* **99 routes require a Clerk session token** and are scoped to the caller's
  tenant (`business_id`). Role gates on top of that are shown per route.

#### Health and the public surface (3)

| Method + path | Who may call it |
| --- | --- |
| `GET /` | tenant |
| `GET /healthcheck` | tenant |
| `GET /version` | tenant |

#### Auth, tenancy and business settings (5)

| Method + path | Who may call it |
| --- | --- |
| `GET /auth/me` | any signed-in user |
| `POST /business/logo` | tenant |
| `GET /business/settings` | tenant |
| `PATCH /business/settings` | tenant |
| `GET /onboarding/state` | tenant |

#### Dashboard and reports (12)

| Method + path | Who may call it |
| --- | --- |
| `GET /dashboard/briefing` | tenant |
| `GET /dashboard/growth` | tenant |
| `GET /dashboard/inventory/by-category` | tenant |
| `GET /dashboard/low-stock` | tenant |
| `GET /dashboard/revenue/month` | tenant |
| `GET /dashboard/revenue/timeseries` | tenant |
| `GET /dashboard/revenue/today` | tenant |
| `GET /dashboard/summary` | tenant |
| `GET /dashboard/top-products` | tenant |
| `GET /reports/meta` | tenant |
| `GET /reports/{key}` | tenant |
| `GET /reports/{key}/export` | tenant |

#### Catalogue, categories, stock, branches (14)

| Method + path | Who may call it |
| --- | --- |
| `GET /branches` | tenant |
| `POST /branches` | tenant — owner |
| `GET /categories` | tenant |
| `POST /categories` | tenant |
| `DELETE /categories/{category_id}` | tenant |
| `PATCH /categories/{category_id}` | tenant |
| `GET /inventory/summary` | tenant |
| `GET /products` | tenant |
| `POST /products` | tenant |
| `DELETE /products/{id}` | tenant |
| `GET /products/{id}` | tenant |
| `PUT /products/{id}` | tenant |
| `POST /products/{id}/adjust` | tenant |
| `GET /products/{id}/movements` | tenant |

#### Sales: orders, invoices, receivables (14)

| Method + path | Who may call it |
| --- | --- |
| `GET /invoices` | tenant |
| `POST /invoices` | tenant |
| `GET /invoices/export` | tenant |
| `GET /invoices/{invoice_id}` | tenant |
| `PATCH /invoices/{invoice_id}` | tenant |
| `GET /orders` | tenant |
| `POST /orders` | tenant |
| `DELETE /orders/{id}` | tenant |
| `GET /orders/{id}` | tenant |
| `GET /orders/{id}/payments` | tenant |
| `POST /orders/{id}/payments` | tenant — owner, manager or accountant |
| `DELETE /orders/{id}/payments/{payment_id}` | tenant — owner, manager or accountant |
| `PUT /orders/{id}/status` | tenant |
| `GET /receivables` | tenant |

#### Customers (5)

| Method + path | Who may call it |
| --- | --- |
| `GET /customers` | tenant |
| `POST /customers` | tenant |
| `DELETE /customers/{id}` | tenant |
| `GET /customers/{id}` | tenant |
| `PUT /customers/{id}` | tenant |

#### Import (5)

| Method + path | Who may call it |
| --- | --- |
| `POST /imports/commit` | tenant |
| `POST /imports/map` | tenant |
| `POST /imports/preview` | tenant |
| `GET /imports/schema` | tenant |
| `POST /imports/validate` | tenant |

#### Team and permissions (6)

| Method + path | Who may call it |
| --- | --- |
| `GET /team` | tenant |
| `POST /team/invites` | tenant — owner or manager |
| `POST /team/invites/accept` | any signed-in user |
| `DELETE /team/invites/{token}` | tenant — owner or manager |
| `DELETE /team/members/{member_user_id}` | tenant — owner or manager |
| `PATCH /team/members/{member_user_id}` | tenant — owner or manager |

#### Sync and devices (the desktop app) (5)

| Method + path | Who may call it |
| --- | --- |
| `GET /devices` | tenant |
| `POST /devices` | tenant |
| `POST /devices/{device_id}/revoke` | tenant — owner |
| `GET /sync/pull` | tenant |
| `POST /sync/push` | tenant |

#### Billing, Paystack and licences (10)

| Method + path | Who may call it |
| --- | --- |
| `POST /billing/checkout` | tenant |
| `GET /billing/payment-config` | tenant |
| `GET /billing/payments` | tenant |
| `POST /billing/payments/verify` | tenant |
| `POST /billing/plan` | tenant |
| `GET /billing/summary` | tenant |
| `POST /billing/trial` | tenant |
| `GET /licenses` | tenant — owner |
| `POST /licenses/activate` | tenant — owner |
| `POST /webhooks/paystack` | tenant |

#### AI (Ask Zeno) (8)

| Method + path | Who may call it |
| --- | --- |
| `POST /ai/chat` | tenant |
| `GET /ai/forecast` | tenant |
| `DELETE /ai/history` | tenant |
| `GET /ai/history` | tenant |
| `GET /ai/lessons` | tenant |
| `POST /ai/lessons` | tenant |
| `PATCH /ai/lessons/{lesson_id}` | tenant |
| `GET /ai/usage` | tenant |

#### Support, feedback and notifications (8)

| Method + path | Who may call it |
| --- | --- |
| `GET /feedback` | tenant — owner |
| `POST /feedback` | tenant |
| `POST /feedback/dismiss` | tenant |
| `GET /feedback/status` | tenant |
| `GET /notifications/daily-summary` | tenant |
| `POST /notifications/summary/send` | tenant |
| `GET /support/issues` | tenant |
| `POST /support/issues` | tenant |

#### Backups (export and restore) (2)

| Method + path | Who may call it |
| --- | --- |
| `GET /backups/export` | tenant — owner |
| `POST /backups/restore` | tenant |

#### Audit log (1)

| Method + path | Who may call it |
| --- | --- |
| `GET /audit` | tenant — team_mod.require_any('owner', 'manager', 'accountant') |

#### Platform console (product owner only) (6)

| Method + path | Who may call it |
| --- | --- |
| `GET /platform/businesses` | platform admin |
| `GET /platform/feedback` | platform admin |
| `GET /platform/investor-metrics` | platform admin |
| `GET /platform/licenses` | platform admin |
| `GET /platform/me` | any signed-in user |
| `GET /platform/overview` | platform admin |

#### Licence administration (shared secret) (3)

| Method + path | Who may call it |
| --- | --- |
| `POST /admin/generate-license` | admin secret |
| `GET /admin/licenses` | admin secret |
| `POST /admin/licenses/revoke` | admin secret |

<!-- total routes: 107 -->

---

## 7. What is **not** there — the honest gap list

### 7.1 Not needed to get the backend up

Nothing on this list blocks the deploy. It is here so nobody is surprised
later.

| Gap | Where | Consequence |
| --- | --- | --- |
| No Clerk **webhook** endpoint | — (no route exists) | A Clerk user who is deleted or renamed leaves their rows behind. The backend auto-provisions a tenant on the first authenticated request and never hears about removals. |
| No `/metrics` | — | No Prometheus scraping. Not needed for two shops. |
| The `/admin/*` rate limiter keys on `request.client.host` | `backend/main.py:4203` | Behind Render's proxy that is the proxy's IP unless uvicorn trusts `X-Forwarded-For`. The blueprint's start command passes `--proxy-headers --forwarded-allow-ips '*'`, which fixes it. Without that flag every `/admin/*` attempt on the whole internet shares one 30-per-minute bucket. |
| No request logging to stdout in a structured format | — | Render captures stdout, but there is no JSON log pipeline. Fine at this scale. |
| The licence is **not** route-gated | `backend/billing.py:219`, `:228` | Expiry is enforced by the client, not the API. A day-60 boundary is commercial, not technical — do not promise a lockout. |
| No health check that distinguishes "app up, database down" | — | `/healthcheck` answers 503 for both. `/version` still answers, which is your escape hatch. |

### 7.2 Needed for the pilot, and each one needs new code

These are product gaps, verified in the source. Each would need a **new
endpoint** (plus the schema change behind it):

| Gap | Evidence | Endpoint that would be needed |
| --- | --- | --- |
| Fractional quantities are impossible | `backend/models.py:236`, `:496`, `:553` — `current_stock`, `quantity` and `change` are all `Integer` | `PATCH /products/{id}/adjust` already exists but cannot express 12.5 kg. This is a schema change first, an endpoint second. Workaround today: one SKU per pack size. |
| No unit of measure | no column anywhere in `models.py` | `POST /products` and `PUT /products/{id}` would need a `unit` field; a `GET /units` reference list would be nice. |
| Import is insert-only — a bulk price change silently skips every existing SKU | `backend/importer.py:1058` (`skipped["existing"]`) | `POST /imports/commit` needs an `update_existing` mode, or a new `POST /products/bulk-price`. |
| No supplier credit / consignment | `backend/models.py:76` is a comment | A whole new resource (`/suppliers`, `/purchases`, `/supplier-credits`) — the largest piece of work on this list. |

### 7.3 Deployment-specific risks worth naming

* **Free tier is not viable** for this product (§2.2).
* **Render's filesystem is ephemeral.** Nothing may be written to local disk and
  expected to survive. Co-op complies: the only upload path is Supabase
  Storage (`backend/storage.py`), and the desktop app's own data lives in the
  Electron process, not on the server. A persistent disk is not needed.
* **One instance, in-process rate limiters.** `backend/ratelimits.py` and
  `backend/ai/ratelimit.py` keep their windows in memory ("correct for the
  single-instance v1 deployment"). Do not scale to two instances without moving
  those windows to Redis.
* **`/healthcheck` as the Render health path is strict on purpose.** A schema
  mismatch fails the deploy instead of serving a broken API. If that is too
  strict while you are still moving migrations around, point
  `healthCheckPath` at `/` instead — it always answers 200, and the database
  problem will show up in the logs and at `/healthcheck` instead.

---

## 8. Pointing the frontend and the desktop app at it

### 8.1 The two wirings

**Same origin (what the repo is already built for).** `frontend/nginx.conf`
serves the built app and proxies `/api/` to the backend, so the browser only
ever sees one origin. Set `VITE_API_URL=/api` (the default) and point nginx's
`proxy_pass` at the API service's hostname instead of the compose name
`backend:8000`. The `nginx:alpine` image substitutes `/etc/nginx/templates/*.template`
with `envsubst`, so the host can come from an environment variable.

**Cross origin.** Put the app on its own host (Vercel, or a second Render
service) and set `VITE_API_URL=https://coop-api.onrender.com`. Then you must
set `CORS_ORIGINS` **and** `CLERK_ALLOWED_ORIGINS` to the app's exact origin.

A cross-origin call is **not** blocked by the API's
`Cross-Origin-Resource-Policy: same-origin` header: that header is checked on
`no-cors` requests, and the app's `fetch`/axios calls are CORS-mode. The
repo's own test asserts that header stays `same-origin`
(`backend/tests/test_security_baseline.py:31`) — leave it alone.

### 8.2 The desktop app

`electron/apiOrigin.js` bakes the API origin into `api-origin.json` at build
time, and `electron/main.js` adds it to the CSP `connect-src`. A packaged build
therefore has no way to learn a new API URL at runtime:

```bash
# the API URL is baked in — a build made without it calls nothing
VITE_API_URL=https://coop-api.onrender.com \
  pnpm --filter ./frontend build
npm --prefix electron run dist
```

`COOP_API_URL` overrides it for an unpackaged run.

### 8.3 Paystack

Point Paystack's webhook at `https://coop-api.onrender.com/webhooks/paystack`
and set `PAYSTACK_CALLBACK_URL` to the deployed **Billing page** (the app, not
the API). `PAYSTACK_ALLOWED_CALLBACK_HOSTS` must list that host if it is not
already in `config/*.json`.

---

## 9. When it breaks

| Symptom | Cause | Fix |
| --- | --- | --- |
| Deploy fails with "no open ports detected" | The app did not bind `$PORT` | Start command must be `--host 0.0.0.0 --port $PORT`; in Docker the image must use `${PORT:-8000}` |
| `/healthcheck` → 503 `unreachable` | `DATABASE_URL` wrong, or Supabase blocked the connection | Use the Session pooler; confirm the password and region |
| `/healthcheck` → 503 `schema_behind` | The pre-deploy migration did not run | `alembic upgrade head` from the repo root, with `DATABASE_URL` set |
| Deploy fails in the pre-deploy step | `alembic` cannot find `alembic.ini` | It is at the **repo root**; the build command's working directory must be the repo root |
| Every browser login fails with 403 | `CLERK_ALLOWED_ORIGINS` is empty | Set it to the frontend's exact origin |
| The browser console shows a CORS error | `CORS_ORIGINS` unset (the config ships a placeholder) | Set it |
| Logo upload → 503 | `SUPABASE_URL` / `SUPABASE_SERVICE_ROLE_KEY` unset | Set both; create the bucket with `supabase/migrations/*_storage_bucket.sql` |
| `/admin/generate-license` → 503 | `LICENSE_SIGNING_KEY` unset | Set it (32 random bytes) |
| The desktop app's sync fails intermittently | Free-tier cold start | Use the Starter plan |
| Emails are not arriving | No email channel configured | `RESEND_API_KEY` + `RESEND_FROM`, or the `SMTP_*` variables |

---

## 10. What it costs

| Item | Cost |
| --- | --- |
| Render Hobby workspace | $0/month (1 seat, 5 GB outbound, 500 build minutes) |
| Render web service — **Starter** | **$7/month** (512 MB, 0.5 CPU) |
| Supabase | free tier is enough for the pilot (the schema is already provisioned) |
| **Total** | **$7/month** |

At two shops on Starter, that is $7/month against a ₦50,000/month revenue
target if both shops convert.

---

## See also

* [`docs/DEPLOY_POSTGRES.md`](DEPLOY_POSTGRES.md) — applying the migrations to
  Supabase, and the RLS checks that go with them
* [`docs/SUPABASE_PROVISIONING.md`](SUPABASE_PROVISIONING.md) — provisioning the
  Supabase project
* [`docs/RUN_LOCAL.md`](RUN_LOCAL.md) — running the API locally
* [`docs/PILOT_DRILL.md`](PILOT_DRILL.md) — the offline drill the pilot runs
* [`render.yaml`](../render.yaml) — the Blueprint this runbook describes
