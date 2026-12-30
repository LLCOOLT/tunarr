import { isNonEmptyString } from '@tunarr/shared/util';
import type {
  BuiltinHoliday,
  HolidayWindow,
  MonthDay,
  SeasonalProgramming,
} from '@tunarr/types/api';
import { BuiltinHolidays, isBuiltinHolidayId } from '@tunarr/types/api';
import { uniq } from 'lodash-es';

// Holiday date windows. Everything here is in the server's local time zone,
// the zone the slot schedulers lay slots out in.

/** A holiday the classifier and calendar work with: overrides applied. */
export type ResolvedHoliday = {
  id: string;
  name: string;
  // A fixed window, or the built-in rule when the schedule did not override
  // the dates.
  window: HolidayWindow | BuiltinHoliday['rule'];
  keywords: string[];
  exclusions: string[];
};

/**
 * The enabled holidays of a schedule's seasonal settings. Built-in holidays
 * keep their dates and keywords unless overridden (override keywords are
 * added to the built-in ones). Custom holidays without a window or keywords
 * cannot match anything and are dropped.
 */
export function resolveHolidays(
  config: Pick<SeasonalProgramming, 'holidays'> | undefined,
): ResolvedHoliday[] {
  const overrides = new Map(
    (config?.holidays ?? []).map((holiday) => [holiday.id, holiday]),
  );

  const builtins = BuiltinHolidays.flatMap((builtin): ResolvedHoliday[] => {
    const override = overrides.get(builtin.id);
    if (override && !override.enabled) {
      return [];
    }
    return [
      {
        id: builtin.id,
        name: isNonEmptyString(override?.name) ? override.name : builtin.name,
        window: override?.window ?? builtin.rule,
        keywords: uniq([...builtin.keywords, ...(override?.keywords ?? [])]),
        exclusions: [...builtin.exclusions],
      },
    ];
  });

  const custom = (config?.holidays ?? []).flatMap(
    (holiday): ResolvedHoliday[] => {
      if (isBuiltinHolidayId(holiday.id) || !holiday.enabled) {
        return [];
      }
      const keywords = (holiday.keywords ?? []).filter(isNonEmptyString);
      if (!holiday.window || keywords.length === 0) {
        return [];
      }
      return [
        {
          id: holiday.id,
          name: isNonEmptyString(holiday.name) ? holiday.name : holiday.id,
          window: holiday.window,
          keywords,
          exclusions: [],
        },
      ];
    },
  );

  return [...builtins, ...custom];
}

/**
 * Easter Sunday of a Gregorian year (the anonymous Gregorian algorithm, also
 * known as Meeus/Jones/Butcher). Returns month 1-12 and day.
 */
export function easterSunday(year: number): MonthDay {
  const a = year % 19;
  const b = Math.floor(year / 100);
  const c = year % 100;
  const d = Math.floor(b / 4);
  const e = b % 4;
  const f = Math.floor((b + 8) / 25);
  const g = Math.floor((b - f + 1) / 3);
  const h = (19 * a + b - d - g + 15) % 30;
  const i = Math.floor(c / 4);
  const k = c % 4;
  const l = (32 + 2 * e + 2 * i - h - k) % 7;
  const m = Math.floor((a + 11 * h + 22 * l) / 451);
  const month = Math.floor((h + l - 7 * m + 114) / 31);
  const day = ((h + l - 7 * m + 114) % 31) + 1;
  return { month, day };
}

/** The 4th Thursday of November (US Thanksgiving). */
export function thanksgivingDay(year: number): MonthDay {
  const firstWeekday = new Date(year, 10, 1).getDay(); // 0 = Sunday
  const firstThursday = 1 + ((4 - firstWeekday + 7) % 7);
  return { month: 11, day: firstThursday + 21 };
}

// A local calendar day as a sortable number, YYYYMMDD.
export function dayNumber(year: number, month: number, day: number) {
  // Normalize through Date so day overflow (Nov 31) rolls over correctly.
  const date = new Date(year, month - 1, day);
  return (
    date.getFullYear() * 10_000 + (date.getMonth() + 1) * 100 + date.getDate()
  );
}

export function localDayNumber(ms: number) {
  const date = new Date(ms);
  return dayNumber(date.getFullYear(), date.getMonth() + 1, date.getDate());
}

// The first and last day of a holiday's window starting in `year`, as
// YYYYMMDD numbers. A window that wraps ends in the next year.
export function holidayDays(
  window: ResolvedHoliday['window'],
  year: number,
): { first: number; last: number } {
  if ('start' in window) {
    const { start, end } = window;
    const wraps =
      end.month < start.month ||
      (end.month === start.month && end.day < start.day);
    return {
      first: dayNumber(year, start.month, start.day),
      last: dayNumber(wraps ? year + 1 : year, end.month, end.day),
    };
  }

  switch (window.type) {
    case 'fixed':
      return holidayDays(window.window, year);
    case 'thanksgiving_week': {
      const { month, day } = thanksgivingDay(year);
      // Thursday - 3 is Monday, Thursday + 3 is Sunday.
      return {
        first: dayNumber(year, month, day - 3),
        last: dayNumber(year, month, day + 3),
      };
    }
    case 'easter_week': {
      const { month, day } = easterSunday(year);
      return {
        first: dayNumber(year, month, day - 7),
        last: dayNumber(year, month, day),
      };
    }
  }
}

/** Whether a holiday's window covers the local day of `ms`. */
export function isHolidayActive(holiday: ResolvedHoliday, ms: number) {
  const today = localDayNumber(ms);
  const year = new Date(ms).getFullYear();
  // A window that wraps the year (Dec 31 - Jan 1) starts in the previous one.
  return [year - 1, year].some((y) => {
    const { first, last } = holidayDays(holiday.window, y);
    return first <= today && today <= last;
  });
}

/**
 * Answers which holidays are in season on a given day, caching per local day
 * because the schedulers ask for every program they place.
 */
export class HolidayCalendar {
  readonly #holidays: readonly ResolvedHoliday[];
  readonly #byDay = new Map<number, ReadonlySet<string>>();

  constructor(holidays: readonly ResolvedHoliday[]) {
    this.#holidays = holidays;
  }

  get holidays() {
    return this.#holidays;
  }

  holiday(id: string) {
    return this.#holidays.find((holiday) => holiday.id === id);
  }

  activeAt(ms: number): ReadonlySet<string> {
    const day = localDayNumber(ms);
    const cached = this.#byDay.get(day);
    if (cached) {
      return cached;
    }
    const active = new Set(
      this.#holidays
        .filter((holiday) => isHolidayActive(holiday, ms))
        .map((holiday) => holiday.id),
    );
    this.#byDay.set(day, active);
    return active;
  }
}
