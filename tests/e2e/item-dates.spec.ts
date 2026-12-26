// Dates entered in Admin (refurbishments, seasons, closures; shared/item-dates.ts):
// what isn't there on the trip's days is left out of Pick, Add to Day and the
// name search, what's there on some is labelled, and what's already planned
// stays with a warning. Everything here is made up. Trip: 1–5 Feb 2027, seen
// from 5 Jan 2027.
import { test, expect, type Page } from "@playwright/test";
import { seedTrip, fakeParkData, atParkTime, SEED, TRIP_ID } from "./helpers";

type Dates = Array<{ status: string; begin: string | null; end: string | null; note?: string; season?: string }>;
const ride = (name: string, dates?: Dates, more: Record<string, unknown> = {}) => ({ name, land: "Tomorrowland", status: "operating", latitude: 33.811, longitude: -117.917, ...(dates ? { dates } : {}), ...more });

const RIDES = {
  version: "test", lastUpdated: "2027-01-05T10:00:00.000Z",
  disneyland: {
    "space-mountain": ride("Space Mountain", [{ status: "refurbishment", begin: "2027-02-03", end: "2027-03-14", note: "Reopens with new lights" }]),
    "all-week": ride("Closed All Week Coaster", [{ status: "refurbishment", begin: "2027-01-20", end: "2027-03-14" }]),
    "closed-now": ride("Closed Now Railroad", [{ status: "refurbishment", begin: "2027-01-02", end: "2027-01-20" }], { status: "refurbishment" }),
    "last-day": ride("Goodbye Boats", [{ status: "retired", begin: null, end: "2027-02-05" }]),
    "guess": ride("Unannounced Overlay", [{ status: "seasonal", begin: null, end: null, season: "Winter Nights" }], { status: "seasonal" }),
    "canoes": ride("Some Days Canoes", undefined, { status: "seasonal", someDays: true }),
    "plain": ride("Plain Railway"),
  },
};
const FEB_TRIP = { ...SEED.trips[0], startDate: "2027-02-01", endDate: "2027-02-05", hotels: [] };
const FEB = {
  ...SEED,
  trips: [FEB_TRIP],
  dayItems: [
    { ...SEED.dayItems[0], date: "2027-02-04" },
    { ...SEED.dayItems[0], id: "di_space_open", date: "2027-02-02" },
  ],
};

async function serveRides(page: Page, rides: unknown = RIDES) {
  await page.route(/\/data\/rides\.json/, (route) => route.fulfill({ contentType: "application/json", body: JSON.stringify(rides) }));
}

test.beforeEach(async ({ page }) => {
  await atParkTime(page, new Date("2027-01-05T10:00:00-08:00"));
  await fakeParkData(page);
  await serveRides(page);
});

const panel = (page: Page) => page.getByTestId("catalog-panel");

test("Pick leaves out a ride closed all week, labels one closed for part of it, and shows the rest when asked", async ({ page }) => {
  await seedTrip(page, FEB);
  await page.goto("/plan");
  const list = panel(page);
  await expect(list.getByText("Plain Railway")).toBeVisible();
  await expect(list.getByText("Closed Feb 3–5 of your trip")).toBeVisible();
  await expect(list.getByText("Last day Feb 5")).toBeVisible();
  await expect(list.getByText("Dates not announced")).toBeVisible();
  await expect(list.getByText("Runs on some days")).toBeVisible();
  await expect(list.getByText("Closed All Week Coaster")).toHaveCount(0);
  // closed today, open by February: just Open
  await expect(list.getByText("Closed Now Railroad")).toBeVisible();
  await expect(list.getByRole("button", { name: "✓ Open (5)" })).toBeVisible();
  await expect(list.getByRole("button", { name: "✓ Seasonal (1)" })).toBeVisible();

  const chip = list.getByRole("button", { name: "Not available (1)" });
  await expect(chip).toHaveAttribute("aria-pressed", "false");
  await list.getByLabel("Search rides").fill("closed all");
  await expect(list.getByText(/1 match isn.t available on these dates/)).toBeVisible();
  await chip.click();
  await expect(list.getByText("Closed All Week Coaster")).toBeVisible();
  await expect(list.getByText("Closed for refurbishment Jan 20–Mar 14")).toBeVisible();
});

