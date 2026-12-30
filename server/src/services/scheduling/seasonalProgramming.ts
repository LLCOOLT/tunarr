import type { CondensedChannelProgram } from '@tunarr/types';
import type { SeasonalProgramming } from '@tunarr/types/api';
import { orderBy } from 'lodash-es';
import type { Random } from 'random-js';
import type { Nullable } from '../../types/util.ts';
import type { HolidayClassifier } from './holidayClassifier.ts';
import type { HolidayCalendar } from './holidays.ts';
import type { IterationState, ProgramIterator } from './ProgramIterator.ts';
import { getProgramOrderer } from './ProgramIterator.ts';
import type { SeasonalState } from './slotIteratorState.ts';
import type { SlotSchedulerProgram } from './slotSchedulerUtil.ts';

// Seasonal programming (plans/seasonal-programming-and-events.md).
//
// In season, a slot airs one of its own holiday programs every so often, on
// top of its normal rotation: the slot's iterator does not advance for a
// seasonal pick, so "every program once per pass" still holds for the
// rotation, and holiday programs air extra times. Out of season, the slot
// skips holiday programs; skipped ones are remembered and go first when their
// season comes.

const seasonKey = (active: ReadonlySet<string>) => [...active].sort().join(',');

/**
 * The seasonal state of one build, shared by every slot iterator: which
 * programs are holiday programs, which holidays are in season, and what each
 * slot already drew.
 */
export class SeasonalTracker {
  readonly #config: SeasonalProgramming;
  readonly #calendar: HolidayCalendar;
  readonly #classifier: HolidayClassifier;
  readonly #terms: ReadonlyMap<string, readonly string[]> | undefined;
  readonly #random: Random;
  readonly #credit: Record<string, number>;
  readonly #passes: Record<string, { season: string; playedIds: string[] }>;
  readonly #deferred: Record<string, string[]>;
  // Planned order of each key's current seasonal pass.
  readonly #passOrder = new Map<string, string[]>();

