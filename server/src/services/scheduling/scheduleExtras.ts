import type { RandomSlotSchedule, TimeSlotSchedule } from '@tunarr/types/api';
import type { Random } from 'random-js';
import { HolidayClassifier } from './holidayClassifier.ts';
import { HolidayCalendar, resolveHolidays } from './holidays.ts';
import type { EventAiring } from './scheduleEvents.ts';
import { EventPlanner } from './scheduleEvents.ts';
import { SeasonalTracker } from './seasonalProgramming.ts';
import type {
  SlotCycleOptions,
  SlotIteratorState,
} from './slotIteratorState.ts';
import type { ProgramMapping } from './slotSchedulerUtil.ts';

// Seasonal programming and events (plans/seasonal-programming-and-events.md)
// for one build. Both only apply to cycle builds (an `endTime` is set), like
// premieres: they decide what later cycles hold, so a looping lineup built
// once has nowhere to put them.

type Schedule = TimeSlotSchedule | RandomSlotSchedule;

export type ScheduleExtras = {
  seasonal?: SeasonalTracker;
  events?: EventPlanner;
};

const enabledEvents = (schedule: Schedule) =>
  (schedule.events ?? []).filter((event) => event.enabled);

/** Whether a build of `schedule` needs the Plex watch state. */
export function scheduleNeedsWatchState(schedule: Schedule) {
  return (
    schedule.rerunWeighting?.mode === 'unwatched' ||
    enabledEvents(schedule).some(
      (event) => event.kind === 'new_episodes' && event.unwatchedOnly,
    )
  );
}

/** Whether a build of `schedule` classifies holiday programs. */
export function scheduleNeedsHolidays(schedule: Schedule) {
  return (
    schedule.seasonal?.enabled === true ||
    enabledEvents(schedule).some((event) => event.kind === 'holiday')
  );
}

export function createScheduleExtras(
  schedule: Schedule,
  cycle: SlotCycleOptions,
  startMs: number,
  programMap: ProgramMapping,
  random: Random,
): ScheduleExtras {
  if (cycle.endTime === undefined) {
    return {};
  }

  const needsHolidays = scheduleNeedsHolidays(schedule);
  const calendar = needsHolidays
    ? new HolidayCalendar(resolveHolidays(schedule.seasonal))
    : undefined;
  const classifier = calendar
    ? new HolidayClassifier(calendar.holidays)
    : undefined;

  const seasonal =
    schedule.seasonal?.enabled && calendar && classifier
      ? new SeasonalTracker(
          schedule.seasonal,
          calendar,
          classifier,
          random,
          cycle.iteratorState?.seasonal,
          cycle.holidayTerms,
        )
      : undefined;

  const events =
    enabledEvents(schedule).length > 0
      ? new EventPlanner({
          events: enabledEvents(schedule),
          buildStartMs: startMs,
          buildEndMs: +cycle.endTime,
          slots: schedule.slots,
          programMap,
          random,
          state: cycle.iteratorState?.events,
          calendar,
          classifier,
          watchedProgramIds: cycle.watchedProgramIds,
          holidayTerms: cycle.holidayTerms,
          seasonal,
        })
      : undefined;

  return { seasonal, events };
}

/** What a build's extras add to its end state. */
export function scheduleExtrasState(
  extras: ScheduleExtras,
): Pick<SlotIteratorState, 'seasonal' | 'events'> {
  return {
    ...(extras.seasonal ? { seasonal: extras.seasonal.snapshot() } : {}),
    ...(extras.events ? { events: extras.events.snapshot() } : {}),
  };
}

/** The event airings a build placed, when it has events. */
export function scheduleExtrasAirings(
  extras: ScheduleExtras,
): { eventAirings: EventAiring[] } | Record<string, never> {
  return extras.events ? { eventAirings: [...extras.events.airings] } : {};
}
