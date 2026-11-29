import { createHash, randomBytes } from "node:crypto";
import type pg from "pg";
import type { Observation, PricingType } from "../domain/gpu.js";

export const hashKey = (raw: string) => createHash("sha256").update(raw).digest("hex");
export const generateKey = () => `gpt_${randomBytes(32).toString("base64url")}`;
export const generateSecret = () => `whsec_${randomBytes(32).toString("base64url")}`;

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

export interface AlertRule {
  id: string;
  gpuModel: string;
  pricingType: PricingType | null;
  maxPricePerGpuHour: number;
  webhookUrl: string;
  cooldownMinutes: number;
  lastFiredAt: string | null;
  createdAt: string;
}

export type NewAlertRule = Pick<AlertRule, "gpuModel" | "pricingType" | "maxPricePerGpuHour" | "webhookUrl" | "cooldownMinutes">;
export type DeliverableRule = AlertRule & { signingSecret: string };

export interface RunStatus {
  provider: string;
  status: string;
  startedAt: string;
  finishedAt: string | null;
  observations: number;
  error: string | null;
}

/** Storage port used by the API and the worker; Postgres is the only adapter. */
export interface Repository {
  ping(): Promise<void>;
  findActiveKeyId(rawKey: string): Promise<number | undefined>;
  latest(filter: { gpuModel?: string; pricingType?: PricingType }): Promise<LatestPrice[]>;
  history(q: HistoryQuery): Promise<HistoryPoint[]>;
  runStatus(): Promise<RunStatus[]>;
  countRules(keyId: number): Promise<number>;
  createRule(keyId: number, rule: NewAlertRule): Promise<{ id: string; signingSecret: string }>;
  listRules(keyId: number): Promise<AlertRule[]>;
  deleteRule(keyId: number, id: string): Promise<boolean>;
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
interface RuleRow {
  id: string;
  gpu_model: string;
  pricing_type: PricingType | null;
  max_price_per_gpu_hour: string;
  webhook_url: string;
  signing_secret: string;
  cooldown_minutes: number;
  last_fired_at: Date | null;
  created_at: Date;
}

const num = (v: string | number | null) => Number(v);
const iso = (v: Date) => v.toISOString();
const ruleRow = (r: RuleRow): AlertRule => ({
  id: r.id,
  gpuModel: r.gpu_model,
  pricingType: r.pricing_type,
  maxPricePerGpuHour: num(r.max_price_per_gpu_hour),
  webhookUrl: r.webhook_url,
  cooldownMinutes: r.cooldown_minutes,
  lastFiredAt: r.last_fired_at ? iso(r.last_fired_at) : null,
  createdAt: iso(r.created_at),
});

export class PgRepository implements Repository {
  constructor(readonly pool: pg.Pool) {}

  async ping() {
    await this.pool.query("SELECT 1");
  }

  async createKey(name: string) {
    const raw = generateKey();
    await this.pool.query("INSERT INTO api_keys (name, key_hash) VALUES ($1, $2)", [name, hashKey(raw)]);
    return raw;
  }

  async findActiveKeyId(rawKey: string) {
    const { rows } = await this.pool.query<{ id: string }>("SELECT id FROM api_keys WHERE key_hash = $1 AND revoked_at IS NULL", [
      hashKey(rawKey),
    ]);
    return rows[0] ? Number(rows[0].id) : undefined;
  }

  // ---- collection ----

  /** Session-level advisory lock so only one worker replica collects a provider at a time. Returns a release function, or null if held elsewhere. */
  async tryLock(provider: string): Promise<(() => Promise<void>) | null> {
    const client = await this.pool.connect();
    const { rows } = await client.query<{ ok: boolean }>("SELECT pg_try_advisory_lock(hashtext('collect:' || $1)) AS ok", [provider]);
    if (!rows[0]?.ok) {
      client.release();
      return null;
    }
    return async () => {
      await client.query("SELECT pg_advisory_unlock(hashtext('collect:' || $1))", [provider]).catch(() => {});
      client.release();
    };
  }

  async lastSuccessAt(provider: string): Promise<Date | null> {
    const { rows } = await this.pool.query<{ t: Date | null }>(
      "SELECT max(started_at) AS t FROM collection_runs WHERE provider = $1 AND status = 'ok'",
      [provider],
    );
    return rows[0]?.t ?? null;
  }

