import { expect, test } from "@playwright/test";

test("Psst has a named SVG favicon, a legacy icon and an Apple touch icon", async ({ page }) => {
  await page.goto("/");
  await expect(page).toHaveTitle("Psst");
  for (const [rel, href, type] of [
    ["icon", "/icon.svg", "image/svg+xml"],
    ["icon", "/favicon.ico", "image/"],
    ["apple-touch-icon", "/apple-touch-icon.png", "image/png"],
  ] as const) {
    await expect(page.locator(`link[rel="${rel}"][href="${href}"]`)).toHaveCount(1);
    const response = await page.request.get(href);
    expect(response.ok()).toBe(true);
    expect(response.headers()["content-type"]).toContain(type);
    if (href.endsWith(".svg")) expect(await response.text()).toContain("<title>Psst</title>");
  }
});
