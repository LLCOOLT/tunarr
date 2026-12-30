import type {
  GuideAiring,
  MirrorSlotPreview,
  TimeSlot,
  TimeSlotSchedule,
} from '@tunarr/types/api';
import { orderBy, uniqBy } from 'lodash-es';
import { v4 } from 'uuid';
import dayjs from '../../util/dayjs.ts';

/**
 * Turns a channel's listings into a one-week time-slot schedule
 * (plans/cable-channel-mirrors.md, "Building the schedule"). Pure: the
 * service resolves what each airing should play, this lays it out.
 */

const MinuteMs = 60_000;
const DayMs = 24 * 60 * MinuteMs;
const WeekMs = 7 * DayMs;
// Shorter holes in a listing are left to the slot before them.
const MinimumGapMs = 5 * MinuteMs;

/** What a slot plays when it does not pin one item. */
export type SlotTarget =
  | { type: 'show'; showId: string; label: string }
  | { type: 'custom-show'; customShowId: string; label: string }
  | { type: 'smart-collection'; smartCollectionId: string; label: string }
  | { type: 'flex'; label: string };

export type ResolvedAiring = Pick<
  GuideAiring,
  'start' | 'stop' | 'offsetMinutes'
> & {
  target: SlotTarget;
  // One library item this airing should play, when known.
  pin?: { programId: string; label: string; durationMs: number };
};

export type MirrorBuildOptions = {
  timeBasis: 'absolute' | 'listed';
  // The custom show pinned items play from. Required when any airing pins.
  listedCustomShowId?: string;
  // IANA zone the week is laid out in. Defaults to the server's own zone,
  // which is the one time slots use (slotCycles.ts).
  timeZone?: string;
  newId?: () => string;
};

export type MirrorBuildResult = {
  schedule: TimeSlotSchedule;
  previews: MirrorSlotPreview[];
  // Pinned items in week order: the listed custom show's contents.
  pinned: NonNullable<ResolvedAiring['pin']>[];
  // Weekdays (0 = Sunday) with no listings of their own.
  filledDays: number[];
};

type Placed = {
  // Offset into the date (may be negative for an airing carried over from
  // the day before).
  offset: number;
  durationMs: number;
  airing: ResolvedAiring;
  carried: boolean;
};

type WeekEntry = {
  weekOffset: number;
  durationMs: number;
  airing: ResolvedAiring | undefined; // undefined = flex for a hole
  filled: boolean;
};

function localTime(airing: ResolvedAiring, options: MirrorBuildOptions) {
  if (options.timeBasis === 'listed' && airing.offsetMinutes !== undefined) {
    return dayjs.utc(airing.start + airing.offsetMinutes * MinuteMs);
  }
  return options.timeZone
    ? dayjs(airing.start).tz(options.timeZone)
    : dayjs(airing.start);
}

function isWeekend(day: number) {
  return day === 0 || day === 6;
}

function circularDistance(a: number, b: number) {
  const d = Math.abs(a - b) % 7;
  return Math.min(d, 7 - d);
}

// Days to copy a missing day's hours from: the same kind of day (weekday or
// weekend) first, nearest first, then any day.
export function donorWeekdays(day: number): number[] {
  const others = [0, 1, 2, 3, 4, 5, 6].filter((d) => d !== day);
  return orderBy(
    others,
    [
      (d) => (isWeekend(d) === isWeekend(day) ? 0 : 1),
      (d) => circularDistance(d, day),
      (d) => d,
    ],
    ['asc', 'asc', 'asc'],
  );
}

type Interval = [number, number];

function subtract(gaps: Interval[], covered: Interval): Interval[] {
  const [cs, ce] = covered;
  return gaps.flatMap(([gs, ge]): Interval[] => {
    if (ce <= gs || cs >= ge) {
      return [[gs, ge]];
    }
    const out: Interval[] = [];
    if (cs > gs) {
      out.push([gs, cs]);
    }
    if (ce < ge) {
      out.push([ce, ge]);
    }
    return out;
  });
}

function gapsIn(placed: Placed[]): Interval[] {
  let gaps: Interval[] = [[0, DayMs]];
  for (const p of placed) {
    gaps = subtract(gaps, [p.offset, p.offset + p.durationMs]);
  }
  return gaps.filter(([s, e]) => e - s >= MinimumGapMs);
}

