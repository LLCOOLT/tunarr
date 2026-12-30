import dayjs from '@/util/dayjs.js';
import type {
  RandomSlotSchedule,
  ScheduleEvent,
  TimeSlotSchedule,
} from '@tunarr/types/api';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import { markEventAirings } from '../../commands/BuildSlotCycleCommand.ts';
import type { LineupItem } from '../../db/derived_types/Lineup.ts';
import {
  fixtureEpisodes,
  fixtureRandomSlotSchedule,
  fixtureSlotId,
  fixtureSmartCollectionPrograms,
  fixtureTimeSlotSchedule,
} from '../../testing/fakes/slotScheduleFixtures.ts';
import { HolidayCalendar, resolveHolidays } from './holidays.ts';
import { RandomSlotScheduler } from './RandomSlotsService.ts';
import { EventPlanner, eventWindows, occurrences } from './scheduleEvents.ts';
import { createProgramMap } from './slotSchedulerUtil.ts';
import type { SlotIteratorState } from './slotIteratorState.ts';
import type { SlotSchedulerProgram } from './slotSchedulerUtil.ts';
import { scheduleTimeSlots } from './TimeSlotService.ts';
import { Random, MersenneTwister19937 } from 'random-js';

// Event windows use local time. Pin the zone so they line up with the UTC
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

const oneMin = 60 * 1000;
const oneHour = 60 * oneMin;
const oneDay = 24 * oneHour;
const friday = +dayjs.utc('2024-03-08T00:00:00.000Z');
const saturday = friday + oneDay;
const at = (day: number, hours: number, minutes = 0) =>
  day + hours * oneHour + minutes * oneMin;

const eventId = (n: number) =>
  `00000000-0000-4000-8000-0000000e${String(n).padStart(4, '0')}`;
const collectionId = '00000000-0000-4000-8000-0000000000d1';

function saturdayMarathon(
  overrides: Partial<Extract<ScheduleEvent, { kind: 'marathon' }>> = {},
): ScheduleEvent {
  return {
    id: eventId(1),
    name: 'Other Show Marathon',
    enabled: true,
    kind: 'marathon',
    showId: 'other',
    recurrence: {
      type: 'weekly',
      daysOfWeek: [6],
      startTimeOfDayMs: 20 * oneHour,
      durationMs: 3 * oneHour,
    },
    alignment: 'on_time',
    guideCategory: true,
    ...overrides,
  };
}

function library(episodeMs = oneHour): SlotSchedulerProgram[] {
  return [
    ...fixtureEpisodes('show', 60, episodeMs),
    ...fixtureEpisodes('other', 12, oneHour),
  ];
}

// One ordered slot for the whole day.
function daySchedule(events: ScheduleEvent[]): TimeSlotSchedule {
  return fixtureTimeSlotSchedule({
    padMs: 1,
    maxDays: 365,
    slots: [
      {
        id: fixtureSlotId(1),
        startTime: 0,
        type: 'show',
        showId: 'show',
        order: 'next',
        direction: 'asc',
        seasonFilter: [],
        seasonExcludeFilter: [],
      },
    ],
    events,
  });
}

type Built = {
  items: { id: string; startMs: number; durationMs: number }[];
  airings: { eventId: string; startMs: number; endMs: number }[];
  iteratorState: SlotIteratorState;
  discardCount: number;
};

async function buildDay(
  schedule: TimeSlotSchedule,
  programs: SlotSchedulerProgram[],
  start: number,
  from?: Pick<Built, 'iteratorState' | 'discardCount'>,
  extra: { watchedProgramIds?: ReadonlySet<string> } = {},
): Promise<Built> {
  const result = await scheduleTimeSlots(
    schedule,
    programs,
    [11],
    from?.discardCount ?? 0,
    dayjs.utc(start),
    {
      iteratorState: from?.iteratorState,
      endTime: dayjs.utc(start + oneDay),
      ...extra,
    },
  );
  let cursor = start;
  const items = result.lineup.map((program) => {
    const startMs = cursor;
    cursor += program.duration;
    return {
      id: 'id' in program ? (program.id ?? '') : program.type,
      startMs,
      durationMs: program.duration,
    };
  });
  return {
    items,
    airings: (result.eventAirings ?? []).map(({ eventId, startMs, endMs }) => ({
      eventId,
      startMs,
      endMs,
    })),
    iteratorState: result.iteratorState,
    discardCount: result.discardCount,
  };
}

