// What an item's dates mean for a trip's days (shared/item-dates-trip.ts;
// docs/seasonal-and-events-design.md §2, "What people see").

import { availabilityOver, currentEntries, entryText, whatsNext } from '../item-dates-trip';
import { dayRange, type ItemDateEntry, type ItemDateStatus } from '../item-dates';

const TODAY = '2026-12-26';
const entry = (status: ItemDateStatus, begin: string | null, end: string | null): ItemDateEntry => ({ status, begin, end });
const FEB = ['2027-02-01', '2027-02-02', '2027-02-03', '2027-02-04', '2027-02-05'];
const over = (dates: ItemDateEntry[], days = FEB, today = TODAY, runsToday = false) => availabilityOver(dates, days, today, runsToday);

describe('a refurbishment and a trip', () => {
  test('closed all week: not available, with its dates', () => {
    expect(over([entry('refurbishment', '2027-01-20', '2027-03-14')])).toEqual({ state: 'unavailable', labels: ['Closed for refurbishment Jan 20–Mar 14, 2027'], warn: true });
  });
  test('closed for part of it: there, with the days', () => {
    expect(over([entry('refurbishment', '2027-02-03', '2027-03-14')])).toEqual({ state: 'available', labels: ['Closed Feb 3–5 of your trip'], warn: true });
  });
  test('two closures are both named', () => {
    const two = [entry('refurbishment', '2027-02-01', '2027-02-01'), entry('refurbishment', '2027-02-04', '2027-02-04')];
    expect(over(two, FEB, '2027-01-05')!.labels).toEqual(['Closed Feb 1 of your trip', 'Closed Feb 4 of your trip']);
  });
  test('closed after the trip: nothing to say', () => {
    expect(over([entry('refurbishment', '2027-02-06', '2027-03-14')])).toEqual({ state: 'available', labels: [], warn: false });
  });
  test('no reopening date, far ahead: there, with a warning', () => {
    expect(over([entry('refurbishment', '2026-10-01', null)], ['2027-06-01', '2027-06-02'])).toEqual({ state: 'available', labels: ['Closed, no reopening date yet'], warn: true });
  });
});

describe('last days and first days', () => {
  const JAN = '2027-01-05';
  test('retired during the trip', () => {
    expect(over([entry('retired', null, '2027-02-03')], FEB, JAN)).toEqual({ state: 'available', labels: ['Last day Feb 3'], warn: true });
  });
  test('its last day is the trip’s last day: worth knowing, not a warning', () => {
    expect(over([entry('retired', null, '2027-02-05')], FEB, JAN)).toEqual({ state: 'available', labels: ['Last day Feb 5'], warn: false });
    expect(over([entry('seasonal', '2027-01-20', '2027-02-05')], FEB, JAN)!.labels).toEqual(['Last day Feb 5']);
  });
  test('a season that starts, ends or breaks during the trip', () => {
    expect(over([entry('seasonal', '2027-02-03', '2027-03-20')], FEB, JAN)!.labels).toEqual(['Starts Feb 3']);
    expect(over([entry('seasonal', '2027-01-20', '2027-02-03')], FEB, JAN)!.labels).toEqual(['Last day Feb 3']);
    const broken = [entry('seasonal', '2027-01-20', '2027-02-01'), entry('seasonal', '2027-02-04', '2027-02-20')];
    expect(over(broken, FEB, JAN)!.labels).toEqual(['Not running Feb 2–3 of your trip']);
  });
  test('opens during the trip', () => {
    expect(over([entry('opening-soon', '2027-02-03', null)], FEB, JAN)).toEqual({ state: 'available', labels: ['Expected to open Feb 3'], warn: true });
  });
  test('gone, or out of season, for the whole trip', () => {
    expect(over([entry('retired', null, '2027-01-10')], FEB, JAN)).toEqual({ state: 'unavailable', labels: ['Closed for good after Jan 10'], warn: true });
    expect(over([entry('seasonal', '2027-09-01', '2027-10-31')], FEB, JAN)!.labels).toEqual(['Out of season for your trip']);
    expect(over([entry('seasonal', '2027-09-01', '2027-10-31')], ['2027-02-03'], JAN)!.labels).toEqual(['Out of season on this date']);
  });
  test('dates not announced: dimmed, not hidden', () => {
    expect(over([entry('seasonal', null, null)], FEB, JAN)).toEqual({ state: 'dimmed', labels: ['Dates not announced'], warn: false });
  });
});

describe('what counts', () => {
  const closed = [entry('refurbishment', '2027-02-01', '2027-02-03')];
  test('days before today don’t', () => {
    expect(over(closed, FEB, '2027-02-04')).toEqual({ state: 'available', labels: [], warn: false });
    expect(over(closed, FEB, '2027-02-06')).toBeNull();
  });
  test('live data wins, for today only', () => {
    expect(over(closed, ['2027-02-02'], '2027-02-02', true)).toEqual({ state: 'available', labels: [], warn: false });
    expect(over(closed, ['2027-02-02', '2027-02-03'], '2027-02-02', true)!.labels).toEqual(['Closed Feb 3 of your trip']);
    expect(over(closed, ['2027-02-03'], '2027-02-02', true)!.state).toBe('unavailable');
  });
  test('no dates, or none that can be read: go by the status', () => {
    expect(availabilityOver(undefined, FEB, TODAY)).toBeNull();
    expect(over([])).toBeNull();
    expect(over([{ status: 'refurbishment', begin: 'soon', end: null }])).toBeNull();
    expect(over(closed, [])).toBeNull();
  });
});

describe('with no trip dates', () => {
  const next = (dates: ItemDateEntry[], today = '2027-01-05') => whatsNext(dates, today);
  test('says what applies now, or comes next', () => {
    expect(next([entry('refurbishment', '2027-01-01', '2027-01-20')])).toBe('Closed for refurbishment Jan 1–20');
    expect(next([entry('refurbishment', '2027-02-02', '2027-03-14')])).toBe('Closed for refurbishment Feb 2–Mar 14');
    expect(next([entry('retired', null, '2027-01-10')])).toBe('Last day Jan 10');
    expect(next([entry('retired', null, '2027-01-02')])).toBe('Closed for good after Jan 2');
    expect(next([entry('seasonal', '2027-09-01', '2027-10-31')])).toBe('Runs Sep 1–Oct 31');
  });
  test('a season that’s over for the year says so; one that has nothing left to say doesn’t', () => {
    expect(next([entry('seasonal', '2026-09-01', '2026-10-31')])).toBe('Out of season');
    expect(next([entry('refurbishment', '2026-02-02', '2026-03-14')])).toBe('');
    expect(whatsNext(undefined, TODAY)).toBe('');
  });
});

test('an item’s dates in words, without the ones that are over', () => {
  const dates = [entry('refurbishment', '2027-06-01', null), entry('seasonal', '2026-02-01', '2026-02-20'), entry('retired', null, '2027-01-10')];
  expect(currentEntries(dates, '2027-01-05').map((e) => entryText(e, '2027-01-05'))).toEqual(['Last day Jan 10', 'Closed from Jun 1 until further notice']);
  expect(dayRange('2027-02-26', '2027-03-03', '2027-01-05')).toBe('Feb 26–Mar 3');
  expect(dayRange('2027-12-20', '2028-01-06', '2027-01-05')).toBe('Dec 20–Jan 6, 2028');
  expect(dayRange('2028-02-02', '2028-02-05', '2027-01-05')).toBe('Feb 2–5, 2028');
});
