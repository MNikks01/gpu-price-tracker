import { z } from "zod";
import { normalizeGpu, type Offer } from "../domain/gpu.js";
import type { Collector } from "./types.js";

const VastResponse = z.object({
  offers: z.array(
    z.object({
      gpu_name: z.string(),
      num_gpus: z.number().int().positive(),
      gpu_ram: z.number().nullish(), // MB
      dph_total: z.number(),
      min_bid: z.number().nullish(),
      geolocation: z.string().nullish(),
    }),
  ),
});

const QUERY = { rentable: { eq: true }, type: "on-demand", limit: 1000 };

/** Vast.ai marketplace: every rentable machine is an offer; min_bid is the interruptible (spot) floor. */
export const vastCollector: Collector = {
  provider: "vast",
  async collect(fetchJson) {
    const url = `https://console.vast.ai/api/v0/bundles/?q=${encodeURIComponent(JSON.stringify(QUERY))}`;
    const { offers } = VastResponse.parse(await fetchJson(url));
    return offers.flatMap((o): Offer[] => {
      const gpuModel = normalizeGpu(o.gpu_name, o.gpu_ram ? o.gpu_ram / 1024 : undefined);
      if (!gpuModel) return [];
      const location = o.geolocation?.split(",").pop()?.trim() || "unknown";
      const base = { provider: "vast", gpuModel, location, available: o.num_gpus };
      const out: Offer[] = [{ ...base, pricingType: "on_demand", pricePerGpuHour: o.dph_total / o.num_gpus }];
      if (o.min_bid) out.push({ ...base, pricingType: "spot", pricePerGpuHour: o.min_bid / o.num_gpus });
      return out;
    });
  },
};
