import type { Observation } from "../domain/gpu.js";
import type { DeliverableRule } from "../db/repository.js";

/** For each rule, the cheapest observation at or under its threshold, if any. */
export function matchAlerts(rules: DeliverableRule[], observations: Observation[]) {
  return rules.flatMap((rule) => {
    const best = observations
      .filter(
        (o) =>
          o.gpuModel === rule.gpuModel &&
          (rule.pricingType === null || o.pricingType === rule.pricingType) &&
          o.pricePerGpuHour <= rule.maxPricePerGpuHour,
      )
      .sort((a, b) => a.pricePerGpuHour - b.pricePerGpuHour)[0];
    return best ? [{ rule, observation: best }] : [];
  });
}
