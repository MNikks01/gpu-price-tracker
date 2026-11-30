import type pg from "pg";
import type { PricingType } from "../collection/gpu.js";

export interface LatestPrice {
  provider: string;
  gpuModel: string;
  pricingType: PricingType;
  pricePerGpuHour: number;
  location: string;
  available: number | null;
  observedAt: string;
}

export interface HistoryPoint {
  bucket: string;
  provider: string;
  minPrice: number;
  avgPrice: number;
}

export interface HistoryQuery {
  gpuModel: string;
  pricingType: PricingType;
  provider?: string;
  bucket: "1 hour" | "1 day";
  from: Date;
  to: Date;
}

export interface RunStatus {
  provider: string;
  status: string;
  startedAt: string;
  finishedAt: string | null;
  observations: number;
  error: string | null;
}

/** Row shapes as node-postgres returns them: numeric as string, timestamptz as Date, bigint sums as string. */
interface LatestRow {
  provider: string;
  gpu_model: string;
  pricing_type: PricingType;
  price_per_gpu_hour: string;
  location: string;
  observed_at: Date;
  available: string | null;
  unknown: boolean;
}
interface HistoryRow {
  bucket: Date;
  provider: string;
  min_price: string;
  avg_price: string;
}
interface RunRow {
  provider: string;
  status: string;
  started_at: Date;
  finished_at: Date | null;
  observations: number;
  error: string | null;
}

const num = (v: string | number | null) => Number(v);
const iso = (v: Date) => v.toISOString();

/** Read side of the price history. */
export class PriceRepository {
  constructor(readonly pool: pg.Pool) {}

  async latest(filter: { gpuModel?: string; pricingType?: PricingType }) {
    const { rows } = await this.pool.query<LatestRow>(
      `WITH last AS (
         SELECT provider, max(observed_at) AS t FROM price_observations
         WHERE observed_at > now() - interval '6 hours' GROUP BY provider
       )
       SELECT DISTINCT ON (o.provider, o.gpu_model, o.pricing_type)
              o.provider, o.gpu_model, o.pricing_type, o.price_per_gpu_hour, o.location, o.observed_at,
              sum(o.available) OVER (PARTITION BY o.provider, o.gpu_model, o.pricing_type) AS available,
              bool_or(o.available IS NULL) OVER (PARTITION BY o.provider, o.gpu_model, o.pricing_type) AS unknown
       FROM price_observations o JOIN last ON last.provider = o.provider AND last.t = o.observed_at
       WHERE ($1::text IS NULL OR o.gpu_model = $1) AND ($2::text IS NULL OR o.pricing_type = $2)
       ORDER BY o.provider, o.gpu_model, o.pricing_type, o.price_per_gpu_hour`,
      [filter.gpuModel ?? null, filter.pricingType ?? null],
    );
    return rows
      .map((r): LatestPrice => ({
        provider: r.provider,
        gpuModel: r.gpu_model,
        pricingType: r.pricing_type,
        pricePerGpuHour: num(r.price_per_gpu_hour),
        location: r.location,
        available: r.unknown ? null : num(r.available),
        observedAt: iso(r.observed_at),
      }))
      .sort((a, b) => a.gpuModel.localeCompare(b.gpuModel) || a.pricePerGpuHour - b.pricePerGpuHour);
  }

  async history(q: HistoryQuery) {
    const { rows } = await this.pool.query<HistoryRow>(
      `SELECT date_bin($1::interval, observed_at, timestamptz '2000-01-01') AS bucket, provider,
              min(price_per_gpu_hour) AS min_price, avg(price_per_gpu_hour) AS avg_price
       FROM price_observations
       WHERE gpu_model = $2 AND pricing_type = $3 AND ($4::text IS NULL OR provider = $4)
         AND observed_at >= $5 AND observed_at < $6
       GROUP BY 1, 2 ORDER BY 1, 2`,
      [q.bucket, q.gpuModel, q.pricingType, q.provider ?? null, q.from, q.to],
    );
    return rows.map((r) => ({
      bucket: iso(r.bucket),
      provider: r.provider,
      minPrice: num(r.min_price),
      avgPrice: Math.round(num(r.avg_price) * 10000) / 10000,
    }));
  }

  async runStatus() {
    const { rows } = await this.pool.query<RunRow>(
      "SELECT DISTINCT ON (provider) provider, status, started_at, finished_at, observations, error FROM collection_runs ORDER BY provider, started_at DESC",
    );
    return rows.map((r) => ({
      provider: r.provider,
      status: r.status,
      startedAt: iso(r.started_at),
      finishedAt: r.finished_at ? iso(r.finished_at) : null,
      observations: r.observations,
      error: r.error,
    }));
  }
}
