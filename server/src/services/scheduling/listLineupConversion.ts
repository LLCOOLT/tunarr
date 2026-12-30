import { isNonEmptyString } from '@tunarr/shared/util';
import type { RandomSlot, RandomSlotSchedule } from '@tunarr/types/api';
import { v4 } from 'uuid';
import type {
  CycleSnapshot,
  LineupItem,
} from '../../db/derived_types/Lineup.ts';
import type { ProgramType } from '../../db/schema/Program.ts';

/**
 * Pure planning for the TV-style conversion of a manual program list into a
 * rebuilding random-slot schedule. See plans/tv-style-channels.md.
 *
 * Nothing here reads or writes storage: the caller loads the programs and
 * custom shows, and persists the result.
 */

export type ConversionProgram = {
  uuid: string;
  type: ProgramType;
  tvShowUuid: string | null;
  duration: number;
};

type GroupBase = {
  // Sum of the list's item durations that belong to this group.
  airtimeMs: number;
  itemCount: number;
};

export type ShowGroup = GroupBase & {
  kind: 'show';
  showId: string;
  // The episode of this show that last aired before the channel's current
  // position, so the show slot continues after it.
  lastAiredProgramId?: string;
};

export type CustomShowGroup = GroupBase & {
  kind: 'custom-show';
  customShowId: string;
  lastAiredProgramId?: string;
};

export type StandaloneGroup = GroupBase & {
  kind: 'standalone';
  // Distinct programs, in list order. They go into a new custom show.
  programIds: string[];
  allMovies: boolean;
};

export type ConversionGroup = ShowGroup | CustomShowGroup | StandaloneGroup;

export type ConversionPlan = {
  groups: ConversionGroup[];
  // Every content program the list plays, in list order.
  programIds: string[];
  redirectCount: number;
  // Content items left out: their program no longer exists, or they were
  // filler placed by hand.
  skippedItemCount: number;
};

export type PlanListConversionInput = {
  items: readonly LineupItem[];
  programsById: ReadonlyMap<string, ConversionProgram>;
  // Custom shows that still exist and have something to schedule. Items from
  // any other custom show count as standalone programs.
  usableCustomShowIds: ReadonlySet<string>;
  // Where the channel is now, as an offset into one loop of `items`.
  positionMs: number;
};

/**
 * Groups a manual list into what its slots will play. Returns nothing when
 * the list has no content to convert (empty, or only flex and redirects).
 */
export function planListConversion({
  items,
  programsById,
  usableCustomShowIds,
  positionMs,
}: PlanListConversionInput): ConversionPlan | undefined {
  const groups = new Map<string, ConversionGroup>();
  // The group each item belongs to, by item index, for the position search.
  const itemGroupKeys: (string | undefined)[] = [];
  const programIds: string[] = [];
  const seenProgramIds = new Set<string>();
  let redirectCount = 0;
  let skippedItemCount = 0;

  for (const item of items) {
    switch (item.type) {
      case 'offline':
        itemGroupKeys.push(undefined);
        continue;
      case 'redirect':
        redirectCount++;
        itemGroupKeys.push(undefined);
        continue;
      case 'content':
        break;
    }

    const program = programsById.get(item.id);
    if (!program || isNonEmptyString(item.fillerListId)) {
      skippedItemCount++;
      itemGroupKeys.push(undefined);
      continue;
    }

    if (!seenProgramIds.has(program.uuid)) {
      seenProgramIds.add(program.uuid);
      programIds.push(program.uuid);
    }

    const key = groupKey(item.customShowId, program, usableCustomShowIds);
    itemGroupKeys.push(key);

    let group = groups.get(key);
    if (!group) {
      group = newGroup(key, item.customShowId, program, usableCustomShowIds);
      groups.set(key, group);
    }
    group.airtimeMs += item.durationMs;
    group.itemCount++;
    if (group.kind === 'standalone') {
      if (!group.programIds.includes(program.uuid)) {
        group.programIds.push(program.uuid);
      }
      group.allMovies &&= program.type === 'movie';
    }
  }

  if (groups.size === 0) {
    return;
  }

  // Ordered groups continue after the program of theirs that aired last
  // before now. Searching backwards from the airing item wraps around the
  // loop, because the end of the list aired just before its start.
  const currentIndex = itemIndexAt(items, positionMs);
  for (const [key, group] of groups) {
    if (group.kind === 'standalone') {
      continue;
    }
    for (let step = 1; step < items.length; step++) {
      const index = (currentIndex - step + items.length) % items.length;
      const item = items[index];
      if (itemGroupKeys[index] === key && item?.type === 'content') {
        group.lastAiredProgramId = item.id;
        break;
      }
    }
  }

  return {
    groups: [...groups.values()],
    programIds,
    redirectCount,
    skippedItemCount,
  };
}

function groupKey(
  customShowId: string | undefined,
  program: ConversionProgram,
  usableCustomShowIds: ReadonlySet<string>,
) {
  if (isNonEmptyString(customShowId) && usableCustomShowIds.has(customShowId)) {
    return `custom-show:${customShowId}`;
  }
  if (program.type === 'episode' && isNonEmptyString(program.tvShowUuid)) {
    return `show:${program.tvShowUuid}`;
  }
  return 'standalone';
}