const idsBetween = (built: Built, from: number, to: number) =>
  built.items
    .filter((item) => item.startMs >= from && item.startMs < to)
    .map((item) => item.id);

describe('occurrences and windows', () => {
  test('weekly windows fall on the chosen days at the local time', () => {
    const windows = occurrences(
      {
        type: 'weekly',
        daysOfWeek: [6, 0],
        startTimeOfDayMs: 20 * oneHour,
        durationMs: 2 * oneHour,
      },
      friday,
      friday + 7 * oneDay,
    );
    expect(windows).toEqual([
      { startMs: at(saturday, 20), endMs: at(saturday, 22) },
      { startMs: at(saturday + oneDay, 20), endMs: at(saturday + oneDay, 22) },
    ]);
  });

  test('a weekly window that started before the range still counts', () => {
    const windows = occurrences(
      {
        type: 'weekly',
        daysOfWeek: [5],
        startTimeOfDayMs: 23 * oneHour,
        durationMs: 3 * oneHour,
      },
      saturday,
      saturday + oneDay,
    );
    expect(windows).toEqual([
      { startMs: at(friday, 23), endMs: at(saturday, 2) },
    ]);
  });

  test('weekly windows keep their wall-clock time across DST', () => {
    process.env.TZ = 'America/New_York';
    try {
      // DST starts on Sunday 2024-03-10.
      const windows = occurrences(
        {
          type: 'weekly',
          daysOfWeek: [6, 0],
          startTimeOfDayMs: 20 * oneHour,
          durationMs: oneHour,
        },
        +new Date(2024, 2, 9),
        +new Date(2024, 2, 11),
      );
      expect(
        windows.map(({ startMs }) => new Date(startMs).getHours()),
      ).toEqual([20, 20]);
    } finally {
      process.env.TZ = 'UTC';
    }
  });

  test('a one-off window only shows up in its range', () => {
    const recurrence = {
      type: 'once' as const,
      startMs: at(saturday, 12),
      endMs: at(saturday, 14),
    };
    expect(occurrences(recurrence, friday, saturday)).toEqual([]);
    expect(occurrences(recurrence, saturday, saturday + oneDay)).toHaveLength(
      1,
    );
  });

  test('overlapping windows: the earlier one wins, the later one waits', () => {
    const windows = eventWindows(
      [
        saturdayMarathon(),
        {
          ...saturdayMarathon({ id: eventId(2), name: 'Late' }),
          recurrence: {
            type: 'once',
            startMs: at(saturday, 22),
            endMs: at(saturday, 23, 30),
          },
        },
        {
          ...saturdayMarathon({ id: eventId(3), name: 'Swallowed' }),
          recurrence: {
            type: 'once',
            startMs: at(saturday, 21),
            endMs: at(saturday, 22),
          },
        },
      ],
      saturday,
      saturday + oneDay,
    );
    expect(
      windows.map(({ event, startMs, endMs }) => [event.name, startMs, endMs]),
    ).toEqual([
      ['Other Show Marathon', at(saturday, 20), at(saturday, 23)],
      ['Late', at(saturday, 23), at(saturday, 23, 30)],
    ]);
  });

  test('disabled events have no windows', () => {
    expect(
      eventWindows(
        [saturdayMarathon({ enabled: false })],
        saturday,
        saturday + oneDay,
      ),
    ).toEqual([]);
  });

  test('holiday events only fall on days of their holiday', () => {
    const calendar = new HolidayCalendar(resolveHolidays(undefined));
    const event: ScheduleEvent = {
      id: eventId(4),
      name: 'Christmas Movies',
      enabled: true,
      kind: 'holiday',
      holidayId: 'christmas',
      recurrence: {
        type: 'weekly',
        daysOfWeek: [0, 1, 2, 3, 4, 5, 6],
        startTimeOfDayMs: 18 * oneHour,
        durationMs: 2 * oneHour,
      },
      alignment: 'on_time',
      guideCategory: true,
    };
    const nov30 = +dayjs.utc('2024-11-30T00:00:00.000Z');
    const windows = eventWindows([event], nov30, nov30 + 2 * oneDay, calendar);
    expect(windows.map(({ startMs }) => startMs)).toEqual([
      at(nov30 + oneDay, 18),
    ]);
  });
});

