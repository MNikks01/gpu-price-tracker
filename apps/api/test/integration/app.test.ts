import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import pg from "pg";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { buildApp, type AppDeps } from "../../src/app.js";
import { createMetrics } from "../../src/lib/metrics.js";
import { migrate } from "../../src/lib/migrate.js";
import { AlertRepository } from "../../src/modules/alerts/repository.js";
import { AlertService } from "../../src/modules/alerts/service.js";
import { ApiKeyRepository } from "../../src/modules/auth/repository.js";
import type { Collector } from "../../src/modules/collection/collectors/index.js";
import type { Offer } from "../../src/modules/collection/gpu.js";
import { CollectionRepository } from "../../src/modules/collection/repository.js";
import { runCollector } from "../../src/modules/collection/service.js";
import { inject } from "../inject.js";

const adminUrl = process.env.DATABASE_URL;
const dbName = `gpt_test_${process.pid}_${Date.now()}`;
const silent = { info() {}, warn() {}, error() {} };
const config: AppDeps["config"] = {
  LOG_LEVEL: "silent",
  RATE_LIMIT_PER_MINUTE: 1000,
  TRUST_PROXY: false,
  WEBHOOK_ALLOW_INSECURE: true,
  MAX_ALERTS_PER_KEY: 2,
  CORS_ORIGINS: [],
};

