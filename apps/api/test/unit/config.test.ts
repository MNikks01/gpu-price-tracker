import { describe, expect, it } from "vitest";
import { loadConfig } from "../../src/config.js";

describe("loadConfig", () => {
  it("applies safe defaults", () => {
    const c = loadConfig({ DATABASE_URL: "postgres://u:p@localhost:5432/db" });
    expect(c).toMatchObject({ PORT: 3000, COLLECT_INTERVAL_MINUTES: 15, WEBHOOK_ALLOW_INSECURE: false, TRUST_PROXY: false });
  });
  it("fails fast on bad values", () => {
    expect(() => loadConfig({})).toThrow(/DATABASE_URL/);
    expect(() => loadConfig({ DATABASE_URL: "postgres://x/db", WEBHOOK_ALLOW_INSECURE: "maybe" })).toThrow(/WEBHOOK_ALLOW_INSECURE/);
  });
});
