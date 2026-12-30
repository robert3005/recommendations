import { type BrowserContext, expect, test } from "@playwright/test";
import { createShareApp, MemoryStorage } from "@psst/share-service";

test("a synced library opens offline, saves edits and sends them on reconnect", async ({
  browser,
  context,
  page,
  baseURL,
}) => {
  // Two independent IndexedDBs, one in-memory service. Keep the real PWA
  // worker in control of navigation and assets, even across a cold launch.
  const service = createShareApp({ storage: new MemoryStorage() });
  const connect = (device: BrowserContext) =>
    device.route("**/y/**", async (route) => {
      const request = route.request();
      const response = await service.request(request.url(), {
        method: request.method(),
        headers: request.headers(),
        body: request.postData(),
      });
      await route.fulfill({ status: response.status, body: await response.text() });
    });
  const other = await browser.newContext({ baseURL });
  try {
    await connect(other);
    await connect(context);
    const first = await other.newPage();
    await first.goto("/");
    await other.route("https://api.stadiamaps.com/**", (route) => route.abort());
    await first
      .getByRole("combobox", { name: "Add a place" })
      .fill("https://maps.apple.com/?ll=38.7207,-9.1352&q=Cervejaria%20Ramiro");
    await first.getByTestId("field-list-choice").fill("Lisbon");
    await first.getByTestId("field-create-option").click();
    await first.getByTestId("place-details").getByRole("button", { name: "Close" }).click();
    await first.getByTestId("settings-gear").click();
    await first.getByTestId("sync-start").click();
    const code = await first.getByTestId("sync-code").innerText();

    await page.goto("/settings");
    await page.evaluate(async () => {
      await navigator.serviceWorker.ready;
    });
    await page.getByTestId("sync-join-code").fill(code);
    await page.getByTestId("sync-join").click();
    await expect(page.getByTestId("sync-status")).toContainText("Last synced");
    await page.getByTestId("home-link").click();
    const listPath = await page.getByRole("link", { name: /Lisbon/ }).getAttribute("href");
    if (!listPath) throw new Error("Missing list URL");
    await page.close();

    await context.setOffline(true);
    const offline = await context.newPage();
    await offline.goto(listPath);
    await expect(offline.getByTestId("place-item")).toContainText("Cervejaria Ramiro");
    await expect(offline.getByTestId("map-canvas")).toHaveAttribute("data-pins", "1");
    const field = offline.getByRole("combobox", { name: "Add a place" });
    await field.fill("Ramiro");
    await expect(offline.getByTestId("search-status")).toContainText("saved places only");
    await offline.getByTestId("search-library-option").click();
    await offline.getByTestId("tag-input").fill("shellfish");
    await offline.getByTestId("tag-input").press("Enter");
    await expect(offline.getByTestId("own-tags")).toContainText("shellfish");

    await offline.reload();
    await field.fill("shellfish");
    await expect(offline.getByTestId("search-library-option")).toContainText("Cervejaria Ramiro");
    await offline.getByTestId("settings-gear").click();
    const status = offline.getByTestId("sync-status");
    await expect(status).toContainText("Offline");
    await expect(status).toContainText("Last synced");
    await expect(offline.getByTestId("sync-now")).toBeDisabled();

    const push = offline.waitForResponse((res) => res.url().endsWith("/rows") && res.ok());
    await context.setOffline(false);
    await push;
    await expect(status).toContainText("Up to date");
    await first.getByTestId("sync-now").click();
    await first.getByTestId("home-link").click();
    await first.getByRole("combobox", { name: "Add a place" }).fill("shellfish");
    await expect(first.getByTestId("search-library-option")).toContainText("Cervejaria Ramiro");
  } finally {
    await other.close();
  }
});
