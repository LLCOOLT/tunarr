# Seasonal programming and events

Two opt-in slot-schedule settings that act when a cycle is built, like premieres and rerun
weighting (`premieres-and-rerun-weighting.md`). Both need **Rebuild each cycle**: they decide
what later cycles hold, and a looping lineup built once has no later cycle. The schedulers only
apply them to builds with an `endTime`, and the editors disable their controls while Rebuild each
cycle is off.

## Goals

- **Seasonal programming.** Around a holiday, slots air their own holiday episodes and movies
  more often. The rest of the year, those programs are held back, so a Christmas episode does not
  air in July.
- **Events.** A schedule can carve windows out of its regular programming for a marathon, a
  weekly block ("Saturday Movie Night"), a new-episode night or a holiday marathon. The regular
  schedule runs around the window, and shows the window interrupts continue where they left off.
- Same seed and inputs give the same cycles, so a cascade rebuild reproduces what aired.
- Nothing writes to a media source.

## Non-goals

- Manual lineups and on-demand channels.
- Per-viewer state. New-episode nights read the Plex account's watch state, as rerun weighting
  does.
- Literal "cut in" (truncating a programme mid-way). See alignment below.
- Filler and flex slots. Seasonal programming leaves them alone.

## Settings

Both live on `TimeSlotSchedule` and `RandomSlotSchedule`, are optional and read as off when
missing (`types/src/api/SeasonalProgramming.ts`, `types/src/api/ScheduleEvents.ts`).

```ts
seasonal?: {
  enabled: boolean;
  inSeasonShare: number;        // 0..1, default 0.25
  holdBackOutOfSeason: boolean; // default true
  holidays: {                   // overrides and custom holidays
    id: string;                 // built-in id, or any other id for a custom holiday
    name?: string;
    enabled: boolean;
    window?: { start: { month; day }; end: { month; day } }; // inclusive, may wrap the year
    keywords?: string[];        // added to a built-in's own
  }[];
};
events?: ScheduleEvent[];       // see Events
```

## Holidays

- Built-in holidays, all on by default, in the server's local time zone (the zone the schedulers
  lay slots out in): Christmas (Dec 1-26), Halloween (Oct 1-31), Thanksgiving (US: Monday to
  Sunday of the week of the 4th Thursday of November), New Year's (Dec 31-Jan 1), Valentine's Day
  (Feb 7-14), Easter (the seven days before Easter Sunday and the Sunday itself; Easter by the
  anonymous Gregorian algorithm), St. Patrick's Day (Mar 17) and Independence Day (US, Jul 1-4).
- An override can disable a built-in, rename it, move it to fixed dates or add keywords. A custom
  holiday needs a window and at least one keyword.
- `server/src/services/scheduling/holidays.ts` resolves the list and answers "which holidays are in
  season on this local day", cached per day.

## Classifier

`server/src/services/scheduling/holidayClassifier.ts` is a pure function of a program, its terms
and the holiday list.

- **Text.** Title, summary, plot, tagline and show title. **Terms.** Labels and collections (both
  stored as `tags`) and genres, of the program and of its show and season. The scheduler loads
  programs without these relations, so `ProgramHolidayTermsService` reads them in batches, only
  for schedules that use holidays, and passes them in as `holidayTerms`.
- **Matching.** Whole words and phrases after normalizing both sides (lowercase, apostrophes
  dropped, other punctuation to spaces). A phrase also matches with a trailing "s" (plurals and
  possessives). Within one text, longer phrases win over overlapping shorter ones, and exclusions
  take part: "Christmas Island" and "Santa Monica" hide their "christmas" and "santa", while the
  keyword "easter egg hunt" beats the exclusion "easter egg".
- **Conservative lists.** "new year" alone, "valentine" alone and a bare "Holiday" genre match
  nothing, because they are too common outside the holiday.
- **Known limits.** No stemming ("Christmases"), English only, and a summary that only mentions a
  holiday counts. Results are cached per program for one build; nothing is persisted, because
  programs are reloaded for every build anyway and the matching is cheap.

## In season and out of season

`seasonalProgramming.ts` wraps each show, smart-collection and custom-show slot iterator
(`SeasonalProgramIterator`), beneath the premiere wrapper.

- **In season.** Every airing of the slot earns `inSeasonShare` credit; when the credit reaches 1,
  the airing is a seasonal pick instead of the slot's next program and spends 1. At 0.25, every
  fourth airing is holiday content. Picks come from the slot's own pool, filtered to programs of a
  holiday in season now: deferred programs first, then a seasonal pass (episode order for ordered
  slots, a seeded shuffle for shuffle slots) in which each candidate airs once before any repeats.
- **The trade-off.** The slot's iterator does not advance for a seasonal pick, so the rotation
  still airs every program once per pass and in order; holiday programs air extra times on top.
  A share-based quota was chosen over reweighting the pass (as rerun weighting does) because it
  works for ordered slots too and a share is easy to explain: "a quarter of airings".
  Deterministic spacing was chosen over a random draw so a share means exactly that share.
