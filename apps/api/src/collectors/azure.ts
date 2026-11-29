import { z } from "zod";
import type { Offer } from "../domain/gpu.js";
import type { Collector } from "./types.js";

/** Azure GPU VM sizes we track: canonical model and GPUs per VM. */
export const AZURE_SKUS: Record<string, { gpuModel: string; gpus: number }> = {
  Standard_NC24ads_A100_v4: { gpuModel: "A100-80GB", gpus: 1 },
  Standard_NC48ads_A100_v4: { gpuModel: "A100-80GB", gpus: 2 },
  Standard_NC96ads_A100_v4: { gpuModel: "A100-80GB", gpus: 4 },
  Standard_ND96asr_v4: { gpuModel: "A100-40GB", gpus: 8 },
  Standard_ND96amsr_A100_v4: { gpuModel: "A100-80GB", gpus: 8 },
  Standard_NC40ads_H100_v5: { gpuModel: "H100", gpus: 1 },
  Standard_NC80adis_H100_v5: { gpuModel: "H100", gpus: 2 },
  Standard_ND96isr_H100_v5: { gpuModel: "H100", gpus: 8 },
  Standard_ND96isr_H200_v5: { gpuModel: "H200", gpus: 8 },
  Standard_ND96isr_MI300X_v5: { gpuModel: "MI300X", gpus: 8 },
  Standard_NC4as_T4_v3: { gpuModel: "T4", gpus: 1 },
  Standard_NC64as_T4_v3: { gpuModel: "T4", gpus: 4 },
  Standard_NV36ads_A10_v5: { gpuModel: "A10", gpus: 1 },
  Standard_NC6s_v3: { gpuModel: "V100", gpus: 1 },
  Standard_NC24s_v3: { gpuModel: "V100", gpus: 4 },
};

const AzurePage = z.object({
  Items: z.array(
    z.object({
      currencyCode: z.string(),
      retailPrice: z.number(),
      unitOfMeasure: z.string(),
      armRegionName: z.string(),
      armSkuName: z.string(),
      meterName: z.string(),
      productName: z.string(),
    }),
  ),
  NextPageLink: z.string().nullish(),
});

const MAX_PAGES = 50;
const PAGE_HOST = "prices.azure.com";

export function azureFilter() {
  const skus = Object.keys(AZURE_SKUS)
    .map((s) => `armSkuName eq '${s}'`)
    .join(" or ");
  return `serviceName eq 'Virtual Machines' and type eq 'Consumption' and (${skus})`;
}

/** Azure Retail Prices API: Linux pay-as-you-go and Spot list prices per region. Availability is not published. */
export const azureCollector: Collector = {
  provider: "azure",
  async collect(fetchJson) {
    const offers: Offer[] = [];
    let url: string | null | undefined = `https://${PAGE_HOST}/api/retail/prices?${new URLSearchParams({ $filter: azureFilter() })}`;
    for (let page = 0; url && page < MAX_PAGES; page++) {
      if (new URL(url).host !== PAGE_HOST) throw new Error("unexpected Azure pagination host");
      const { Items, NextPageLink } = AzurePage.parse(await fetchJson(url));
      for (const item of Items) {
        const sku = AZURE_SKUS[item.armSkuName];
        if (!sku || item.currencyCode !== "USD" || item.unitOfMeasure !== "1 Hour") continue;
        if (item.productName.includes("Windows") || item.meterName.includes("Low Priority")) continue;
        offers.push({
          provider: "azure",
          gpuModel: sku.gpuModel,
          pricingType: item.meterName.includes("Spot") ? "spot" : "on_demand",
          location: item.armRegionName,
          pricePerGpuHour: item.retailPrice / sku.gpus,
          available: null,
        });
      }
      url = NextPageLink;
    }
    return offers;
  },
};
