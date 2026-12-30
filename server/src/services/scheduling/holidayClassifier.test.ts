import { describe, expect, test } from 'vitest';
import {
  HolidayClassifier,
  normalizeHolidayText,
} from './holidayClassifier.ts';
import { resolveHolidays } from './holidays.ts';

const classifier = () => new HolidayClassifier(resolveHolidays(undefined));

const classify = (title: string, extra: Partial<{ summary: string }> = {}) =>
  [...classifier().classify({ uuid: title, title, ...extra })].sort();

describe('normalizeHolidayText', () => {
  test('drops possessives, apostrophes and punctuation', () => {
    expect(normalizeHolidayText('St. Patrick’s Day!')).toBe(
      ' st patricks day ',
    );
    expect(normalizeHolidayText('Trick-or-Treat')).toBe(' trick or treat ');
  });
});

describe('HolidayClassifier', () => {
  test.each([
    ['A Charlie Brown Christmas', ['christmas']],
    ['The Office: Christmas Party', ['christmas']],
    ['XMAS SPECIAL', ['christmas']],
    ['How the Grinch Stole Christmas', ['christmas']],
    ["Santa's Workshop", ['christmas']],
    ['The Santa Clause', ['christmas']],
    ['Treehouse of Horror: Halloween Night', ['halloween']],
    ['Trick or Treat', ['halloween']],
    ['Trick-or-Treating Gone Wrong', ['halloween']],
    ['The One with the Thanksgiving Flashbacks', ['thanksgiving']],
    ["New Year's Eve", ['new_years']],
    ['New Years Eve Countdown', ['new_years']],
    ["Valentine's Day", ['valentines']],
    ['Easter Bunny Blues', ['easter']],
    ['The Great Easter Egg Hunt', ['easter']],
    ["St. Patrick's Day Parade", ['st_patricks']],
    ['Leprechaun', ['st_patricks']],
    ['Fourth of July', ['independence_day']],
    ['Independence Day', ['independence_day']],
  ])('%s is holiday content', (title, expected) => {
    expect(classify(title)).toEqual(expected);
  });

  test.each([
    'Pilot',
    'Christmas Island Expedition',
    'Murder in Santa Monica',
    'Santa Clarita Diet',
    'Carlos Santana Live',
    'Christmasville', // no stemming or partial words
    'The Halloweeners',
    'Easter Island Mysteries',
    'Hidden Easter Eggs in Classic Films',
    'A New Year', // "new year" alone is too common
    'Valentine', // a surname as often as the holiday
    'Patriots Day',
  ])('%s is not holiday content', (title) => {
    expect(classify(title)).toEqual([]);
  });

  test('summary, plot, tagline and show title count', () => {
    const c = classifier();
    expect(
      c.classify({
        uuid: 'a',
        title: 'Episode 12',
        summary: 'The gang gets ready for Halloween.',
      }),
    ).toEqual(['halloween']);
    expect(
      c.classify({
        uuid: 'b',
        title: 'Pilot',
        plot: 'Santa loses his sleigh.',
      }),
    ).toEqual(['christmas']);
    expect(
      c.classify({
        uuid: 'c',
        title: 'Part 1',
        show: { title: 'Christmas Cops' },
      }),
    ).toEqual(['christmas']);
  });

  test('labels, collections and genres count when they name a holiday', () => {
    const c = classifier();
    expect(
      c.classify({ uuid: 'a', title: 'Movie' }, ['Christmas Movies']),
    ).toEqual(['christmas']);
    // "Holiday" is ambiguous, so it marks nothing.
    expect(c.classify({ uuid: 'b', title: 'Movie' }, ['Holiday'])).toEqual([]);
  });

  test('one program can match several holidays', () => {
    expect(classify('From Halloween to Christmas')).toEqual([
      'christmas',
      'halloween',
    ]);
  });

  test('custom holidays and extra keywords match', () => {
    const c = new HolidayClassifier(
      resolveHolidays({
        holidays: [
          {
            id: 'star-wars-day',
            enabled: true,
            window: { start: { month: 5, day: 4 }, end: { month: 5, day: 4 } },
            keywords: ['Star Wars'],
          },
          { id: 'christmas', enabled: true, keywords: ['Festivus'] },
        ],
      }),
    );
    expect(c.classify({ uuid: 'a', title: 'Star Wars Holiday' })).toEqual([
      'star-wars-day',
    ]);
    expect(c.classify({ uuid: 'b', title: 'The Strike (Festivus)' })).toEqual([
      'christmas',
    ]);
  });

  test('a disabled holiday matches nothing', () => {
    const c = new HolidayClassifier(
      resolveHolidays({ holidays: [{ id: 'christmas', enabled: false }] }),
    );
    expect(c.classify({ uuid: 'a', title: 'A Christmas Story' })).toEqual([]);
  });
});
