/**
 * Phone geometry (spec/src/map-view.md §The grammar): the place card never
 * hides the page the user just asked for, its Close stays reachable, and the
 * lowered sheet still shows its whole top bar and the map's credits.
 */
import { devices, expect, type Page, test } from "@playwright/test";

const { defaultBrowserType: _browser, ...phone } = devices["iPhone 13 Mini"];
test.use(phone);

async function savePlaces(page: Page) {
  await page.goto("/");
  await expect(page.getByTestId("lists-page")).toBeVisible();
  await page.evaluate(async () => {
    const { getDefaultRepo } = await import("/src/data/RepoContext.tsx" as string);
    for (const [i, name] of ["Alpha", "Beta"].entries()) {
      await getDefaultRepo().savePlace({
        name,
        lat: 38.71 + i / 100,
        lng: -9.14,
        provenance: { source: "user" },
      });
    }
  });
  await expect(page.getByTestId("library-place")).toHaveCount(2);
}

test("search and Settings are not left behind an open place card", async ({ page }) => {
  await savePlaces(page);
  await page.getByTestId("pane-expand").click();
  const card = page.getByTestId("place-details");

  await page.getByTestId("library-place").first().click();
  await expect(card).toBeVisible();
  const search = page.getByRole("combobox", { name: "Add a place" });
  await search.click();
  await expect(card).toHaveCount(0);
  await expect(search).toBeFocused();
  await page.keyboard.press("Escape");

  await page.getByTestId("library-place").first().click();
  await expect(card).toBeVisible();
  await page.getByTestId("settings-gear").click();
  await expect(card).toHaveCount(0);
});

test("Close stays in view when the place card is scrolled", async ({ page }) => {
  await savePlaces(page);
  await page.getByTestId("library-place").first().click();
  const card = page.getByTestId("place-details");
  await card.evaluate((el) => el.scrollTo(0, el.scrollHeight));
  await expect(card.getByRole("button", { name: "Close" })).toBeInViewport({ ratio: 1 });
});

test("the lowered sheet shows its whole top bar, with the map credit above it", async ({
  page,
}) => {
  await page.goto("/");
  await page.getByTestId("pane-collapse").click();
  await expect(page.getByTestId("app-shell")).toHaveAttribute("data-sheet-detent", "peek");
  const search = page.getByRole("combobox", { name: "Add a place" });
  await expect(search).toBeInViewport({ ratio: 1 });
  const credit = await page.getByTestId("map-attribution").boundingBox();
  const sheet = await page.getByTestId("content-pane").boundingBox();
  expect((credit?.y ?? 0) + (credit?.height ?? 0)).toBeLessThanOrEqual((sheet?.y ?? 0) + 1);

  // Searching from there raises the sheet, so results have a page to land on.
  await search.click();
  await expect(page.getByTestId("app-shell")).toHaveAttribute("data-sheet-detent", "half");
});
