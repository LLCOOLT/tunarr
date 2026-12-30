import type { TimeSlot } from '@tunarr/types/api';
import { StrictTimeSlotScheduleSchema } from '@tunarr/types/api';
import { describe, expect, test } from 'vitest';
import { createFakeProgramOrm } from '../../testing/fakes/entityCreators.ts';
import dayjs from '../../util/dayjs.ts';
import { validateSlotGroups } from '../scheduling/slotGroupValidator.ts';
import type { SlotSchedulerProgram } from '../scheduling/slotSchedulerUtil.ts';
import { scheduleTimeSlots } from '../scheduling/TimeSlotService.ts';
import type { ResolvedAiring, SlotTarget } from './mirrorSlotBuilder.ts';
import { buildMirrorSchedule, donorWeekdays } from './mirrorSlotBuilder.ts';

const Zone = 'America/New_York';
const Min = 60_000;
const Hour = 60 * Min;
const Day = 24 * Hour;
const ListedId = '11111111-1111-4111-8111-111111111111';

// 2026-12-27 is a Sunday.
const at = (date: string, time: string, zone = Zone) =>
  +dayjs.tz(`${date} ${time}`, 'YYYY-MM-DD HH:mm', zone);

const show = (showId: string): SlotTarget => ({
  type: 'show',
  showId,
  label: showId,
});

function airing(
  date: string,
  time: string,
  minutes: number,
  target: SlotTarget,
  extra: Partial<ResolvedAiring> = {},
): ResolvedAiring {
  const start = at(date, time);
  return { start, stop: start + minutes * Min, target, ...extra };
}

let counter = 0;
const newId = () =>
  `00000000-0000-4000-8000-${String(++counter).padStart(12, '0')}`;

const build = (airings: ResolvedAiring[], listed = true) =>
  buildMirrorSchedule(airings, {
    timeBasis: 'absolute',
    timeZone: Zone,
    listedCustomShowId: listed ? ListedId : undefined,
    newId,
  });

const dates = [
  '2026-12-27',
  '2026-12-28',
  '2026-12-29',
  '2026-12-30',
  '2026-12-31',
  '2027-01-01',
  '2027-01-02',
];

function slotAt(slots: TimeSlot[], weekday: number, time: string) {
  const [h, m] = time.split(':').map(Number);
  const offset = weekday * Day + (h ?? 0) * Hour + (m ?? 0) * Min;
  return slots.find((s) => s.startTime === offset);
}

