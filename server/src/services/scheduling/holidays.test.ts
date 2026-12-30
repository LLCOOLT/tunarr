import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import {
  easterSunday,
  HolidayCalendar,
  holidayDays,
  isHolidayActive,
  resolveHolidays,
  thanksgivingDay,
} from './holidays.ts';

// Holiday windows are local days. Pin the zone so the dates below are exact.
let originalTz: string | undefined;

beforeAll(() => {
  originalTz = process.env.TZ;
  process.env.TZ = 'America/New_York';
});

afterAll(() => {
  if (originalTz === undefined) {
    delete process.env.TZ;
  } else {
    process.env.TZ = originalTz;
  }
});

// Noon local time on a date, as epoch ms.
const at = (year: number, month: number, day: number, hour = 12) =>
  +new Date(year, month - 1, day, hour);

const holiday = (id: string) => {
  const found = resolveHolidays(undefined).find((h) => h.id === id);
  if (!found) {
    throw new Error(`No built-in holiday ${id}`);
  }
  return found;
};

describe('easterSunday', () => {
  test.each([
    [2019, 4, 21],
    [2024, 3, 31],
    [2025, 4, 20],
    [2026, 4, 5],
    [2027, 3, 28],
    [2038, 4, 25],
    [2285, 3, 22], // earliest possible date
    [1943, 4, 25], // latest possible date
  ])('%i is %i/%i', (year, month, day) => {
    expect(easterSunday(year)).toEqual({ month, day });
  });
});

describe('thanksgivingDay', () => {
  test.each([
    [2023, 23],
    [2024, 28],
    [2025, 27],
    [2026, 26],
    [2018, 22], // November starts on a Thursday
  ])('%i is November %i', (year, day) => {
    expect(thanksgivingDay(year)).toEqual({ month: 11, day });
  });
});

describe('built-in windows', () => {
  test('Christmas runs Dec 1 to Dec 26', () => {
    const christmas = holiday('christmas');
    expect(isHolidayActive(christmas, at(2026, 11, 30))).toBe(false);
    expect(isHolidayActive(christmas, at(2026, 12, 1, 0))).toBe(true);
    expect(isHolidayActive(christmas, at(2026, 12, 26, 23))).toBe(true);
    expect(isHolidayActive(christmas, at(2026, 12, 27, 0))).toBe(false);
  });

  test("New Year's wraps the year", () => {
    const newYears = holiday('new_years');
    expect(isHolidayActive(newYears, at(2026, 12, 30))).toBe(false);
    expect(isHolidayActive(newYears, at(2026, 12, 31))).toBe(true);
    expect(isHolidayActive(newYears, at(2027, 1, 1))).toBe(true);
    expect(isHolidayActive(newYears, at(2027, 1, 2))).toBe(false);
    expect(holidayDays(newYears.window, 2026)).toEqual({
      first: 20261231,
      last: 20270101,
    });
  });

  test('Thanksgiving is the Monday-to-Sunday week of the 4th Thursday', () => {
    const thanksgiving = holiday('thanksgiving');
    // 2026: Thursday Nov 26, so Mon Nov 23 to Sun Nov 29.
    expect(isHolidayActive(thanksgiving, at(2026, 11, 22))).toBe(false);
    expect(isHolidayActive(thanksgiving, at(2026, 11, 23))).toBe(true);
    expect(isHolidayActive(thanksgiving, at(2026, 11, 29))).toBe(true);
    expect(isHolidayActive(thanksgiving, at(2026, 11, 30))).toBe(false);
  });

  test('Easter is the week before Easter Sunday', () => {
    const easter = holiday('easter');
    // 2026: Easter Sunday is April 5, so March 29 to April 5.
    expect(isHolidayActive(easter, at(2026, 3, 28))).toBe(false);
    expect(isHolidayActive(easter, at(2026, 3, 29))).toBe(true);
    expect(isHolidayActive(easter, at(2026, 4, 5))).toBe(true);
    expect(isHolidayActive(easter, at(2026, 4, 6))).toBe(false);
    // 2024: Easter March 31, window crosses no month boundary issues.
    expect(holidayDays(easter.window, 2024)).toEqual({
      first: 20240324,
      last: 20240331,
    });
  });

  test.each([
    ['halloween', [10, 1], [10, 31]],
    ['valentines', [2, 7], [2, 14]],
    ['st_patricks', [3, 17], [3, 17]],
    ['independence_day', [7, 1], [7, 4]],
  ] as const)('%s covers its days and no more', (id, first, last) => {
    const h = holiday(id);
    expect(isHolidayActive(h, at(2026, first[0], first[1]))).toBe(true);
    expect(isHolidayActive(h, at(2026, last[0], last[1]))).toBe(true);
    expect(isHolidayActive(h, at(2026, first[0], first[1] - 1))).toBe(false);
    expect(isHolidayActive(h, at(2026, last[0], last[1] + 1))).toBe(false);
  });
});

describe('resolveHolidays', () => {
  test('every built-in holiday is on by default', () => {
    expect(resolveHolidays(undefined).map((h) => h.id)).toEqual([
      'christmas',
      'halloween',
      'thanksgiving',
      'new_years',
      'valentines',
      'easter',
      'st_patricks',
      'independence_day',
    ]);
  });

  test('overrides disable, move and extend built-in holidays', () => {
    const holidays = resolveHolidays({
      holidays: [
        { id: 'halloween', enabled: false },
        {
          id: 'christmas',
          enabled: true,
          window: {
            start: { month: 11, day: 25 },
            end: { month: 12, day: 31 },
          },
          keywords: ['festivus'],
        },
      ],
    });
    expect(holidays.map((h) => h.id)).not.toContain('halloween');
    const christmas = holidays.find((h) => h.id === 'christmas');
    expect(christmas?.keywords).toContain('festivus');
    expect(christmas?.keywords).toContain('christmas');
    expect(christmas && isHolidayActive(christmas, at(2026, 11, 26))).toBe(
      true,
    );
  });

  test('custom holidays need a window and keywords', () => {
    const holidays = resolveHolidays({
      holidays: [
        {
          id: 'star-wars-day',
          name: 'Star Wars Day',
          enabled: true,
          window: { start: { month: 5, day: 4 }, end: { month: 5, day: 4 } },
          keywords: ['star wars'],
        },
        { id: 'empty', enabled: true, keywords: ['x'] },
        {
          id: 'off',
          enabled: false,
          window: { start: { month: 1, day: 1 }, end: { month: 1, day: 1 } },
          keywords: ['x'],
        },
      ],
    });
    const ids = holidays.map((h) => h.id);
    expect(ids).toContain('star-wars-day');
    expect(ids).not.toContain('empty');
    expect(ids).not.toContain('off');

    const calendar = new HolidayCalendar(holidays);
    expect([...calendar.activeAt(at(2026, 5, 4))]).toEqual(['star-wars-day']);
    expect([...calendar.activeAt(at(2026, 5, 5))]).toEqual([]);
  });
});
