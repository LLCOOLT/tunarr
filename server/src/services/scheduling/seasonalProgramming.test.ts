import dayjs from '@/util/dayjs.js';
import type {
  RandomSlotSchedule,
  SeasonalProgramming,
  TimeSlot,
  TimeSlotSchedule,
} from '@tunarr/types/api';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import {
  fixtureEpisodes,
  fixtureRandomSlotSchedule,
  fixtureSlotId,
  fixtureSmartCollectionPrograms,
  fixtureTimeSlotSchedule,
} from '../../testing/fakes/slotScheduleFixtures.ts';
import { RandomSlotScheduler } from './RandomSlotsService.ts';
import type { SlotIteratorState } from './slotIteratorState.ts';
import type { SlotSchedulerProgram } from './slotSchedulerUtil.ts';
import { scheduleTimeSlots } from './TimeSlotService.ts';

// Holiday windows are local days. Pin the zone so they line up with the UTC
// timestamps below.
let originalTz: string | undefined;

beforeAll(() => {
  originalTz = process.env.TZ;
  process.env.TZ = 'UTC';
});

afterAll(() => {
  if (originalTz === undefined) {
    delete process.env.TZ;
  } else {
    process.env.TZ = originalTz;
  }
});

const oneHour = 60 * 60 * 1000;
const oneDay = 24 * oneHour;
const july10 = +dayjs.utc('2024-07-10T00:00:00.000Z');
const dec10 = +dayjs.utc('2024-12-10T00:00:00.000Z');

const seasonal = (
  overrides: Partial<SeasonalProgramming> = {},
): SeasonalProgramming => ({
  enabled: true,
  inSeasonShare: 0.25,
  holdBackOutOfSeason: true,
  holidays: [],
  ...overrides,
});

// Ten hour-long episodes. Episode 3 is a Christmas episode and episode 6 a
// Halloween one.
function library(): SlotSchedulerProgram[] {
  return fixtureEpisodes('show', 10, oneHour).map((program, i) => {
    switch (i + 1) {
      case 3:
        return { ...program, title: 'The Christmas Party' };
      case 6:
        return { ...program, summary: 'The gang goes trick or treating.' };
      default:
        return program;
    }
  });
}

const christmasEp = 'show-ep3';
const halloweenEp = 'show-ep6';

function showSlot(order: 'next' | 'shuffle'): TimeSlot {
  return {
    id: fixtureSlotId(1),
    startTime: 0,
    type: 'show',
    showId: 'show',
    order,
    direction: 'asc',
    seasonFilter: [],
    seasonExcludeFilter: [],
  };
}

function daySchedule(
  order: 'next' | 'shuffle',
  config: SeasonalProgramming | undefined,
  slots: TimeSlot[] = [showSlot(order)],
): TimeSlotSchedule {
  return fixtureTimeSlotSchedule({
    padMs: 1,
    maxDays: 365,
    slots,
    seasonal: config,
  });
}

type Built = {
  ids: string[];
  iteratorState: SlotIteratorState;
  discardCount: number;
};

async function buildDay(
  schedule: TimeSlotSchedule,
  programs: SlotSchedulerProgram[],
  start: number,
  from?: Pick<Built, 'iteratorState' | 'discardCount'>,
): Promise<Built> {
  const result = await scheduleTimeSlots(
    schedule,
    programs,
    [7],
    from?.discardCount ?? 0,
    dayjs.utc(start),
    {
      iteratorState: from?.iteratorState,
      endTime: dayjs.utc(start + oneDay),
    },
  );
  return {
    ids: result.lineup.map((program) =>
      'id' in program ? (program.id ?? '') : program.type,
    ),
    iteratorState: result.iteratorState,
    discardCount: result.discardCount,
  };
}

