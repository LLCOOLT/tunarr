import { describe, expect, test } from 'vitest';
import type { LineupItem } from '../../db/derived_types/Lineup.ts';
import type { ConversionProgram } from './listLineupConversion.ts';
import {
  airtimeWeights,
  buildConversionSchedule,
  itemIndexAt,
  loopPositionMs,
  planListConversion,
  standaloneShowName,
} from './listLineupConversion.ts';

const Min = 60 * 1000;

function episode(id: string, showId: string): ConversionProgram {
  return { uuid: id, type: 'episode', tvShowUuid: showId, duration: 22 * Min };
}

function movie(id: string): ConversionProgram {
  return { uuid: id, type: 'movie', tvShowUuid: null, duration: 120 * Min };
}

function content(
  id: string,
  durationMs: number,
  extra: Partial<Extract<LineupItem, { type: 'content' }>> = {},
): LineupItem {
  return { type: 'content', id, durationMs, ...extra };
}

const programs = new Map<string, ConversionProgram>(
  [
    episode('a1', 'show-a'),
    episode('a2', 'show-a'),
    episode('a3', 'show-a'),
    episode('b1', 'show-b'),
    movie('m1'),
    movie('m2'),
    { uuid: 'mv1', type: 'music_video', tvShowUuid: null, duration: 4 * Min },
    { uuid: 'c1', type: 'movie', tvShowUuid: null, duration: 90 * Min },
  ].map((p) => [p.uuid, p]),
);

describe('planListConversion', () => {
  test('groups episodes by show, custom show items by show, and the rest together', () => {
    const items: LineupItem[] = [
      content('a1', 22 * Min),
      content('m1', 120 * Min),
      content('a2', 22 * Min),
      content('b1', 22 * Min),
      content('c1', 90 * Min, { customShowId: 'cs-1' }),
      content('mv1', 4 * Min),
      content('m1', 120 * Min),
    ];

    const plan = planListConversion({
      items,
      programsById: programs,
      usableCustomShowIds: new Set(['cs-1']),
      positionMs: 0,
    });

    expect(plan).toBeDefined();
    expect(plan?.groups.map((g) => g.kind)).toEqual([
      'show',
      'standalone',
      'show',
      'custom-show',
    ]);
    expect(plan?.groups[0]).toMatchObject({
      kind: 'show',
      showId: 'show-a',
      itemCount: 2,
      airtimeMs: 44 * Min,
    });
    expect(plan?.groups[1]).toMatchObject({
      kind: 'standalone',
      programIds: ['m1', 'mv1'],
      itemCount: 3,
      airtimeMs: 244 * Min,
      allMovies: false,
    });
    expect(plan?.groups[3]).toMatchObject({
      kind: 'custom-show',
      customShowId: 'cs-1',
    });
    expect(plan?.programIds).toEqual(['a1', 'm1', 'a2', 'b1', 'c1', 'mv1']);
  });

  test('items from a custom show that is gone count as standalone', () => {
    const plan = planListConversion({
      items: [content('c1', 90 * Min, { customShowId: 'deleted' })],
      programsById: programs,
      usableCustomShowIds: new Set(),
      positionMs: 0,
    });

    expect(plan?.groups).toEqual([
      expect.objectContaining({ kind: 'standalone', programIds: ['c1'] }),
    ]);
  });

  test('flex, redirects, filler and missing programs become nothing', () => {
    const plan = planListConversion({
      items: [
        { type: 'offline', durationMs: 10 * Min },
        { type: 'redirect', channel: crypto.randomUUID(), durationMs: Min },
        content('m1', 120 * Min, { fillerListId: crypto.randomUUID() }),
        content('gone', 30 * Min),
        content('m2', 120 * Min),
      ],
      programsById: programs,
      usableCustomShowIds: new Set(),
      positionMs: 0,
    });

    expect(plan?.redirectCount).toBe(1);
    expect(plan?.skippedItemCount).toBe(2);
    expect(plan?.programIds).toEqual(['m2']);
  });

  test.each([
    ['an empty list', []],
    [
      'only flex and redirects',
      [
        { type: 'offline', durationMs: Min },
        { type: 'redirect', channel: crypto.randomUUID(), durationMs: Min },
      ],
    ],
  ] as [string, LineupItem[]][])('%s has nothing to convert', (_, items) => {
    expect(
      planListConversion({
        items,
        programsById: programs,
        usableCustomShowIds: new Set(),
        positionMs: 0,
      }),
    ).toBeUndefined();
  });

  test('a show continues after the episode that aired before now', () => {
    const items: LineupItem[] = [
      content('a1', 22 * Min),
      content('a2', 22 * Min),
      content('m1', 120 * Min),
      content('a3', 22 * Min),
    ];

    // Inside m1: a2 is the last episode of show-a that aired.
    const during = planListConversion({
      items,
      programsById: programs,
      usableCustomShowIds: new Set(),
      positionMs: 50 * Min,
    });
    expect(during?.groups[0]).toMatchObject({ lastAiredProgramId: 'a2' });

    // Inside a1: the loop wrapped, so a3 at the end of the list aired last.
    const atStart = planListConversion({
      items,
      programsById: programs,
      usableCustomShowIds: new Set(),
      positionMs: 5 * Min,
    });
    expect(atStart?.groups[0]).toMatchObject({ lastAiredProgramId: 'a3' });
  });
});

