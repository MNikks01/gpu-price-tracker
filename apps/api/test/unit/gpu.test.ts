import { describe, expect, it } from "vitest";
import { aggregate, normalizeGpu, type Offer } from "../../src/modules/collection/gpu.js";

describe("normalizeGpu", () => {
  it.each([
    ["NVIDIA H100 80GB HBM3", undefined, "H100"],
    ["H100 NVL", undefined, "H100"],
    ["H200 NVL", undefined, "H200"],
    ["NVIDIA GH200", undefined, null],
    ["RTX 4090", undefined, "RTX-4090"],
    ["NVIDIA GeForce RTX 3090 Ti", undefined, null],
    ["RTX 6000Ada", undefined, "RTX-6000-ADA"],
    ["NVIDIA RTX 6000 Ada Generation", undefined, "RTX-6000-ADA"],
    ["NVIDIA A100-SXM4-40GB", undefined, "A100-40GB"],
    ["A100 PCIE", 80, "A100-80GB"],
    ["A100 PCIE", undefined, null],
    ["NVIDIA L40S", undefined, "L40S"],
    ["NVIDIA L40", undefined, "L40"],
    ["NVIDIA L4", undefined, "L4"],
    ["CMP 170HX", undefined, null],
  ])("%s (%s GB) -> %s", (raw, mem, expected) => {
    expect(normalizeGpu(raw, mem)).toBe(expected);
  });
});

describe("aggregate", () => {
  const o = (price: number, available: number | null, location = "US"): Offer => ({
    provider: "p",
    gpuModel: "H100",
    pricingType: "on_demand",
    location,
    pricePerGpuHour: price,
    available,
  });

  it("keeps the minimum price and sums availability per group", () => {
    expect(aggregate([o(3, 1), o(2, 4), o(5, 2, "DE")])).toEqual([{ ...o(2, 5) }, o(5, 2, "DE")]);
  });
  it("treats any unknown availability as unknown", () => {
    expect(aggregate([o(3, 1), o(2, null)])[0]!.available).toBeNull();
  });
  it("drops zero, negative and non-finite prices", () => {
    expect(aggregate([o(0, 1), o(-1, 1), o(Number.NaN, 1)])).toEqual([]);
  });
});
