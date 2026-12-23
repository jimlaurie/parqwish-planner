import {
  copiedOwners, copyPackingSelections, copyWishSelections, defaultTemplateId, nameFromTemplate, newTripRecord,
  templateContentFrom, templateNameFor, templateSummary,
} from "../trip-template";
import { filledIn, hotelsFollowingDates, tripSaveBlocker } from "../trip-form";

const NOW = 1_800_000_000_000;

describe("templateContentFrom", () => {
  it("keeps travel, notes and resorts, without dates or confirmation numbers", () => {
    expect(templateContentFrom({
      resortIds: ["disneyland_resort"], notes: "Ponchos",
      flights: [{ airline: "AS", flightNumber: "12", from: "SEA", to: "SNA", date: "2027-03-20", time: "08:00", confirmation: "X" }],
      hotels: [{ name: "Inn", checkIn: "2027-03-20", checkOut: "2027-03-23", confirmation: "Y", notes: "High floor" }],
      transports: [{ type: "Rental Car", details: "Compact", date: "2027-03-20" }],
    })).toEqual({
      resortIds: ["disneyland_resort"], notes: "Ponchos",
      flights: [{ airline: "AS", flightNumber: "12", from: "SEA", to: "SNA", notes: undefined }],
      hotels: [{ name: "Inn", notes: "High floor" }],
      transports: [{ type: "Rental Car", details: "Compact", notes: undefined }],
    });
    expect(templateContentFrom({ flights: [], notes: "" })).toEqual({});
  });
});

describe("newTripRecord", () => {
  const base = { id: "t1", name: "Spring", startDate: "2027-03-20", endDate: "2027-03-23", now: NOW };
  it("books a template's hotel for the new trip's dates", () => {
    expect(newTripRecord({ ...base, isTemplate: false }, { hotels: [{ name: "Inn" }] })).toMatchObject({
      id: "t1", startDate: "2027-03-20", hotels: [{ name: "Inn", checkIn: "2027-03-20", checkOut: "2027-03-23" }], phase: "plan", createdAt: NOW,
    });
  });
  it("gives a template no dates", () => {
    expect(newTripRecord({ ...base, isTemplate: true }, { hotels: [{ name: "Inn" }] })).toMatchObject({ startDate: "", endDate: "", hotels: [{ name: "Inn" }] });
  });
});

describe("copied selections", () => {
  it("belong to this account's people, once each, or the primary user", () => {
    const owners = [{ userId: "user_primary", authorUid: "me" }, { userId: "user_primary" }, { userId: "user_guest_1", authorUid: "them" }];
    expect(copiedOwners(owners, undefined, "me")).toEqual([{ userId: "user_primary" }]);
    expect(copiedOwners([{ userId: "user_guest_1", authorUid: "them" }], undefined, "me")).toEqual([{ userId: "user_primary" }]);
    expect(copiedOwners(undefined, "user_guest_2")).toEqual([{ userId: "user_guest_2" }]);
  });
  it("start fresh on the new trip, keeping the ride's wait limit", () => {
    expect(copyWishSelections([{ wishId: "w1", userId: "user_primary", maxWait: 30 }], "t2", NOW)).toEqual([{
      id: "t2__w1", tripId: "t2", wishId: "w1", completed: false, status: "idea", addedAt: NOW, updatedAt: NOW,
      userId: "user_primary", owners: [{ userId: "user_primary" }], maxWait: 30,
    }]);
    expect(copyPackingSelections([{ itemId: "p1" }], "t2", NOW)[0]).toMatchObject({ id: "t2__p1", completed: false, userId: "user_primary" });
  });
});

describe("names and summaries", () => {
  it("go to a template and back", () => {
    expect(templateNameFor(" Fall Break ")).toBe("Fall Break (Template)");
    expect(templateNameFor("Fall Break (Template)")).toBe("Fall Break (Template)");
    expect(nameFromTemplate("Fall Break (Template)")).toBe("Fall Break");
    expect(nameFromTemplate("(Template)")).toBe("(Template)");
  });
  it("say what a template holds", () => {
    expect(templateSummary({ wishes: 18, packing: 14, hotels: [{}] })).toBe("18 wishes · 14 packing · hotel");
    expect(templateSummary({ wishes: 1, packing: 0, flights: [{}, {}], notes: "x" })).toBe("1 wish · 2 flights · notes");
    expect(templateSummary({ wishes: 0, packing: 0 })).toBe("Empty");
  });
  it("find the starred template", () => {
    expect(defaultTemplateId([{ id: "a" }, { id: "b", isDefaultTemplate: true }])).toBe("b");
    expect(defaultTemplateId([{ id: "a" }])).toBeNull();
  });
});

describe("trip form rules", () => {
  it("say what stops a save", () => {
    expect(tripSaveBlocker({ name: " " })).toBe("Give the trip a name.");
    expect(tripSaveBlocker({ name: "A", startDate: "2027-03-20" })).toBe("Set the start and end dates.");
    expect(tripSaveBlocker({ name: "A", startDate: "2027-03-20", endDate: "2027-03-19" })).toBe("The end date is before the start date.");
    expect(tripSaveBlocker({ name: "A", isTemplate: true })).toBeNull();
    expect(tripSaveBlocker({ name: "A", startDate: "2027-03-20", endDate: "2027-03-20" })).toBeNull();
  });
  it("move a hotel booked for the old dates, and no other", () => {
    const hotels = [{ name: "Inn", checkIn: "2027-03-20", checkOut: "2027-03-23" }, { name: "Early", checkIn: "2027-03-19", checkOut: "2027-03-20" }];
    const prev = { startDate: "2027-03-20", endDate: "2027-03-23", hotels };
    expect(hotelsFollowingDates(prev, { ...prev, startDate: "2027-04-01", endDate: "2027-04-04" })).toEqual([
      { name: "Inn", checkIn: "2027-04-01", checkOut: "2027-04-04" }, hotels[1],
    ]);
    expect(hotelsFollowingDates(prev, prev)).toBe(hotels);
  });
  it("drop entries never filled in", () => {
    expect(filledIn([{ name: " " }, {}, { name: "Inn" }])).toEqual([{ name: "Inn" }]);
    expect(filledIn(undefined)).toBeUndefined();
  });
});
