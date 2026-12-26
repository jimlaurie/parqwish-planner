// When a park item is there on a day (shared/item-dates.ts;
// docs/seasonal-and-events-design.md §2).

import { availabilityLabel, availabilityOn, type ItemDateEntry, type ItemDateStatus } from '../item-dates';

const TODAY = '2026-12-26';
const entry = (status: ItemDateStatus, begin: string | null, end: string | null): ItemDateEntry => ({ status, begin, end });
const on = (dates: ItemDateEntry[], date: string, today = TODAY) => {
  const a = availabilityOn(dates, date, today);
  return a && [a.state, a.reason];
};
const label = (dates: ItemDateEntry[], date: string) => availabilityLabel(availabilityOn(dates, date, TODAY), TODAY);
const OPEN = ['available', null];

describe('refurbishment', () => {
  const refurb = [entry('refurbishment', '2027-02-02', '2027-03-14')];
  test('closed on its first and last days, open either side', () => {
    expect(on(refurb, '2027-02-01')).toEqual(OPEN);
    expect(on(refurb, '2027-02-02')).toEqual(['unavailable', 'refurbishment']);
    expect(on(refurb, '2027-03-14')).toEqual(['unavailable', 'refurbishment']);
    expect(on(refurb, '2027-03-15')).toEqual(OPEN);
  });
  test('two on one item', () => {
    const two = [...refurb, entry('refurbishment', '2027-09-07', '2027-09-10')];
    expect(on(two, '2027-02-20')).toEqual(['unavailable', 'refurbishment']);
    expect(on(two, '2027-06-01')).toEqual(OPEN);
    expect(on(two, '2027-09-10')).toEqual(['unavailable', 'refurbishment']);
  });
  test('with no reopening date, hidden for 90 days and then only labelled', () => {
    const open = [entry('refurbishment', '2026-12-01', null)];
    expect(on(open, '2026-11-30')).toEqual(OPEN);
    expect(on(open, '2027-03-26')).toEqual(['unavailable', 'refurbishment']); // 90 days ahead
    expect(on(open, '2027-03-27')).toEqual(['available', 'no-reopening-date']); // 91
  });
  test('with no reopening date and a later start, 90 days count from the start', () => {
    const later = [entry('refurbishment', '2027-06-01', null)];
    expect(on(later, '2027-05-31')).toEqual(OPEN);
    expect(on(later, '2027-06-01')).toEqual(['unavailable', 'refurbishment']);
    expect(on(later, '2027-08-30')).toEqual(['unavailable', 'refurbishment']);
    expect(on(later, '2027-08-31')).toEqual(['available', 'no-reopening-date']);
  });
  test('with no first day, already closed', () => {
    expect(on([entry('refurbishment', null, '2027-01-10')], TODAY)).toEqual(['unavailable', 'refurbishment']);
    expect(on([entry('refurbishment', null, '2027-01-10')], '2027-01-11')).toEqual(OPEN);
  });
});

describe('retired and opening soon', () => {
  test('a retired item is there on its last day', () => {
    const retired = [entry('retired', null, '2027-01-10')];
    expect(on(retired, '2027-01-10')).toEqual(OPEN);
    expect(on(retired, '2027-01-11')).toEqual(['unavailable', 'retired']);
    expect(on([entry('retired', null, null)], TODAY)).toEqual(['unavailable', 'retired']);
  });
  test('an opening is expected from its projected day until it is confirmed', () => {
    const opening = [entry('opening-soon', '2027-05-22', null)];
    expect(on(opening, '2027-05-21')).toEqual(['unavailable', 'opening-soon']);
    expect(on(opening, '2027-05-22')).toEqual(['available', 'expected']);
    expect(on([entry('opening-soon', null, null)], '2028-01-01')).toEqual(['unavailable', 'opening-soon']);
  });
  test('a closure wins over a label', () => {
    const both = [entry('opening-soon', '2027-05-22', null), entry('refurbishment', '2027-09-01', '2027-09-10')];
    expect(on(both, '2027-09-05')).toEqual(['unavailable', 'refurbishment']);
    expect(on([entry('refurbishment', '2026-12-01', null), entry('retired', null, '2027-06-01')], '2027-07-01')).toEqual(['unavailable', 'retired']);
  });
});