describe('marathon events in time slots', () => {
  test('carve their window out and the interrupted show continues', async () => {
    const built = await buildDay(
      daySchedule([saturdayMarathon()]),
      library(),
      saturday,
    );
    expect(idsBetween(built, saturday, at(saturday, 20))).toEqual(
      Array.from({ length: 20 }, (_, i) => `show-ep${i + 1}`),
    );
    expect(idsBetween(built, at(saturday, 20), at(saturday, 23))).toEqual([
      'other-ep1',
      'other-ep2',
      'other-ep3',
    ]);
    expect(idsBetween(built, at(saturday, 23), saturday + oneDay)).toEqual([
      'show-ep21',
    ]);
    expect(built.airings).toEqual([
      {
        eventId: eventId(1),
        startMs: at(saturday, 20),
        endMs: at(saturday, 23),
      },
    ]);
  });

  test('do not air on other days of the week', async () => {
    const withEvent = await buildDay(
      daySchedule([saturdayMarathon()]),
      library(),
      friday,
    );
    const without = await buildDay(daySchedule([]), library(), friday);
    expect(withEvent.items).toEqual(without.items);
    expect(withEvent.airings).toEqual([]);
  });

  test('a recurring marathon picks up where the last one left off', async () => {
    const first = await buildDay(
      daySchedule([saturdayMarathon()]),
      library(),
      saturday,
    );
    let state: Pick<Built, 'iteratorState' | 'discardCount'> = first;
    for (let day = 1; day < 7; day++) {
      state = await buildDay(
        daySchedule([saturdayMarathon()]),
        library(),
        saturday + day * oneDay,
        state,
      );
    }
    const next = await buildDay(
      daySchedule([saturdayMarathon()]),
      library(),
      saturday + 7 * oneDay,
      state,
    );
    expect(
      idsBetween(
        next,
        at(saturday + 7 * oneDay, 20),
        at(saturday + 7 * oneDay, 23),
      ),
    ).toEqual(['other-ep4', 'other-ep5', 'other-ep6']);
  });

  test('one season only', async () => {
    const built = await buildDay(
      daySchedule([saturdayMarathon({ seasonNumber: 2 })]),
      library(),
      saturday,
    );
    // Fixture seasons hold six episodes: season 2 is episodes 7..12.
    expect(idsBetween(built, at(saturday, 20), at(saturday, 23))).toEqual([
      'other-ep7',
      'other-ep8',
      'other-ep9',
    ]);
  });

  test('an event that ends the cycle hands the next cycle a fresh slot', async () => {
    const lateNight = saturdayMarathon({
      recurrence: {
        type: 'weekly',
        daysOfWeek: [5],
        startTimeOfDayMs: 22 * oneHour,
        durationMs: 3 * oneHour,
      },
    });
    const schedule = daySchedule([lateNight]);
    const fri = await buildDay(schedule, library(), friday);
    const last = fri.items.at(-1);
    expect(last && last.startMs + last.durationMs).toBe(at(saturday, 1));

    const result = await scheduleTimeSlots(
      schedule,
      library(),
      [11],
      fri.discardCount,
      dayjs.utc(at(saturday, 1)),
      {
        iteratorState: fri.iteratorState,
        endTime: dayjs.utc(at(saturday, 1) + oneDay),
      },
    );
    // The 00:00 slot runs on from 01:00 instead of sitting out as late.
    expect(result.lineup[0]).toMatchObject({
      type: 'content',
      id: 'show-ep23',
    });
  });

  test('a rebuild from the same snapshot airs the same marathon', async () => {
    const schedule = daySchedule([saturdayMarathon()]);
    const before = await buildDay(schedule, library(), friday);
    const a = await buildDay(schedule, library(), saturday, before);
    const b = await buildDay(schedule, library(), saturday, before);
    expect(b.items).toEqual(a.items);
    expect(b.iteratorState).toEqual(a.iteratorState);
  });
});

