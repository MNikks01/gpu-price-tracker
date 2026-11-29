import { matchAlerts } from "./alerts/match.js";
import { deliverWebhook } from "./alerts/webhook.js";
import type { Collector, FetchJson } from "./collectors/index.js";
import type { PgRepository } from "./db/repository.js";
import { aggregate } from "./domain/gpu.js";
import type { Metrics } from "./metrics.js";

type Store = Pick<
  PgRepository,
  "tryLock" | "lastSuccessAt" | "startRun" | "finishRun" | "insertObservations" | "rulesForModels" | "claimRule" | "recordEvent"
>;
type Log = { info(o: object, m: string): void; warn(o: object, m: string): void; error(o: object, m: string): void };

export interface CollectDeps {
  store: Store;
  fetchJson: FetchJson;
  metrics: Metrics;
  log: Log;
  intervalMinutes: number;
  webhookAllowInsecure: boolean;
  retries?: number;
  retryDelayMs?: number;
}

export type RunOutcome = "ok" | "error" | "skipped";

async function withRetry<T>(fn: () => Promise<T>, attempts: number, delayMs: number): Promise<T> {
  for (let i = 1; ; i++) {
    try {
      return await fn();
    } catch (err) {
      if (i >= attempts) throw err;
      await new Promise((r) => setTimeout(r, delayMs * 2 ** (i - 1)));
    }
  }
}

/** Runs one collector end to end: lock, fetch with retry, store, then fire matching alerts. */
export async function runCollector(collector: Collector, deps: CollectDeps): Promise<RunOutcome> {
  const { store, metrics, log } = deps;
  const { provider } = collector;
  const release = await store.tryLock(provider);
  if (!release) return "skipped";
  try {
    const last = await store.lastSuccessAt(provider);
    if (last && Date.now() - last.getTime() < deps.intervalMinutes * 60_000 * 0.9) return "skipped";

    const startedAt = new Date();
    const runId = await store.startRun(provider, startedAt);
    const end = metrics.collectorDuration.startTimer({ provider });
    try {
      const offers = await withRetry(() => collector.collect(deps.fetchJson), deps.retries ?? 3, deps.retryDelayMs ?? 2000);
      const observations = aggregate(offers);
      await store.insertObservations(startedAt, observations);
      await store.finishRun(runId, { status: "ok", observations: observations.length });
      metrics.collectorRuns.inc({ provider, status: "ok" });
      metrics.observations.inc({ provider }, observations.length);
      log.info({ provider, offers: offers.length, observations: observations.length }, "collected");
      await fireAlerts(provider, observations, deps);
      return "ok";
    } catch (err) {
      const message = (err as Error).message;
      await store.finishRun(runId, { status: "error", error: message });
      metrics.collectorRuns.inc({ provider, status: "error" });
      log.error({ provider, err: message }, "collection failed");
      return "error";
    } finally {
      end();
    }
  } finally {
    await release();
  }
}

async function fireAlerts(provider: string, observations: ReturnType<typeof aggregate>, deps: CollectDeps) {
  const rules = await deps.store.rulesForModels([...new Set(observations.map((o) => o.gpuModel))]);
  for (const { rule, observation: o } of matchAlerts(rules, observations)) {
    if (!(await deps.store.claimRule(rule.id))) continue;
    const payload = {
      type: "price.below_threshold",
      ruleId: rule.id,
      gpuModel: o.gpuModel,
      pricingType: o.pricingType,
      provider,
      location: o.location,
      pricePerGpuHour: o.pricePerGpuHour,
      maxPricePerGpuHour: rule.maxPricePerGpuHour,
      available: o.available,
    };
    const event = { ruleId: rule.id, provider, location: o.location, price: o.pricePerGpuHour };
    try {
      const statusCode = await deliverWebhook(rule.webhookUrl, payload, rule.signingSecret, { allowInsecure: deps.webhookAllowInsecure });
      await deps.store.recordEvent({ ...event, statusCode });
      deps.metrics.alerts.inc({ status: statusCode < 300 ? "ok" : "rejected" });
    } catch (err) {
      await deps.store.recordEvent({ ...event, error: (err as Error).message });
      deps.metrics.alerts.inc({ status: "error" });
      deps.log.warn({ ruleId: rule.id, err: (err as Error).message }, "webhook delivery failed");
    }
  }
}
