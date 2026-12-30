import {
  BuiltinHolidays,
  DefaultInSeasonShare,
  isBuiltinHolidayId,
  type EventRecurrence,
  type MonthDay,
  type ScheduleEvent,
  type ScheduleEventKind,
  type SeasonalProgramming,
} from '@tunarr/types/api';
import dayjs from 'dayjs';
import { v4 } from 'uuid';

// Editor helpers for a slot schedule's seasonal programming and events
// (plans/seasonal-programming-and-events.md).

const OneHourMs = 60 * 60 * 1000;

export const defaultSeasonalProgramming: SeasonalProgramming = {
  enabled: false,
  inSeasonShare: DefaultInSeasonShare,
  holdBackOutOfSeason: true,
  holidays: [],
};

/** A month and day as the user's locale writes it, e.g. "Dec 1". */
export function formatMonthDay({ month, day }: MonthDay) {
  return dayjs()
    .month(month - 1)
    .date(day)
    .format('MMM D');
}

/** The holidays a schedule can use: built-ins with overrides, then custom. */
export function scheduleHolidays(
  config: SeasonalProgramming | undefined,
): { id: string; name: string; enabled: boolean }[] {
  const overrides = new Map(
    (config?.holidays ?? []).map((holiday) => [holiday.id, holiday]),
  );
  return [
    ...BuiltinHolidays.map((builtin) => {
      const override = overrides.get(builtin.id);
      return {
        id: builtin.id,
        name: override?.name ?? builtin.name,
        enabled: override?.enabled ?? true,
      };
    }),
    ...(config?.holidays ?? [])
      .filter((holiday) => !isBuiltinHolidayId(holiday.id))
      .map((holiday) => ({
        id: holiday.id,
        name: holiday.name ?? holiday.id,
        enabled: holiday.enabled,
      })),
  ];
}

function defaultRecurrence(): EventRecurrence {
  return {
    type: 'weekly',
    daysOfWeek: [6],
    startTimeOfDayMs: 20 * OneHourMs,
    durationMs: 3 * OneHourMs,
  };
}

/** A new event of `kind`, keeping the shared fields of `base`. */
export function newScheduleEvent(
  kind: ScheduleEventKind,
  base?: ScheduleEvent,
): ScheduleEvent {
  const common = {
    id: base?.id ?? v4(),
    name: base?.name ?? '',
    enabled: base?.enabled ?? true,
    recurrence: base?.recurrence ?? defaultRecurrence(),
    alignment: base?.alignment ?? 'on_time',
    guideCategory: base?.guideCategory ?? true,
  } satisfies Partial<ScheduleEvent>;
  switch (kind) {
    case 'marathon':
      return { ...common, kind, showId: '' };
    case 'block':
      return {
        ...common,
        kind,
        source: { type: 'smart-collection', smartCollectionId: '' },
        order: 'shuffle',
      };
    case 'new_episodes':
      return { ...common, kind, lookbackDays: 7, unwatchedOnly: false };
    case 'holiday':
      return { ...common, kind, holidayId: 'christmas' };
  }
}