describe('event alignment', () => {
  // 45-minute episodes: the 27th starts at 19:30 and ends at 20:15.
  test('on time: the schedule stops before the event and pads the gap', async () => {
    const built = await buildDay(
      daySchedule([saturdayMarathon({ alignment: 'on_time' })]),
      library(45 * oneMin),
      saturday,
    );
    const beforeEvent = built.items.filter(
      (item) => item.startMs < at(saturday, 20),
    );
    expect(beforeEvent.at(-1)).toEqual({
      id: 'flex',
      startMs: at(saturday, 19, 30),
      durationMs: 30 * oneMin,
    });
    const first = built.items.find((item) => item.id === 'other-ep1');
    expect(first?.startMs).toBe(at(saturday, 20));
    // Episode 27 waited for after the event.
    expect(built.items.find((item) => item.id === 'show-ep27')?.startMs).toBe(
      at(saturday, 23),
    );
  });

  test('finish current: the airing episode ends first and the event starts late', async () => {
    const built = await buildDay(
      daySchedule([saturdayMarathon({ alignment: 'finish_current' })]),
      library(45 * oneMin),
      saturday,
    );
    expect(built.items.find((item) => item.id === 'show-ep27')?.startMs).toBe(
      at(saturday, 19, 30),
    );
    expect(built.items.find((item) => item.id === 'other-ep1')?.startMs).toBe(
      at(saturday, 20, 15),
    );
    // The last marathon episode may run past 23:00.
    expect(built.airings).toEqual([
      {
        eventId: eventId(1),
        startMs: at(saturday, 20, 15),
        endMs: at(saturday, 23, 15),
      },
    ]);
    expect(built.items.find((item) => item.id === 'show-ep28')?.startMs).toBe(
      at(saturday, 23, 15),
    );
  });
});

describe('block events', () => {
  const movieNight = (order: 'ordered' | 'shuffle'): ScheduleEvent => ({
    id: eventId(5),
    name: 'Saturday Movie Night',
    enabled: true,
    kind: 'block',
    source: { type: 'smart-collection', smartCollectionId: collectionId },
    order,
    recurrence: {
      type: 'weekly',
      daysOfWeek: [6],
      startTimeOfDayMs: 20 * oneHour,
      durationMs: 4 * oneHour,
    },
    alignment: 'on_time',
    guideCategory: true,
  });
  const movies = () =>
    fixtureSmartCollectionPrograms(collectionId, 5, 2 * oneHour);

  test('air a smart collection in order, loading its programs as a source', async () => {
    const built = await buildDay(
      daySchedule([movieNight('ordered')]),
      [...library(), ...movies()],
      saturday,
    );
    expect(idsBetween(built, at(saturday, 20), saturday + oneDay)).toEqual([
      'movie-1',
      'movie-2',
    ]);
  });

  test('shuffled blocks are reproducible', async () => {
    const schedule = daySchedule([movieNight('shuffle')]);
    const a = await buildDay(schedule, [...library(), ...movies()], saturday);
    const b = await buildDay(schedule, [...library(), ...movies()], saturday);
    expect(a.items).toEqual(b.items);
    const block = idsBetween(a, at(saturday, 20), saturday + oneDay);
    expect(block).toHaveLength(2);
    expect(block.every((id) => id.startsWith('movie-'))).toBe(true);
  });

  test('a one-off block airs once, on its date', async () => {
    const oneOff: ScheduleEvent = {
      ...movieNight('ordered'),
      recurrence: {
        type: 'once',
        startMs: at(friday, 12),
        endMs: at(friday, 14),
      },
    };
    const built = await buildDay(
      daySchedule([oneOff]),
      [...library(), ...movies()],
      friday,
    );
    expect(idsBetween(built, at(friday, 12), at(friday, 14))).toEqual([
      'movie-1',
    ]);
    const later = await buildDay(
      daySchedule([oneOff]),
      [...library(), ...movies()],
      saturday,
      built,
    );
    expect(later.airings).toEqual([]);
  });

  test('an event with no content leaves the regular schedule alone', async () => {
    const built = await buildDay(
      daySchedule([movieNight('ordered')]),
      library(),
      saturday,
    );
    const without = await buildDay(daySchedule([]), library(), saturday);
    expect(built.items).toEqual(without.items);
  });
});

