import { z } from "zod";
import { normalizeGpu, type Offer, type PricingType } from "../gpu.js";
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
        secureCloud: z.boolean().nullish(),
        communityCloud: z.boolean().nullish(),
      }),
    ),
  }),
});

const QUERY =
  "{ gpuTypes { id displayName memoryInGb securePrice communityPrice secureSpotPrice communitySpotPrice secureCloud communityCloud } }";

/**
 * RunPod list prices per GPU type, split by Secure Cloud and Community Cloud. No stock counts are public.
 * RunPod returns a placeholder price for a tier it does not offer, so a tier counts only when its
 * secureCloud/communityCloud flag is true. MIG slices are a fraction of a GPU and are skipped.
 */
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
      if (!gpuModel || /\bMIG\b/i.test(`${g.id} ${g.displayName}`)) return [];
      const secure = g.secureCloud !== false;
      const community = g.communityCloud !== false;
      const prices: [number | null | undefined, PricingType, string][] = [
        [secure ? g.securePrice : null, "on_demand", "secure-cloud"],
        [community ? g.communityPrice : null, "on_demand", "community-cloud"],
        [secure ? g.secureSpotPrice : null, "spot", "secure-cloud"],
        [community ? g.communitySpotPrice : null, "spot", "community-cloud"],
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
