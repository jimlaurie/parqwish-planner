// nav-names.spec.ts - the pages' names (28 Nov 2026): the wishes page (/plan) is
// "Pick" and the day page (/preview) is "Plan"; labels only, the addresses stay.
// People who already had a trip get a one-time note (RenameNotice) until they close it.

import { test, expect } from "@playwright/test";
import { seedTrip } from "./helpers";

test("the top bar says Pick and Plan, and they open /plan and /preview", async ({ page }) => {
  await seedTrip(page);
  await page.goto("/plan");
  const nav = page.getByRole("navigation").first();
  const pick = nav.getByRole("link", { name: "Pick: Pick your wishes" });
  const plan = nav.getByRole("link", { name: "Plan: Plan your day" });
  await expect(pick).toHaveAttribute("href", /\/plan$/);
  await expect(plan).toHaveAttribute("href", /\/preview$/);
  await expect(nav.getByRole("link", { name: /Preview/ })).toHaveCount(0);
  await plan.click();
  await expect(page).toHaveURL(/\/preview$/);
});

test("someone with a trip sees the note once; Got it closes it for good", async ({ page }) => {
  await seedTrip(page);
  await page.evaluate(() => localStorage.removeItem("pwa-rename-notice-dismissed"));
  await page.reload();
  const note = page.getByRole("status", { name: "Two pages have new names" });
  await expect(note).toBeVisible();
  await expect(note).toContainText("it was Preview");
  await note.getByRole("button", { name: "Got it" }).click();
  await expect(note).toBeHidden();
  await page.reload();
  await page.waitForTimeout(1500);
  await expect(note).toHaveCount(0);
});

test("a first visit, with no trips, gets no note", async ({ page }) => {
  await seedTrip(page, { trips: [] });
  await page.evaluate(() => localStorage.removeItem("pwa-rename-notice-dismissed"));
  await page.reload();
  await page.waitForTimeout(1500);
  await expect(page.getByRole("status", { name: "Two pages have new names" })).toHaveCount(0);
});
