import { setTimeout as sleep } from "node:timers/promises";
import pino from "pino";
import { buildApp } from "./api/app.js";
import { loadConfig } from "./config.js";
import { migrate } from "./db/migrate.js";
import { createPool } from "./db/pool.js";
import { PgRepository } from "./db/repository.js";
import { applyServerTimeouts, closeServer, installShutdown } from "./lifecycle.js";

const config = loadConfig();
const log = pino({ level: config.LOG_LEVEL });
const pool = createPool(config, log, "gpu-price-tracker-api");
await migrate(pool);

let isShuttingDown = () => false;
const app = buildApp({ config, repo: new PgRepository(pool), isShuttingDown: () => isShuttingDown() });
const server = app.listen(config.PORT, config.HOST, () => log.info({ port: config.PORT }, "listening"));
applyServerTimeouts(server);

({ isShuttingDown } = installShutdown(log, config.SHUTDOWN_TIMEOUT_MS, [
  // Readiness now fails; give the load balancer a moment to stop routing here before closing.
  () => sleep(Math.min(2_000, config.SHUTDOWN_TIMEOUT_MS / 4)),
  () => closeServer(server),
  () => pool.end(),
]));
