import helmet from "@fastify/helmet";
import rateLimit from "@fastify/rate-limit";
import Fastify, { type FastifyReply, type FastifyRequest } from "fastify";
import { z } from "zod";
import { assertSafeWebhookUrl, UnsafeWebhookError } from "../alerts/webhook.js";
import type { Config } from "../config.js";
import type { Repository } from "../db/repository.js";
import { PRICING_TYPES } from "../domain/gpu.js";
import { createMetrics } from "../metrics.js";
import { pricesPage } from "./html.js";

export interface AppDeps {
  config: Pick<Config, "LOG_LEVEL" | "RATE_LIMIT_PER_MINUTE" | "TRUST_PROXY" | "WEBHOOK_ALLOW_INSECURE" | "MAX_ALERTS_PER_KEY">;
  repo: Repository;
}

declare module "fastify" {
  interface FastifyRequest {
    apiKeyId?: number;
  }
}

const GpuModel = z.string().trim().toUpperCase().regex(/^[A-Z0-9-]{1,32}$/);
const PricingType = z.enum(PRICING_TYPES);
const DAY = 86_400_000;

const LatestQuery = z.object({ gpu: GpuModel.optional(), pricingType: PricingType.optional() });
const HistoryQuery = z
  .object({
    gpu: GpuModel,
    pricingType: PricingType.default("on_demand"),
    provider: z.string().regex(/^[a-z0-9-]{1,32}$/).optional(),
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

export async function buildApp({ config, repo }: AppDeps) {
  const app = Fastify({
    logger: { level: config.LOG_LEVEL, redact: ["req.headers.authorization"] },
    bodyLimit: 16 * 1024,
    trustProxy: config.TRUST_PROXY,
    requestIdHeader: "x-request-id",
  });

  const metrics = createMetrics();
  app.addHook("onResponse", async (req, reply) => {
    metrics.httpDuration.observe({ method: req.method, route: req.routeOptions.url ?? "unmatched", status_code: reply.statusCode }, reply.elapsedTime / 1000);
  });

  await app.register(helmet);
  await app.register(rateLimit, { max: config.RATE_LIMIT_PER_MINUTE, timeWindow: "1 minute" });

  app.setErrorHandler((err: { statusCode?: number; message: string }, req, reply) => {
    if (err instanceof z.ZodError) return reply.status(400).send({ error: "Invalid request", issues: z.flattenError(err) });
    const status = err.statusCode ?? 500;
    if (status >= 500) req.log.error({ err }, "request failed");
    return reply.status(status).send({ error: status >= 500 ? "Internal Server Error" : err.message });
  });

  const authenticate = async (req: FastifyRequest, reply: FastifyReply) => {
    const match = /^Bearer (\S+)$/.exec(req.headers.authorization ?? "");
    const keyId = match ? await repo.findActiveKeyId(match[1]!) : undefined;
    if (keyId === undefined) return reply.status(401).send({ error: "Missing or invalid API key" });
    req.apiKeyId = keyId;
  };

  const ops = { config: { rateLimit: false } };
  app.get("/healthz", ops, async () => ({ status: "ok" }));
  app.get("/readyz", ops, async (_req, reply) => {
    try {
      await repo.ping();
      return { status: "ready" };
    } catch {
      return reply.status(503).send({ status: "unavailable" });
    }
  });
  app.get("/metrics", ops, async (_req, reply) => reply.type(metrics.registry.contentType).send(await metrics.registry.metrics()));

  app.get("/", async (_req, reply) => reply.type("text/html; charset=utf-8").send(pricesPage(await repo.latest({}))));

  app.get("/v1/prices/latest", async (req) => {
    const q = LatestQuery.parse(req.query);
    return { prices: await repo.latest({ gpuModel: q.gpu, pricingType: q.pricingType }) };
  });

  app.get("/v1/prices/history", async (req) => {
    const q = HistoryQuery.parse(req.query);
    const points = await repo.history({
      gpuModel: q.gpu,
      pricingType: q.pricingType,
      provider: q.provider,
      bucket: q.bucket === "hour" ? "1 hour" : "1 day",
      from: q.from,
      to: q.to,
    });
    return { gpuModel: q.gpu, pricingType: q.pricingType, bucket: q.bucket, from: q.from.toISOString(), to: q.to.toISOString(), points };
  });

  app.get("/v1/collectors", async () => ({ collectors: await repo.runStatus() }));

  app.post("/v1/alerts", { preHandler: authenticate }, async (req, reply) => {
    const rule = NewRule.parse(req.body);
    try {
      await assertSafeWebhookUrl(rule.webhookUrl, config.WEBHOOK_ALLOW_INSECURE);
    } catch (err) {
      if (err instanceof UnsafeWebhookError) return reply.status(400).send({ error: err.message });
      throw err;
    }
    if ((await repo.countRules(req.apiKeyId!)) >= config.MAX_ALERTS_PER_KEY) {
      return reply.status(409).send({ error: `Limit of ${config.MAX_ALERTS_PER_KEY} alerts per key reached` });
    }
    const { id, signingSecret } = await repo.createRule(req.apiKeyId!, rule);
    // The signing secret is returned once; receivers verify x-gpt-signature with it.
    return reply.status(201).send({ id, ...rule, signingSecret });
  });

  app.get("/v1/alerts", { preHandler: authenticate }, async (req) => ({ alerts: await repo.listRules(req.apiKeyId!) }));

  app.delete("/v1/alerts/:id", { preHandler: authenticate }, async (req, reply) => {
    const params = IdParams.safeParse(req.params);
    const deleted = params.success && (await repo.deleteRule(req.apiKeyId!, params.data.id));
    return deleted ? reply.status(204).send() : reply.status(404).send({ error: "Not found" });
  });

  return app;
}