test("A ride's details list its dates, with their notes", async ({ page }) => {
  await seedTrip(page, FEB);
  await page.goto("/plan");
  await panel(page).getByText("Space Mountain", { exact: true }).click();
  await expect(panel(page).getByText("Closed for refurbishment Feb 3–Mar 14: Reopens with new lights")).toBeVisible();
});

test("A planned ride that closes stays, with a warning on Pick and on the days it's closed", async ({ page }) => {
  await seedTrip(page, FEB);
  await page.goto("/plan");
  await expect(page.getByTestId("item-notice")).toHaveText("⚠️ Closed Feb 3–5 of your trip");
  await page.goto("/preview");
  const card = page.getByTestId("day-item").filter({ hasText: "Space Mountain" });
  await page.getByRole("button", { name: /2\/4/ }).click();
  await expect(card.getByTestId("item-notice")).toHaveText("⚠️ Closed for refurbishment Feb 3–Mar 14");
  await expect(page.getByTestId("pool-item").filter({ hasText: "Space Mountain" }).getByTestId("item-notice")).toBeVisible();
  await page.getByRole("button", { name: /2\/2/ }).click();
  await expect(card).toBeVisible();
  await expect(card.getByTestId("item-notice")).toHaveCount(0);
});

test("Add to Day leaves out what's closed that day, and has it on a day it's open", async ({ page }) => {
  await seedTrip(page, FEB);
  await page.goto("/preview");
  const openCatalog = async (day: RegExp) => {
    await page.getByRole("button", { name: day }).click();
    await page.getByRole("button", { name: "+ Add", exact: true }).first().click();
    await page.getByRole("button", { name: "Park catalog" }).click();
    await page.getByLabel("Search the park catalog").fill("mountain");
  };
  const result = page.getByRole("button", { name: /Space Mountain Tomorrowland · Disneyland/ });
  await openCatalog(/2\/4/);
  await expect(page.getByText(/No matches/)).toContainText("1 match isn't available on these dates");
  await expect(result).toHaveCount(0);
  await page.getByRole("button", { name: "Cancel" }).click();
  await openCatalog(/2\/2/);
  await expect(result).toBeVisible();
});

test("The name search in Add Wish names what isn't there instead of offering it", async ({ page }) => {
  await seedTrip(page, FEB);
  await page.goto("/plan");
  await expect(panel(page).getByText("Plain Railway")).toBeVisible();
  await page.getByRole("button", { name: "+ Custom wish" }).click();
  await page.getByPlaceholder(/Search rides, shows, dining, shops/).fill("tomorrowland");
  const option = (name: RegExp) => page.locator("button").filter({ hasText: name });
  await expect(option(/Space Mountain.*Closed Feb 3–5 of your trip/)).toBeVisible();
  await expect(option(/Closed All Week Coaster/)).toHaveCount(0);
  await expect(page.getByTestId("not-available-matches")).toContainText("Closed All Week Coaster: Closed for refurbishment Jan 20–Mar 14");
});

test("With no trip dates nothing is hidden, and labels say what's coming; a past trip is left as it was", async ({ page }) => {
  await seedTrip(page, { ...FEB, trips: [{ ...FEB_TRIP, startDate: "", endDate: "" }], dayItems: [] });
  await page.goto("/plan");
  await expect(panel(page).getByText("Closed All Week Coaster")).toBeVisible();
  await expect(panel(page).getByText("Closed for refurbishment Jan 20–Mar 14")).toBeVisible();
  await expect(panel(page).getByRole("button", { name: /Not available/ })).toHaveCount(0);

  await seedTrip(page, { ...FEB, trips: [{ ...FEB_TRIP, id: TRIP_ID, startDate: "2026-12-01", endDate: "2026-12-03" }], dayItems: [] });
  await page.goto("/plan");
  await expect(panel(page).getByText("Closed All Week Coaster")).toBeVisible();
  await expect(page.getByTestId("item-notice")).toHaveCount(0);
});

test("Dates come from the live file, not the copy the Planner was deployed with", async ({ page }) => {
  await page.route(/localhost:3000\/data\/rides\.json/, (route) => route.fulfill({ contentType: "application/json", body: JSON.stringify({ ...RIDES, disneyland: { plain: ride("Deployed Copy Only") } }) }));
  await seedTrip(page, FEB);
  await page.goto("/plan");
  await expect(panel(page).getByText("Closed Feb 3–5 of your trip")).toBeVisible();
  await expect(panel(page).getByText("Deployed Copy Only")).toHaveCount(0);
});
