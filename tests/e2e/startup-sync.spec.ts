// Start-up sync uploads only what the cloud lacks or has older, and the
// live listeners skip what the download just handled (src/lib/startup-stamps.ts).
// It used to re-upload every trip record on every load: 752 uploads and
// 13 s of a 27 s start-up for an account with 9 trips (1 Dec 2026).
import { test, expect } from "@playwright/test";
import { StartupStamps, sameAsPulled } from "../../src/lib/startup-stamps";

const PUSHED = "2026-11-30T12:00:00.000Z";
const before = Date.parse("2026-11-30T11:00:00Z");
const after = Date.parse("2026-11-30T13:00:00Z");

test.describe("start-up stamps", () => {
  test("uploads a record the cloud lacks or has older, not one it already has", () => {
    const s = new StartupStamps();
    s.record("dayItem", "t1", { id: "d1", updatedAt: PUSHED });
    s.markPulled("dayItem", "t1");
    expect(s.shouldPush("dayItem", "t1", "d1", before)).toBe(false); // unchanged since its upload
    expect(s.shouldPush("dayItem", "t1", "d1", after)).toBe(true);   // edited here since
    expect(s.shouldPush("dayItem", "t1", "d2", before)).toBe(true);  // the cloud doesn't have it
  });

  test("never uploads over a deletion, or after a download that failed", () => {
    const s = new StartupStamps();
    s.record("selection", "t1", { id: "s1", updatedAt: PUSHED, deletedAt: PUSHED });
    s.markPulled("selection", "t1");
    expect(s.shouldPush("selection", "t1", "s1", after)).toBe(false);
    // t2's download never finished: nothing of its kind goes up this time
    expect(s.shouldPush("selection", "t2", "s9", after)).toBe(false);
    // kinds are kept apart
    expect(s.shouldPush("dayItem", "t1", "s1", after)).toBe(false);
  });

  test("a listener skips the copy the download handled, not a newer one", () => {
    const s = new StartupStamps();
    s.record("trip", "t1", { id: "t1", updatedAt: PUSHED });
    expect(s.alreadySeen("trip", "t1", { id: "t1", updatedAt: PUSHED })).toBe(true);
    expect(s.alreadySeen("trip", "t1", { id: "t1", updatedAt: "2026-11-30T12:05:00.000Z" })).toBe(false);
    expect(s.alreadySeen("trip", "t1", { id: "t1", updatedAt: PUSHED, deletedAt: PUSHED })).toBe(false);
    expect(s.alreadySeen("trip", "t2", { id: "t2", updatedAt: PUSHED })).toBe(false);
  });

  test("a catalog listener skips what the download read, and nothing without a finished download", () => {
    const pulled = new Map([["w1", { updatedAt: PUSHED }], ["w2", { updatedAt: PUSHED, deletedAt: PUSHED }]]);
    expect(sameAsPulled(pulled, { id: "w1", updatedAt: PUSHED })).toBe(true);
    expect(sameAsPulled(pulled, { id: "w2", updatedAt: PUSHED, deletedAt: PUSHED })).toBe(true);
    expect(sameAsPulled(pulled, { id: "w1", updatedAt: "2026-11-30T12:05:00.000Z" })).toBe(false); // edited since
    expect(sameAsPulled(pulled, { id: "w3", updatedAt: PUSHED })).toBe(false); // new since
    expect(sameAsPulled(undefined, { id: "w1", updatedAt: PUSHED })).toBe(false); // the download failed
  });
});