  constructor(
    config: SeasonalProgramming,
    calendar: HolidayCalendar,
    classifier: HolidayClassifier,
    random: Random,
    state?: SeasonalState,
    terms?: ReadonlyMap<string, readonly string[]>,
  ) {
    this.#config = config;
    this.#calendar = calendar;
    this.#classifier = classifier;
    this.#random = random;
    this.#terms = terms;
    this.#credit = { ...state?.credit };
    this.#passes = Object.fromEntries(
      Object.entries(state?.passes ?? {}).map(([key, pass]) => [
        key,
        { season: pass.season, playedIds: [...pass.playedIds] },
      ]),
    );
    this.#deferred = Object.fromEntries(
      Object.entries(state?.deferred ?? {}).map(([key, ids]) => [
        key,
        [...ids],
      ]),
    );
  }

  get calendar() {
    return this.#calendar;
  }

  get share() {
    return this.#config.inSeasonShare;
  }

  get holdBack() {
    return this.#config.holdBackOutOfSeason;
  }

  holidaysOf(program: SlotSchedulerProgram): readonly string[] {
    return this.#classifier.classify(
      program,
      this.#terms?.get(program.uuid) ?? [],
    );
  }

  activeAt(ms: number) {
    return this.#calendar.activeAt(ms);
  }

  /** Forget deferred programs that left the key's pool. */
  pruneDeferred(key: string, poolIds: ReadonlySet<string>) {
    const deferred = this.#deferred[key];
    if (deferred) {
      this.#deferred[key] = deferred.filter((id) => poolIds.has(id));
    }
  }

  defer(key: string, programId: string) {
    const deferred = (this.#deferred[key] ??= []);
    if (!deferred.includes(programId)) {
      deferred.push(programId);
    }
  }

  /** Whether the next airing of `key` is a seasonal pick. */
  isSeasonalTurn(key: string) {
    return (this.#credit[key] ?? 0) + this.#config.inSeasonShare >= 1;
  }

  /**
   * The seasonal pick for `key` among `candidates` (the key's holiday
   * programs in season now), without consuming it. Deferred programs go
   * first, then the pass order: episode order for ordered slots, a seeded
   * shuffle otherwise. A pass ends when every candidate aired once.
   */
  seasonalPick(
    key: string,
    candidates: readonly SlotSchedulerProgram[],
    active: ReadonlySet<string>,
    ordered: boolean,
  ): SlotSchedulerProgram | undefined {
    if (candidates.length === 0) {
      return;
    }
    const season = seasonKey(active);
    let pass = this.#passes[key];
    if (!pass || pass.season !== season) {
      pass = { season, playedIds: [] };
      this.#passes[key] = pass;
      this.#passOrder.delete(key);
    }

    const byId = new Map(candidates.map((program) => [program.uuid, program]));
    const played = new Set(pass.playedIds);

    for (const id of this.#deferred[key] ?? []) {
      const program = byId.get(id);
      if (program && !played.has(id)) {
        return program;
      }
    }

    let order = this.#passOrder.get(key);
    if (!order) {
      const unplayed = candidates.filter(
        (program) => !played.has(program.uuid),
      );
      order = (
        ordered
          ? orderBy(unplayed, [getProgramOrderer('next'), 'uuid'])
          : this.#random.shuffle([...unplayed])
      ).map((program) => program.uuid);
      this.#passOrder.set(key, order);
    }

    const next = order.find((id) => byId.has(id) && !played.has(id));
    if (next) {
      return byId.get(next);
    }

    // Every candidate aired this pass: start the next one.
    pass.playedIds = [];
    this.#passOrder.delete(key);
    return this.seasonalPick(key, candidates, active, ordered);
  }

  /**
   * Records one airing of `key` taken while candidates were in season:
   * seasonal picks spend a credit, every airing earns `inSeasonShare`.
   */
  recordInSeasonAiring(key: string, seasonalProgramId: string | undefined) {
    const credit = (this.#credit[key] ?? 0) + this.#config.inSeasonShare;
    this.#credit[key] = seasonalProgramId ? credit - 1 : credit;
    if (seasonalProgramId) {
      this.#passes[key]?.playedIds.push(seasonalProgramId);
    }
  }

  /** A held-back program aired after all: it is no longer deferred. */
  aired(key: string, programId: string) {
    const deferred = this.#deferred[key];
    if (deferred?.includes(programId)) {
      this.#deferred[key] = deferred.filter((id) => id !== programId);
    }
  }

  snapshot(): SeasonalState {
    return {
      credit: { ...this.#credit },
      passes: Object.fromEntries(
        Object.entries(this.#passes).map(([key, pass]) => [
          key,
          { season: pass.season, playedIds: [...pass.playedIds] },
        ]),
      ),
      deferred: Object.fromEntries(
        Object.entries(this.#deferred).filter(([, ids]) => ids.length > 0),
      ),
    };
  }
}

type Offer =
  | {
      kind: 'seasonal';
      program: SlotSchedulerProgram;
      minted: CondensedChannelProgram;
    }
  | {
      kind: 'inner';
      program: Nullable<CondensedChannelProgram>;
      inSeason: boolean;
    };

/**
 * Wraps a show, smart-collection or custom-show slot iterator with seasonal
 * programming. The offer is fixed from the first `current()` until `next()`,
 * because the schedulers look ahead with `current()` (and link groups call it
 * with a dummy time) before deciding to air it.
 */
export class SeasonalProgramIterator implements ProgramIterator {
  readonly #holidayPrograms: SlotSchedulerProgram[];
  readonly #holidayIds: Map<string, readonly string[]>;
  // A pool made only of holiday programs (a "Christmas specials" collection)
  // is never held back: holding it would leave the slot empty all year.
  readonly #allHoliday: boolean;
  readonly #poolSize: number;
  #offer: Offer | undefined;

  constructor(
    private readonly inner: ProgramIterator,
    private readonly key: string,
    pool: readonly SlotSchedulerProgram[],
    private readonly tracker: SeasonalTracker,
    private readonly mint: (
      program: SlotSchedulerProgram,
    ) => CondensedChannelProgram,
    private readonly ordered: boolean,
  ) {
    this.#holidayIds = new Map();
    this.#holidayPrograms = [];
    for (const program of pool) {
      const holidays = tracker.holidaysOf(program);
      if (holidays.length > 0) {
        this.#holidayIds.set(program.uuid, holidays);
        this.#holidayPrograms.push(program);
      }
    }
    this.#poolSize = pool.length;
    this.#allHoliday =
      pool.length > 0 && this.#holidayPrograms.length === pool.length;
    tracker.pruneDeferred(key, new Set(pool.map((program) => program.uuid)));
  }

  current(state: IterationState): Nullable<CondensedChannelProgram> {
    if (this.#offer) {
      return this.#offer.kind === 'seasonal'
        ? this.#offer.minted
        : this.#offer.program;
    }

    const active = this.tracker.activeAt(state.timeCursor);
    const candidates =
      active.size === 0
        ? []
        : this.#holidayPrograms.filter((program) =>
            (this.#holidayIds.get(program.uuid) ?? []).some((id) =>
              active.has(id),
            ),
          );
    const inSeason = candidates.length > 0 && this.tracker.share > 0;

    if (inSeason && this.tracker.isSeasonalTurn(this.key)) {
      const pick = this.tracker.seasonalPick(
        this.key,
        candidates,
        active,
        this.ordered,
      );
      if (pick) {
        this.#offer = {
          kind: 'seasonal',
          program: pick,
          minted: this.mint(pick),
        };
        return this.#offer.minted;
      }
    }

    let program = this.inner.current(state);
    if (this.tracker.holdBack && !this.#allHoliday) {
      // Skip out-of-season holiday programs, at most one pass's worth.
      for (let i = 0; i <= this.#poolSize && program; i++) {
        const holidays =
          'id' in program && program.id
            ? this.#holidayIds.get(program.id)
            : undefined;
        if (!holidays || holidays.some((id) => active.has(id))) {
          break;
        }
        if ('id' in program && program.id) {
          this.tracker.defer(this.key, program.id);
        }
        this.inner.next();
        program = this.inner.current(state);
      }
    }

    this.#offer = { kind: 'inner', program, inSeason };
    return program;
  }

  next(): void {
    const offer = this.#offer;
    this.#offer = undefined;
    if (!offer) {
      this.inner.next();
      return;
    }
    switch (offer.kind) {
      case 'seasonal':
        this.tracker.recordInSeasonAiring(this.key, offer.program.uuid);
        this.tracker.aired(this.key, offer.program.uuid);
        return;
      case 'inner':
        if (offer.inSeason) {
          this.tracker.recordInSeasonAiring(this.key, undefined);
        }
        if (offer.program && 'id' in offer.program && offer.program.id) {
          this.tracker.aired(this.key, offer.program.id);
        }
        this.inner.next();
        return;
    }
  }

  reset(): void {
    this.#offer = undefined;
    this.inner.reset();
  }

  fork(): ProgramIterator {
    return this;
  }

  snapshot() {
    return this.inner.snapshot?.();
  }
}
