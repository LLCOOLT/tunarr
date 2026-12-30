import { z } from 'zod';

// Seasonal programming: a slot-schedule setting that acts when a cycle is
// built. See plans/seasonal-programming-and-events.md.

// A calendar day without a year, in the server's local time zone.
export const MonthDaySchema = z.object({
  month: z.number().int().min(1).max(12),
  day: z.number().int().min(1).max(31),
});

export type MonthDay = z.infer<typeof MonthDaySchema>;

// Both days are included. An end before the start wraps into the next year
// (New Year's: Dec 31 to Jan 1).
export const HolidayWindowSchema = z.object({
  start: MonthDaySchema,
  end: MonthDaySchema,
});

export type HolidayWindow = z.infer<typeof HolidayWindowSchema>;

export const BuiltinHolidayIdSchema = z.enum([
  'christmas',
  'halloween',
  'thanksgiving',
  'new_years',
  'valentines',
  'easter',
  'st_patricks',
  'independence_day',
]);

export type BuiltinHolidayId = z.infer<typeof BuiltinHolidayIdSchema>;

// One holiday as the schedule stores it. For a built-in holiday (its `id` is
// a BuiltinHolidayId) every field but `id` and `enabled` is an override: a
// missing `window` keeps the built-in dates and `keywords` are added to the
// built-in ones. Any other id is a custom holiday, which needs a window and
// keywords to match anything.
export const SeasonalHolidaySchema = z.object({
  id: z.string().min(1),
  name: z.string().optional(),
  enabled: z.boolean().default(true),
  window: HolidayWindowSchema.optional(),
  keywords: z.array(z.string()).optional(),
});

export type SeasonalHoliday = z.infer<typeof SeasonalHolidaySchema>;

export const DefaultInSeasonShare = 0.25;

export const SeasonalProgrammingSchema = z.object({
  enabled: z.boolean(),
  // In season, this share of a slot's airings is drawn from the slot's own
  // holiday-matching programs, on top of its normal rotation.
  inSeasonShare: z.number().min(0).max(1).default(DefaultInSeasonShare),
  // Out of season, skip a slot's holiday programs.
  holdBackOutOfSeason: z.boolean().default(true),
  // Overrides of the built-in holidays and custom holidays. A built-in
  // holiday missing here is enabled with its defaults.
  holidays: z.array(SeasonalHolidaySchema).default([]),
});

export type SeasonalProgramming = z.infer<typeof SeasonalProgrammingSchema>;

// How a built-in holiday's default window is found.
export type BuiltinHolidayRule =
  | { type: 'fixed'; window: HolidayWindow }
  // The week (Monday to Sunday) holding the 4th Thursday of November.
  | { type: 'thanksgiving_week' }
  // The seven days before Easter Sunday, and Easter Sunday itself.
  | { type: 'easter_week' };

export type BuiltinHoliday = {
  id: BuiltinHolidayId;
  name: string;
  rule: BuiltinHolidayRule;
  // Whole words or phrases, matched case-insensitively against a program's
  // title, summary, plot, tagline, show title, labels, collections and
  // genres. Apostrophes, periods and hyphens are ignored when matching.
  keywords: readonly string[];
  // Phrases removed from the text before matching, to avoid known false
  // positives ("Christmas Island", "Santa Monica").
  exclusions: readonly string[];
};

export const BuiltinHolidays: readonly BuiltinHoliday[] = [
  {
    id: 'christmas',
    name: 'Christmas',
    rule: {
      type: 'fixed',
      window: { start: { month: 12, day: 1 }, end: { month: 12, day: 26 } },
    },
    keywords: [
      'christmas',
      'xmas',
      'x-mas',
      'santa',
      'santa claus',
      'saint nick',
      'st. nick',
      'kris kringle',
      'yuletide',
      'mistletoe',
      'nutcracker',
      'grinch',
      'rudolph',
      'jingle bells',
      'sleigh bells',
      'north pole',
      'nativity',
    ],
    exclusions: [
      'christmas island',
      'santa monica',
      'santa barbara',
      'santa fe',
      'santa cruz',
      'santa clara',
      'santa ana',
      'santa rosa',
      'santa maria',
      'santa catalina',
      'santa clarita',
      'santa anita',
    ],
  },
  {
    id: 'halloween',
    name: 'Halloween',
    rule: {
      type: 'fixed',
      window: { start: { month: 10, day: 1 }, end: { month: 10, day: 31 } },
    },
    keywords: [
      'halloween',
      "hallowe'en",
      'trick or treat',
      'trick or treating',
      'trick-or-treat',
      'trick-or-treating',
      "jack-o'-lantern",
      "jack o'lantern",
      'jack-o-lantern',
      "all hallows' eve",
      'all hallows eve',
    ],
    exclusions: [],
  },
  {
    id: 'thanksgiving',
    name: 'Thanksgiving',
    rule: { type: 'thanksgiving_week' },
    keywords: ['thanksgiving', 'turkey day'],
    exclusions: [],
  },
  {
    id: 'new_years',
    name: "New Year's",
    rule: {
      type: 'fixed',
      window: { start: { month: 12, day: 31 }, end: { month: 1, day: 1 } },
    },
    keywords: [
      "new year's",
      "new year's eve",
      "new year's day",
      'new years eve',
      'happy new year',
      'auld lang syne',
    ],
    exclusions: [],
  },
  {
    id: 'valentines',
    name: "Valentine's Day",
    rule: {
      type: 'fixed',
      window: { start: { month: 2, day: 7 }, end: { month: 2, day: 14 } },
    },
    keywords: [
      "valentine's day",
      'valentines day',
      "st. valentine's",
      'saint valentine',
      'be my valentine',
    ],
    exclusions: [],
  },
  {
    id: 'easter',
    name: 'Easter',
    rule: { type: 'easter_week' },
    keywords: ['easter', 'easter bunny', 'easter egg hunt'],
    exclusions: ['easter island', 'easter egg', 'easter eggs'],
  },
  {
    id: 'st_patricks',
    name: "St. Patrick's Day",
    rule: {
      type: 'fixed',
      window: { start: { month: 3, day: 17 }, end: { month: 3, day: 17 } },
    },
    keywords: [
      "st. patrick's day",
      "saint patrick's day",
      "st. patrick's",
      "st. paddy's",
      "st. patty's",
      'leprechaun',
    ],
    exclusions: [],
  },
  {
    id: 'independence_day',
    name: 'Independence Day',
    rule: {
      type: 'fixed',
      window: { start: { month: 7, day: 1 }, end: { month: 7, day: 4 } },
    },
    keywords: ['independence day', 'fourth of july', '4th of july'],
    exclusions: [],
  },
];

export function isBuiltinHolidayId(id: string): id is BuiltinHolidayId {
  return BuiltinHolidayIdSchema.safeParse(id).success;
}
