import type { CondensedChannelProgram } from '@tunarr/types';
import type {
  BaseSlot,
  EventAlignment,
  EventRecurrence,
  NewEpisodesEvent,
  ScheduleEvent,
} from '@tunarr/types/api';
import { isNil, orderBy, uniqBy } from 'lodash-es';
import type { Random } from 'random-js';
import { z } from 'zod/v4';
import type { HolidayClassifier } from './holidayClassifier.ts';
import type { HolidayCalendar } from './holidays.ts';
import type { ProgramIterator } from './ProgramIterator.ts';
import type { SeasonalTracker } from './seasonalProgramming.ts';
import { SeasonalProgramIterator } from './seasonalProgramming.ts';
import { ContentProgramShuffleIterator } from './ShuffleProgramIterator.ts';
import type {
  EventState,
  ProgramIteratorSnapshot,
} from './slotIteratorState.ts';
import type {
  ProgramMapping,
  SlotSchedulerProgram,
} from './slotSchedulerUtil.ts';
import {
  createSlotProgramIterator,
  seasonalSlotSetup,
  slotContentPool,
} from './slotSchedulerUtil.ts';

// Schedule events (plans/seasonal-programming-and-events.md): windows carved
// out of a slot schedule's regular programming and filled with the event's
// own content. The schedulers call into an EventPlanner at two points: at
// the top of their loop (`fillAt`, to air an event whose window has come) and
// before packing a slot (`nextLimit`, so the regular schedule stops in time).
// The regular slot iterators never advance during an event, so the shows an
// event interrupts continue where they left off.

const OneDayMs = 24 * 60 * 60 * 1000;

// One event airing a build placed: the event, and the span its programmes
// cover. The lineup items starting inside the span are the event's.
export const EventAiringSchema = z.object({
  eventId: z.string(),
  name: z.string(),
  startMs: z.number(),
  endMs: z.number(),
  guideCategory: z.boolean(),
});

export type EventAiring = z.infer<typeof EventAiringSchema>;

export type EventWindow = {
  event: ScheduleEvent;
  // Unique per occurrence, so a window is filled once across cycles.
  key: string;
  startMs: number;
  endMs: number;
};

export type EventLimit = {
  // Time from the cursor to the next event's start.
  untilMs: number;
  alignment: EventAlignment;
};

const windowKey = (eventId: string, startMs: number) => `${eventId}@${startMs}`;

function longestDuration(recurrence: EventRecurrence) {
  switch (recurrence.type) {
    case 'once':
      return Math.max(0, recurrence.endMs - recurrence.startMs);
    case 'weekly':
      return recurrence.durationMs;
  }
}

/**
 * The occurrences of one event that overlap `[fromMs, toMs)`. Weekly windows
 * start at their local time of day: hours and minutes are set on the local
 * day rather than milliseconds added, so DST does not move them.
 */
export function occurrences(
  recurrence: EventRecurrence,
  fromMs: number,
  toMs: number,
): { startMs: number; endMs: number }[] {
  switch (recurrence.type) {
    case 'once':
      return recurrence.endMs > recurrence.startMs &&
        recurrence.startMs < toMs &&
        recurrence.endMs > fromMs
        ? [{ startMs: recurrence.startMs, endMs: recurrence.endMs }]
        : [];
    case 'weekly': {
      const days = new Set(recurrence.daysOfWeek);
      const hours = Math.floor(recurrence.startTimeOfDayMs / 3_600_000);
      const minutes = Math.floor(
        (recurrence.startTimeOfDayMs % 3_600_000) / 60_000,
      );
      const result: { startMs: number; endMs: number }[] = [];
      // Start far enough back to catch a window that began before `fromMs`.
      const day = new Date(fromMs - recurrence.durationMs - OneDayMs);
      day.setHours(0, 0, 0, 0);
      while (+day < toMs) {
        if (days.has(day.getDay())) {
          const start = new Date(day);
          start.setHours(hours, minutes, 0, 0);
          const startMs = +start;
          const endMs = startMs + recurrence.durationMs;
          if (startMs < toMs && endMs > fromMs) {
            result.push({ startMs, endMs });
          }
        }
        day.setDate(day.getDate() + 1);
      }
      return result;
    }
  }
}

/**
 * Every enabled event's windows that overlap `[fromMs, toMs)`, in time
 * order. Holiday events only keep windows that start on a day inside their
 * holiday. Where windows overlap, the one that starts first wins and the
 * later one starts when it ends (or is dropped if nothing is left).
 */
