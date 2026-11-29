import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { buildApp } from "../../src/api/app.js";
import { inject } from "../inject.js";
import { runCollector } from "../../src/collect.js";
import type { Collector } from "../../src/collectors/index.js";
import { migrate } from "../../src/db/migrate.js";
import { PgRepository } from "../../src/db/repository.js";
import type { Offer } from "../../src/domain/gpu.js";
import { createMetrics } from "../../src/metrics.js";

const adminUrl = process.env.DATABASE_URL;
const dbName = `gpt_test_${process.pid}_${Date.now()}`;
const silent = { info() {}, warn() {}, error() {} };

describe.skipIf(!adminUrl)("collection, alerts and API (Postgres)", () => {
  let admin: pg.Pool;
  let pool: pg.Pool;
  let repo: PgRepository;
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
  const deps = () => ({
    store: repo,
    fetchJson: async () => ({}),
    metrics: createMetrics(),
    log: silent,
    intervalMinutes: 15,
    webhookAllowInsecure: true,
    retries: 1,
    retryDelayMs: 1,
  });
  const auth = (k: string) => ({ authorization: `Bearer ${k}` });

  beforeAll(async () => {
    admin = new pg.Pool({ connectionString: adminUrl });
    await admin.query(`CREATE DATABASE ${dbName}`);
    const url = new URL(adminUrl!);
    url.pathname = `/${dbName}`;
    pool = new pg.Pool({ connectionString: url.toString() });
    expect(await migrate(pool)).toEqual(["001_init.sql"]);
    repo = new PgRepository(pool);
    key = await repo.createKey("test");
    otherKey = await repo.createKey("other");
    await new Promise<void>((r) => hookServer.listen(0, "127.0.0.1", r));
    hookUrl = `http://127.0.0.1:${(hookServer.address() as AddressInfo).port}/hook`;
    app = buildApp({
      config: { LOG_LEVEL: "silent", RATE_LIMIT_PER_MINUTE: 1000, TRUST_PROXY: false, WEBHOOK_ALLOW_INSECURE: true, MAX_ALERTS_PER_KEY: 2 },
      repo,
    });
  });

  afterAll(async () => {
    await new Promise<void>((r) => hookServer.close(() => r()));
    await pool?.end();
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
});
