import type pg from "pg";
import type { Observation } from "./gpu.js";

/** Collection runs and observation writes; replicas coordinate through advisory locks. */
export class CollectionRepository {
  constructor(readonly pool: pg.Pool) {}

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
}
