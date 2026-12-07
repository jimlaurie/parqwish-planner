// The anonymous open count (src/lib/open-count.ts): counted once a park day
// on app.parqwish.com only, never with Do Not Track or Global Privacy Control
// or after ?count=off, and the body says nothing but "first or not". These
// checks run on localhost, where nothing is ever sent.
import { test, expect } from "@playwright/test";
import { countSwitch, openCountBody, openCountDecision, OPEN_COUNT_HOST } from "../../src/lib/open-count";
import { seedTrip } from "./helpers";

const base = { host: OPEN_COUNT_HOST, today: "2026-12-08", lastDay: "2026-12-07", off: false, doNotTrack: false };

test("counts once a park day on app.parqwish.com, and nowhere else", () => {
  expect(openCountDecision(base)).toBe("count");
  expect(openCountDecision({ ...base, lastDay: null })).toBe("count");
  expect(openCountDecision({ ...base, lastDay: "2026-12-08" })).toBe("alreadyToday");
  expect(openCountDecision({ ...base, host: "localhost" })).toBe("notHere");
  expect(openCountDecision({ ...base, host: "parqwish-app--beta-tv8sqe53.web.app" })).toBe("notHere");
  expect(openCountDecision({ ...base, host: "parqwish-app.web.app" })).toBe("notHere");
});

test("Do Not Track, Global Privacy Control and ?count=off are respected", () => {
  expect(openCountDecision({ ...base, doNotTrack: true })).toBe("doNotTrack");
  expect(openCountDecision({ ...base, off: true })).toBe("off");
  expect(countSwitch("?count=off")).toBe("off");
  expect(countSwitch("?trip=1&count=on")).toBe("on");
  expect(countSwitch("?count=maybe")).toBeNull();
  expect(countSwitch("")).toBeNull();
});

test("the body is only whether this browser was counted before", () => {
  expect(JSON.parse(openCountBody(false))).toEqual({ first: true });
  expect(JSON.parse(openCountBody(true))).toEqual({ first: false });
});

test("opening the Planner here sends nothing, and ?count=off is remembered", async ({ page }) => {
  const sent: string[] = [];
  page.on("request", (req) => { if (req.url().includes("countPlannerOpen")) sent.push(req.url()); });
  await seedTrip(page);
  await page.goto("/?count=off");
  await expect(page.locator("body")).toBeVisible();
  expect(await page.evaluate(() => localStorage.getItem("openCount.off"))).toBe("1");
  await page.goto("/?count=on");
  await expect(page.locator("body")).toBeVisible();
  expect(await page.evaluate(() => localStorage.getItem("openCount.off"))).toBeNull();
  expect(sent).toEqual([]);
});
