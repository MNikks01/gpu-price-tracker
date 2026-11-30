import type { Metrics } from "../../lib/metrics.js";
import type { Collector, FetchJson } from "./collectors/index.js";
import { aggregate, type Observation } from "./gpu.js";
import type { CollectionRepository } from "./repository.js";

type Store = Pick<CollectionRepository, "tryLock" | "lastSuccessAt" | "startRun" | "finishRun" | "insertObservations">;
type Log = { info(o: object, m: string): void; warn(o: object, m: string): void; error(o: object, m: string): void };

export interface CollectDeps {
  store: Store;
  fetchJson: FetchJson;
  metrics: Metrics;
  log: Log;
  intervalMinutes: number;
  retries?: number;
  retryDelayMs?: number;
  /** Called with each successful run's observations, e.g. to fire price alerts. */
  onCollected?: (provider: string, observations: Observation[]) => Promise<void>;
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

/** Runs one collector end to end: lock, fetch with bounded retry, store, then hand observations to onCollected. */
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
      const offers = await withRetry(
        () => metrics.track(provider, () => collector.collect(deps.fetchJson)),
        deps.retries ?? 3,
        deps.retryDelayMs ?? 2000,
      );
      const observations = aggregate(offers);
      await store.insertObservations(startedAt, observations);
      await store.finishRun(runId, { status: "ok", observations: observations.length });
      metrics.collectorRuns.inc({ provider, status: "ok" });
      metrics.observations.inc({ provider }, observations.length);
      log.info({ provider, offers: offers.length, observations: observations.length }, "collected");
      metrics.collectorLastSuccess.set({ provider }, Date.now() / 1000);
      await deps.onCollected?.(provider, observations);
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
