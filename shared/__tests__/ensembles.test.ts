// Ensembles: building them, and what Cloud Sync keeps, sends and deletes
import {
  deleteStillStands, editEnsemble, ensembleForCloud, ensembleFromCloud, ensembleItems, ensembleProblem, ensembleStamp,
  ensembleStartupPlan, newEnsemble, reassignEnsembles,
} from '../ensembles';

const T = Date.parse('2026-12-23T20:00:00Z');
const iso = (ms: number) => new Date(ms).toISOString();
const look = newEnsemble({ name: ' Day 1 ', description: ' ', itemIds: ['a', 'b', 'a'] }, 'user_sam', T, () => 0.5);

describe('building an ensemble', () => {
  it('trims the words, keeps each item once, and belongs to who made it', () => {
    expect(look).toMatchObject({ name: 'Day 1', description: undefined, itemIds: ['a', 'b'], userId: 'user_sam', createdAt: T, updatedAt: T });
    expect(look.id).toMatch(/^ensemble_\d+_\w+$/);
  });

  it("says what's missing", () => {
    expect(ensembleProblem({ name: ' ', itemIds: ['a'] })).toBe('Give the ensemble a name.');
    expect(ensembleProblem({ name: 'Day 1', itemIds: [] })).toBe('Pick at least one item.');
    expect(ensembleProblem({ name: 'Day 1', itemIds: ['a'] })).toBeNull();
  });

  it('an edit changes only what it names, and is newer even if the clock went back', () => {
    const edited = editEnsemble(look, { itemIds: ['b'] }, T - 5000);
    expect(edited).toMatchObject({ id: look.id, name: 'Day 1', itemIds: ['b'], updatedAt: T + 1 });
    expect(editEnsemble({ ...look, description: 'Warm' }, { description: '' }, T + 9)).toMatchObject({ description: undefined, updatedAt: T + 9 });
  });

  it('lists its items in its order, without deleted ones', () => {
    const items = new Map([['b', { id: 'b' }], ['a', { id: 'a' }]]);
    expect(ensembleItems({ itemIds: ['a', 'gone', 'b'] }, items)).toEqual([{ id: 'a' }, { id: 'b' }]);
  });

  it("hands a removed person's to the primary user, as an edit", () => {
    const mine = { ...look, id: 'mine', userId: 'user_primary' };
    expect(reassignEnsembles([look, mine], 'user_sam', T + 5)).toEqual([{ ...look, userId: 'user_primary', updatedAt: T + 5 }]);
  });
});

describe('Cloud Sync', () => {
  it('the latest edit wins, and a copy that is no newer changes nothing', () => {
    const newer = { ...look, name: 'Renamed', updatedAt: T + 1 };
    expect(ensembleFromCloud(newer, look)).toMatchObject({ name: 'Renamed' });
    expect(ensembleFromCloud(look, look)).toBeNull();
    expect(ensembleFromCloud(look, newer)).toBeNull();
    expect(ensembleFromCloud(look, undefined)).toMatchObject({ id: look.id });
  });

  it('refuses something that is not an ensemble', () => {
    for (const raw of [null, 'x', {}, { ...look, itemIds: 'a' }, { ...look, id: '' }, { ...look, updatedAt: undefined }]) {
      expect(ensembleFromCloud(raw, undefined)).toBeNull();
    }
  });

  it('a cover photo too large to send stays here through an edit from elsewhere', () => {
    const covered = { ...look, coverPhoto: 'x'.repeat(200_001) };
    expect(ensembleForCloud(covered)).not.toHaveProperty('coverPhoto');
    expect(ensembleForCloud({ ...look, coverPhoto: 'small' }).coverPhoto).toBe('small');
    expect(ensembleFromCloud({ ...look, updatedAt: T + 1 }, covered)?.coverPhoto).toBe(covered.coverPhoto);
  });

  it('at start, sends what the cloud lacks or has older, never over a deletion', () => {
    const e = (id: string) => ({ ...look, id });
    const cloud = new Map([
      ['same', { updatedAt: ensembleStamp(look) }], ['older', { updatedAt: iso(T - 1) }], ['newer', { updatedAt: iso(T + 1) }],
      ['deleted', { updatedAt: iso(T - 9), deletedAt: iso(T - 9) }],
    ]);
    const plan = ensembleStartupPlan(['same', 'older', 'newer', 'deleted', 'lacking'].map(e), cloud, {});
    expect(plan.save.map((x) => x.id)).toEqual(['older', 'lacking']);
  });

  it('a delete made offline goes up, unless it was edited elsewhere afterwards or is already gone', () => {
    const cloud = new Map([
      ['live', { updatedAt: iso(T - 1) }], ['edited', { updatedAt: iso(T + 1) }], ['gone', { updatedAt: iso(T - 1), deletedAt: iso(T - 1) }],
    ]);
    const pending = { live: T, edited: T, gone: T, never: T };
    expect(ensembleStartupPlan([], cloud, pending)).toEqual({ save: [], delete: ['live'], settled: ['edited', 'gone', 'never'] });
    expect(deleteStillStands(undefined, { updatedAt: iso(T) })).toBe(false);
  });
});
