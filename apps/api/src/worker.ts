import { createServer } from "node:http";
import pino from "pino";
import { runCollector } from "./collect.js";
import { COLLECTORS } from "./collectors/index.js";
import { createFetchJson } from "./collectors/http.js";
import { loadConfig } from "./config.js";
import { migrate } from "./db/migrate.js";
import { createPool } from "./db/pool.js";
import { PgRepository } from "./db/repository.js";
import { closeServer, installShutdown } from "./lifecycle.js";
import { createMetrics } from "./metrics.js";

const config = loadConfig();
const log = pino({ level: config.LOG_LEVEL });
const pool = createPool({ ...config, DB_POOL_MAX: Math.min(config.DB_POOL_MAX, 5) }, log, "gpu-price-tracker-worker");
await migrate(pool);
const store = new PgRepository(pool);
const metrics = createMetrics();
const fetchJson = createFetchJson();

let lastCycle = Date.now();
const stop = new AbortController();

const health = createServer((req, res) => {
  void (async () => {
    if (req.url === "/metrics") {
      res.writeHead(200, { "content-type": metrics.registry.contentType }).end(await metrics.registry.metrics());
      return;
    }
    if (req.url !== "/healthz") {
      res.writeHead(404).end();
      return;
    }
    // Unhealthy if the loop has not completed a cycle in three intervals.
    const stalled = Date.now() - lastCycle > config.COLLECT_INTERVAL_MINUTES * 3 * 60_000;
    res.writeHead(stalled ? 503 : 200, { "content-type": "application/json" }).end(JSON.stringify({ status: stalled ? "stalled" : "ok" }));
  })();
});
health.listen(config.WORKER_PORT, config.HOST);

let loopDone: Promise<void> = Promise.resolve();
installShutdown(log, config.SHUTDOWN_TIMEOUT_MS, [
  // Stop scheduling, let the current collector finish (it holds its advisory lock), then release resources.
  async () => {
    stop.abort();
    await loopDone;
  },
  () => closeServer(health),
  () => pool.end(),
]);

async function loop() {
  while (!stop.signal.aborted) {
    for (const collector of COLLECTORS) {
      if (stop.signal.aborted) return;
      await runCollector(collector, {
        store,
        fetchJson,
        metrics,
        log,
        intervalMinutes: config.COLLECT_INTERVAL_MINUTES,
        webhookAllowInsecure: config.WEBHOOK_ALLOW_INSECURE,
      });
    }
    lastCycle = Date.now();
    await new Promise<void>((resolve) => {
      const timer = setTimeout(resolve, config.COLLECT_INTERVAL_MINUTES * 60_000);
      stop.signal.addEventListener("abort", () => (clearTimeout(timer), resolve()), { once: true });
    });
  }
}

loopDone = loop();
await loopDone;
