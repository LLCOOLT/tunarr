# TV-style channels by default

The owner wants every channel to feel like broadcast TV. Rebuild each cycle (design in
`plans/schedules-reshuffle-on-loop.md`) does that for slot channels, but only new slot schedules
default it on in the web editors. Existing slot channels keep their stored value (usually off), and
channels programmed as a manual list loop the same list forever. This design makes both kinds
TV-style once, at startup, with a way back.

## Setting

- `system.autoTvStyleChannels` in the settings file, `z.boolean().default(true)` in
  `SystemSettingsSchema`, so upgraded installs read it as on. `PUT /api/system/settings` takes it;
  the web shows it as **Make channels TV-style automatically** under Settings > General >
  Channels.
- It gates both passes. Turning it off later changes nothing already done.

## Running

- `TvStyleChannelsStartupTask` depends on `ChannelLineupMigratorStartupTask`, so lineup files are on
  the current schema. It starts `TvStyleChannelService.runUpgradePasses()` in the background and
  resolves at once: cycle builds go through the worker pool, which `StartupService` only starts
  after every startup task resolves, so awaiting the passes would stall startup on the pool's queue
  retries. `SlotCycleBoundaryTask`'s startup run does the same.
- Channels run one at a time, each under `ChannelLineupLock`. A thrown error is logged with the
  channel and the loop continues; the report lists enabled, converted and failed channels.
- Per channel, conversion is tried first. A converted channel records the slot pass as done, so the
  slot pass skips it.

## Record

- The lineup JSON gains an optional `tvStyle` object (`TvStyleUpgradeSchema` in
  `db/derived_types/Lineup.ts`): `slotRebuildCheckedAt`, `listConversion { convertedAt, backupFile,
customShowId?, restoredAt? }` and `neverConvert`. Optional, so no `ChannelLineupMigrator` step.
- Only `updateLineupConfig('tvStyle', …)` writes it. `UpdateChannelLineupRequest` omits the key, so
  no ordinary save can drop or forge it; `saveLineup` only rewrites the fields it names, so the
  marker survives slot saves, manual saves and schedule deletes. `copyChannel` copies through
  `saveLineup`, so a copy has no marker and gets its own pass.
- The record is what makes each pass run once: a user who turns Rebuild each cycle off, removes the
  generated schedule, or restores the list is never overridden on the next start.

## Slot pass

For a lineup with a `schedule`, no `tvStyle.slotRebuildCheckedAt`, and no `onDemandConfig`:

- Already rebuilding: record only.
- Otherwise the rebuild-on half of a slot save: `saveLineup({ scheduleSeed: existing ?? createEntropy(),
rebuildEachCycle: true, cycles: null, nextCycleSnapshot: null })`, then
  `SlotCycleBoundaryService.initializeChannel`, then record.
- It skips regenerating a single pass through `updateLineup`, which the first cycles replace at
  once, and so also skips that save's strict reference validation. A stored schedule with a deleted
  filler list or show still converts and plays flex for it, as background rebuilds already do.
  Keeping the stored seed keeps the channel's shuffles.
- On-demand channels are skipped without a record, so turning on-demand off later lets the pass
  run.

## List conversion

For a lineup with no `schedule`, no `onDemandConfig`, no `listConversion` and no `neverConvert`:

- `planListConversion` (pure, `services/scheduling/listLineupConversion.ts`) groups content items:
  a usable custom show (exists, has content) by `customShowId`; an episode with a `tvShowUuid` by
  show; everything else into one standalone group. Flex becomes nothing (the random-slot scheduler
  pads as usual), redirects are counted and logged, hand-placed filler (`fillerListId`) and
  programs that no longer exist are skipped. Nothing left means the channel is left alone and not
  recorded.
- Weights: a random slot airs one program per pick, so airtime is weight × average program length.
  Weighting by airtime share alone would turn a list that is half movies and half sitcoms by
  airtime into mostly movies. Each weight is the group's airtime share divided by its average item
  length, which is its item count; normalized to sum to 100.
- Schedule: random slots, `randomDistribution: 'weighted'`, `maxDays: 1` (a cycle is a day),
  `padMs: 1`, `flexPreference: 'end'`. Show slots and list custom-show slots order `next`; the
  standalone custom show is `shuffle`. One program per pick, no cooldown, no slot filler: the
  channel's own filler and offline settings are untouched.
- Continuing the list: the channel's position is `(now - startTime) % duration`. For each ordered
  group, the last item of that group strictly before the airing item (searching backwards, wrapping
  around the loop) becomes the iterator's `lastProgramId` under `slot:<index>`. That snapshot seeds
  the first cycle through a new optional `firstSnapshot` on `initializeCycles` /
  `initializeChannel`. The airing item itself counts as not yet aired.
- Write order: backup file, standalone custom show ("<channel> — Movies", or "— Movies & Specials"
  when it holds non-movies), `updateLineup({ type: 'random', programs, schedule,
rebuildEachCycle: true })` (the slot-editor save path, strict validation included), record,
  `initializeChannel(…, firstSnapshot)`. A failed save deletes the custom show it just created and
  leaves the lineup untouched. The record is written before the cycle build so a failed build still
  leaves the restore available; the five-minute cycle task retries the build.

## Backup and restore

- Backups are JSON files in `<data>/backups/list-lineups/<channelId>_list_lineup_<ms>.json`,
  next to `ChannelLineupMigrator`'s lineup backups and outside the archive backup's pruning
  pattern. Content: `{ version: 1, channelId, createdAt, channel { name, startTime, duration },
lineup (the whole lineup file), channelProgramIds }`.
- `POST /api/channels/:id/restore-list-lineup` (204, or 404 when there is nothing to restore)
  runs `restoreListLineup` under the lock: writes the backup's items and slot fields back (clearing
  schedule, seed, rebuild and cycles), the original `channel_programs` rows and `startTime`, records
  `restoredAt` and `neverConvert`, and refreshes the guide. A backup whose `channelId` differs or
  whose file name has a path component is refused. Programs deleted since the backup become flex of
  the same length, and the rows for them are dropped, so the rest keeps its times and no foreign key
  breaks.
- The created custom show is kept: it may be in use elsewhere by then.
- `GET /api/channels/:id/schedule` returns `listConversion { convertedAt }` while a restore is
  available; the programming page shows a notice with the restore action
  (`ListConversionNotice`).

## Not done

- Lists created after the upgrade are converted at the next start while the setting is on; the user
  doc says so. Marking new manual channels at creation was rejected: the owner asked for TV-style
  as the default.
- Redirect items are not turned into redirect slots.
- Time slots are never generated from a list: a list has no air times to anchor them.