- **Out of season.** With `holdBackOutOfSeason`, the wrapper skips a program whose holidays are
  all out of season, and records it as deferred for its slot. A pool made only of holiday content
  (a "Christmas specials" collection) is never held back, because holding it would leave the slot
  empty all year.
- **Ordered (`next`) slots.** An out-of-season holiday episode is skipped, so the show moves on in
  order, and it stays deferred, not lost. When its season comes it is the first seasonal pick
  (pulled forward), and its normal turn in the rotation also airs it again.
- **State.** `iteratorState.seasonal = { credit, passes, deferred }` keyed by slot iterator key,
  carried in the cycle snapshot. The wrapper fixes its offer from the first `current()` until
  `next()`, because the schedulers look ahead with `current()` and link groups call it with a
  dummy time.

## Events

```ts
ScheduleEvent = {
  id; name; enabled;
  recurrence:
    | { type: 'once'; startMs; endMs }
    | { type: 'weekly'; daysOfWeek: (0..6)[]; startTimeOfDayMs; durationMs };
  alignment: 'on_time' | 'finish_current'; // default on_time
  guideCategory: boolean;                   // default true
} & (
  | { kind: 'marathon'; showId; seasonNumber? }   // in episode order
  | { kind: 'block'; source: show | smart-collection | custom-show; order: 'ordered' | 'shuffle' }
  | { kind: 'new_episodes'; lookbackDays; unwatchedOnly }
  | { kind: 'holiday'; holidayId }
);
```

- **Windows** (`scheduleEvents.ts`). Weekly windows set hours and minutes on the local day, so DST
  does not move them. Holiday events only keep windows that start on a day of their holiday. Where
  windows overlap, the one that starts first wins and the later one starts when it ends.
- **Placement.** The schedulers call the `EventPlanner` at two points. At the top of their loop,
  `fillAt(cursor)` airs an event whose window has come. Before packing a slot, `nextLimit(cursor)`
  shortens the slot to end at the next event's start. The regular slot iterators never advance
  during an event, so an interrupted show continues where it left off. In time slots, the slot the
  event hands back to starts fresh rather than late (also when the event ended the previous cycle,
  via `events.lastEndMs`); otherwise the lateness rule would flex the rest of that slot.
- **Alignment.** `on_time` (default): the regular schedule only places programmes that finish
  before the event and pads the gap with its filler or flex; programmes that would not fit wait
  until after the event. The event only places programmes that end by its end and hands the rest
  of the window back to the regular schedule. `finish_current`: the programme airing at the start
  finishes first, so the event starts late; its last programme may run past the end. A literal
  cut-in was rejected: it would truncate a programme and either lose its end or need a "resume
  mid-programme" state the iterators do not have.
- **Content.** Marathons and blocks reuse the slot iterators through a synthetic slot (a marathon
  is an ordered show slot with a season filter). `SlotSchedulerHelper` loads those sources too.
  Each event's iterator snapshot is carried in `iteratorState.events.iterators`, so a recurring
  marathon picks up where the last one left off. Seasonal programming also applies to blocks.
- **New-episode nights** air episodes of the schedule's shows (show slots and episodes in
  smart-collection slots) that Tunarr first saw within `lookbackDays` before the window, not yet
  aired by the event and, with `unwatchedOnly`, not watched by the Plex account (read only, via
  `ProgramWatchStateService`). Shows whose new episodes arrived first go first, each show in
  episode order. When they run out, the regular schedule takes the rest of the window; with
  nothing new it runs unchanged.
- **Holiday marathons** shuffle the schedule's programs about that holiday from every content
  slot.
- **Once only.** A filled window is recorded in `iteratorState.events.done`, so a cycle that
  starts inside it does not air it again.
- **An event with nothing to air** is skipped: `nextLimit` ignores it, so the regular schedule
  runs as if it were not there.

## Guide

- The scheduler returns `eventAirings: { eventId, name, startMs, endMs, guideCategory }`.
  `BuildSlotCycleCommand.markEventAirings` sets `event: { id, name, guideCategory }` on the content
  items starting inside an airing.
- XMLTV writes the event's name as the first `<category>` when `guideCategory` is on. A category
  was chosen over a title prefix: it leaves titles (and guide clients' series matching) intact.
- The guide API and native playback report `eventName`, like `isPremiere`.

## Tests

- `holidays.test.ts`: Easter (including the earliest and latest dates), Thanksgiving, every
  built-in window's edges, New Year's year wrap, overrides and custom holidays.
- `holidayClassifier.test.ts`: positives, negatives, word boundaries, exclusions, terms, custom
  keywords.
- `seasonalProgramming.test.ts`: in-season share, out-of-season hold back, an all-holiday pool,
  ordered slots (deferred, pulled forward, rotation order), library terms, reproduction from a
  snapshot, random slots.
- `scheduleEvents.test.ts`: windows (weekly, DST, overlap, holiday filter), marathon carving and
  continuation, recurrence, one season, both alignments, blocks, one-off events, new-episode
  fallback, unwatched only, holiday events, random slots, cross-cycle hand-back, reproduction,
  marking.
- `ProgramHolidayTermsService.test.ts`, XMLTV category, guide API and native playback flags.
