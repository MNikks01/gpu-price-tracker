# GPU Price Tracker

Tracks on-demand and spot GPU prices and availability across clouds, keeps the history, and sends webhook alerts when a GPU drops below your price.

![gpu-price-tracker demo](docs/demo.gif)

## Features

- **Collectors** for three public price sources, no provider keys needed:
  - **Vast.ai** marketplace: every rentable machine, with on-demand price, interruptible floor (spot) and GPU count.
  - **RunPod**: list prices for Secure Cloud and Community Cloud.
  - **Azure Retail Prices**: Linux pay-as-you-go and Spot prices per region for 15 GPU VM sizes.
- **Normalisation**: provider GPU names are mapped to canonical models (`H100`, `A100-80GB`, `RTX-4090`, …), and prices are converted to USD per GPU-hour.
- **History**: one row per provider, model, pricing type and location per run, holding the cheapest price and total availability. Stored in a TimescaleDB hypertable, with hourly or daily buckets on read.
- **Alerts**: rules per API key (model, optional pricing type, max price, cooldown). Each rule posts an HMAC-signed webhook to an HTTPS URL.
- **Worker**: collects every 15 minutes with retries. A Postgres advisory lock keeps replicas from collecting the same provider twice.
- **Web app** (Next.js) shows the cheapest price per GPU and a per-GPU page with a 7-day price chart per provider (on-demand or spot) and current listings. It also has a form to create alerts and a collector status page.

| Endpoint                                                                                                  | Auth       | Purpose                                                                       |
| --------------------------------------------------------------------------------------------------------- | ---------- | ----------------------------------------------------------------------------- |
| `GET /v1/prices/latest?gpu=H100&pricingType=spot`                                                         | no         | Cheapest current price per provider                                           |
| `GET /v1/prices/history?gpu=H100&pricingType=on_demand&bucket=hour\|day&provider=&from=&to=`              | no         | Min and avg per bucket (up to 90 days)                                        |
| `GET /v1/collectors`                                                                                      | no         | Last run per provider                                                         |
| `POST /v1/alerts` (`Idempotency-Key` supported), `GET /v1/alerts?limit=&offset=`, `DELETE /v1/alerts/:id` | Bearer key | Manage your alerts                                                            |
| `GET /healthz`, `/readyz`, `/metrics`                                                                     | no         | Liveness, DB readiness, Prometheus (worker: `:9091/healthz`, `:9091/metrics`) |

Webhook receivers verify the signature with the `signingSecret` that `POST /v1/alerts` returns once. The check is `x-gpt-signature == "sha256=" + HMAC_SHA256(secret, x-gpt-timestamp + "." + body)`. Reject requests with stale timestamps.

## Run

```bash
cp .env.example .env                      # set POSTGRES_PASSWORD
docker compose up -d --build              # postgres (TimescaleDB), api on :3000, worker, web on :3001
docker compose exec api node dist/keys.js my-team   # prints an API key once

curl -H "authorization: Bearer gpt_..." -H "content-type: application/json" \
  -d '{"gpuModel":"H100","pricingType":"spot","maxPricePerGpuHour":1.5,"webhookUrl":"https://example.com/hook"}' \
  localhost:3000/v1/alerts
```

Development needs Node 24, pnpm 12 and Docker:

```bash
pnpm install
pnpm lint && pnpm typecheck && pnpm build
DATABASE_URL=postgres://postgres:postgres@localhost:5432/postgres pnpm test   # integration tests skip without it; each run uses its own database
pnpm --filter @gpu-price-tracker/web dev     # web on :3001, API_URL defaults to http://localhost:3000
k6 run -e API_KEY=gpt_... apps/api/load/k6.js
cd apps/web && E2E_API_KEY=gpt_... pnpm e2e   # Playwright against the running stack; uses your installed Chrome
```

## Tech

The repo is a pnpm workspace with two deployables. The API image also runs the worker (`node dist/worker.js`).

```
apps/api/   Express 5 API + collector worker: TypeScript (ESM, strict), Postgres 17 + TimescaleDB via pg, zod, pino, prom-client, Sentry
  src/modules/collection/  collectors (one file per provider), GPU normalisation, run service, repository
  src/modules/prices/      read routes and repository
  src/modules/alerts/      routes → service (rules, dispatch) → repository; SSRF-safe signed webhook delivery
  src/modules/auth/        hashed API keys
  src/modules/health/      /healthz, /readyz, /metrics
  src/lib/                 Express setup, pool, migrations, lifecycle, metrics, error tracking, idempotency
  src/app.ts, worker.ts    composition roots; config.ts is the only reader of process.env
ops/prometheus/  scrape config (API + worker), p95/p99 recording rules, alerts
scripts/         smoke.sh, backup.sh, restore.sh, backup-restore-test.sh
apps/web/   Next.js 16 (App Router, React 19, Tailwind 4): server-rendered pages; alerts go through a server action
```

**Type safety:** TypeScript strict with `noUncheckedIndexedAccess`. ESLint runs with typescript-eslint's type-checked rules. Every SQL query has a typed row shape. zod validates env, request bodies, provider responses, and every API response the web app reads.

**Operations:**

- **Database pool:** bounded with connect, idle and per-statement timeouts.
- **API shutdown:** SIGTERM first fails readiness and drains in-flight requests, then closes keep-alive sockets and the pool, under a hard deadline.
- **Worker shutdown:** the worker stops scheduling and lets the current collector finish and release its lock before it exits.
- **Crashes and timeouts:** unhandled errors take the same shutdown path and exit 1. HTTP servers have request, header and keep-alive timeouts.
- **Image and code scanning:** CI scans every image with Trivy and fails on fixable HIGH or CRITICAL CVEs. CodeQL runs on pushes, pull requests and weekly. Runtime images drop npm and corepack, and the Node base image is pinned by digest.
- **Updates:** Dependabot covers npm packages, Actions and base images.