describe('buildMirrorSchedule', () => {
  test('maps each airing to its weekday and time and fills holes with flex', () => {
    const airings = dates.flatMap((date) => [
      airing(date, '20:00', 60, show('a')),
      airing(date, '21:00', 60, show('b')),
    ]);
    const { schedule, filledDays } = build(airings);

    expect(filledDays).toEqual([]);
    expect(schedule.period).toBe('week');
    expect(schedule.slots).toHaveLength(21);
    for (let day = 0; day < 7; day++) {
      expect(slotAt(schedule.slots, day, '20:00')).toMatchObject({
        type: 'show',
        showId: 'a',
        order: 'next',
      });
      expect(slotAt(schedule.slots, day, '21:00')).toMatchObject({
        type: 'show',
        showId: 'b',
      });
      expect(slotAt(schedule.slots, day, '22:00')).toEqual({
        type: 'flex',
        startTime: day * Day + 22 * Hour,
      });
    }
  });

  test('links every slot of a show so it advances across the week', () => {
    const airings = dates.map((date) => airing(date, '20:00', 60, show('a')));
    const { schedule } = build(airings);
    const groups = new Set(
      schedule.slots.flatMap((s) =>
        s.type === 'show' ? [s.iterationGroup] : [],
      ),
    );
    expect(groups.size).toBe(1);
    expect([...groups][0]).toBeDefined();
    expect(
      schedule.slots.every(
        (s) => s.type !== 'show' || s.linkMode === 'continue',
      ),
    ).toBe(true);
  });

  test('a show that airs once a week is not linked', () => {
    const { schedule } = build(
      dates.map((date, day) => airing(date, '20:00', 60, show(`show-${day}`))),
    );
    const shows = schedule.slots.filter((s) => s.type === 'show');
    expect(shows).toHaveLength(7);
    expect(shows.some((s) => 'iterationGroup' in s)).toBe(false);
  });

  test('copies a missing day from the nearest day of the same kind', () => {
    // Monday and Saturday only.
    const { schedule, filledDays, previews } = build([
      airing('2026-12-28', '19:00', 30, show('weekday')),
      airing('2027-01-02', '09:00', 120, show('cartoons')),
    ]);
    expect(filledDays).toEqual([0, 2, 3, 4, 5]);
    // Tuesday through Friday copy Monday; Sunday copies Saturday.
    for (const day of [2, 3, 4, 5]) {
      expect(slotAt(schedule.slots, day, '19:00')).toMatchObject({
        showId: 'weekday',
      });
    }
    expect(slotAt(schedule.slots, 0, '09:00')).toMatchObject({
      showId: 'cartoons',
    });
    // Saturday leaves Sunday evening empty, so Monday fills it.
    expect(slotAt(schedule.slots, 0, '19:00')).toMatchObject({
      showId: 'weekday',
    });
    expect(previews.find((p) => p.startTime === 9 * Hour)?.filled).toBe(true);
    expect(
      previews.find((p) => p.startTime === 1 * Day + 19 * Hour)?.filled,
    ).toBe(false);
  });

  test('fills the hours before a window starts from the next day', () => {
    // The window opens Monday at 14:00 and runs to Tuesday 14:00.
    const airings = [
      airing('2026-12-28', '14:00', 600, show('afternoon')),
      airing('2026-12-29', '00:00', 360, show('overnight')),
      airing('2026-12-29', '06:00', 480, show('morning')),
    ];
    const { schedule } = build(airings);
    expect(slotAt(schedule.slots, 1, '00:00')).toMatchObject({
      showId: 'overnight',
    });
    expect(slotAt(schedule.slots, 1, '06:00')).toMatchObject({
      showId: 'morning',
    });
    expect(slotAt(schedule.slots, 1, '14:00')).toMatchObject({
      showId: 'afternoon',
    });
  });

  test('a programme running past midnight carries into the next day', () => {
    const airings = [
      airing('2026-12-27', '23:00', 120, show('late')),
      airing('2026-12-28', '01:00', 60, show('after')),
    ];
    const { schedule } = build(airings);
    expect(slotAt(schedule.slots, 0, '23:00')).toMatchObject({
      showId: 'late',
    });
    // No flex slot at midnight: the late show is still on.
    expect(slotAt(schedule.slots, 1, '00:00')).toBeUndefined();
    expect(slotAt(schedule.slots, 1, '01:00')).toMatchObject({
      showId: 'after',
    });
  });

  test('pins listed episodes into the listed playlist, in week order', () => {
    const pin = (programId: string, minutes = 44) => ({
      programId,
      label: programId,
      durationMs: minutes * Min,
    });
    // The window starts Wednesday; the playlist order is still Sunday first.
    const airings = [
      airing('2026-12-30', '21:00', 60, show('twd'), { pin: pin('ep-wed') }),
      airing('2027-01-02', '21:00', 60, show('twd'), { pin: pin('ep-sat') }),
      airing('2027-01-03', '21:00', 60, show('twd'), { pin: pin('ep-sun') }),
      // Shorter than half its slot: two would fit, so it is not pinned.
      airing('2026-12-31', '21:00', 60, show('twd'), {
        pin: pin('ep-short', 25),
      }),
      // A repeat of an episode already pinned.
      airing('2027-01-01', '21:00', 60, show('twd'), { pin: pin('ep-wed') }),
    ];
    const { schedule, pinned } = build(airings);

    expect(pinned.map((p) => p.programId)).toEqual([
      'ep-sun',
      'ep-wed',
      'ep-sat',
    ]);
    const pinnedSlots = schedule.slots.filter(
      (s) => s.type === 'custom-show' && s.customShowId === ListedId,
    );
    expect(pinnedSlots.map((s) => s.startTime)).toEqual([
      21 * Hour,
      3 * Day + 21 * Hour,
      6 * Day + 21 * Hour,
    ]);
    const groups = new Set(
      pinnedSlots.map((s) =>
        s.type === 'custom-show' ? s.iterationGroup : '',
      ),
    );
    expect(groups.size).toBe(1);
    // Thursday and Friday play the show in order instead.
    expect(slotAt(schedule.slots, 4, '21:00')).toMatchObject({ type: 'show' });
    expect(slotAt(schedule.slots, 5, '21:00')).toMatchObject({ type: 'show' });
  });

  test('a pin needs a listed playlist', () => {
    const { schedule, pinned } = build(
      [
        airing('2026-12-27', '21:00', 60, show('twd'), {
          pin: { programId: 'e', label: 'e', durationMs: 44 * Min },
        }),
      ],
      false,
    );
    expect(pinned).toEqual([]);
    expect(schedule.slots[0]).toMatchObject({ type: 'show' });
  });

  test("'listed' keeps the listing's own wall-clock time", () => {
    // 21:00 Pacific is midnight in New York.
    const start = at('2026-12-27', '21:00', 'America/Los_Angeles');
    const pacific: ResolvedAiring = {
      start,
      stop: start + Hour,
      offsetMinutes: -480,
      target: show('a'),
    };
    // The one airing is copied to every day; Monday's is the listed one.
    const absolute = build([pacific]);
    expect(
      absolute.previews.find((p) => !p.filled && p.type === 'show')?.startTime,
    ).toBe(Day);
    const listed = buildMirrorSchedule([pacific], {
      timeBasis: 'listed',
      timeZone: Zone,
      newId,
    });
    expect(
      listed.previews.find((p) => !p.filled && p.type === 'show')?.startTime,
    ).toBe(21 * Hour);
  });

  test('produces a schedule the slot save path accepts', () => {
    const airings = dates.flatMap((date) => [
      airing(date, '06:00', 30, show('news')),
      airing(date, '20:00', 60, show('a'), {
        pin: { programId: `pin-${date}`, label: date, durationMs: 50 * Min },
      }),
      airing(date, '21:00', 120, {
        type: 'smart-collection',
        smartCollectionId: '22222222-2222-4222-8222-222222222222',
        label: 'Dramas',
      }),
    ]);
    const { schedule } = build(airings);
    expect(StrictTimeSlotScheduleSchema.safeParse(schedule).success).toBe(true);
    const groups = validateSlotGroups(schedule.slots, { scheduleType: 'time' });
    expect(groups.errors).toEqual([]);
    expect(groups.valid).toBe(true);
  });
});

