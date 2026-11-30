import { expect, test } from "@playwright/test";

const API = process.env.API_URL ?? "http://localhost:3000";
const KEY = process.env.E2E_API_KEY;

// The worker collects live provider prices on start; wait for the first run instead of seeding.
test.beforeAll(async ({ request }) => {
  await expect
    .poll(async () => ((await (await request.get(`${API}/v1/prices/latest`)).json()) as { prices: unknown[] }).prices.length, {
      timeout: 90_000,
    })
    .toBeGreaterThan(0);
});

test("prices table links each GPU to its history page", async ({ page }) => {
  await page.goto("/");
  await expect(page.getByRole("heading", { name: "Cheapest GPU per hour" })).toBeVisible();
  const first = page.locator("tbody a").first();
  const gpu = (await first.textContent()) ?? "";
  await first.click();
  await expect(page.getByRole("heading", { level: 1, name: gpu })).toBeVisible();
  await expect(page.getByRole("heading", { name: "Current prices by provider" })).toBeVisible();
  await expect(page.locator("svg").first()).toBeVisible();
});

test("collectors page shows every provider's last run", async ({ page }) => {
  await page.goto("/collectors");
  for (const p of ["vast", "runpod", "azure"]) await expect(page.getByText(p, { exact: false }).first()).toBeVisible();
});

test("alert form rejects a bad key and creates an alert with a valid one", async ({ page }) => {
  test.skip(!KEY, "E2E_API_KEY not set");
  await page.goto("/alerts");
  const fill = async (key: string) => {
    await page.getByLabel("API key").fill(key);
    await page.getByLabel("Max $ per GPU-hour").fill("0.5");
    await page.getByLabel("Webhook URL (https)").fill("https://example.com/hooks/gpu");
    await page.getByRole("button", { name: "Create alert" }).click();
  };
  await fill("gpt_not-a-real-key");
  await expect(page.locator("p.text-rose-600")).toBeVisible();
  await fill(KEY!);
  await expect(page.getByText("Signing secret, shown once")).toBeVisible();
  expect(await page.content()).not.toContain(KEY!);
});

test("unknown GPU shows not found and pages send security headers", async ({ page, request }) => {
  await page.goto("/gpu/NOPE-9000");
  await expect(page.getByRole("heading", { name: /not found/i })).toBeVisible();
  const res = await request.get("/");
  expect(res.headers()["x-frame-options"]).toBe("DENY");
  expect(res.headers()["content-security-policy"]).toContain("frame-ancestors 'none'");
});
