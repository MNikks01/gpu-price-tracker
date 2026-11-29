import express from "express";
import { z } from "zod";
import { assertSafeWebhookUrl, UnsafeWebhookError } from "../alerts/webhook.js";
import type { Config } from "../config.js";
import type { Repository } from "../db/repository.js";
import { PRICING_TYPES } from "../domain/gpu.js";
import { createMetrics } from "../metrics.js";
import { bearerAuth, createBaseApp, finish, perMinute } from "./http.js";

export interface AppDeps {
  config: Pick<Config, "LOG_LEVEL" | "RATE_LIMIT_PER_MINUTE" | "TRUST_PROXY" | "WEBHOOK_ALLOW_INSECURE" | "MAX_ALERTS_PER_KEY">;
  repo: Repository;
  /** True once shutdown has begun, so readiness fails while in-flight requests drain. */
  isShuttingDown?: () => boolean;
}

const GpuModel = z
  .string()
  .trim()
  .toUpperCase()
  .regex(/^[A-Z0-9-]{1,32}$/);
const PricingType = z.enum(PRICING_TYPES);
const DAY = 86_400_000;

const LatestQuery = z.object({ gpu: GpuModel.optional(), pricingType: PricingType.optional() });
const HistoryQuery = z
  .object({
    gpu: GpuModel,
    pricingType: PricingType.default("on_demand"),
    provider: z
      .string()
      .regex(/^[a-z0-9-]{1,32}$/)
      .optional(),
    bucket: z.enum(["hour", "day"]).default("hour"),
    from: z.coerce.date().optional(),
    to: z.coerce.date().optional(),
  })
  .transform((q) => {
    const to = q.to ?? new Date();
    return { ...q, to, from: q.from ?? new Date(to.getTime() - 7 * DAY) };
  })
  .refine((q) => q.from < q.to && q.to.getTime() - q.from.getTime() <= 90 * DAY, "range must be positive and at most 90 days");
const NewRule = z.object({
  gpuModel: GpuModel,
  pricingType: PricingType.nullable().default(null),
  maxPricePerGpuHour: z.number().positive().max(1000),
  webhookUrl: z.string().max(2048),
  cooldownMinutes: z.number().int().min(5).max(10080).default(360),
});
const IdParams = z.object({ id: z.uuid() });

export function buildApp({ config, repo, isShuttingDown = () => false }: AppDeps) {
  const metrics = createMetrics();
  const app = createBaseApp({ logLevel: config.LOG_LEVEL, trustProxy: config.TRUST_PROXY, httpDuration: metrics.httpDuration });
  const authenticate = bearerAuth((k) => repo.findActiveKeyId(k));

  // Operational endpoints sit before the rate limiter.
  app.get("/healthz", (_req, res) => void res.json({ status: "ok" }));
  app.get("/readyz", async (_req, res) => {
    if (isShuttingDown()) return void res.status(503).json({ status: "shutting_down" });
    try {
      await repo.ping();
      res.json({ status: "ready" });
    } catch {
      res.status(503).json({ status: "unavailable" });
    }
  });
  app.get("/metrics", async (_req, res) => void res.type(metrics.registry.contentType).send(await metrics.registry.metrics()));

  app.use(perMinute(config.RATE_LIMIT_PER_MINUTE));
  app.use(express.json({ limit: "16kb" }));

  app.get("/v1/prices/latest", async (req, res) => {
    const q = LatestQuery.parse(req.query);
    res.json({ prices: await repo.latest({ gpuModel: q.gpu, pricingType: q.pricingType }) });
  });

  app.get("/v1/prices/history", async (req, res) => {
    const q = HistoryQuery.parse(req.query);
    const points = await repo.history({
      gpuModel: q.gpu,
      pricingType: q.pricingType,
      provider: q.provider,
      bucket: q.bucket === "hour" ? "1 hour" : "1 day",
      from: q.from,
      to: q.to,
    });
    res.json({ gpuModel: q.gpu, pricingType: q.pricingType, bucket: q.bucket, from: q.from.toISOString(), to: q.to.toISOString(), points });
  });

  app.get("/v1/collectors", async (_req, res) => void res.json({ collectors: await repo.runStatus() }));

  app.post("/v1/alerts", authenticate, async (req, res) => {
    const keyId = res.locals.apiKeyId!;
    const rule = NewRule.parse(req.body);
    try {
      await assertSafeWebhookUrl(rule.webhookUrl, config.WEBHOOK_ALLOW_INSECURE);
    } catch (err) {
      if (err instanceof UnsafeWebhookError) return void res.status(400).json({ error: err.message });
      throw err;
    }
    if ((await repo.countRules(keyId)) >= config.MAX_ALERTS_PER_KEY) {
      return void res.status(409).json({ error: `Limit of ${config.MAX_ALERTS_PER_KEY} alerts per key reached` });
    }
    const { id, signingSecret } = await repo.createRule(keyId, rule);
    // The signing secret is returned once; receivers verify x-gpt-signature with it.
    res.status(201).json({ id, ...rule, signingSecret });
  });

  app.get("/v1/alerts", authenticate, async (_req, res) => void res.json({ alerts: await repo.listRules(res.locals.apiKeyId!) }));

  app.delete("/v1/alerts/:id", authenticate, async (req, res) => {
    const params = IdParams.safeParse(req.params);
    const deleted = params.success && (await repo.deleteRule(res.locals.apiKeyId!, params.data.id));
    if (!deleted) return void res.status(404).json({ error: "Not found" });
    res.status(204).end();
  });

  return finish(app);
}
