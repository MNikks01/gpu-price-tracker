import { randomBytes } from "node:crypto";
import type pg from "pg";
import type { PricingType } from "../collection/gpu.js";

export const generateSecret = () => `whsec_${randomBytes(32).toString("base64url")}`;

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

/** Alert rules scoped to the API key that created them, plus delivery bookkeeping for the worker. */
export class AlertRepository {
  constructor(readonly pool: pg.Pool) {}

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

  async listRules(keyId: number, page: { limit: number; offset: number }) {
    const { rows } = await this.pool.query<RuleRow>(
      "SELECT * FROM alert_rules WHERE api_key_id = $1 ORDER BY created_at, id LIMIT $2 OFFSET $3",
      [keyId, page.limit, page.offset],
    );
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