function newGroup(
  key: string,
  customShowId: string | undefined,
  program: ConversionProgram,
  usableCustomShowIds: ReadonlySet<string>,
): ConversionGroup {
  if (isNonEmptyString(customShowId) && usableCustomShowIds.has(customShowId)) {
    return { kind: 'custom-show', customShowId, airtimeMs: 0, itemCount: 0 };
  }
  if (key !== 'standalone' && isNonEmptyString(program.tvShowUuid)) {
    return {
      kind: 'show',
      showId: program.tvShowUuid,
      airtimeMs: 0,
      itemCount: 0,
    };
  }
  return {
    kind: 'standalone',
    programIds: [],
    allMovies: true,
    airtimeMs: 0,
    itemCount: 0,
  };
}

/**
 * Index of the item airing `positionMs` into one loop of the list.
 */
export function itemIndexAt(
  items: readonly LineupItem[],
  positionMs: number,
): number {
  let start = 0;
  for (const [index, item] of items.entries()) {
    if (positionMs < start + item.durationMs) {
      return index;
    }
    start += item.durationMs;
  }
  return Math.max(0, items.length - 1);
}

/**
 * The channel's position in its looping list: `(now - startTime) % duration`,
 * as the stream and the guide compute it.
 */
export function loopPositionMs(
  items: readonly LineupItem[],
  startTime: number,
  now: number,
): number {
  const total = items.reduce((sum, item) => sum + item.durationMs, 0);
  if (total <= 0) {
    return 0;
  }
  const elapsed = now - startTime;
  return ((elapsed % total) + total) % total;
}

/**
 * Slot weights that keep each group's share of airtime.
 *
 * A random slot airs one program per pick, so its airtime is its weight times
 * its average program length. Weighting by airtime share alone would hand a
 * list that is half movies and half sitcoms by airtime mostly movies. Dividing
 * the share by the group's average item length (which leaves its item count)
 * keeps the mix. Weights are normalized to sum to 100.
 */
export function airtimeWeights(groups: readonly ConversionGroup[]): number[] {
  const raw = groups.map((group) =>
    group.itemCount > 0 ? group.itemCount : 0,
  );
  const total = raw.reduce((sum, w) => sum + w, 0);
  return raw.map((w) =>
    total > 0 ? Math.max(0.01, Math.round((w / total) * 10_000) / 100) : 1,
  );
}

export type BuiltConversionSchedule = {
  schedule: RandomSlotSchedule;
  // Seeds the first cycle so each ordered slot continues where the list was.
  firstSnapshot: CycleSnapshot;
};

/**
 * The rebuilding random-slot schedule for a plan. `standaloneCustomShowId` is
 * the custom show the caller created for the plan's standalone group; it is
 * required exactly when the plan has one.
 */
export function buildConversionSchedule(
  plan: ConversionPlan,
  standaloneCustomShowId: string | undefined,
): BuiltConversionSchedule {
  const weights = airtimeWeights(plan.groups);
  const iterators: CycleSnapshot['iteratorState']['iterators'] = {};

  const slots = plan.groups.map((group, index): RandomSlot => {
    const base = {
      id: v4(),
      cooldownMs: 0,
      weight: weights[index] ?? 1,
      durationSpec: { type: 'dynamic' as const, programCount: 1 },
      direction: 'asc' as const,
    };

    switch (group.kind) {
      case 'show':
        if (group.lastAiredProgramId) {
          iterators[`slot:${index}`] = {
            type: 'ordered',
            lastProgramId: group.lastAiredProgramId,
          };
        }
        return {
          ...base,
          type: 'show',
          showId: group.showId,
          seasonFilter: [],
          seasonExcludeFilter: [],
          order: 'next',
        };
      case 'custom-show':
        if (group.lastAiredProgramId) {
          iterators[`slot:${index}`] = {
            type: 'ordered',
            lastProgramId: group.lastAiredProgramId,
          };
        }
        return {
          ...base,
          type: 'custom-show',
          customShowId: group.customShowId,
          order: 'next',
        };
      case 'standalone':
        if (!standaloneCustomShowId) {
          throw new Error(
            'A list with standalone programs needs a custom show to hold them',
          );
        }
        return {
          ...base,
          type: 'custom-show',
          customShowId: standaloneCustomShowId,
          order: 'shuffle',
        };
    }
  });

  return {
    schedule: {
      type: 'random',
      // One day per cycle, so new library content reaches the channel daily.
      maxDays: 1,
      flexPreference: 'end',
      padMs: 1,
      padStyle: 'slot',
      randomDistribution: 'weighted',
      lockWeights: false,
      slots,
    },
    firstSnapshot: { discardCount: 0, iteratorState: { iterators } },
  };
}

export function standaloneShowName(channelName: string, allMovies: boolean) {
  return `${channelName} — ${allMovies ? 'Movies' : 'Movies & Specials'}`;
}
