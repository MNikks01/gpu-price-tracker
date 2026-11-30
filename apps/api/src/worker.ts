import { createServer } from "node:http";
import pino from "pino";
import { loadConfig } from "./config.js";
import { initErrorTracking } from "./lib/errors.js";
import { closeServer, installShutdown } from "./lib/lifecycle.js";
import { createMetrics } from "./lib/metrics.js";
import { migrate } from "./lib/migrate.js";
import { createPool } from "./lib/pool.js";
import { AlertRepository } from "./modules/alerts/repository.js";
import { AlertService } from "./modules/alerts/service.js";
import { COLLECTORS } from "./modules/collection/collectors/index.js";
import { createFetchJson } from "./modules/collection/collectors/http.js";
import { CollectionRepository } from "./modules/collection/repository.js";
import { runCollector } from "./modules/collection/service.js";

const config = loadConfig();
const log = pino({ level: config.LOG_LEVEL });
initErrorTracking({ dsn: config.SENTRY_DSN, environment: config.APP_ENV, release: config.GIT_SHA });
const pool = createPool({ ...config, DB_POOL_MAX: Math.min(config.DB_POOL_MAX, 5) }, log, "gpu-price-tracker-worker");
await migrate(pool);
const store = new CollectionRepository(pool);
const alerts = new AlertService(new AlertRepository(pool), {
  allowInsecureWebhooks: config.WEBHOOK_ALLOW_INSECURE,
  maxRulesPerKey: config.MAX_ALERTS_PER_KEY,
});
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
        onCollected: (provider, observations) => alerts.dispatch(provider, observations, metrics, log),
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