describe('donorWeekdays', () => {
  test('prefers the same kind of day, nearest first', () => {
    expect(donorWeekdays(3)).toEqual([2, 4, 1, 5, 0, 6]);
    expect(donorWeekdays(0)).toEqual([6, 1, 2, 5, 3, 4]);
  });
});

describe('a mirror schedule through the time slot scheduler', () => {
  test('pinned episodes air in their slots and the show continues between them', async () => {
    const showId = 'show-twd';
    const episode = (n: number): SlotSchedulerProgram => ({
      ...createFakeProgramOrm({
        uuid: `ep-${n}`,
        title: `Episode ${n}`,
        type: 'episode',
        duration: 44 * Min,
        tvShowUuid: showId,
        seasonNumber: 1,
        episode: n,
      }),
      parentFillerLists: [],
      parentCustomShows: [],
      parentSmartCollections: [],
    });
    const episodes = Array.from({ length: 8 }, (_, i) => episode(i + 1));
    // Sunday lists S01E07 and Wednesday S01E03; other days list no episode.
    const local = (date: string, time: string) =>
      +dayjs(`${date} ${time}`, 'YYYY-MM-DD HH:mm');
    const twd = show(showId);
    const airings: ResolvedAiring[] = dates.map((date, day) => {
      const start = local(date, '21:00');
      const pinId = day === 0 ? 'ep-7' : day === 3 ? 'ep-3' : undefined;
      return {
        start,
        stop: start + Hour,
        target: twd,
        pin: pinId
          ? { programId: pinId, label: pinId, durationMs: 44 * Min }
          : undefined,
      };
    });
    const { schedule, pinned } = buildMirrorSchedule(airings, {
      timeBasis: 'absolute',
      listedCustomShowId: ListedId,
      newId,
    });
    expect(pinned.map((p) => p.programId)).toEqual(['ep-7', 'ep-3']);

    const programs = episodes.map((ep) => {
      const index = pinned.findIndex((p) => p.programId === ep.uuid);
      return index < 0
        ? ep
        : { ...ep, parentCustomShows: [{ customShowId: ListedId, index }] };
    });
    const weekStart = dayjs(local(dates[0] ?? '', '00:00')).startOf('week');
    const { lineup } = await scheduleTimeSlots(
      schedule,
      programs,
      [1, 2, 3],
      0,
      weekStart,
      { endTime: weekStart.add(1, 'week') },
    );

    let cursor = +weekStart;
    const aired: { at: number; id: string }[] = [];
    for (const item of lineup) {
      // A playlist slot airs its programs as 'custom' items.
      if (item.type === 'content' || item.type === 'custom') {
        aired.push({ at: cursor, id: item.id });
      }
      cursor += item.duration;
    }
    const nine = (day: number) => +weekStart.add(day, 'day').add(21, 'hour');
    expect(aired.find((a) => a.at === nine(0))?.id).toBe('ep-7');
    expect(aired.find((a) => a.at === nine(3))?.id).toBe('ep-3');
    // The unpinned nights play the show from the start, in order.
    expect(
      [1, 2, 4, 5, 6].map((d) => aired.find((a) => a.at === nine(d))?.id),
    ).toEqual(['ep-1', 'ep-2', 'ep-3', 'ep-4', 'ep-5']);
  });
});
