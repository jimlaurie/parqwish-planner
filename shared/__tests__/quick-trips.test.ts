import { eventNote, QUICK_TRIPS, quickTripStartName, quickTripType, ticketedEvent } from "../quick-trips";

const park = (...descriptions: string[]) => ({
  openingTime: "2026-10-13T08:00:00-07:00",
  specialHours: descriptions.map((description) => ({ description, openingTime: null, closingTime: null })),
});
const day = (disneyland: object | null, californiaadventure: object | null) => ({ date: "2026-10-13", generatedAt: "x", disneyland, californiaadventure });

describe("quick trips", () => {
  it("are the five kinds, each once", () => {
    expect(QUICK_TRIPS.map((t) => t.label)).toEqual(["Pop In-n-Out", "Collections", "Shopping", "Dining", "Special Event"]);
    expect(quickTripType("dining").opens).toBe("dining");
  });

  it("find the event's name at either park, past a generic one", () => {
    expect(ticketedEvent(day(park(), park("Halloween Party")))).toEqual({ listed: true, name: "Halloween Party" });
    expect(ticketedEvent(day(park("Special Ticketed Event"), park("Halloween Party"))).name).toBe("Halloween Party");
  });

  it("have no name for a generic event, or none, or a closed park", () => {
    expect(ticketedEvent(day(park("Special Ticketed Event"), park()))).toEqual({ listed: true, name: null });
    expect(ticketedEvent(day(park(), null))).toEqual({ listed: false, name: null });
  });

  it("start with the event's name only for a Special Event", () => {
    const event = { listed: true, name: "Halloween Party" };
    expect(quickTripStartName("event", "2026-10-13", event)).toBe("Halloween Party");
    expect(quickTripStartName("dining", "2026-10-13", event)).toBe("New Trip – Oct 13");
    expect(quickTripStartName("event", "2026-10-13", null)).toBe("New Trip – Oct 13");
  });

  it("say a missing hours file apart from a day with no event", () => {
    const notes = [null, { listed: false, name: null }, { listed: true, name: null }, { listed: true, name: "Party" }].map(eventNote);
    expect(new Set(notes).size).toBe(4);
    expect(notes[0]).toMatch(/weren't found/);
  });
});