describe('new episode nights', () => {
  const newEpisodeNight = (
    overrides: Partial<Extract<ScheduleEvent, { kind: 'new_episodes' }>> = {},
  ): ScheduleEvent => ({
    id: eventId(6),
    name: 'New Episode Night',
    enabled: true,
    kind: 'new_episodes',
    lookbackDays: 7,
    unwatchedOnly: false,
    recurrence: {
      type: 'weekly',
      daysOfWeek: [6],
      startTimeOfDayMs: 20 * oneHour,
      durationMs: 3 * oneHour,
    },
    alignment: 'on_time',
    guideCategory: true,
    ...overrides,
  });

  // The show slot's library, with episodes 50 and 51 added this week.
  const withNew = () =>
    library().map((program) =>
      program.uuid === 'show-ep50' || program.uuid === 'show-ep51'
        ? { ...program, createdAt: saturday - 2 * oneDay }
        : { ...program, createdAt: saturday - 60 * oneDay },
    );

  test('air the newest episodes, then fall back to the regular schedule', async () => {
    const built = await buildDay(
      daySchedule([newEpisodeNight()]),
      withNew(),
      saturday,
    );
    expect(idsBetween(built, at(saturday, 20), at(saturday, 23))).toEqual([
      'show-ep50',
      'show-ep51',
      'show-ep21',
    ]);
    expect(built.airings).toEqual([
      {
        eventId: eventId(6),
        startMs: at(saturday, 20),
        endMs: at(saturday, 22),
      },
    ]);
  });

  test('nothing new: the regular schedule runs unchanged', async () => {
    const old = library().map((program) => ({
      ...program,
      createdAt: saturday - 60 * oneDay,
    }));
    const built = await buildDay(
      daySchedule([newEpisodeNight()]),
      old,
      saturday,
    );
    const without = await buildDay(daySchedule([]), old, saturday);
    expect(built.items).toEqual(without.items);
    expect(built.airings).toEqual([]);
  });

  test('unwatched only skips what the account watched', async () => {
    const built = await buildDay(
      daySchedule([newEpisodeNight({ unwatchedOnly: true })]),
      withNew(),
      saturday,
      undefined,
      { watchedProgramIds: new Set(['show-ep50']) },
    );
    expect(idsBetween(built, at(saturday, 20), at(saturday, 21))).toEqual([
      'show-ep51',
    ]);
  });

  test('an episode airs on one new episode night only', async () => {
    const schedule = daySchedule([
      newEpisodeNight({
        recurrence: {
          type: 'weekly',
          daysOfWeek: [6, 0],
          startTimeOfDayMs: 20 * oneHour,
          durationMs: 3 * oneHour,
        },
      }),
    ]);
    const sat = await buildDay(schedule, withNew(), saturday);
    const sun = await buildDay(schedule, withNew(), saturday + oneDay, sat);
    expect(sat.airings).toHaveLength(1);
    expect(sun.airings).toEqual([]);
    expect(sun.iteratorState.events?.newEpisodesAired?.[eventId(6)]).toEqual([
      'show-ep50',
      'show-ep51',
    ]);
  });
});

describe('holiday events', () => {
  test('air the holiday content of the schedule during the holiday only', async () => {
    const programs = library().map((program) =>
      program.uuid === 'show-ep40'
        ? { ...program, title: 'A Very Christmas Episode' }
        : program,
    );
    const event: ScheduleEvent = {
      id: eventId(7),
      name: 'Christmas Classics',
      enabled: true,
      kind: 'holiday',
      holidayId: 'christmas',
      recurrence: {
        type: 'weekly',
        daysOfWeek: [0, 1, 2, 3, 4, 5, 6],
        startTimeOfDayMs: 18 * oneHour,
        durationMs: oneHour,
      },
      alignment: 'on_time',
      guideCategory: true,
    };
    const dec10 = +dayjs.utc('2024-12-10T00:00:00.000Z');
    const december = await buildDay(daySchedule([event]), programs, dec10);
    expect(idsBetween(december, at(dec10, 18), at(dec10, 19))).toEqual([
      'show-ep40',
    ]);
    const july = await buildDay(daySchedule([event]), programs, saturday);
    expect(july.airings).toEqual([]);
  });
});

