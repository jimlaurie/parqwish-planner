// Ensembles on the Catalog page: making, changing and deleting one, and what
// Cloud Sync needs from each (a newer updatedAt, and a delete remembered until
// its tombstone is in the cloud). The sync rules themselves are checked in
// Pal's repo: shared/__tests__/ensembles.test.ts.
import { test, expect, type Page } from "@playwright/test";
import { seedTrip, fakeParkData, atParkTime, rows, SEED } from "./helpers";

type Row = { id: string; name: string; itemIds: string[]; userId?: string; updatedAt: number };

const item = (id: string, type: string, name: string) =>
  ({ id, type, name, category: "Other", priority: "C", userId: "user_primary", createdAt: 1, updatedAt: 1 });
const WITH_ITEMS = {
  ...SEED,
  packingItems: [item("p_ears", "outfit", "Mouse ears"), item("p_poncho", "equipment", "Rain poncho")],
  ensembles: [{ id: "e_rain", name: "Rainy day", itemIds: ["p_poncho"], userId: "user_primary", createdAt: 1, updatedAt: 1 }],
};

const pendingDeletes = (page: Page) =>
  page.evaluate(() => Object.keys(JSON.parse(localStorage.getItem("parqwish-ensemble-deletes") ?? "{}")));

test.beforeEach(async ({ page }) => {
  await atParkTime(page);
  await fakeParkData(page);
  await seedTrip(page, WITH_ITEMS);
  await page.goto("/catalog");
  await page.getByRole("button", { name: /Ensembles/ }).first().click();
});

test("Make an ensemble from catalog items", async ({ page }) => {
  await page.getByRole("button", { name: "+ Add", exact: true }).click();
  const form = page.getByRole("dialog", { name: "New Ensemble" });
  await form.getByPlaceholder("e.g., Day 1 Park Outfit").fill("Day 1");
  await expect(form.getByRole("button", { name: "Create Ensemble" })).toBeDisabled();
  await form.getByText("Mouse ears").click();
  await form.getByRole("button", { name: "Create Ensemble" }).click();
  await expect(form).toHaveCount(0);
  const made = (await rows<Row>(page, "ensembles")).find((e) => e.name === "Day 1");
  expect(made).toMatchObject({ itemIds: ["p_ears"], userId: "user_primary" });
});

test("An edit is newer than the copy it changed", async ({ page }) => {
  await page.getByText("Rainy day").last().click();
  const form = page.getByRole("dialog", { name: "Edit Ensemble" });
  await form.getByText("Mouse ears").click();
  await form.getByRole("button", { name: "Save Changes" }).click();
  await expect(form).toHaveCount(0);
  const [edited] = await rows<Row>(page, "ensembles");
  expect(edited).toMatchObject({ id: "e_rain", itemIds: ["p_poncho", "p_ears"] });
  expect(edited.updatedAt).toBeGreaterThan(1);
});

test("A delete made with sync off is kept for Cloud Sync to send", async ({ page }) => {
  await page.getByText("Rainy day").last().click();
  const form = page.getByRole("dialog", { name: "Edit Ensemble" });
  await form.getByRole("button", { name: "Delete Ensemble" }).click();
  await form.getByRole("button", { name: "Yes" }).click();
  await expect(form).toHaveCount(0);
  expect(await rows<Row>(page, "ensembles")).toEqual([]);
  expect(await pendingDeletes(page)).toEqual(["e_rain"]);
});