describe('seasonal programming: in season', () => {
  test('every fourth airing of a shuffle slot is a holiday pick at 25%', async () => {
    const built = await buildDay(
      daySchedule('shuffle', seasonal()),
      library(),
      dec10,
    );
    expect(built.ids).toHaveLength(24);
    for (const index of [3, 7, 11, 15, 19, 23]) {
      expect(built.ids[index]).toBe(christmasEp);
    }
    // The rotation still plays every episode once per pass, and holds back
    // the out-of-season Halloween episode.
    const rotation = built.ids.filter(
      (_, index) => ![3, 7, 11, 15, 19, 23].includes(index),
    );
    expect(rotation).not.toContain(halloweenEp);
    expect(new Set(rotation.slice(0, 9)).size).toBe(9);
  });

  test('a higher share airs holiday content more often', async () => {
    const count = async (share: number) =>
      (
        await buildDay(
          daySchedule('shuffle', seasonal({ inSeasonShare: share })),
          library(),
          dec10,
        )
      ).ids.filter((id) => id === christmasEp).length;
    const none = await count(0);
    const half = await count(0.5);
    expect(half).toBeGreaterThanOrEqual(12);
    expect(none).toBeLessThan(half);
  });

  test('seasonal programming off changes nothing', async () => {
    const plain = await buildDay(
      daySchedule('shuffle', undefined),
      library(),
      dec10,
    );
    const disabled = await buildDay(
      daySchedule('shuffle', seasonal({ enabled: false })),
      library(),
      dec10,
    );
    expect(disabled.ids).toEqual(plain.ids);
    expect(disabled.iteratorState.seasonal).toBeUndefined();
  });

  test('a build without an end time (a looping lineup) ignores it', async () => {
    const schedule = daySchedule('shuffle', seasonal());
    const looping = await scheduleTimeSlots(
      schedule,
      library(),
      [7],
      0,
      dayjs.utc(dec10),
    );
    const plain = await scheduleTimeSlots(
      daySchedule('shuffle', undefined),
      library(),
      [7],
      0,
      dayjs.utc(dec10),
    );
    expect(looping.lineup).toEqual(plain.lineup);
  });
});

describe('seasonal programming: out of season', () => {
  test('holiday programs are held back', async () => {
    const built = await buildDay(
      daySchedule('shuffle', seasonal()),
      library(),
      july10,
    );
    expect(built.ids).toHaveLength(24);
    expect(built.ids).not.toContain(christmasEp);
    expect(built.ids).not.toContain(halloweenEp);
  });

  test('library labels, collections and genres classify too', async () => {
    const result = await scheduleTimeSlots(
      daySchedule('shuffle', seasonal()),
      library(),
      [7],
      0,
      dayjs.utc(july10),
      {
        endTime: dayjs.utc(july10 + oneDay),
        holidayTerms: new Map([['show-ep1', ['Christmas Collection']]]),
      },
    );
    const ids = result.lineup.map((program) =>
      'id' in program ? program.id : program.type,
    );
    expect(ids).not.toContain('show-ep1');
    expect(ids).not.toContain(christmasEp);
  });

  test('hold back can be turned off', async () => {
    const built = await buildDay(
      daySchedule('shuffle', seasonal({ holdBackOutOfSeason: false })),
      library(),
      july10,
    );
    expect(built.ids).toContain(christmasEp);
    expect(built.ids).toContain(halloweenEp);
  });

  test('a pool of only holiday programs is never held back', async () => {
    const movies = fixtureSmartCollectionPrograms(
      '00000000-0000-4000-8000-0000000000d1',
      4,
      oneHour,
    ).map((program, i) => ({ ...program, title: `Christmas Movie ${i}` }));
    const schedule = daySchedule('shuffle', seasonal(), [
      {
        id: fixtureSlotId(1),
        startTime: 0,
        type: 'smart-collection',
        smartCollectionId: '00000000-0000-4000-8000-0000000000d1',
        order: 'shuffle',
        direction: 'asc',
      },
    ]);
    const built = await buildDay(schedule, movies, july10);
    expect(built.ids).toHaveLength(24);
    expect(built.ids.every((id) => id.startsWith('movie-'))).toBe(true);
  });
});

