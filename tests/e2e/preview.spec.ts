// Preview: showtimes when placing a show, and park hours under the date bar.
import { test, expect, type Page } from "@playwright/test";
import { seedTrip, fakeParkData, atParkTime, drag, dayItems, SEED } from "./helpers";

async function openDay(page: Page, day: string) {
  await page.goto("/preview");
  await page.getByRole("button", { name: new RegExp(day) }).click();
}

async function dropShowOn(page: Page, slot: string) {
  const card = page.getByTestId("pool-item").filter({ hasText: "The Dapper Dans" });
  const target = page.getByTestId(`slot-${slot}`);
  await target.scrollIntoViewIfNeeded();
  const a = (await card.boundingBox())!;
  const b = (await target.boundingBox())!;
  await drag(page, { x: a.x + 30, y: a.y + a.height / 2 }, { x: b.x + b.width / 2, y: b.y + b.height / 2 });
}

test.beforeEach(async ({ page }) => {
  await atParkTime(page);
  await fakeParkData(page);
  await seedTrip(page);
});

test("A show dropped on 1:00 PM takes its 1:10 showtime and length (the day's own times)", async ({ page }) => {
  await openDay(page, "10/15");
  await dropShowOn(page, "13:00");
  await expect.poll(async () => (await dayItems(page)).find((i) => i.title === "The Dapper Dans")).toMatchObject({ date: "2026-10-15", scheduledTime: "13:10", durationMinutes: 20 });
});

test("On a later Friday it uses the latest Friday's showtimes from the weekday guide", async ({ page }) => {
  await openDay(page, "10/16");
  await dropShowOn(page, "14:00");
  await expect.poll(async () => (await dayItems(page)).find((i) => i.title === "The Dapper Dans")?.scheduledTime).toBe("14:20");
});

test("Park hours: both parks, and a ticketed event", async ({ page }) => {
  await openDay(page, "10/15");
  const hours = page.getByRole("note", { name: "Park hours" });
  await expect(hours).toContainText("Disneyland 8 AM – 12 AM");
  await expect(hours).toContainText("California Adventure 8 AM – 10 PM");
  await page.getByRole("button", { name: /10\/16/ }).click();
  await expect(hours).toContainText("Special Ticketed Event 6 PM – 11 PM");
});

test("Park hours not posted yet say so", async ({ page }) => {
  await openDay(page, "10/17");
  await expect(page.getByText(/aren.t posted yet/)).toBeVisible();
});

test.describe("when Storage can't be reached", () => {
  test.beforeEach(async ({ page }) => {
    await page.unrouteAll({ behavior: "ignoreErrors" });
    await fakeParkData(page, "blocked");
  });
  test("park hours say they couldn't be loaded (not 'not posted')", async ({ page }) => {
    await openDay(page, "10/15");
    await expect(page.getByText(/couldn.t be loaded/)).toBeVisible();
    await expect(page.getByText(/aren.t posted yet/)).toHaveCount(0);
  });
});

// The phone's map (MiniParkMap): an item with no land of its own gets its
// land from park data, so it has a badge, and tapping a land narrows the
// Timeline to it, as on Pal's Home (src/lib/item-land.ts, PlayMobileLayout).
test("On a phone, the map counts every item by land and a tap shows that land's", async ({ page }) => {
  const NOW = 1_792_000_000_000;
  const matterhorn = { id: "di_matterhorn", tripId: "trip_test", userId: "user_primary", date: "2026-10-15", scheduledTime: "11:00", sortOrder: 1, title: "Matterhorn Bobsleds", itemType: "ride", parkDataId: "disneyland__matterhorn-bobsleds", completed: false, createdAt: NOW, updatedAt: NOW };
  await seedTrip(page, { ...SEED, dayItems: [...SEED.dayItems, matterhorn] });
  await page.setViewportSize({ width: 390, height: 844 });
  await openDay(page, "10/15");
  const fantasyland = page.locator('[data-testid="map-land"][data-land="Fantasyland"]');
  await expect(fantasyland).toHaveAttribute("data-count", "1");
  await expect(page.locator('[data-testid="map-land"][data-land="Tomorrowland"]')).toHaveAttribute("data-count", "1");
  await page.getByRole("button", { name: /Timeline/ }).click();
  await fantasyland.click();
  await expect(page.getByText("Showing: Fantasyland")).toBeVisible();
  await expect(page.getByText("Matterhorn Bobsleds")).toBeVisible();
  await expect(page.getByText("Space Mountain")).toHaveCount(0);
  await page.getByRole("button", { name: "Show All" }).click();
  await expect(page.getByText("Space Mountain")).toBeVisible();
});

// Park alerts (data/parkAlerts.json, @shared/park-alerts): the day's alerts
// for the day's resort show above the timeline; cancelled ones and other
// resorts' don't, and an unreadable file shows nothing rather than old news.
test("Park alerts show on their own days, urgent first", async ({ page }) => {
  await openDay(page, "10/15");
  const banner = page.getByTestId("park-alerts");
  await expect(banner.getByRole("alert")).toContainText("Disneyland closes at 8 PM today because of weather");
  await expect(banner).not.toContainText("A cancelled alert");
  await expect(banner).not.toContainText("Another resort's alert");
  await openDay(page, "10/16");
  await expect(page.getByTestId("park-alerts")).toContainText("California Adventure now closes at 8 PM tomorrow");
  await openDay(page, "10/17");
  await expect(page.getByTestId("park-alerts")).toHaveCount(0);
});

test("With the live alerts unreadable, no banner shows", async ({ page }) => {
  await fakeParkData(page, "blocked");
  await openDay(page, "10/15");
  await expect(page.getByText("Park hours", { exact: false }).first()).toBeVisible();
  await expect(page.getByTestId("park-alerts")).toHaveCount(0);
});
