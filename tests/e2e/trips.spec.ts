// Home's New Trip menu, the Edit Trip page, and dates in park time.
import { test, expect, type Page } from "@playwright/test";
import { seedTrip, fakeParkData, atParkTime, rows, TRIP_ID } from "./helpers";

test.beforeEach(async ({ page }) => {
  await fakeParkData(page);
});

test("Quick Trip makes today's trip, stays on Home, and Undo removes it", async ({ page }) => {
  await atParkTime(page);
  await seedTrip(page);
  await page.getByRole("button", { name: /New Trip$/ }).click();
  await page.getByRole("menuitem", { name: /Quick Trip/ }).click();
  await expect(page.getByText("Created “New Trip – Oct 15”")).toBeVisible();
  await expect(page).toHaveURL(/\/$/);
  // Selected, and still selected once the trip list catches up (it went back to the trip before: AppInit)
  await page.waitForTimeout(500);
  await expect(page.getByRole("link", { name: "Edit trip: New Trip – Oct 15" })).toBeVisible();
  await page.getByRole("button", { name: "Undo" }).click();
  await expect(page.getByText("New Trip – Oct 15")).toHaveCount(0);
});

test.describe("quick trips for a day", () => {
  test.beforeEach(async ({ page }) => {
    await atParkTime(page);
    await seedTrip(page);
  });
  const choose = async (page: Page, kind: string) => {
    await page.getByRole("button", { name: /New Trip$/ }).click();
    await page.getByRole("menuitem", { name: kind }).click();
  };

  test("Dining: the name follows the day, and Pick opens on Dining", async ({ page }) => {
    await choose(page, "Dining");
    await expect(page.getByLabel("Trip name")).toHaveValue("New Trip – Oct 15");
    await page.getByLabel("Day", { exact: true }).fill("2026-11-02");
    await expect(page.getByLabel("Trip name")).toHaveValue("New Trip – Nov 2");
    await page.getByRole("button", { name: "Make Trip" }).click();
    await expect(page).toHaveURL(/\/plan$/);
    await expect(page.getByRole("button", { name: /Clear filters/ })).toBeVisible();
    await expect(page.getByRole("heading", { name: "New Trip – Nov 2" })).toBeVisible(); // the new trip's Pick
    await expect(page.getByPlaceholder("Search dining…")).toBeVisible(); // and the catalog beside it
    const made = (await rows<{ name: string; startDate: string; endDate: string }>(page, "trips")).find((t) => t.name === "New Trip – Nov 2");
    expect(made).toMatchObject({ startDate: "2026-11-02", endDate: "2026-11-02" });
  });

  test("Special Event takes the day's event name, and says when there isn't one", async ({ page }) => {
    await page.route(/hours\/2026-10-20\.json/, (route) => route.fulfill({ json: { date: "2026-10-20", disneyland: null, californiaadventure: { specialHours: [{ description: "Halloween Party" }] } } }));
    await choose(page, "Special Event");
    await expect(page.getByText("No ticketed event is listed for that day.")).toBeVisible();
    await page.getByLabel("Day", { exact: true }).fill("2026-10-16"); // the park data only says "Special Ticketed Event"
    await expect(page.getByText("its name isn't listed")).toBeVisible();
    await expect(page.getByLabel("Trip name")).toHaveValue("New Trip – Oct 16");
    await page.getByLabel("Day", { exact: true }).fill("2026-10-20");
    await expect(page.getByLabel("Trip name")).toHaveValue("Halloween Party");
    await page.getByLabel("Trip name").fill("Party night");
    await page.getByLabel("Day", { exact: true }).fill("2026-12-20");
    await expect(page.getByText("park hours weren't found")).toBeVisible();
    await expect(page.getByLabel("Trip name")).toHaveValue("Party night");
    await page.getByRole("button", { name: "Make Trip" }).click();
    await expect(page.getByText("Created “Party night”")).toBeVisible();
    await expect(page).toHaveURL(/\/$/);
    await page.getByRole("button", { name: "Undo" }).click();
    await expect(page.getByText("Party night")).toHaveCount(0);
  });

  test("Collections opens the collection, and a trip needs a name", async ({ page }) => {
    await choose(page, "Collections");
    await page.getByLabel("Trip name").fill(" ");
    await page.getByRole("button", { name: "Make Trip" }).click();
    await expect(page.getByText("Give the trip a name.")).toBeVisible();
    await page.getByLabel("Trip name").fill("Pin day");
    await page.getByRole("button", { name: "Make Trip" }).click();
    await expect(page).toHaveURL(/\/collection$/);
  });
});