describe.skipIf(!adminUrl)("collection, alerts and API (Postgres)", () => {
  let admin: pg.Pool;
  let pool: pg.Pool;
  let repo: CollectionRepository;
  let alerts: AlertService;
  let app: ReturnType<typeof buildApp>;
  let key: string;
  let otherKey: string;
  let hookUrl: string;
  const hooks: unknown[] = [];
  const hookServer = createServer((req, res) => {
    let body = "";
    req.on("data", (c) => (body += c));
    req.on("end", () => {
      hooks.push(JSON.parse(body));
      res.writeHead(200).end();
    });
  });

  const offers: Offer[] = [
    { provider: "fake", gpuModel: "H100", pricingType: "on_demand", location: "US", pricePerGpuHour: 2.5, available: 3 },
    { provider: "fake", gpuModel: "H100", pricingType: "on_demand", location: "US", pricePerGpuHour: 2.1, available: 1 },
    { provider: "fake", gpuModel: "H100", pricingType: "spot", location: "DE", pricePerGpuHour: 1.2, available: 2 },
    { provider: "fake", gpuModel: "A100-80GB", pricingType: "on_demand", location: "US", pricePerGpuHour: 1.4, available: null },
  ];
  let failNext = false;
  const fake: Collector = {
    provider: "fake",
    async collect() {
      if (failNext) throw new Error("upstream down");
      return offers;
    },
  };
  const deps = () => {
    const metrics = createMetrics();
    return {
      store: repo,
      fetchJson: async () => ({}),
      metrics,
      log: silent,
      intervalMinutes: 15,
      retries: 1,
      retryDelayMs: 1,
      onCollected: (provider: string, observations: Offer[]) => alerts.dispatch(provider, observations, metrics, silent),
    };
  };
  const auth = (k: string) => ({ authorization: `Bearer ${k}` });

  beforeAll(async () => {
    admin = new pg.Pool({ connectionString: adminUrl });
    await admin.query(`CREATE DATABASE ${dbName}`);
    const url = new URL(adminUrl!);
    url.pathname = `/${dbName}`;
    pool = new pg.Pool({ connectionString: url.toString() });
    expect(await migrate(pool)).toEqual(["001_init.sql", "002_idempotency.sql", "003_idempotency_drop_secrets.sql"]);
    repo = new CollectionRepository(pool);
    alerts = new AlertService(new AlertRepository(pool), { allowInsecureWebhooks: true, maxRulesPerKey: 2 });
    const keys = new ApiKeyRepository(pool);
    key = await keys.create("test");
    otherKey = await keys.create("other");
    await new Promise<void>((r) => hookServer.listen(0, "127.0.0.1", r));
    hookUrl = `http://127.0.0.1:${(hookServer.address() as AddressInfo).port}/hook`;
    app = buildApp({ config, pool });
  });

  afterAll(async () => {
    await new Promise<void>((r) => hookServer.close(() => r()));
    await pool?.end();
    // pool.end() can resolve before the last backend disconnects; dropping WITH (FORCE) then kills it and raises an unhandled client error.
    if (admin) {
      const db = admin;
      const connected = async () =>
        (await db.query<{ n: number }>("SELECT count(*)::int AS n FROM pg_stat_activity WHERE datname = $1", [dbName])).rows[0]?.n;
      await vi.waitFor(async () => expect(await connected()).toBe(0));
    }
    await admin?.query(`DROP DATABASE IF EXISTS ${dbName} WITH (FORCE)`);
    await admin?.end();
  });

  it("reports health, readiness and metrics", async () => {
    expect((await inject(app, "/healthz")).statusCode).toBe(200);
    expect((await inject(app, "/readyz")).json()).toEqual({ status: "ready" });
    expect((await inject(app, "/metrics")).body).toContain("http_request_duration_seconds");
  });

  it("manages alerts per key with validation", async () => {
    const body = { gpuModel: "h100", maxPricePerGpuHour: 1.5, webhookUrl: hookUrl, cooldownMinutes: 60 };
    expect((await inject(app, { method: "POST", url: "/v1/alerts", payload: body })).statusCode).toBe(401);
    expect(
      (await inject(app, { method: "POST", url: "/v1/alerts", headers: auth(key), payload: { ...body, maxPricePerGpuHour: -1 } }))
        .statusCode,
    ).toBe(400);
    expect(
      (await inject(app, { method: "POST", url: "/v1/alerts", headers: auth(key), payload: { ...body, webhookUrl: "ftp://x" } }))
        .statusCode,
    ).toBe(400);

    const created = await inject(app, { method: "POST", url: "/v1/alerts", headers: auth(key), payload: body });
    expect(created.statusCode).toBe(201);
    expect(created.json()).toMatchObject({ gpuModel: "H100", pricingType: null, signingSecret: expect.stringMatching(/^whsec_/) });

    const list = (await inject(app, { url: "/v1/alerts", headers: auth(key) })).json();
    expect(list.alerts).toHaveLength(1);
    expect(JSON.stringify(list)).not.toContain("whsec_");
    expect((await inject(app, { url: "/v1/alerts", headers: auth(otherKey) })).json().alerts).toEqual([]);

    const throwaway = (await inject(app, { method: "POST", url: "/v1/alerts", headers: auth(key), payload: body })).json();
    expect((await inject(app, { method: "POST", url: "/v1/alerts", headers: auth(key), payload: body })).statusCode).toBe(409); // limit 2
    expect((await inject(app, { method: "DELETE", url: `/v1/alerts/${throwaway.id}`, headers: auth(otherKey) })).statusCode).toBe(404);
    expect((await inject(app, { method: "DELETE", url: `/v1/alerts/${throwaway.id}`, headers: auth(key) })).statusCode).toBe(204);
  });

  it("collects, stores the cheapest price per group and fires the alert once", async () => {
    expect(await runCollector(fake, deps())).toBe("ok");
    expect(hooks).toEqual([
      expect.objectContaining({
        type: "price.below_threshold",
        gpuModel: "H100",
        pricingType: "spot",
        pricePerGpuHour: 1.2,
        location: "DE",
      }),
    ]);

    const latest = (await inject(app, "/v1/prices/latest?gpu=H100")).json().prices;
    expect(latest).toEqual([
      expect.objectContaining({ pricingType: "spot", pricePerGpuHour: 1.2, available: 2 }),
      expect.objectContaining({ pricingType: "on_demand", pricePerGpuHour: 2.1, available: 4 }),
    ]);
    expect((await inject(app, "/v1/prices/latest?gpu=A100-80GB")).json().prices[0].available).toBeNull();

    const history = (await inject(app, "/v1/prices/history?gpu=H100&pricingType=on_demand")).json();
    expect(history.points).toEqual([expect.objectContaining({ provider: "fake", minPrice: 2.1 })]);
    expect((await inject(app, "/v1/prices/latest")).headers["x-content-type-options"]).toBe("nosniff");
  });

  it("skips a provider collected within the interval and respects alert cooldown", async () => {
    expect(await runCollector(fake, deps())).toBe("skipped");
    await pool.query("UPDATE collection_runs SET started_at = started_at - interval '1 hour'");
    expect(await runCollector(fake, deps())).toBe("ok");
    expect(hooks).toHaveLength(1); // still in 60 min cooldown
  });

  it("records failed runs without breaking the latest prices", async () => {
    await pool.query("UPDATE collection_runs SET started_at = started_at - interval '1 hour'");
    failNext = true;
    expect(await runCollector(fake, deps())).toBe("error");
    failNext = false;
    const status = (await inject(app, "/v1/collectors")).json().collectors;
    expect(status).toEqual([expect.objectContaining({ provider: "fake", status: "error", error: "upstream down" })]);
    expect((await inject(app, "/v1/prices/latest?gpu=H100")).json().prices).toHaveLength(2);
  });

  it("validates history ranges", async () => {
    expect((await inject(app, "/v1/prices/history")).statusCode).toBe(400);
    expect((await inject(app, "/v1/prices/history?gpu=H100&from=2020-01-01&to=2021-01-01")).statusCode).toBe(400);
    expect((await inject(app, "/v1/prices/history?gpu=H1%3C00")).statusCode).toBe(400);
  });

  it("lets only one replica hold a provider lock", async () => {
    const release = await repo.tryLock("fake");
    expect(release).not.toBeNull();
    expect(await runCollector(fake, deps())).toBe("skipped");
    await release!();
  });

  it("replays an Idempotency-Key retry instead of creating a second alert", async () => {
    const body = { gpuModel: "L4", maxPricePerGpuHour: 0.1, webhookUrl: hookUrl };
    const headers = { ...auth(otherKey), "idempotency-key": "alert-retry-1" };
    const first = await inject(app, { method: "POST", url: "/v1/alerts", headers, payload: body });
    const retry = await inject(app, { method: "POST", url: "/v1/alerts", headers, payload: body });
    expect(first.statusCode).toBe(201);
    expect(retry.json().id).toBe(first.json().id);
    expect(retry.headers["idempotent-replayed"]).toBe("true");
    // The signing secret is shown once and never persisted for replay.
    expect(first.json().signingSecret).toMatch(/^whsec_/);
    expect(retry.json()).not.toHaveProperty("signingSecret");
    const stored = await pool.query<{ response: unknown }>("SELECT response FROM idempotency_keys WHERE key = 'alert-retry-1'");
    expect(JSON.stringify(stored.rows)).not.toContain("whsec_");
    expect(
      (await inject(app, { method: "POST", url: "/v1/alerts", headers, payload: { ...body, maxPricePerGpuHour: 0.2 } })).statusCode,
    ).toBe(422);
    expect((await inject(app, { url: "/v1/alerts", headers: auth(otherKey) })).json().alerts).toHaveLength(1);
  });

  it("paginates alerts", async () => {
    await inject(app, {
      method: "POST",
      url: "/v1/alerts",
      headers: auth(otherKey),
      payload: { gpuModel: "T4", maxPricePerGpuHour: 0.1, webhookUrl: hookUrl },
    });
    const all = (await inject(app, { url: "/v1/alerts", headers: auth(otherKey) })).json().alerts;
    const page = (await inject(app, { url: "/v1/alerts?limit=1&offset=1", headers: auth(otherKey) })).json();
    expect(page).toMatchObject({ limit: 1, offset: 1 });
    expect(page.alerts).toEqual([all[1]]);
  });

  it("records provider health as dependency metrics", async () => {
    const metrics = createMetrics();
    await pool.query("UPDATE collection_runs SET started_at = started_at - interval '1 hour'");
    failNext = true;
    await runCollector(fake, { ...deps(), metrics });
    failNext = false;
    expect(await metrics.registry.metrics()).toMatch(/dependency_up\{dependency="fake"\} 0/);
  });

  it("reports not ready when the database is unreachable", async () => {
    const deadPool = new pg.Pool({ connectionString: "postgres://x:y@127.0.0.1:1/none", connectionTimeoutMillis: 500 });
    expect((await inject(buildApp({ config, pool: deadPool }), "/readyz")).statusCode).toBe(503);
    await deadPool.end();
  });

  it("allows CORS only for configured origins", async () => {
    const corsApp = buildApp({ config: { ...config, CORS_ORIGINS: ["https://gpu.example"] }, pool });
    expect(
      (await inject(corsApp, { url: "/v1/collectors", headers: { origin: "https://gpu.example" } })).headers["access-control-allow-origin"],
    ).toBe("https://gpu.example");
    expect(
      (await inject(corsApp, { url: "/v1/collectors", headers: { origin: "https://evil.example" } })).headers[
        "access-control-allow-origin"
      ],
    ).toBeUndefined();
  });
});
