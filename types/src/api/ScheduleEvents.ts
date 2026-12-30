import { z } from 'zod';

// Events: windows a slot schedule carves out of its regular programming and
// fills with their own content, applied when a cycle is built. See
// plans/seasonal-programming-and-events.md.

const OneDayMs = 24 * 60 * 60 * 1000;

export const EventRecurrenceSchema = z.discriminatedUnion('type', [
  // One window, from `startMs` to `endMs` (epoch milliseconds).
  z.object({
    type: z.literal('once'),
    startMs: z.number().int(),
    endMs: z.number().int(),
  }),
  // Every chosen weekday (0 = Sunday) at a local time of day.
  z.object({
    type: z.literal('weekly'),
    daysOfWeek: z.array(z.number().int().min(0).max(6)).min(1),
    startTimeOfDayMs: z
      .number()
      .int()
      .min(0)
      .max(OneDayMs - 1),
    durationMs: z.number().int().positive(),
  }),
]);

export type EventRecurrence = z.infer<typeof EventRecurrenceSchema>;

// How the window meets the programmes around it.
// - on_time: the event starts at its start time. Before it, the regular
//   schedule only places programmes that finish in time and pads the rest
//   with its filler or flex. The event only places programmes that finish by
//   its end time and hands what is left back to the regular schedule.
// - finish_current: the programme airing at the start time finishes first,
//   so the event can start late; its last programme may run past the end.
export const EventAlignmentSchema = z.enum(['on_time', 'finish_current']);

export type EventAlignment = z.infer<typeof EventAlignmentSchema>;

export const EventContentOrderSchema = z.enum(['ordered', 'shuffle']);

export type EventContentOrder = z.infer<typeof EventContentOrderSchema>;

export const EventBlockSourceSchema = z.discriminatedUnion('type', [
  z.object({ type: z.literal('show'), showId: z.string().min(1) }),
  z.object({
    type: z.literal('smart-collection'),
    smartCollectionId: z.uuid(),
  }),
  z.object({ type: z.literal('custom-show'), customShowId: z.uuid() }),
]);

export type EventBlockSource = z.infer<typeof EventBlockSourceSchema>;

const BaseEventSchema = z.object({
  id: z.uuid(),
  name: z.string().min(1),
  enabled: z.boolean().default(true),
  recurrence: EventRecurrenceSchema,
  alignment: EventAlignmentSchema.default('on_time'),
  // Write the event's name as an XMLTV <category> on its airings.
  guideCategory: z.boolean().default(true),
});

export const MarathonEventSchema = BaseEventSchema.extend({
  kind: z.literal('marathon'),
  showId: z.string().min(1),
  // One season only. Missing means every season.
  seasonNumber: z.number().int().nonnegative().optional(),
});

export const BlockEventSchema = BaseEventSchema.extend({
  kind: z.literal('block'),
  source: EventBlockSourceSchema,
  order: EventContentOrderSchema.default('shuffle'),
});

export const NewEpisodesEventSchema = BaseEventSchema.extend({
  kind: z.literal('new_episodes'),
  // Episodes Tunarr first saw within this many days of the window.
  lookbackDays: z.number().int().positive().default(7),
  // Skip episodes the Plex account has already watched. Read only.
  unwatchedOnly: z.boolean().default(false),
});

export const HolidayEventSchema = BaseEventSchema.extend({
  kind: z.literal('holiday'),
  // A holiday of the schedule's seasonal programming (built-in or custom).
  // Its windows only fall on days inside the holiday's dates.
  holidayId: z.string().min(1),
});

export const ScheduleEventSchema = z.discriminatedUnion('kind', [
  MarathonEventSchema,
  BlockEventSchema,
  NewEpisodesEventSchema,
  HolidayEventSchema,
]);

export type ScheduleEvent = z.infer<typeof ScheduleEventSchema>;

export type ScheduleEventKind = ScheduleEvent['kind'];

export type MarathonEvent = z.infer<typeof MarathonEventSchema>;
export type BlockEvent = z.infer<typeof BlockEventSchema>;
export type NewEpisodesEvent = z.infer<typeof NewEpisodesEventSchema>;
export type HolidayEvent = z.infer<typeof HolidayEventSchema>;