test("Edit Trip: a hotel booked for the trip's dates follows when they change", async ({ page }) => {
  await seedTrip(page);
  await page.goto(`/trip?id=${TRIP_ID}`);
  const dates = page.locator("#general input[type=date]");
  await dates.nth(0).fill("2026-10-20");
  await dates.nth(1).fill("2026-10-23");
  const hotel = page.locator("#hotels input[type=date]");
  await expect(hotel.nth(0)).toHaveValue("2026-10-20");
  await expect(hotel.nth(1)).toHaveValue("2026-10-23");
});

test("At 6:30 PM Pacific a trip ending today is still a future trip (UTC is already tomorrow)", async ({ page }) => {
  await atParkTime(page, new Date("2026-10-17T18:30:00-07:00"));
  await seedTrip(page);
  await expect(page.getByText("Test Trip").first()).toBeVisible();
  await expect(page.getByText(/^Recent Trips$/i)).toHaveCount(0);
});

test("The timeline's now marker stays on today in the evening", async ({ page }) => {
  await atParkTime(page, new Date("2026-10-15T18:40:00-07:00"));
  await seedTrip(page);
  await page.goto("/preview");
  await page.getByRole("button", { name: /10\/15/ }).click();
  await expect(page.getByTestId("slot-18:30").locator("..").getByTestId("now-marker")).toHaveCount(1);
});

test.describe("east of UTC", () => {
  test.use({ timezoneId: "Europe/Berlin" });
  test("Preview's day tabs are the trip's own dates", async ({ page }) => {
    await seedTrip(page);
    await page.goto("/preview");
    for (const d of ["10/14", "10/15", "10/16", "10/17"]) await expect(page.getByRole("button", { name: new RegExp(d) })).toBeVisible();
    await expect(page.getByRole("button", { name: /10\/13|10\/18/ })).toHaveCount(0);
  });
});

test.describe("the top bar's trip name opens Edit Trip and comes back", () => {
  test.beforeEach(async ({ page }) => { await seedTrip(page); });

  // /plan's label is Pick, /preview's is Plan (28 Nov 2026)
  test("from Pick: '← Pick', and Cancel returns to Pick", async ({ page }) => {
    await page.goto("/plan");
    await page.getByRole("link", { name: "Edit trip: Test Trip" }).click();
    await expect(page).toHaveURL(/\/trip\?id=trip_test&from=%2Fplan$/);
    await page.getByRole("button", { name: "← Pick" }).click();
    await expect(page).toHaveURL(/\/plan$/);
  });

  test("from Plan: Save returns to Plan", async ({ page }) => {
    await page.goto("/preview");
    await page.getByRole("link", { name: "Edit trip: Test Trip" }).click();
    await page.locator("#general input").first().fill("Test Trip Renamed");
    await page.getByRole("button", { name: "Save", exact: true }).click();
    await expect(page).toHaveURL(/\/preview$/);
    await expect(page.getByRole("link", { name: "Edit trip: Test Trip Renamed" })).toBeVisible();
  });

  test("a crafted from= to another site is ignored (back goes Home)", async ({ page }) => {
    await page.goto(`/trip?id=${TRIP_ID}&from=${encodeURIComponent("https://example.com/")}`);
    await expect(page.getByRole("button", { name: "← Home" })).toBeVisible();
    await page.goto(`/trip?id=${TRIP_ID}&from=${encodeURIComponent("//example.com")}`);
    await page.getByRole("button", { name: "← Home" }).click();
    await expect(page).toHaveURL(/localhost:3000\/$/);
  });

  test("on the Edit Trip page itself the trip name isn't a link", async ({ page }) => {
    await page.goto(`/trip?id=${TRIP_ID}`);
    await expect(page.getByRole("link", { name: /Edit trip:/ })).toHaveCount(0);
  });
});
