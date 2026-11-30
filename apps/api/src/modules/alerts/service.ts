import type { Metrics } from "../../lib/metrics.js";
import type { Observation } from "../collection/gpu.js";
import { matchAlerts } from "./match.js";
import type { AlertRepository, NewAlertRule } from "./repository.js";
import { assertSafeWebhookUrl, deliverWebhook, UnsafeWebhookError } from "./webhook.js";

type Log = { warn(o: object, m: string): void };

export type CreateResult = { ok: true; id: string; signingSecret: string } | { ok: false; status: 400 | 409; error: string };

/** Alert rules and their delivery. HTTP-free; routes and the worker both call into this. */
export class AlertService {
  constructor(
    private readonly repo: AlertRepository,
    private readonly opts: { allowInsecureWebhooks: boolean; maxRulesPerKey: number },
  ) {}

  async create(keyId: number, rule: NewAlertRule): Promise<CreateResult> {
    try {
      await assertSafeWebhookUrl(rule.webhookUrl, this.opts.allowInsecureWebhooks);
    } catch (err) {
      if (err instanceof UnsafeWebhookError) return { ok: false, status: 400, error: err.message };
      throw err;
    }
    if ((await this.repo.countRules(keyId)) >= this.opts.maxRulesPerKey) {
      return { ok: false, status: 409, error: `Limit of ${this.opts.maxRulesPerKey} alerts per key reached` };
    }
    return { ok: true, ...(await this.repo.createRule(keyId, rule)) };
  }

  list(keyId: number, page: { limit: number; offset: number }) {
    return this.repo.listRules(keyId, page);
  }

  delete(keyId: number, id: string) {
    return this.repo.deleteRule(keyId, id);
  }

  /** Fires each matching rule at most once per cooldown; the claim is atomic so replicas never double-send. */
  async dispatch(provider: string, observations: Observation[], metrics: Metrics, log: Log): Promise<void> {
    const rules = await this.repo.rulesForModels([...new Set(observations.map((o) => o.gpuModel))]);
    for (const { rule, observation: o } of matchAlerts(rules, observations)) {
      if (!(await this.repo.claimRule(rule.id))) continue;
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
        const statusCode = await deliverWebhook(rule.webhookUrl, payload, rule.signingSecret, {
          allowInsecure: this.opts.allowInsecureWebhooks,
        });
        await this.repo.recordEvent({ ...event, statusCode });
        metrics.alerts.inc({ status: statusCode < 300 ? "ok" : "rejected" });
      } catch (err) {
        await this.repo.recordEvent({ ...event, error: (err as Error).message });
        metrics.alerts.inc({ status: "error" });
        log.warn({ ruleId: rule.id, err: (err as Error).message }, "webhook delivery failed");
      }
    }
  }
}
