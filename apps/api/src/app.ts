import express from "express";
import type pg from "pg";
import type { Config } from "./config.js";
import { bearerAuth, createBaseApp, finish, perMinute } from "./lib/http.js";
import { idempotency } from "./lib/idempotency.js";
import { createMetrics, type Metrics } from "./lib/metrics.js";
import { AlertRepository } from "./modules/alerts/repository.js";
import { alertRoutes } from "./modules/alerts/routes.js";
import { AlertService } from "./modules/alerts/service.js";
import { ApiKeyRepository } from "./modules/auth/repository.js";
import { healthRoutes } from "./modules/health/routes.js";
import { PriceRepository } from "./modules/prices/repository.js";
import { priceRoutes } from "./modules/prices/routes.js";

export interface AppDeps {
  config: Pick<
    Config,
    "LOG_LEVEL" | "RATE_LIMIT_PER_MINUTE" | "TRUST_PROXY" | "WEBHOOK_ALLOW_INSECURE" | "MAX_ALERTS_PER_KEY" | "CORS_ORIGINS"
  >;
  pool: pg.Pool;
  metrics?: Metrics;
  /** True once shutdown has begun, so readiness fails while in-flight requests drain. */
  isShuttingDown?: () => boolean;
}

/** Composition root: wires modules together. HTTP lives in routes, logic in services, SQL in repositories. */
export function buildApp({ config, pool, metrics = createMetrics(), isShuttingDown = () => false }: AppDeps) {
  const app = createBaseApp({
    logLevel: config.LOG_LEVEL,
    trustProxy: config.TRUST_PROXY,
    corsOrigins: config.CORS_ORIGINS,
    httpDuration: metrics.httpDuration,
  });
  const keys = new ApiKeyRepository(pool);
  const alerts = new AlertService(new AlertRepository(pool), {
    allowInsecureWebhooks: config.WEBHOOK_ALLOW_INSECURE,
    maxRulesPerKey: config.MAX_ALERTS_PER_KEY,
  });

  app.use(healthRoutes({ metrics, isShuttingDown, ping: () => pool.query("SELECT 1") }));
  app.use(perMinute(config.RATE_LIMIT_PER_MINUTE));
  app.use(express.json({ limit: "16kb" }));
  app.use(priceRoutes(new PriceRepository(pool)));
  app.use(
    alertRoutes({
      service: alerts,
      authenticate: bearerAuth((k) => keys.findActiveId(k)),
      idempotency: idempotency(pool, { omit: ["signingSecret"] }),
    }),
  );
  return finish(app);
}