describe('seasons', () => {
  const halloween = [entry('seasonal', '2026-08-21', '2026-10-31')];
  const both = [...halloween, entry('seasonal', '2027-08-20', '2027-10-31')];
  test('there on its first and last days, not outside them', () => {
    expect(on(both, '2027-08-19')).toEqual(['unavailable', 'out-of-season']);
    expect(on(both, '2027-08-20')).toEqual(OPEN);
    expect(on(both, '2027-10-31')).toEqual(OPEN);
    expect(on(both, '2027-11-01')).toEqual(['unavailable', 'out-of-season']);
  });
  test("next year's dates not in yet: dimmed around last year's, hidden the rest of the year", () => {
    expect(on(halloween, '2027-10-10')).toEqual(['dimmed', 'dates-not-announced']);
    expect(on(halloween, '2027-07-31')).toEqual(['dimmed', 'dates-not-announced']); // 21 days before
    expect(on(halloween, '2027-07-30')).toEqual(['unavailable', 'out-of-season']);
    expect(on(halloween, '2027-11-21')).toEqual(['dimmed', 'dates-not-announced']);
    expect(on(halloween, '2027-12-01')).toEqual(['unavailable', 'out-of-season']);
    expect(on(halloween, '2028-10-10')).toEqual(['dimmed', 'dates-not-announced']);
    expect(on(halloween, '2029-10-10')).toEqual(['unavailable', 'out-of-season']);
  });
  test('Lunar New Year moving three weeks', () => {
    const lunar = [entry('seasonal', '2026-02-17', '2026-03-08')];
    expect(on(lunar, '2027-02-06')).toEqual(['dimmed', 'dates-not-announced']);
    const announced = [...lunar, entry('seasonal', '2027-01-29', '2027-02-14')];
    expect(on(announced, '2027-02-06')).toEqual(OPEN);
    expect(on(announced, '2027-02-20')).toEqual(['unavailable', 'out-of-season']);
  });
  test('a season over New Year', () => {
    const holidays = [entry('seasonal', '2026-11-13', '2027-01-06')];
    expect(on(holidays, '2027-01-06')).toEqual(OPEN);
    expect(on(holidays, '2027-01-07')).toEqual(['unavailable', 'out-of-season']);
    expect(on(holidays, '2027-12-25')).toEqual(['dimmed', 'dates-not-announced']);
  });
  test('open ends, and no dates at all', () => {
    expect(on([entry('seasonal', '2027-05-01', null)], '2027-04-30')).toEqual(['unavailable', 'out-of-season']);
    expect(on([entry('seasonal', '2027-05-01', null)], '2027-09-01')).toEqual(OPEN);
    expect(on([entry('seasonal', null, '2027-01-06')], TODAY)).toEqual(OPEN);
    expect(on([entry('seasonal', null, null)], TODAY)).toEqual(['dimmed', 'dates-not-announced']);
  });
  test('closed for refurbishment inside its season', () => {
    expect(on([...both, entry('refurbishment', '2027-09-07', '2027-09-09')], '2027-09-08')).toEqual(['unavailable', 'refurbishment']);
  });
  test("out of season names the next run, or the last one", () => {
    expect(availabilityOn(both, '2027-03-01', TODAY)?.entry?.begin).toBe('2027-08-20');
    expect(availabilityOn(both, '2027-12-01', TODAY)?.entry?.begin).toBe('2027-08-20');
  });
});

describe('no answer without usable dates', () => {
  test('none, empty, malformed, or a day that is not one', () => {
    const bad = [{ status: 'refurbishment', begin: '2027-02-30', end: null }, { status: 'paused', begin: null, end: null }, null];
    for (const dates of [undefined, null, [], bad, 'x']) expect(availabilityOn(dates as unknown as ItemDateEntry[], TODAY, TODAY)).toBeNull();
    expect(availabilityOn([entry('retired', null, '2027-01-10')], 'soon', TODAY)).toBeNull();
    expect(availabilityOn([entry('retired', null, '2027-01-10')], TODAY, '')).toBeNull();
  });
  test('a bad entry does not hide a good one', () => {
    const dates = [{ status: 'refurbishment', begin: 'Feb', end: null } as ItemDateEntry, entry('retired', null, '2026-12-01')];
    expect(on(dates, TODAY)).toEqual(['unavailable', 'retired']);
  });
});

describe('wording', () => {
  test('says what is happening, with the year only when it is not this one', () => {
    expect(label([entry('refurbishment', '2026-12-20', '2026-12-30')], TODAY)).toBe('Closed for refurbishment Dec 20–Dec 30');
    expect(label([entry('refurbishment', '2026-12-20', '2027-03-14')], TODAY)).toBe('Closed for refurbishment Dec 20–Mar 14, 2027');
    expect(label([entry('refurbishment', '2026-12-26', '2026-12-26')], TODAY)).toBe('Closed for refurbishment Dec 26');
    expect(label([entry('refurbishment', null, '2027-01-10')], TODAY)).toBe('Closed for refurbishment until Jan 10, 2027');
    expect(label([entry('refurbishment', '2026-12-20', null)], TODAY)).toBe('Closed until further notice');
    expect(label([entry('refurbishment', '2026-12-20', null)], '2027-10-01')).toBe('Closed, no reopening date yet');
    expect(label([entry('retired', null, '2026-12-01')], TODAY)).toBe('Closed for good after Dec 1');
    expect(label([entry('retired', null, null)], TODAY)).toBe('Closed for good');
    expect(label([entry('opening-soon', '2027-05-22', null)], TODAY)).toBe('Expected to open May 22, 2027');
    expect(label([entry('opening-soon', null, null)], TODAY)).toBe('Opening date not announced');
    expect(label([entry('seasonal', '2026-08-21', '2026-10-31')], TODAY)).toBe('Out of season on this date');
    expect(label([entry('seasonal', null, null)], TODAY)).toBe('Dates not announced');
    expect(label([entry('seasonal', null, '2027-01-06')], TODAY)).toBe('');
    expect(availabilityLabel(null, TODAY)).toBe('');
  });
});