export function eventWindows(
  events: readonly ScheduleEvent[],
  fromMs: number,
  toMs: number,
  calendar?: HolidayCalendar,
): EventWindow[] {
  const all = events.flatMap((event, index) => {
    if (!event.enabled) {
      return [];
    }
    return occurrences(event.recurrence, fromMs, toMs)
      .filter(({ startMs }) => {
        if (event.kind !== 'holiday') {
          return true;
        }
        return calendar?.activeAt(startMs).has(event.holidayId) ?? false;
      })
      .map(({ startMs, endMs }) => ({
        event,
        index,
        key: windowKey(event.id, startMs),
        startMs,
        endMs,
      }));
  });

  const sorted = orderBy(all, ['startMs', 'index']);
  const result: EventWindow[] = [];
  for (const { event, key, startMs, endMs } of sorted) {
    const previous = result.at(-1);
    const start = previous ? Math.max(startMs, previous.endMs) : startMs;
    if (start >= endMs) {
      continue;
    }
    result.push({ event, key, startMs: start, endMs });
  }
  return result;
}

/** How far before and after a build its event windows are looked up. */
export function eventLookaround(events: readonly ScheduleEvent[]) {
  return Math.max(
    OneDayMs,
    ...events.map((event) => longestDuration(event.recurrence)),
  );
}

/**
 * The slots whose programs an event needs loaded, beyond the schedule's own
 * slots: the show, season, smart collection or custom show it airs. New
 * episode and holiday events draw from the schedule's slots, so they add
 * none.
 */
export function eventSourceSlots(
  events: readonly ScheduleEvent[] | undefined,
): BaseSlot[] {
  return (events ?? []).flatMap((event): BaseSlot[] => {
    const slot = eventContentSlot(event);
    return slot ? [slot] : [];
  });
}

// The slot an event's content would be if it were a slot.
function eventContentSlot(event: ScheduleEvent): BaseSlot | undefined {
  switch (event.kind) {
    case 'marathon':
      return {
        type: 'show',
        id: event.id,
        showId: event.showId,
        seasonFilter: isNil(event.seasonNumber) ? [] : [event.seasonNumber],
        seasonExcludeFilter: [],
        order: 'next',
        direction: 'asc',
      };
    case 'block': {
      const order = event.order === 'ordered' ? 'next' : 'shuffle';
      switch (event.source.type) {
        case 'show':
          return {
            type: 'show',
            id: event.id,
            showId: event.source.showId,
            seasonFilter: [],
            seasonExcludeFilter: [],
            order,
            direction: 'asc',
          };
        case 'smart-collection':
          return {
            type: 'smart-collection',
            id: event.id,
            smartCollectionId: event.source.smartCollectionId,
            order,
            direction: 'asc',
          };
        case 'custom-show':
          return {
            type: 'custom-show',
            id: event.id,
            customShowId: event.source.customShowId,
            order,
            direction: 'asc',
          };
      }
      return;
    }
    case 'new_episodes':
    case 'holiday':
      return;
  }
}

export type EventPlannerOptions = {
  events: readonly ScheduleEvent[];
  // The build's start; windows are looked up around [buildStartMs, buildEndMs).
  buildStartMs: number;
  buildEndMs: number;
  slots: readonly BaseSlot[];
  programMap: ProgramMapping;
  random: Random;
  state?: EventState;
  calendar?: HolidayCalendar;
  classifier?: HolidayClassifier;
  watchedProgramIds?: ReadonlySet<string>;
  // Labels, collections and genres per program, for the classifier.
  holidayTerms?: ReadonlyMap<string, readonly string[]>;
  // Seasonal programming, applied to block events like it is to slots.
  seasonal?: SeasonalTracker;
};

/**
 * Places a schedule's events in one build. Deterministic for the same
 * inputs, state and RNG position, so a cascade rebuild airs the same events.
 */
export class EventPlanner {
  readonly #options: EventPlannerOptions;
  readonly #windows: EventWindow[];
  readonly #done: Record<string, number>;
  readonly #iterators = new Map<string, ProgramIterator>();
  readonly #snapshots: Record<string, ProgramIteratorSnapshot>;
  readonly #newEpisodesAired: Record<string, string[]>;
  readonly #airings: EventAiring[] = [];
  #lastEndMs: number | undefined;
  #showEpisodes: SlotSchedulerProgram[] | undefined;
  readonly #holidayPools = new Map<string, SlotSchedulerProgram[]>();
  readonly #contentPools = new Map<string, number>();

