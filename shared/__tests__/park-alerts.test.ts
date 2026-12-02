import { alertsForDay, isParkAlert, type ParkAlert } from "../park-alerts";

const alert = (over: Partial<ParkAlert>): ParkAlert => ({
  id: "a", kind: "manual", resortId: "disneyland_resort", parks: [], dates: ["2026-12-01"], level: "info",
  title: "Test", createdAt: "2026-12-01T10:00:00Z", updatedAt: "2026-12-01T10:00:00Z", ...over,
});

describe("alertsForDay", () => {
  test("the day's alerts for the resort, urgent first, then newest", () => {
    const alerts = [
      alert({ id: "info" }),
      alert({ id: "urgent-old", level: "urgent", createdAt: "2026-12-01T09:00:00Z" }),
      alert({ id: "urgent-new", level: "urgent", createdAt: "2026-12-01T11:00:00Z" }),
      alert({ id: "other-day", dates: ["2026-12-02"] }),
      alert({ id: "other-resort", resortId: "knotts" }),
      alert({ id: "cancelled", cancelledAt: "2026-12-01T12:00:00Z" }),
    ];
    expect(alertsForDay(alerts, "2026-12-01", "disneyland_resort").map((a) => a.id)).toEqual(["urgent-new", "urgent-old", "info"]);
  });

  test("ignores junk from the network", () => {
    expect(alertsForDay([null, { id: 1 }, alert({ level: "loud" as never })], "2026-12-01", "disneyland_resort")).toEqual([]);
    expect(alertsForDay(null, "2026-12-01", "disneyland_resort")).toEqual([]);
    expect(isParkAlert(alert({}))).toBe(true);
  });
});