**Reliability:**

- **Bounded retries:** collectors retry 3 times with exponential backoff. Only idempotent GETs are retried.
- **Idempotent creates:** `POST /v1/alerts` accepts an `Idempotency-Key`. A retry replays the stored response without the signing secret, which is never stored (delete and recreate the alert if it was lost). A different body with the same key returns 422, and a concurrent duplicate returns 409.
- **Alert firing:** rules fire once per cooldown through an atomic claim, so replicas can't double-send.
- **Pagination:** alert lists page with `limit` (max 100) and `offset`. Price reads are naturally bounded by model × provider, and history by its 90-day range.
- **Database pool:** the API keeps up to 10 connections and the worker up to 5. Keep (API replicas × 10 + workers × 5) below Postgres `max_connections`.

**Monitoring and error tracking:**

- **Metrics:** per-route latency, `dependency_up` and latency per provider and for Postgres, collector run counters, and `collector_last_success_timestamp_seconds`.
- **Prometheus:** `ops/prometheus` records p95 and p99 per route. It alerts on the API or worker being down, 5xx rate above 2%, p99 above 1 s, a provider failing for 30 minutes, and a collector with no success for an hour. Start it with `docker compose --profile monitoring up` (port 9090). Rules are validated with `promtool` in CI.
- **Error tracking:** set `SENTRY_DSN` to report 5xx errors and crashes from the API and worker to Sentry.
- **What to watch in production:** `CollectorStale` (prices going out of date), `alerts_delivered_total{status="error"}`, and the readiness of both services.

**Backups, staging and rollback:**

- **Backups:** `scripts/backup.sh` and `scripts/restore.sh` wrap `pg_dump` and `pg_restore`. `scripts/backup-restore-test.sh` restores into a scratch database and compares row counts per table, including the Timescale hypertable. CI runs it.
- **Staging smoke test:** `scripts/smoke.sh <base-url> [api-key]` checks health, readiness and reads. With a key, it also creates an alert, retries it idempotently and deletes it. CI runs it against the Compose stack.
- **Rollback:** CI tags images with the git SHA, so you can redeploy the previous SHA to roll back. Migrations are additive only (expand, then contract), so the previous image keeps working.

Security:

- **Webhooks:** HTTPS only, no credentials in URLs. Hosts that resolve to private, loopback, link-local, metadata or CGNAT addresses are refused, both when the rule is created and again at connect time, which blocks DNS rebinding. Redirects are not followed, and there is a 5 s timeout.
- **Keys and secrets:** API keys are stored as SHA-256 hashes and shown once. Signing secrets are never listed after creation.
- **Request limits:** per-IP rate limit, 16 KB body limit, and at most 50 alerts per key.
- **Data from providers:** provider responses are validated with zod, and Azure pagination is pinned to the Azure host.
- **Headers, CORS and logs:** helmet on the API, with CORS limited to `CORS_ORIGINS` (none by default). The web app sets CSP `frame-ancestors`/`form-action` and X-Frame-Options. Authorization, cookie and idempotency headers are redacted from logs. One error handler returns safe 4xx messages and hides 5xx details.
- **API key in the web app:** the alert form sends the key server-side only. The web app never stores it.
- **Runtime:** config is validated at boot, and containers run non-root on a read-only filesystem with all capabilities dropped.
- **CI:** runs `pnpm audit`, a circular-dependency check, lint, typecheck, build, tests against TimescaleDB, rule validation, an end-to-end stack check and SHA-tagged Docker builds for both apps. The end-to-end check covers the smoke test, backup and restore, and a graceful stop of the API, worker and web that must exit 0.

**Measured** on an M-series laptop with the API on the host and TimescaleDB in Docker, after a live collection from all three providers, with rate limits raised for the single load-test IP. The load was 50 readers with 0.5 s think time plus 5 alert create/delete pairs per second for 45 s. That gave 0 errors in 11,524 requests, with a 95th-percentile latency of 18 ms for reads and 22 ms for alert calls.

## Tradeoffs

- **Listed prices, not checked stock.** RunPod and Azure don't publish availability, so it shows as `null` for them. Vast.ai counts are rentable GPUs at collection time.
- **Vast.ai's API returns a capped sample of offers** (64 per call today), so its cheapest price is a sample minimum, not the market floor.
- **One canonical H100.** SXM, PCIe and NVL variants share one model, which keeps the comparison simple but hides about a 20% price spread. A100 is split by memory because 40 GB and 80 GB parts price very differently.
- **No Redis/BullMQ.** A plain interval loop plus a Postgres advisory lock handles scheduling and replica safety without another service. Move to a queue if collectors need fan-out or per-job retries.
- **The alert form only creates alerts.** Listing and deleting them is API-only for now.
- **The web container drains by time, not by request count.** On SIGTERM it fails its health check and exits after a 5 s grace period, because Next's standalone server has no drain hook.
- **Charts are hand-drawn SVG,** with no chart library and no client JavaScript. There are no hover tooltips.
- **Signing secrets are stored in plaintext** because they must be used to sign. Encrypting them with a KMS key is the production step.
- **Alerts fire at most once per cooldown** and aren't retried after a failed delivery. Failures are recorded in `alert_events`.
- **In-memory rate limits** apply per instance.
- **No retention policy yet.** Add Timescale compression and retention once the history volume is known.
- **AWS and GCP aren't covered.** Their price files are large bulk downloads, so they need their own collectors.
