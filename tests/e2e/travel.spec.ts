// Plan: the day's travel (flights, the hotel's check-in or check-out, transport)
// from Edit Trip's travel details, on the trip's first and last days only.
import { test, expect, type Page } from "@playwright/test";
import { seedTrip, fakeParkData, atParkTime, SEED, TRIP_ID } from "./helpers";

const TRAVEL_SEED = {
  ...SEED,
  trips: [{
    ...SEED.trips[0],
    flights: [
      { airline: "Alaska", flightNumber: "123", date: "2026-10-14", time: "09:40", from: "SEA", to: "SNA", confirmation: "ABC123" },
      { airline: "Alaska", flightNumber: "456", date: "2026-10-17", time: "16:15", from: "SNA", to: "SEA" },
    ],
    hotels: [{ id: "h1", name: "Test Hotel", checkIn: "2026-10-14", checkOut: "2026-10-17", confirmation: "H-778" }],
    transports: [
      { type: "Rental Car", details: "Pick up at SNA", date: "2026-10-14" },
      { type: "Rental Car", details: "Return at SNA", date: "2026-10-17" },
    ],
  }],
};

async function openDay(page: Page, day: string) {
  await page.goto("/preview");
  await page.getByRole("button", { name: new RegExp(day) }).click();
}

test.beforeEach(async ({ page }) => {
  await atParkTime(page);
  await fakeParkData(page);
  await seedTrip(page, TRAVEL_SEED);
});

test("The first day shows the flight, the car, then check in", async ({ page }) => {
  await openDay(page, "10/14");
  const entries = page.getByRole("region", { name: "Travel" }).getByTestId("day-travel-entry");
  await expect(entries).toHaveCount(3);
  await expect(entries.nth(0)).toContainText("9:40 AM");
  await expect(entries.nth(0)).toContainText("Flight Alaska 123 · SEA → SNA");
  await expect(entries.nth(0)).toContainText("Confirmation ABC123");
  await expect(entries.nth(1)).toContainText("Rental Car · Pick up at SNA");
  await expect(entries.nth(2)).toContainText("Check in · Test Hotel");
});

test("The last day shows check out, the car, then the flight home", async ({ page }) => {
  await openDay(page, "10/17");
  const entries = page.getByRole("region", { name: "Travel" }).getByTestId("day-travel-entry");
  await expect(entries).toHaveCount(3);
  await expect(entries.nth(0)).toContainText("Check out · Test Hotel");
  await expect(entries.nth(1)).toContainText("Return at SNA");
  await expect(entries.nth(2)).toContainText("4:15 PM");
  await expect(entries.nth(2)).toContainText("Flight Alaska 456 · SNA → SEA");
});

test("A day without travel has no Travel panel, and Edit opens Edit Trip", async ({ page }) => {
  await openDay(page, "10/15");
  await expect(page.getByTestId("day-item").filter({ hasText: "Space Mountain" }).first()).toBeVisible();
  await expect(page.getByRole("region", { name: "Travel" })).toHaveCount(0);
  await openDay(page, "10/14");
  await page.getByRole("region", { name: "Travel" }).getByRole("link", { name: "Edit" }).click();
  await expect(page).toHaveURL(new RegExp(`/trip\\?id=${TRIP_ID}&from=%2Fpreview`));
});
