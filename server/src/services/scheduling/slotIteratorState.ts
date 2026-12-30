import type { Dayjs } from 'dayjs';
import { z } from 'zod/v4';

// Where a program iterator left off at the end of a build. Passing it to the
// next build makes that build continue instead of starting over.
//
// Ordered iterators store the last program they played. That also covers
// `ordered_shuffle`, because a rotated list keeps the cyclic order of the
// sorted list, so resuming after a program needs no rotation offset.
//
// Shuffle iterators store the programs played in the current pass, so a pass
// plays every program once before any repeats.
export const ProgramIteratorSnapshotSchema = z.discriminatedUnion('type', [
  z.object({
    type: z.literal('ordered'),
    lastProgramId: z.string(),
  }),
  z.object({
    type: z.literal('shuffle'),
    playedIds: z.string().array(),
    // Weighted shuffles only (rerun weighting): the rest of the current pass,
    // in its planned order, so a rebuild follows the same order even after
    // the weights' inputs changed.
    order: z.string().array().optional(),
  }),
]);

// Premieres only. `sinceMs` is the baseline: programs Tunarr first saw before
// it are never premieres. `premieredIds` are the programs already premiered,
// and `perDay` counts premieres per iterator key on one local day.
export const PremiereStateSchema = z.object({
  sinceMs: z.number(),
  premieredIds: z.string().array(),
  perDay: z
    .record(
      z.string(),
      z.object({ day: z.string(), count: z.number().int().nonnegative() }),
    )
    .optional(),
});

export type PremiereState = z.infer<typeof PremiereStateSchema>;

// Seasonal programming only, keyed by slot iterator key.
// `credit` accumulates the in-season share per airing; a seasonal pick spends
// one. `passes` are the holiday programs a key already drew in its current
// seasonal pass, for the in-season holidays named by `season`. `deferred`
// are holiday programs held back out of season, which go first when their
// season comes.
export const SeasonalStateSchema = z.object({
  credit: z.record(z.string(), z.number()).optional(),
  passes: z
    .record(
      z.string(),
      z.object({ season: z.string(), playedIds: z.string().array() }),
    )
    .optional(),
  deferred: z.record(z.string(), z.string().array()).optional(),
});

export type SeasonalState = z.infer<typeof SeasonalStateSchema>;

// Schedule events only. `iterators` is where each event's content left off,
// keyed by event id. `done` holds the windows already filled (keyed by
// `<eventId>@<startMs>`, valued by the window's end) so a cycle that starts
// inside one does not air it twice. `newEpisodesAired` holds the episodes a
// new-episodes event already aired. `lastEndMs` is where the last event
// airing ended, so a cycle starting there knows it follows an event.
export const EventStateSchema = z.object({
  iterators: z.record(z.string(), ProgramIteratorSnapshotSchema).optional(),
  lastEndMs: z.number().optional(),
  done: z.record(z.string(), z.number()).optional(),
  newEpisodesAired: z.record(z.string(), z.string().array()).optional(),
});

export type EventState = z.infer<typeof EventStateSchema>;

export type ProgramIteratorSnapshot = z.infer<
  typeof ProgramIteratorSnapshotSchema
>;

// Scheduler state carried from one build to the next. The RNG position is
// the separate `discardCount`, which the schedulers already accept and return.
//
// Keys come from `createSlotIterators` and depend on slot order, so this state
// is only valid for the schedule that produced it.
export const SlotIteratorStateSchema = z.object({
  iterators: z.record(z.string(), ProgramIteratorSnapshotSchema),

  // All-rerun link groups only. How many of the group's slots have already
  // aired the group's current program, keyed like `iterators`.
  rerunPlays: z.record(z.string(), z.number().int().positive()).optional(),

  // Random slots only. The next slot for sequential distribution, and when
  // each slot last played, keyed by its index in the sorted slot list.
  nextSlotIndex: z.number().int().nonnegative().optional(),
  slotLastPlayedMs: z.record(z.string(), z.number()).optional(),

  // Cycle builds with premieres on only.
  premieres: PremiereStateSchema.optional(),

  // Cycle builds with seasonal programming or events only.
  seasonal: SeasonalStateSchema.optional(),
  events: EventStateSchema.optional(),
});

export type SlotIteratorState = z.infer<typeof SlotIteratorStateSchema>;

export type SlotCycleOptions = {
  iteratorState?: SlotIteratorState;
  // Replaces the `maxDays` limit. A cycle ends at the end of its last program,
  // not exactly here, so the next cycle must start where this one ended.
  // Time slots check this time only when a slot starts, so the slot it falls
  // in fills its whole window. Random slots stop after the crossing slot's
  // whole group, because collecting the group advanced its iterators.
  // Also stops `startTomorrow` from moving the start, because the caller
  // picks each cycle's start.
  endTime?: Dayjs;
  // Programs the media source reports as watched, for rerun weighting's
  // `unwatched` mode.
  watchedProgramIds?: ReadonlySet<string>;
  // Labels, collections and genres per program id (and its show and
  // season), for seasonal programming's holiday classifier.
  holidayTerms?: ReadonlyMap<string, readonly string[]>;
};