  constructor(options: EventPlannerOptions) {
    this.#options = options;
    const around = eventLookaround(options.events);
    this.#windows = eventWindows(
      options.events,
      options.buildStartMs - around,
      options.buildEndMs + around,
      options.calendar,
    );
    this.#done = Object.fromEntries(
      Object.entries(options.state?.done ?? {}).filter(
        ([, endMs]) => endMs > options.buildStartMs - around,
      ),
    );
    this.#snapshots = { ...options.state?.iterators };
    this.#lastEndMs = options.state?.lastEndMs;
    this.#newEpisodesAired = Object.fromEntries(
      Object.entries(options.state?.newEpisodesAired ?? {}).map(([id, ids]) => [
        id,
        [...ids],
      ]),
    );
  }

  get windows(): readonly EventWindow[] {
    return this.#windows;
  }

  get airings(): readonly EventAiring[] {
    return this.#airings;
  }

  /**
   * The event programmes to air from `cursorMs`, when a window that has not
   * aired covers it. The window counts as aired even when it yields nothing
   * (a new-episodes night with nothing new), so the regular schedule runs.
   * With `on_time` the event stops at the last programme that ends in time
   * and the rest of the window goes back to the regular schedule; with
   * `finish_current` the last programme may run past the window's end.
   */
  fillAt(cursorMs: number): CondensedChannelProgram[] | undefined {
    const window = this.#windows.find(
      (w) =>
        this.#done[w.key] === undefined &&
        w.startMs <= cursorMs &&
        cursorMs < w.endMs,
    );
    if (!window) {
      return;
    }
    this.#done[window.key] = window.endMs;

    const { event } = window;
    const programs: CondensedChannelProgram[] = [];
    let cursor = cursorMs;

    if (event.kind === 'new_episodes') {
      const aired = (this.#newEpisodesAired[event.id] ??= []);
      for (const program of this.newEpisodes(event, window.startMs, cursorMs)) {
        if (cursor >= window.endMs) {
          break;
        }
        if (
          event.alignment === 'on_time' &&
          cursor + program.duration > window.endMs
        ) {
          continue;
        }
        programs.push({
          type: 'content',
          id: program.uuid,
          duration: program.duration,
        });
        aired.push(program.uuid);
        cursor += program.duration;
      }
    } else {
      const iterator = this.iteratorFor(event);
      while (iterator && cursor < window.endMs) {
        const program = iterator.current({
          timeCursor: cursor,
          slotDuration: window.endMs - cursor,
        });
        if (!program || program.duration <= 0) {
          break;
        }
        if (
          event.alignment === 'on_time' &&
          cursor + program.duration > window.endMs
        ) {
          break;
        }
        programs.push(program);
        iterator.next();
        cursor += program.duration;
      }
      if (iterator) {
        const snapshot = iterator.snapshot?.();
        if (snapshot) {
          this.#snapshots[event.id] = snapshot;
        }
      }
    }

    if (programs.length === 0) {
      return;
    }
    this.#airings.push({
      eventId: event.id,
      name: event.name,
      startMs: cursorMs,
      endMs: cursor,
      guideCategory: event.guideCategory,
    });
    this.#lastEndMs = cursor;
    return programs;
  }

  /**
   * Whether an event airing ended exactly at `ms`: a build starting there
   * hands the rest of the slot back fresh, as it would mid-build.
   */
  endedAt(ms: number) {
    return this.#lastEndMs === ms;
  }

  /**
   * The next window after `cursorMs` that has something to air, as the time
   * until it starts. The regular schedule uses it to stop before the event.
   */
  nextLimit(cursorMs: number): EventLimit | undefined {
    const window = this.#windows.find(
      (w) =>
        this.#done[w.key] === undefined &&
        w.startMs > cursorMs &&
        this.wouldAir(w),
    );
    if (!window) {
      return;
    }
    return {
      untilMs: window.startMs - cursorMs,
      alignment: window.event.alignment,
    };
  }

  snapshot(): EventState {
    return {
      iterators: { ...this.#snapshots },
      done: { ...this.#done },
      ...(this.#lastEndMs !== undefined ? { lastEndMs: this.#lastEndMs } : {}),
      newEpisodesAired: Object.fromEntries(
        this.#options.events.flatMap((event) => {
          if (event.kind !== 'new_episodes') {
            return [];
          }
          const aired = this.#newEpisodesAired[event.id] ?? [];
          // Only episodes still recent enough to be candidates matter.
          const recent = new Set(
            this.recentEpisodes(event, this.#options.buildStartMs).map(
              (program) => program.uuid,
            ),
          );
          const kept = aired.filter((id) => recent.has(id));
          return kept.length > 0 ? [[event.id, kept]] : [];
        }),
      ),
    };
  }

  private wouldAir(window: EventWindow): boolean {
    const { event } = window;
    switch (event.kind) {
      case 'new_episodes':
        return (
          this.newEpisodes(event, window.startMs, window.startMs).length > 0
        );
      case 'holiday':
        return this.holidayPool(event.holidayId).length > 0;
      case 'marathon':
      case 'block':
        return this.contentPoolSize(event) > 0;
    }
  }

  private contentPoolSize(event: ScheduleEvent) {
    const cached = this.#contentPools.get(event.id);
    if (cached !== undefined) {
      return cached;
    }
    const slot = eventContentSlot(event);
    const size = slot
      ? (seasonalSlotSetup(slot, this.#options.programMap)?.pool.length ?? 0)
      : 0;
    this.#contentPools.set(event.id, size);
    return size;
  }

  private iteratorFor(event: ScheduleEvent): ProgramIterator | undefined {
    const existing = this.#iterators.get(event.id);
    if (existing) {
      return existing;
    }

    const resume = this.#snapshots[event.id];
    let iterator: ProgramIterator | undefined;
    switch (event.kind) {
      case 'marathon':
      case 'block': {
        const slot = eventContentSlot(event);
        if (!slot) {
          return;
        }
        iterator = createSlotProgramIterator(
          slot,
          this.#options.programMap,
          this.#options.random,
          resume,
        );
        const seasonal =
          event.kind === 'block' && this.#options.seasonal
            ? seasonalSlotSetup(slot, this.#options.programMap)
            : undefined;
        if (this.#options.seasonal && seasonal) {
          iterator = new SeasonalProgramIterator(
            iterator,
            `event:${event.id}`,
            seasonal.pool,
            this.#options.seasonal,
            seasonal.mint,
            seasonal.ordered,
          );
        }
        break;
      }
      case 'holiday':
        iterator = new ContentProgramShuffleIterator(
          [...this.holidayPool(event.holidayId)],
          this.#options.random,
          resume,
        );
        break;
      case 'new_episodes':
        return;
    }
    this.#iterators.set(event.id, iterator);
    return iterator;
  }

  // Every episode of a show the schedule plays (show slots, and episodes in
  // smart-collection slots).
  private showEpisodes(): SlotSchedulerProgram[] {
    if (this.#showEpisodes) {
      return this.#showEpisodes;
    }
    const pools = this.#options.slots.flatMap((slot) => {
      switch (slot.type) {
        case 'show':
        case 'smart-collection':
          return slotContentPool(slot, this.#options.programMap) ?? [];
        case 'custom-show':
        case 'filler':
        case 'flex':
        case 'redirect':
          return [];
      }
    });
    this.#showEpisodes = uniqBy(
      pools.filter((program) => program.type === 'episode'),
      (program) => program.uuid,
    );
    return this.#showEpisodes;
  }

  private recentEpisodes(event: NewEpisodesEvent, atMs: number) {
    const since = atMs - event.lookbackDays * OneDayMs;
    return this.showEpisodes().filter(
      (program) => !isNil(program.createdAt) && program.createdAt >= since,
    );
  }

  /**
   * A new-episodes window's programmes: episodes Tunarr first saw within the
   * lookback before the window (up to `cursorMs`), not yet aired by this
   * event and, if asked, not watched. Shows whose newest episodes arrived
   * first go first; each show's episodes go in episode order.
   */
  private newEpisodes(
    event: NewEpisodesEvent,
    windowStartMs: number,
    cursorMs: number,
  ): SlotSchedulerProgram[] {
    const aired = new Set(this.#newEpisodesAired[event.id] ?? []);
    const watched = event.unwatchedOnly
      ? this.#options.watchedProgramIds
      : undefined;
    const fresh = this.recentEpisodes(event, windowStartMs).filter(
      (program) =>
        (program.createdAt ?? 0) <= cursorMs &&
        !aired.has(program.uuid) &&
        !watched?.has(program.uuid),
    );

    const showOf = (program: SlotSchedulerProgram) =>
      program.show?.uuid ?? program.tvShowUuid ?? program.uuid;
    const firstAdded = new Map<string, number>();
    for (const program of fresh) {
      const show = showOf(program);
      const at = program.createdAt ?? 0;
      firstAdded.set(show, Math.min(firstAdded.get(show) ?? at, at));
    }
    return orderBy(fresh, [
      (program) => firstAdded.get(showOf(program)) ?? 0,
      showOf,
      (program) => program.season?.index ?? program.seasonNumber ?? 0,
      (program) => program.episode ?? 0,
      'uuid',
    ]);
  }

  // The schedule's programs about a holiday, from every content slot.
  private holidayPool(holidayId: string): SlotSchedulerProgram[] {
    const cached = this.#holidayPools.get(holidayId);
    if (cached) {
      return cached;
    }
    const classifier = this.#options.classifier;
    const pools = classifier
      ? this.#options.slots.flatMap(
          (slot) =>
            seasonalSlotSetup(slot, this.#options.programMap)?.pool ?? [],
        )
      : [];
    const pool = orderBy(
      uniqBy(pools, (program) => program.uuid).filter((program) =>
        classifier
          ?.classify(
            program,
            this.#options.holidayTerms?.get(program.uuid) ?? [],
          )
          .includes(holidayId),
      ),
      'uuid',
    );
    this.#holidayPools.set(holidayId, pool);
    return pool;
  }
}