  async startRun(provider: string, startedAt: Date): Promise<number> {
    const { rows } = await this.pool.query<{ id: string }>(
      "INSERT INTO collection_runs (provider, started_at, status) VALUES ($1, $2, 'running') RETURNING id",
      [provider, startedAt],
    );
    return Number(rows[0]!.id);
  }

  async finishRun(id: number, result: { status: "ok" | "error"; observations?: number; error?: string }) {
    await this.pool.query("UPDATE collection_runs SET finished_at = now(), status = $2, observations = $3, error = $4 WHERE id = $1", [
      id,
      result.status,
      result.observations ?? 0,
      result.error?.slice(0, 1000) ?? null,
    ]);
  }

  async insertObservations(observedAt: Date, obs: Observation[]) {
    if (obs.length === 0) return;
    await this.pool.query(
      `INSERT INTO price_observations (observed_at, provider, gpu_model, pricing_type, location, price_per_gpu_hour, available)
       SELECT $1, * FROM unnest($2::text[], $3::text[], $4::text[], $5::text[], $6::numeric[], $7::int[])`,
      [
        observedAt,
        obs.map((o) => o.provider),
        obs.map((o) => o.gpuModel),
        obs.map((o) => o.pricingType),
        obs.map((o) => o.location),
        obs.map((o) => o.pricePerGpuHour),
        obs.map((o) => o.available),
      ],
    );
  }

  // ---- reads ----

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

  // ---- alerts ----

  async countRules(keyId: number) {
    const { rows } = await this.pool.query<{ n: string }>("SELECT count(*) AS n FROM alert_rules WHERE api_key_id = $1", [keyId]);
    return Number(rows[0]!.n);
  }

  async createRule(keyId: number, rule: NewAlertRule) {
    const signingSecret = generateSecret();
    const { rows } = await this.pool.query<{ id: string }>(
      `INSERT INTO alert_rules (api_key_id, gpu_model, pricing_type, max_price_per_gpu_hour, webhook_url, signing_secret, cooldown_minutes)
       VALUES ($1, $2, $3, $4, $5, $6, $7) RETURNING id`,
      [keyId, rule.gpuModel, rule.pricingType, rule.maxPricePerGpuHour, rule.webhookUrl, signingSecret, rule.cooldownMinutes],
    );
    return { id: rows[0]!.id, signingSecret };
  }

  async listRules(keyId: number) {
    const { rows } = await this.pool.query<RuleRow>("SELECT * FROM alert_rules WHERE api_key_id = $1 ORDER BY created_at", [keyId]);
    return rows.map(ruleRow);
  }

  async deleteRule(keyId: number, id: string) {
    const { rowCount } = await this.pool.query("DELETE FROM alert_rules WHERE id = $1 AND api_key_id = $2", [id, keyId]);
    return rowCount === 1;
  }

  async rulesForModels(models: string[]): Promise<DeliverableRule[]> {
    if (models.length === 0) return [];
    const { rows } = await this.pool.query<RuleRow>("SELECT * FROM alert_rules WHERE gpu_model = ANY($1)", [models]);
    return rows.map((r) => ({ ...ruleRow(r), signingSecret: r.signing_secret }));
  }

  /** Atomically marks a rule fired if it is out of cooldown; false means another run already fired it. */
  async claimRule(id: string): Promise<boolean> {
    const { rowCount } = await this.pool.query(
      "UPDATE alert_rules SET last_fired_at = now() WHERE id = $1 AND (last_fired_at IS NULL OR last_fired_at < now() - make_interval(mins => cooldown_minutes))",
      [id],
    );
    return rowCount === 1;
  }

  async recordEvent(e: { ruleId: string; provider: string; location: string; price: number; statusCode?: number; error?: string }) {
    await this.pool.query(
      "INSERT INTO alert_events (rule_id, provider, location, price_per_gpu_hour, status_code, error) VALUES ($1, $2, $3, $4, $5, $6)",
      [e.ruleId, e.provider, e.location, e.price, e.statusCode ?? null, e.error?.slice(0, 1000) ?? null],
    );
  }
}