describe('events in random slots', () => {
  test('an on-time event starts on time and the ordered show continues', () => {
    const schedule: RandomSlotSchedule = fixtureRandomSlotSchedule({
      padMs: 1,
      slots: [
        {
          id: fixtureSlotId(101),
          type: 'show',
          showId: 'show',
          order: 'next',
          direction: 'asc',
          seasonFilter: [],
          seasonExcludeFilter: [],
          weight: 1,
          cooldownMs: 0,
          durationSpec: { type: 'dynamic', programCount: 2 },
        },
      ],
      events: [
        {
          ...saturdayMarathon(),
          recurrence: {
            type: 'once',
            startMs: at(saturday, 2),
            endMs: at(saturday, 4),
          },
        },
      ],
    });
    const result = new RandomSlotScheduler(schedule).generateSchedule(
      library(45 * oneMin),
      [3],
      0,
      dayjs.utc(saturday),
      { endTime: dayjs.utc(saturday + 8 * oneHour) },
    );
    let cursor = saturday;
    const items = result.lineup.map((program) => {
      const startMs = cursor;
      cursor += program.duration;
      return { id: 'id' in program ? program.id : program.type, startMs };
    });
    // Episodes 1 and 2 fill 00:00-01:30; episode 3 would run into the
    // event, so it waits and the gap is flex.
    expect(items.slice(0, 3)).toEqual([
      { id: 'show-ep1', startMs: saturday },
      { id: 'show-ep2', startMs: at(saturday, 0, 45) },
      { id: 'flex', startMs: at(saturday, 1, 30) },
    ]);
    expect(items.find(({ id }) => id === 'other-ep1')?.startMs).toBe(
      at(saturday, 2),
    );
    expect(items.find(({ id }) => id === 'show-ep3')?.startMs).toBe(
      at(saturday, 4),
    );
    expect(
      result.eventAirings?.map(({ startMs, endMs }) => [startMs, endMs]),
    ).toEqual([[at(saturday, 2), at(saturday, 4)]]);
  });
});

describe('EventPlanner', () => {
  test('a window is filled once, also across builds', () => {
    const programs = library();
    const options = {
      events: [saturdayMarathon()],
      buildStartMs: saturday,
      buildEndMs: saturday + oneDay,
      slots: daySchedule([]).slots,
      programMap: createProgramMap(programs),
    };
    const planner = new EventPlanner({
      ...options,
      random: new Random(MersenneTwister19937.seed(1)),
    });
    expect(planner.fillAt(at(saturday, 20))).toHaveLength(3);
    expect(planner.fillAt(at(saturday, 21))).toBeUndefined();

    const next = new EventPlanner({
      ...options,
      buildStartMs: at(saturday, 21),
      random: new Random(MersenneTwister19937.seed(1)),
      state: planner.snapshot(),
    });
    expect(next.fillAt(at(saturday, 21))).toBeUndefined();
  });

  test('nextLimit reports the time to the next event that would air', () => {
    const programs = library();
    const planner = new EventPlanner({
      events: [saturdayMarathon({ alignment: 'finish_current' })],
      buildStartMs: saturday,
      buildEndMs: saturday + oneDay,
      slots: daySchedule([]).slots,
      programMap: createProgramMap(programs),
      random: new Random(MersenneTwister19937.seed(1)),
    });
    expect(planner.nextLimit(at(saturday, 19))).toEqual({
      untilMs: oneHour,
      alignment: 'finish_current',
    });
    expect(planner.nextLimit(at(saturday, 20))).toBeUndefined();
  });
});

describe('markEventAirings', () => {
  test('flags content items that start inside an airing', () => {
    const items: LineupItem[] = [
      { type: 'content', id: 'a', durationMs: oneHour },
      { type: 'offline', durationMs: oneHour },
      { type: 'content', id: 'b', durationMs: oneHour },
      { type: 'content', id: 'c', durationMs: oneHour },
    ];
    const marked = markEventAirings(items, 0, [
      {
        eventId: 'e',
        name: 'Marathon',
        startMs: oneHour,
        endMs: 3 * oneHour,
        guideCategory: false,
      },
    ]);
    expect(
      marked.map((item) => (item.type === 'content' ? item.event : undefined)),
    ).toEqual([
      undefined,
      undefined,
      { id: 'e', name: 'Marathon', guideCategory: false },
      undefined,
    ]);
  });
});