export function buildMirrorSchedule(
  airings: ResolvedAiring[],
  options: MirrorBuildOptions,
): MirrorBuildResult {
  const newId = options.newId ?? v4;

  // 1. Group airings by local date. An airing that runs past midnight is also
  //    listed on the next date with a negative offset, so a day copied from
  //    elsewhere can start mid-programme.
  const byDate = new Map<string, { weekday: number; placed: Placed[] }>();
  const add = (date: string, weekday: number, placed: Placed) => {
    const entry = byDate.get(date) ?? { weekday, placed: [] };
    entry.placed.push(placed);
    byDate.set(date, entry);
  };
  for (const airing of airings) {
    const durationMs = airing.stop - airing.start;
    if (durationMs <= 0) {
      continue;
    }
    const local = localTime(airing, options);
    const startOfDay = local.startOf('day');
    const offset = local.diff(startOfDay);
    add(startOfDay.format('YYYY-MM-DD'), local.day(), {
      offset,
      durationMs,
      airing,
      carried: false,
    });
    if (offset + durationMs > DayMs) {
      const next = startOfDay.add(1, 'day');
      add(next.format('YYYY-MM-DD'), next.day(), {
        offset: offset - DayMs,
        durationMs,
        airing,
        carried: true,
      });
    }
  }

  const coverage = (placed: Placed[]) =>
    placed.reduce(
      (sum, p) =>
        sum +
        Math.max(
          0,
          Math.min(p.offset + p.durationMs, DayMs) - Math.max(p.offset, 0),
        ),
      0,
    );

  // 2. Each weekday keeps the date with the most listed time.
  const datesByWeekday = new Map<number, Placed[][]>();
  for (const [, { weekday, placed }] of orderBy(
    [...byDate.entries()],
    ([date]) => date,
  )) {
    const list = datesByWeekday.get(weekday) ?? [];
    list.push(orderBy(placed, (p) => p.offset));
    datesByWeekday.set(weekday, list);
  }
  for (const [weekday, list] of datesByWeekday) {
    datesByWeekday.set(
      weekday,
      // A stable sort keeps the earliest date first among equals.
      orderBy(
        list.map((placed, i) => ({ placed, i })),
        [({ placed }) => coverage(placed), ({ i }) => i],
        ['desc', 'asc'],
      ).map(({ placed }) => placed),
    );
  }

  const entries: WeekEntry[] = [];
  const filledDays: number[] = [];
  for (let day = 0; day < 7; day++) {
    const dates = datesByWeekday.get(day) ?? [];
    const own = dates[0] ?? [];
    if (coverage(own) === 0) {
      filledDays.push(day);
    }
    // The day's own airings, minus ones carried from the day before, which
    // the day before already placed.
    const placed = own.filter((p) => !p.carried && p.offset < DayMs);
    for (const p of placed) {
      entries.push({
        weekOffset: day * DayMs + p.offset,
        durationMs: p.durationMs,
        airing: p.airing,
        filled: false,
      });
    }

    // 3. Fill the day's holes: other dates of the same weekday, then the
    //    nearest days.
    let gaps = gapsIn(own);
    const donors = [
      ...dates.slice(1),
      ...donorWeekdays(day).flatMap((d) => {
        const primary = datesByWeekday.get(d)?.[0];
        return primary ? [primary] : [];
      }),
    ];
    for (const donor of donors) {
      if (gaps.length === 0) {
        break;
      }
      const copied: Placed[] = [];
      for (const [gapStart, gapEnd] of gaps) {
        for (const p of donor) {
          const end = p.offset + p.durationMs;
          const starts = p.offset >= gapStart && p.offset < gapEnd;
          // A programme already running when the hole opens fills from the
          // hole's start, if enough of it is left.
          const covers =
            p.offset < gapStart && end - gapStart >= MinimumGapMs * 2;
          if (!starts && !covers) {
            continue;
          }
          const offset = starts ? p.offset : gapStart;
          // A copy plays the slot's content but never pins: the item is
          // listed for the day it was copied from.
          const { pin: _pin, ...unpinned } = p.airing;
          copied.push({
            offset,
            durationMs: end - offset,
            airing: unpinned,
            carried: false,
          });
        }
      }
      for (const p of uniqBy(copied, (c) => c.offset)) {
        entries.push({
          weekOffset: day * DayMs + p.offset,
          durationMs: p.durationMs,
          airing: p.airing,
          filled: true,
        });
        gaps = subtract(gaps, [p.offset, p.offset + p.durationMs]).filter(
          ([s, e]) => e - s >= MinimumGapMs,
        );
      }
    }
  }

  // 4. One entry per start time, on whole seconds, in the week; then holes
  //    become flex slots.
  const sorted = uniqBy(
    orderBy(
      entries.map((e) => ({
        ...e,
        weekOffset:
          (((Math.round(e.weekOffset / 1000) * 1000) % WeekMs) + WeekMs) %
          WeekMs,
      })),
      [(e) => e.weekOffset, (e) => (e.filled ? 1 : 0)],
    ),
    (e) => e.weekOffset,
  );
  const withHoles: WeekEntry[] = [];
  sorted.forEach((entry, i) => {
    withHoles.push(entry);
    const next = sorted[(i + 1) % sorted.length];
    if (!next) {
      return;
    }
    const nextStart = next.weekOffset + (i === sorted.length - 1 ? WeekMs : 0);
    const end = entry.weekOffset + entry.durationMs;
    if (nextStart - end >= MinimumGapMs) {
      withHoles.push({
        weekOffset: end % WeekMs,
        durationMs: nextStart - end,
        airing: undefined,
        filled: entry.filled,
      });
    }
  });
  const week = uniqBy(
    orderBy(withHoles, (e) => e.weekOffset),
    (e) => e.weekOffset,
  );

  // 5. Slots. A slot runs until the next one starts.
  const slotLength = (i: number) => {
    const entry = week[i];
    const next = week[(i + 1) % week.length];
    if (!entry || !next) {
      return 0;
    }
    const nextStart = next.weekOffset + (i === week.length - 1 ? WeekMs : 0);
    return nextStart - entry.weekOffset;
  };

  const pinned: NonNullable<ResolvedAiring['pin']>[] = [];
  const pinnedAt = new Set<number>();
  week.forEach((entry, i) => {
    const pin = entry.airing?.pin;
    if (
      !pin ||
      !options.listedCustomShowId ||
      pinned.some((p) => p.programId === pin.programId) ||
      // Two of it would fit: the slot would pull the next pinned item
      // forward and every pinned slot after it would air the wrong one.
      pin.durationMs * 2 <= slotLength(i)
    ) {
      return;
    }
    pinned.push(pin);
    pinnedAt.add(i);
  });

  const showSlotCounts = new Map<string, number>();
  week.forEach((entry, i) => {
    const target = entry.airing?.target;
    if (target?.type === 'show' && !pinnedAt.has(i)) {
      showSlotCounts.set(
        target.showId,
        (showSlotCounts.get(target.showId) ?? 0) + 1,
      );
    }
  });
  const showGroups = new Map<string, string>();
  for (const [showId, count] of showSlotCounts) {
    if (count > 1) {
      showGroups.set(showId, newId());
    }
  }
  const pinGroup = pinned.length > 1 ? newId() : undefined;

  const slots: TimeSlot[] = [];
  const previews: MirrorSlotPreview[] = [];
  week.forEach((entry, i) => {
    const startTime = entry.weekOffset;
    const durationMs = slotLength(i);
    const pin = entry.airing?.pin;
    if (pinnedAt.has(i) && pin && options.listedCustomShowId) {
      slots.push({
        type: 'custom-show',
        id: newId(),
        startTime,
        customShowId: options.listedCustomShowId,
        order: 'next',
        direction: 'asc',
        ...(pinGroup
          ? { iterationGroup: pinGroup, linkMode: 'continue' as const }
          : {}),
      });
      previews.push({
        startTime,
        durationMs,
        label: pin.label,
        type: 'custom-show',
        pinned: true,
        filled: entry.filled,
      });
      return;
    }
    const target: SlotTarget = entry.airing?.target ?? {
      type: 'flex',
      label: 'Flex',
    };
    previews.push({
      startTime,
      durationMs,
      label: target.label,
      type: target.type,
      pinned: false,
      filled: entry.filled,
    });
    switch (target.type) {
      case 'show': {
        const group = showGroups.get(target.showId);
        slots.push({
          type: 'show',
          id: newId(),
          startTime,
          showId: target.showId,
          order: 'next',
          direction: 'asc',
          seasonFilter: [],
          seasonExcludeFilter: [],
          ...(group
            ? { iterationGroup: group, linkMode: 'continue' as const }
            : {}),
        });
        return;
      }
      case 'custom-show':
        slots.push({
          type: 'custom-show',
          id: newId(),
          startTime,
          customShowId: target.customShowId,
          order: 'shuffle',
          direction: 'asc',
        });
        return;
      case 'smart-collection':
        slots.push({
          type: 'smart-collection',
          id: newId(),
          startTime,
          smartCollectionId: target.smartCollectionId,
          order: 'shuffle',
          direction: 'asc',
        });
        return;
      case 'flex':
        slots.push({ type: 'flex', startTime });
        return;
    }
  });

  return {
    schedule: {
      type: 'time',
      period: 'week',
      flexPreference: 'end',
      // Late by more than this and a slot gives way to flex.
      latenessMs: 15 * MinuteMs,
      maxDays: 7,
      overflow: { type: 'duration', maxMs: 0 },
      // The time slot scheduler pads with a modulo, so zero is invalid. One
      // millisecond means no padding.
      padMs: 1,
      slots,
      timeZoneOffset: 0,
    },
    previews,
    pinned,
    filledDays,
  };
}