describe('weights and the schedule', () => {
  test('weights keep the airtime mix with one program per pick', () => {
    // Half the airtime is two movies, half is eleven episodes. Picking a slot
    // airs one program, so the episodes need far more picks.
    const plan = planListConversion({
      items: [
        content('m1', 121 * Min),
        content('m2', 121 * Min),
        ...Array.from({ length: 11 }, () => content('a1', 22 * Min)),
      ],
      programsById: programs,
      usableCustomShowIds: new Set(),
      positionMs: 0,
    });
    if (!plan) {
      throw new Error('expected a plan');
    }

    const weights = airtimeWeights(plan.groups);
    expect(weights).toEqual([15.38, 84.62]);

    // Expected airtime per pick is weight * average length, which matches the
    // list's 50/50 split.
    const [standalone, show] = plan.groups;
    const movieAirtime = (weights[0] ?? 0) * ((standalone?.airtimeMs ?? 0) / 2);
    const showAirtime = (weights[1] ?? 0) * ((show?.airtimeMs ?? 0) / 11);
    expect(movieAirtime / (movieAirtime + showAirtime)).toBeCloseTo(0.5, 2);
  });

  test('builds a weighted random-slot schedule seeded at the current episode', () => {
    const plan = planListConversion({
      items: [
        content('a1', 22 * Min),
        content('m1', 120 * Min),
        content('c1', 90 * Min, { customShowId: 'cs-1' }),
      ],
      programsById: programs,
      usableCustomShowIds: new Set(['cs-1']),
      positionMs: 30 * Min,
    });
    if (!plan) {
      throw new Error('expected a plan');
    }

    const { schedule, firstSnapshot } = buildConversionSchedule(
      plan,
      'movies-show',
    );

    expect(schedule).toMatchObject({
      type: 'random',
      randomDistribution: 'weighted',
      maxDays: 1,
    });
    expect(schedule.slots).toEqual([
      expect.objectContaining({
        type: 'show',
        showId: 'show-a',
        order: 'next',
        durationSpec: { type: 'dynamic', programCount: 1 },
      }),
      expect.objectContaining({
        type: 'custom-show',
        customShowId: 'movies-show',
        order: 'shuffle',
      }),
      expect.objectContaining({
        type: 'custom-show',
        customShowId: 'cs-1',
        order: 'next',
      }),
    ]);
    expect(firstSnapshot.iteratorState.iterators).toEqual({
      'slot:0': { type: 'ordered', lastProgramId: 'a1' },
      'slot:2': { type: 'ordered', lastProgramId: 'c1' },
    });
  });

  test('a standalone group needs its custom show', () => {
    const plan = planListConversion({
      items: [content('m1', 120 * Min)],
      programsById: programs,
      usableCustomShowIds: new Set(),
      positionMs: 0,
    });
    if (!plan) {
      throw new Error('expected a plan');
    }
    expect(() => buildConversionSchedule(plan, undefined)).toThrow();
  });
});

describe('position helpers', () => {
  const items: LineupItem[] = [content('a1', 10), content('a2', 20)];

  test('loopPositionMs wraps around the list', () => {
    expect(loopPositionMs(items, 1000, 1000 + 35)).toBe(5);
    expect(loopPositionMs([], 0, 100)).toBe(0);
  });

  test('itemIndexAt finds the airing item', () => {
    expect(itemIndexAt(items, 0)).toBe(0);
    expect(itemIndexAt(items, 10)).toBe(1);
    expect(itemIndexAt(items, 29)).toBe(1);
  });

  test('the standalone show is named after the channel', () => {
    expect(standaloneShowName('Movie Night', true)).toBe(
      'Movie Night — Movies',
    );
    expect(standaloneShowName('Mix', false)).toBe('Mix — Movies & Specials');
  });
});
