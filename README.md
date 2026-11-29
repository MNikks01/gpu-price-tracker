# GPU Price Tracker

Tracks on-demand and spot GPU prices and availability across clouds, keeps the history, and sends webhook alerts when a GPU drops below your price.

## Features

- **Collectors** for three public price sources, no provider keys needed:
  - **Vast.ai** marketplace: every rentable machine, with on-demand price, interruptible floor (spot) and GPU count.
  - **RunPod**: list prices for Secure Cloud and Community Cloud.
  - **Azure Retail Prices**: Linux pay-as-you-go and Spot prices per region for 15 GPU VM sizes.
- **Normalisation**: provider GPU names are mapped to canonical models (`H100`, `A100-80GB`, `RTX-4090`, …), and prices are converted to USD per GPU-hour.
- **History**: one row per provider, model, pricing type and location per run, holding the cheapest price and total availability. Stored in a TimescaleDB hypertable, with hourly or daily buckets on read.
- **Alerts**: rules per API key (model, optional pricing type, max price, cooldown). Each rule posts an HMAC-signed webhook to an HTTPS URL.
- **Worker**: collects every 15 minutes with retries. A Postgres advisory lock keeps replicas from collecting the same provider twice.
- **Page** at `/`: the cheapest current price per GPU.

| Endpoint | Auth | Purpose |
| --- | --- | --- |
| `GET /` | no | Price table |
| `GET /v1/prices/latest?gpu=H100&pricingType=spot` | no | Cheapest current price per provider |
| `GET /v1/prices/history?gpu=H100&pricingType=on_demand&bucket=hour\|day&provider=&from=&to=` | no | Min and avg per bucket (up to 90 days) |
| `GET /v1/collectors` | no | Last run per provider |
| `POST /v1/alerts`, `GET /v1/alerts`, `DELETE /v1/alerts/:id` | Bearer key | Manage your alerts |
| `GET /healthz`, `/readyz`, `/metrics` | no | Liveness, DB readiness, Prometheus (worker: `:9091/healthz`, `:9091/metrics`) |

Webhook receivers verify the signature with the `signingSecret` that `POST /v1/alerts` returns once. The check is `x-gpt-signature == "sha256=" + HMAC_SHA256(secret, x-gpt-timestamp + "." + body)`. Reject requests with stale timestamps.

## Run

```bash
cp .env.example .env                      # set POSTGRES_PASSWORD
docker compose up -d --build              # postgres (TimescaleDB), api on :3000, worker
docker compose exec api node dist/keys.js my-team   # prints an API key once

curl -H "authorization: Bearer gpt_..." -H "content-type: application/json" \
  -d '{"gpuModel":"H100","pricingType":"spot","maxPricePerGpuHour":1.5,"webhookUrl":"https://example.com/hook"}' \
  localhost:3000/v1/alerts
```

Development needs Node 24, pnpm 12 and Docker:

```bash
pnpm install && pnpm typecheck && pnpm build
DATABASE_URL=postgres://postgres:postgres@localhost:5432/postgres pnpm test   # integration tests skip without it; each run uses its own database
k6 run -e API_KEY=gpt_... load/k6.js
```

## Tech

TypeScript (ESM, strict), Express 5 with helmet, express-rate-limit and pino-http, Postgres 17 with TimescaleDB via `pg`, zod for config and all inputs, prom-client, Vitest + supertest, k6. The API and the worker share one image.

```
src/collectors/   one file per provider behind a Collector interface; add a provider by adding a file
src/domain/       GPU normalisation and aggregation (pure)
src/collect.ts    one collector run: lock, fetch with retry, store, fire alerts
src/alerts/       rule matching, SSRF-safe signed webhook delivery
src/db/           migrations runner and the Postgres repository
src/api/          Express setup (http.ts), routes and the HTML page
```

Security:
- **Webhooks:** HTTPS only, no credentials in URLs. Hosts that resolve to private, loopback, link-local, metadata or CGNAT addresses are refused, both when the rule is created and again at connect time, which blocks DNS rebinding. Redirects are not followed, and there is a 5 s timeout.
- **Keys and secrets:** API keys are stored as SHA-256 hashes and shown once. Signing secrets are never listed after creation.
- **Request limits:** per-IP rate limit, 16 KB body limit, and at most 50 alerts per key.
- **Data from providers:** provider responses are validated with zod, and Azure pagination is pinned to the Azure host.
- **Hardening:** helmet headers, HTML escaping, authorization header redacted from logs, 5xx details hidden.
- **Runtime:** config is validated at boot, and containers run non-root on a read-only filesystem with all capabilities dropped.
- **CI:** runs `pnpm audit`, typecheck, build, tests against TimescaleDB, and a Docker build.

**Measured** on an M-series laptop with the API on the host and TimescaleDB in Docker, after a live collection of 513 observations from all three providers, with rate limits raised for the single load-test IP. The load was 50 readers with 0.5 s think time plus 5 alert create/delete pairs per second for 45 s. That gave 0 errors in 11,457 requests, with a 95th-percentile latency of 21 ms for reads and 24 ms for alert calls.

## Tradeoffs

- **Listed prices, not checked stock.** RunPod and Azure don't publish availability, so it shows as `null` for them. Vast.ai counts are rentable GPUs at collection time.
- **Vast.ai's API returns a capped sample of offers** (64 per call today), so its cheapest price is a sample minimum, not the market floor.
- **One canonical H100.** SXM, PCIe and NVL variants share one model, which keeps the comparison simple but hides about a 20% price spread. A100 is split by memory because 40 GB and 80 GB parts price very differently.
- **No Redis/BullMQ.** A plain interval loop plus a Postgres advisory lock handles scheduling and replica safety without another service. Move to a queue if collectors need fan-out or per-job retries.
- **No Next.js.** One server-rendered page covers the MVP.
- **Signing secrets are stored in plaintext** because they must be used to sign. Encrypting them with a KMS key is the production step.
- **Alerts fire at most once per cooldown** and aren't retried after a failed delivery. Failures are recorded in `alert_events`.
- **In-memory rate limits** apply per instance.
- **No retention policy yet.** Add Timescale compression and retention once the history volume is known.
- **AWS and GCP aren't covered.** Their price files are large bulk downloads, so they need their own collectors.