describe('seasonal programming: ordered slots', () => {
  test('out of season, the holiday episode is skipped and deferred', async () => {
    const built = await buildDay(
      daySchedule('next', seasonal()),
      library(),
      july10,
    );
    // Episodes 1..10 minus 3 and 6, in order, round and round.
    expect(built.ids.slice(0, 8)).toEqual([
      'show-ep1',
      'show-ep2',
      'show-ep4',
      'show-ep5',
      'show-ep7',
      'show-ep8',
      'show-ep9',
      'show-ep10',
    ]);
    expect(built.iteratorState.seasonal?.deferred?.['slot:0']).toEqual([
      christmasEp,
      halloweenEp,
    ]);
  });

  test('in season, a deferred episode is pulled forward first', async () => {
    const july = await buildDay(
      daySchedule('next', seasonal()),
      library(),
      july10,
    );
    const december = await buildDay(
      daySchedule('next', seasonal()),
      library(),
      dec10,
      july,
    );
    // The fourth airing is the seasonal pick: the deferred Christmas episode.
    expect(december.ids[3]).toBe(christmasEp);
    // It aired, so it is no longer deferred; Halloween still is.
    expect(december.iteratorState.seasonal?.deferred?.['slot:0']).toEqual([
      halloweenEp,
    ]);
    expect(december.ids).not.toContain(halloweenEp);
  });

  test('in season, the rotation keeps its order around seasonal picks', async () => {
    const built = await buildDay(
      daySchedule('next', seasonal()),
      library(),
      dec10,
    );
    const rotation = built.ids.filter(
      (_, index) => ![3, 7, 11, 15, 19, 23].includes(index),
    );
    expect(rotation.slice(0, 6)).toEqual([
      'show-ep1',
      'show-ep2',
      'show-ep3',
      'show-ep4',
      'show-ep5',
      'show-ep7',
    ]);
  });
});

describe('seasonal programming: reproducibility', () => {
  test('a rebuild from the same snapshot gives the same cycle', async () => {
    const schedule = daySchedule('shuffle', seasonal());
    const first = await buildDay(schedule, library(), dec10 - oneDay);
    const a = await buildDay(schedule, library(), dec10, first);
    const b = await buildDay(schedule, library(), dec10, first);
    expect(b.ids).toEqual(a.ids);
    expect(b.iteratorState).toEqual(a.iteratorState);
  });

  test('two cycles in a row continue the seasonal credit', async () => {
    const schedule = daySchedule('shuffle', seasonal({ inSeasonShare: 0.4 }));
    const first = await buildDay(schedule, library(), dec10);
    const second = await buildDay(schedule, library(), dec10 + oneDay, first);
    // 0.4 per airing: 24 airings earn 9.6, so 9 picks and 0.6 carried over.
    expect(
      first.ids.filter((id) => id === christmasEp).length,
    ).toBeGreaterThanOrEqual(9);
    expect(first.iteratorState.seasonal?.credit?.['slot:0']).toBeCloseTo(0.6);
    expect(
      second.ids.filter((id) => id === christmasEp).length,
    ).toBeGreaterThanOrEqual(9);
  });
});

describe('seasonal programming: random slots', () => {
  test('out of season, holiday programs are held back', () => {
    const schedule: RandomSlotSchedule = fixtureRandomSlotSchedule({
      padMs: 1,
      slots: [
        {
          id: fixtureSlotId(101),
          type: 'show',
          showId: 'show',
          order: 'shuffle',
          direction: 'asc',
          seasonFilter: [],
          seasonExcludeFilter: [],
          weight: 1,
          cooldownMs: 0,
          durationSpec: { type: 'dynamic', programCount: 1 },
        },
      ],
      seasonal: seasonal(),
    });
    const result = new RandomSlotScheduler(schedule).generateSchedule(
      library(),
      [7],
      0,
      dayjs.utc(july10),
      { endTime: dayjs.utc(july10 + oneDay) },
    );
    const ids = result.lineup.map((program) =>
      'id' in program ? program.id : program.type,
    );
    expect(ids.length).toBeGreaterThanOrEqual(24);
    expect(ids).not.toContain(christmasEp);
    expect(ids).not.toContain(halloweenEp);
  });
});
