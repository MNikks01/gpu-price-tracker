import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { azureCollector, azureFilter } from "../../src/modules/collection/collectors/azure.js";
import { runpodCollector } from "../../src/modules/collection/collectors/runpod.js";
import type { FetchJson } from "../../src/modules/collection/collectors/types.js";
import { vastCollector } from "../../src/modules/collection/collectors/vast.js";
import { PRICING_TYPES } from "../../src/modules/collection/gpu.js";

const fixture = (name: string) => JSON.parse(readFileSync(new URL(`../fixtures/${name}.json`, import.meta.url), "utf8"));
const serve = (...pages: unknown[]): FetchJson & { urls: string[] } => {
  const urls: string[] = [];
  const fn = async (url: string) => {
    urls.push(url);
    return pages.shift();
  };
  return Object.assign(fn, { urls });
};

const valid = (offers: { pricePerGpuHour: number; pricingType: string; gpuModel: string }[]) => {
  expect(offers.length).toBeGreaterThan(0);
  for (const o of offers) {
    expect(o.pricePerGpuHour).toBeGreaterThan(0);
    expect(PRICING_TYPES).toContain(o.pricingType);
    expect(o.gpuModel).toMatch(/^[A-Z0-9-]+$/);
  }
};

describe("vastCollector", () => {
  it("converts machine prices to per-GPU on-demand and spot offers", async () => {
    const offers = await vastCollector.collect(serve(fixture("vast")));
    valid(offers);
    const raw = fixture("vast").offers.find((o: { gpu_name: string }) => o.gpu_name === "H200");
    const h200 = offers.find((o) => o.gpuModel === "H200" && o.pricingType === "on_demand")!;
    expect(h200.pricePerGpuHour).toBeCloseTo(raw.dph_total / raw.num_gpus);
    expect(h200.location).toMatch(/^[A-Z]{2}$|^unknown$/);
    expect(offers.some((o) => o.gpuModel === "RTX-PRO-5000")).toBe(false); // untracked model
  });
});

describe("runpodCollector", () => {
  it("emits one offer per cloud tier with a positive price", async () => {
    const offers = await runpodCollector.collect(serve(fixture("runpod")));
    valid(offers);
    expect(offers).toContainEqual({
      provider: "runpod",
      gpuModel: "H100",
      pricingType: "on_demand",
      location: "secure-cloud",
      pricePerGpuHour: 4.39,
      available: null,
    });
    expect(offers.filter((o) => o.gpuModel === "A100-40GB").map((o) => o.location)).toEqual(["community-cloud"]); // securePrice 0 = not offered
  });
  it("skips tiers RunPod flags as not offered, and MIG slices", async () => {
    const gpu = (id: string, displayName: string, extra: object) => ({
      id,
      displayName,
      memoryInGb: 141,
      securePrice: 3.79,
      communityPrice: 0.5,
      secureSpotPrice: null,
      communitySpotPrice: null,
      ...extra,
    });
    const offers = await runpodCollector.collect(
      serve({
        data: {
          gpuTypes: [
            gpu("NVIDIA H200 NVL", "H200 NVL", { secureCloud: true, communityCloud: false }),
            gpu("NVIDIA RTX PRO 6000 Blackwell Server Edition MIG 1g.24gb", "PRO 6000 MIG 24GB", {
              secureCloud: true,
              communityCloud: true,
            }),
          ],
        },
      }),
    );
    expect(offers.map((o) => [o.gpuModel, o.location, o.pricePerGpuHour])).toEqual([["H200", "secure-cloud", 3.79]]);
  });
  it("rejects a malformed response", async () => {
    await expect(runpodCollector.collect(serve({ errors: [{ message: "x" }] }))).rejects.toThrow();
  });
});

describe("azureCollector", () => {
  it("keeps Linux pay-as-you-go and Spot prices, divided per GPU", async () => {
    const offers = await azureCollector.collect(serve(fixture("azure")));
    valid(offers);
    const items = fixture("azure").Items as { armSkuName: string; meterName: string; productName: string; retailPrice: number }[];
    const h100 = items.find(
      (i) => i.armSkuName === "Standard_ND96isr_H100_v5" && !i.productName.includes("Windows") && !/Spot|Low Priority/.test(i.meterName),
    )!;
    expect(offers).toContainEqual(
      expect.objectContaining({ gpuModel: "H100", pricingType: "on_demand", pricePerGpuHour: h100.retailPrice / 8 }),
    );
    expect(offers.length).toBeLessThan(items.length); // Windows and Low Priority dropped
  });
  it("follows pagination only on the Azure host", async () => {
    const page = (next: string | null) => ({ Items: [], NextPageLink: next });
    const ok = serve(page("https://prices.azure.com/api/retail/prices?page=2"), page(null));
    await azureCollector.collect(ok);
    expect(ok.urls).toHaveLength(2);
    await expect(azureCollector.collect(serve(page("https://evil.example/x")))).rejects.toThrow(/host/);
  });
  it("builds an OData filter over the tracked SKUs", () => {
    expect(azureFilter()).toContain("armSkuName eq 'Standard_ND96isr_H100_v5'");
  });
});
