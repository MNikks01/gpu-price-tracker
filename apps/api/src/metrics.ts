import { collectDefaultMetrics, Counter, Histogram, Registry } from "prom-client";

export function createMetrics() {
  const registry = new Registry();
  collectDefaultMetrics({ register: registry });
  return {
    registry,
    httpDuration: new Histogram({
      name: "http_request_duration_seconds",
      help: "HTTP request duration",
      labelNames: ["method", "route", "status_code"],
      registers: [registry],
    }),
    collectorRuns: new Counter({
      name: "collector_runs_total",
      help: "Collector runs by outcome",
      labelNames: ["provider", "status"],
      registers: [registry],
    }),
    collectorDuration: new Histogram({
      name: "collector_duration_seconds",
      help: "Collector run duration",
      labelNames: ["provider"],
      buckets: [0.5, 1, 2, 5, 10, 30, 60],
      registers: [registry],
    }),
    observations: new Counter({
      name: "price_observations_total",
      help: "Observations stored",
      labelNames: ["provider"],
      registers: [registry],
    }),
    alerts: new Counter({
      name: "alerts_delivered_total",
      help: "Alert deliveries by outcome",
      labelNames: ["status"],
      registers: [registry],
    }),
  };
}

export type Metrics = ReturnType<typeof createMetrics>;
