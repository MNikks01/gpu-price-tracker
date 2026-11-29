import { createServer } from "node:http";
import pg from "pg";
import pino from "pino";
import { runCollector } from "./collect.js";
import { COLLECTORS } from "./collectors/index.js";
import { createFetchJson } from "./collectors/http.js";
import { loadConfig } from "./config.js";
import { migrate } from "./db/migrate.js";
import { PgRepository } from "./db/repository.js";
import { createMetrics } from "./metrics.js";

const config = loadConfig();
const log = pino({ level: config.LOG_LEVEL });
const pool = new pg.Pool({ connectionString: config.DATABASE_URL, max: 5 });
await migrate(pool);
const store = new PgRepository(pool);
const metrics = createMetrics();
const fetchJson = createFetchJson();

let stopping = false;
let wake: (() => void) | undefined;
let lastCycle = Date.now();

const health = createServer(async (req, res) => {
  if (req.url === "/metrics") {
    res.writeHead(200, { "content-type": metrics.registry.contentType }).end(await metrics.registry.metrics());
    return;
  }
  // Unhealthy if the loop has not completed a cycle in three intervals.
  const stalled = Date.now() - lastCycle > config.COLLECT_INTERVAL_MINUTES * 3 * 60_000;
  if (req.url !== "/healthz") {
    res.writeHead(404).end();
    return;
  }
  res.writeHead(stalled ? 503 : 200, { "content-type": "application/json" }).end(JSON.stringify({ status: stalled ? "stalled" : "ok" }));
});
health.listen(config.WORKER_PORT, config.HOST);

for (const signal of ["SIGINT", "SIGTERM"] as const) {
  process.once(signal, () => {
    log.info({ signal }, "stopping after current collector");
    stopping = true;
    wake?.();
  });
}

while (!stopping) {
  for (const collector of COLLECTORS) {
    if (stopping) break;
    await runCollector(collector, { store, fetchJson, metrics, log, intervalMinutes: config.COLLECT_INTERVAL_MINUTES, webhookAllowInsecure: config.WEBHOOK_ALLOW_INSECURE });
  }
  lastCycle = Date.now();
  await new Promise<void>((r) => {
    wake = r;
    setTimeout(r, config.COLLECT_INTERVAL_MINUTES * 60_000).unref();
  });
}

health.close();
await pool.end();
