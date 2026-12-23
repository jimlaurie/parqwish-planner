// ==================== NEW TRIP ====================
// Names and descriptions for the "+ New Trip" menu (NewTripMenu.tsx). A
// Quick Trip or a trip from a template is created straight away, dated today
// for both start and end (a trip always has dates, since Preview's days, the
// countdown, Publish and trails depend on them). Quick Trip stays on Home
// with an Undo toast; From Template opens the Edit Trip page to set the
// real dates.

// The default name is shared with Pal's Start a trip (shared/new-trip.ts)
export { quickTripName } from "@shared/new-trip";
// As are the template helpers, since Pal 2.0 has templates too (shared/trip-template.ts)
export { nameFromTemplate, templateSummary } from "@shared/trip-template";
