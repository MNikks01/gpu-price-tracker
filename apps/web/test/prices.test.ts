import { describe, expect, it } from "vitest";
import { GpuModel, type Price } from "@/lib/api";
import { buildChart, summarise, usd } from "@/lib/prices";

const price = (provider: string, pricingType: Price["pricingType"], pricePerGpuHour: number, gpuModel = "H100"): Price => ({
  provider,
  gpuModel,
  pricingType,
  pricePerGpuHour,
  location: "x",
  available: null,
  observedAt: "2026-11-29T00:00:00Z",
});

describe("summarise", () => {
  it("picks the cheapest on-demand and spot listing per model and counts providers", () => {
    const [h100, a10] = [
      summarise([
        price("vast", "on_demand", 2.5),
        price("azure", "on_demand", 6.9),
        price("azure", "spot", 1.4),
        price("vast", "on_demand", 0.3, "A10"),
      ])[1]!,
      null,
    ];
    expect(h100.onDemand?.provider).toBe("vast");
    expect(h100.spot?.pricePerGpuHour).toBe(1.4);
    expect(h100.providers).toBe(2);
    expect(a10).toBeNull();
  });
});

describe("buildChart", () => {
  const pts = [
    { bucket: "2026-11-29T00:00:00Z", provider: "vast", minPrice: 2, avgPrice: 2 },
    { bucket: "2026-11-29T02:00:00Z", provider: "vast", minPrice: 3, avgPrice: 3 },
    { bucket: "2026-11-29T01:00:00Z", provider: "azure", minPrice: 5, avgPrice: 5 },
  ];
  it("returns null without points", () => expect(buildChart([])).toBeNull());
  it("draws one series per provider inside the plot area, cheaper prices lower", () => {
    const c = buildChart(pts, 720, 260)!;
    expect(c.series.map((s) => s.provider).sort()).toEqual(["azure", "vast"]);
    const vast = c.series.find((s) => s.provider === "vast")!;
    expect(vast.path.startsWith("M56.0,")).toBe(true);
    expect(vast.last.x).toBeCloseTo(704);
    const azure = c.series.find((s) => s.provider === "azure")!;
    expect(azure.last.y).toBeLessThan(vast.last.y);
    for (const s of c.series) expect(s.last.y).toBeGreaterThanOrEqual(12);
  });
  it("handles a single point", () => {
    const single = buildChart([pts[0]!])!;
    expect(single.series[0]!.path).toMatch(/^M\d/);
    expect(single.xTicks).toHaveLength(1);
  });
});

describe("helpers", () => {
  it("formats prices and validates GPU model params", () => {
    expect(usd(2.5)).toBe("$2.50");
    expect(usd(0.1234)).toBe("$0.123");
    expect(GpuModel.parse("h100")).toBe("H100");
    expect(GpuModel.safeParse("../x").success).toBe(false);
  });
});
