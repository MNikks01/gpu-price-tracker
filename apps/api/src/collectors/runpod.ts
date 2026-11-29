import { z } from "zod";
import { normalizeGpu, type Offer, type PricingType } from "../domain/gpu.js";
import type { Collector } from "./types.js";

const price = z.number().nullish();
const RunpodResponse = z.object({
  data: z.object({
    gpuTypes: z.array(
      z.object({
        id: z.string(),
        displayName: z.string(),
        memoryInGb: z.number().nullish(),
        securePrice: price,
        communityPrice: price,
        secureSpotPrice: price,
        communitySpotPrice: price,
      }),
    ),
  }),
});

const QUERY = "{ gpuTypes { id displayName memoryInGb securePrice communityPrice secureSpotPrice communitySpotPrice } }";

/** RunPod list prices per GPU type, split by Secure Cloud and Community Cloud. No stock counts are public. */
export const runpodCollector: Collector = {
  provider: "runpod",
  async collect(fetchJson) {
    const body = await fetchJson("https://api.runpod.io/graphql", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ query: QUERY }),
    });
    return RunpodResponse.parse(body).data.gpuTypes.flatMap((g) => {
      const gpuModel = normalizeGpu(`${g.id} ${g.displayName}`, g.memoryInGb ?? undefined);
      if (!gpuModel) return [];
      const prices: [number | null | undefined, PricingType, string][] = [
        [g.securePrice, "on_demand", "secure-cloud"],
        [g.communityPrice, "on_demand", "community-cloud"],
        [g.secureSpotPrice, "spot", "secure-cloud"],
        [g.communitySpotPrice, "spot", "community-cloud"],
      ];
      return prices
        .filter(([p]) => typeof p === "number" && p > 0)
        .map(([p, pricingType, location]): Offer => ({
          provider: "runpod",
          gpuModel,
          pricingType,
          location,
          pricePerGpuHour: p!,
          available: null,
        }));
    });
  },
};
