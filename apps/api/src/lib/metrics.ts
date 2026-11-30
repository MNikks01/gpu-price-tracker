import { collectDefaultMetrics, Counter, Gauge, Histogram, Registry } from "prom-client";

/** Process, per-route latency, per-dependency health and collection metrics. One registry per process. */
export function createMetrics() {
  const registry = new Registry();
  collectDefaultMetrics({ register: registry });
  const httpDuration = new Histogram({
    name: "http_request_duration_seconds",
    help: "HTTP request duration",
    labelNames: ["method", "route", "status_code"],
    buckets: [0.005, 0.01, 0.025, 0.05, 0.1, 0.25, 0.5, 1, 2.5, 5, 10],
    registers: [registry],
  });
  const dependencyUp = new Gauge({
    name: "dependency_up",
    help: "1 if the last call to the dependency succeeded",
    labelNames: ["dependency"],
    registers: [registry],
  });
  const dependencyLatency = new Histogram({
    name: "dependency_latency_seconds",
    help: "Latency of calls to a dependency",
    labelNames: ["dependency"],
    buckets: [0.005, 0.01, 0.05, 0.1, 0.5, 1, 5, 30],
    registers: [registry],
  });

  /** Times a call to a dependency and records whether it succeeded. */
  async function track<T>(dependency: string, fn: () => Promise<T>): Promise<T> {
    const end = dependencyLatency.startTimer({ dependency });
    try {
      const result = await fn();
      dependencyUp.set({ dependency }, 1);
      return result;
    } catch (err) {
      dependencyUp.set({ dependency }, 0);
      throw err;
    } finally {
      end();
    }
  }

  const collectorRuns = new Counter({
    name: "collector_runs_total",
    help: "Collector runs by outcome",
    labelNames: ["provider", "status"],
    registers: [registry],
  });
  const collectorDuration = new Histogram({
    name: "collector_duration_seconds",
    help: "Collector run duration",
    labelNames: ["provider"],
    buckets: [0.5, 1, 2, 5, 10, 30, 60],
    registers: [registry],
  });
  const collectorLastSuccess = new Gauge({
    name: "collector_last_success_timestamp_seconds",
    help: "Unix time of the last successful run per provider",
    labelNames: ["provider"],
    registers: [registry],
  });
  const observations = new Counter({
    name: "price_observations_total",
    help: "Observations stored",
    labelNames: ["provider"],
    registers: [registry],
  });
  const alerts = new Counter({
    name: "alerts_delivered_total",
    help: "Alert deliveries by outcome",
    labelNames: ["status"],
    registers: [registry],
  });

  return { registry, httpDuration, track, collectorRuns, collectorDuration, collectorLastSuccess, observations, alerts };
}

export type Metrics = ReturnType<typeof createMetrics>;
