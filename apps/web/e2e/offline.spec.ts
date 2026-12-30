/**
 * The cached shell launches offline (spec/src/architecture.md: local-first —
 * the app works with no network). Runs against the production build + service
 * worker (offline-preview project) — the dev server has no SW. The basemap
 * style is same-origin and precached, so even the map renders offline.
 */
import { expect, test } from "@playwright/test";

test.describe("offline shell", () => {
  test("an already-opened installation launches offline", async ({ page, context }) => {
    // First visit online: register the service worker and let precache finish.
    await page.goto("/");
    await expect(page.locator(".maplibregl-canvas")).toBeVisible();
    await page.evaluate(async () => {
      await navigator.serviceWorker.ready;
    });
    // The SW must control the page before we can rely on its cache.
    await page.reload();
    await page.evaluate(async () => {
      if (!navigator.serviceWorker.controller) {
        await new Promise((resolve) => {
          navigator.serviceWorker.addEventListener("controllerchange", resolve, { once: true });
        });
      }
    });

    // Kill the network and relaunch.
    await context.setOffline(true);
    await page.reload();

    // The shell renders from the SW cache: the search-first top bar (home
    // affordance + search field), map (precached local style),
    // attribution.
    await expect(page.getByTestId("home-link")).toBeVisible();
    await expect(page.getByRole("img", { name: "Psst", exact: true })).toHaveJSProperty(
      "naturalWidth",
      320,
    );
    const icons = await page.evaluate(async () => {
      const manifest = await (await fetch("/manifest.webmanifest")).json();
      return Promise.all(
        manifest.icons.map(async ({ src }: { src: string }) => {
          const response = await fetch(src);
          return response.ok ? response.headers.get("content-type")?.split(";")[0] : null;
        }),
      );
    });
    expect(icons).toEqual(["image/png", "image/png", "image/svg+xml"]);
    await expect(page.getByTestId("add-place-field")).toBeVisible();
    await expect(page.locator(".maplibregl-canvas")).toBeVisible();
    await expect(page.getByTestId("map-attribution")).toContainText("© OpenStreetMap contributors");

    // Client-side notebook routes work offline too: Settings behind the
    // bottom-left gear chip, home behind the wordmark.
    await page.getByTestId("settings-gear").click();
    await expect(page.getByTestId("settings-page")).toBeVisible();
    await page.getByTestId("home-link").click();
    await expect(page.getByTestId("lists-page")).toBeVisible();

    await context.setOffline(false);
  });
});

test("a missing hosted style leaves pins usable and retries on reconnect", async ({
  page,
  context,
}) => {
  // Replace only the style fixture in this isolated installation with a
  // cache miss, like a hosted style that isn't part of the app shell.
  await page.goto("/");
  await page.evaluate(async () => {
    await navigator.serviceWorker.ready;
    for (const name of await caches.keys()) {
      const cache = await caches.open(name);
      await cache.delete("/test-style.json", { ignoreSearch: true });
    }
  });
  await context.setOffline(true);
  await page.reload();
  await page
    .getByRole("combobox", { name: "Add a place" })
    .fill("https://maps.apple.com/?ll=38.7207,-9.1352&q=Ramiro");
  await page.getByTestId("save-place").click();
  const map = page.getByTestId("map-canvas");
  await expect(map).toHaveAttribute("data-pins", "1");
  await expect(map).toHaveAttribute("data-selection", "1");

  const style = page.waitForResponse((r) => r.url().includes("/test-style.json") && r.ok());
  await context.setOffline(false);
  await style;
  await expect(page.getByText("Map unavailable.")).toHaveCount(0);
  await expect(page.getByTestId("place-details")).toContainText("Ramiro");
  await expect(map).toHaveAttribute("data-pins", "1");
});

test("the notebook still works offline without WebGL", async ({ page, context }) => {
  await page.goto("/");
  await page.evaluate(async () => {
    await navigator.serviceWorker.ready;
  });
  await page.addInitScript(() => {
    const original = HTMLCanvasElement.prototype.getContext;
    Object.defineProperty(HTMLCanvasElement.prototype, "getContext", {
      value(this: HTMLCanvasElement, type: string, ...args: unknown[]) {
        return type.includes("webgl") ? null : Reflect.apply(original, this, [type, ...args]);
      },
    });
  });
  await context.setOffline(true);
  await page.reload();
  await expect(page.getByRole("button", { name: "Retry map" })).toBeVisible();
  await page.getByTestId("settings-gear").click();
  await expect(page.getByTestId("settings-page")).toBeVisible();
});

test("only viewed first-party map assets are reused offline", async ({ page, context }) => {
  const tile = "https://tiles.psst.place/world-20261216/1/0/1.mvt";
  const api = "https://api.psst.place/s/lists/example";
  const responses = [tile, api];
  for (const url of responses) {
    await context.route(url, (route) =>
      route.fulfill({ headers: { "Access-Control-Allow-Origin": "*" }, body: "fixture" }),
    );
  }
  await page.goto("/");
  await page.evaluate(async () => {
    await navigator.serviceWorker.ready;
  });
  await page.reload();
  const read = (url: string) =>
    page.evaluate(async (url) => {
      try {
        return await (await fetch(url)).text();
      } catch {
        return null;
      }
    }, url);
  for (const url of responses) expect(await read(url)).toBe("fixture");
  await expect
    .poll(() => page.evaluate(async (url) => !!(await caches.match(url)), tile))
    .toBe(true);
  await context.unrouteAll();
  await context.setOffline(true);
  expect(await read(tile)).toBe("fixture");
  expect(await read(api)).toBeNull();
});

test("a shared link waits for the service and checks for revocation on reconnect", async ({
  page,
  context,
}) => {
  await page.goto("/");
  await page.evaluate(async () => {
    await navigator.serviceWorker.ready;
  });
  await context.setOffline(true);
  await page.goto("/l/example");
  await expect(page.getByText("Reconnect to open this shared list.")).toBeVisible();
  await context.route("**/s/lists/example", (route) => route.fulfill({ status: 410 }));
  await context.setOffline(false);
  await expect(page.getByTestId("published-error")).toHaveAttribute("data-reason", "gone");
});
