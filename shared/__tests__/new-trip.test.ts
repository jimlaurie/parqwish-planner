import { blankTripRecord, newTripId, newTripProblem, overlappingTrip, quickTripName } from "../new-trip";

describe("newTripId", () => {
  it("is trip_<ms>_<4 characters>", () => {
    expect(newTripId(1796591238733, () => 0.123456)).toMatch(/^trip_1796591238733_[a-z0-9]{4}$/);
  });
});

describe("quickTripName", () => {
  it("names the trip after its date, as written", () => {
    expect(quickTripName("2026-12-12")).toBe("New Trip – Dec 12");
    expect(quickTripName("2027-01-01")).toBe("New Trip – Jan 1");
  });
});

describe("blankTripRecord", () => {
  const base = { id: "trip_1_abcd", name: "  Spring Break ", startDate: "2027-03-20", endDate: "2027-03-22", now: 5 };

  it("is an empty trip in Plan, named without stray spaces", () => {
    expect(blankTripRecord(base)).toEqual({
      id: "trip_1_abcd", name: "Spring Break", startDate: "2027-03-20", endDate: "2027-03-22",
      isTemplate: false, phase: "plan", createdAt: 5, updatedAt: 5,
    });
  });

  it("leaves resortIds out for Disneyland Resort alone, and keeps any other list", () => {
    expect(blankTripRecord({ ...base, resortIds: ["disneyland_resort"] })).not.toHaveProperty("resortIds");
    expect(blankTripRecord({ ...base, resortIds: ["disneyland_resort", "knotts"] }).resortIds).toEqual(["disneyland_resort", "knotts"]);
  });
});

describe("overlappingTrip", () => {
  const trips = [
    { id: "t1", name: "Template", startDate: "", endDate: "", isTemplate: true },
    { id: "t2", name: "Old", startDate: "2026-12-01", endDate: "2026-12-03", isArchived: true },
    { id: "t3", name: "Spring Trip", startDate: "2026-12-10", endDate: "2026-12-12" },
  ];

  it("finds a live trip sharing any date", () => {
    expect(overlappingTrip(trips, "2026-12-12", "2026-12-14")?.name).toBe("Spring Trip");
    expect(overlappingTrip(trips, "2026-12-08", "2026-12-10")?.name).toBe("Spring Trip");
    expect(overlappingTrip(trips, "2026-12-11", "2026-12-11")?.name).toBe("Spring Trip");
  });

  it("ignores templates, archived trips and trips on other dates", () => {
    expect(overlappingTrip(trips, "2026-12-02", "2026-12-02")).toBeNull();
    expect(overlappingTrip(trips, "2026-12-13", "2026-12-15")).toBeNull();
  });
});

describe("newTripProblem", () => {
  it("needs a name and dates in order", () => {
    expect(newTripProblem(" ", "2026-12-12", "2026-12-12")).toBe("Give the trip a name.");
    expect(newTripProblem("Trip", "", "2026-12-12")).toBe("Pick the trip's dates.");
    expect(newTripProblem("Trip", "2026-12-12", "2026-12-11")).toBe("The trip can't end before it starts.");
    expect(newTripProblem("Trip", "2026-12-12", "2026-12-12")).toBeNull();
  });
});
