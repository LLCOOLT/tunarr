import { isNonEmptyString } from '@tunarr/shared/util';
import { eq, inArray } from 'drizzle-orm';
import { inject, injectable } from 'inversify';
import { chunk, uniq } from 'lodash-es';
import { EntityGenre, Genre } from '../../db/schema/Genre.ts';
import type { DrizzleDBAccess } from '../../db/schema/index.ts';
import { Tag, TagRelations } from '../../db/schema/Tag.ts';
import { KEYS } from '../../types/inject.ts';

// Ids per query. SQLite's variable limit is far above this.
const BatchSize = 500;

export type HolidayTermsProgram = {
  uuid: string;
  tvShowUuid?: string | null;
  seasonUuid?: string | null;
  show?: { uuid: string } | null;
  season?: { uuid: string } | null;
};

/**
 * Reads the library terms seasonal programming classifies on: a program's
 * labels and collections (both stored as tags) and genres, plus those of its
 * show and season. The scheduler's programs are loaded without these
 * relations, so they are read here in batches, only for schedules that use
 * holidays.
 */
@injectable()
export class ProgramHolidayTermsService {
  constructor(@inject(KEYS.DrizzleDB) private db: DrizzleDBAccess) {}

  async termsFor(
    programs: readonly HolidayTermsProgram[],
  ): Promise<Map<string, string[]>> {
    const programIds = uniq(programs.map((program) => program.uuid));
    const groupingIds = uniq(
      programs.flatMap((program) =>
        [
          program.show?.uuid ?? program.tvShowUuid,
          program.season?.uuid ?? program.seasonUuid,
        ].filter(isNonEmptyString),
      ),
    );

    const byProgram = new Map<string, string[]>();
    const byGrouping = new Map<string, string[]>();
    const add = (map: Map<string, string[]>, id: string, term: string) => {
      const list = map.get(id);
      if (list) {
        list.push(term);
      } else {
        map.set(id, [term]);
      }
    };

    for (const ids of chunk(programIds, BatchSize)) {
      const tags = await this.db
        .select({ id: TagRelations.programId, term: Tag.tag })
        .from(TagRelations)
        .innerJoin(Tag, eq(Tag.uuid, TagRelations.tagId))
        .where(inArray(TagRelations.programId, ids));
      const genres = await this.db
        .select({ id: EntityGenre.programId, term: Genre.name })
        .from(EntityGenre)
        .innerJoin(Genre, eq(Genre.uuid, EntityGenre.genreId))
        .where(inArray(EntityGenre.programId, ids));
      for (const { id, term } of [...tags, ...genres]) {
        if (isNonEmptyString(id)) {
          add(byProgram, id, term);
        }
      }
    }

    for (const ids of chunk(groupingIds, BatchSize)) {
      const tags = await this.db
        .select({ id: TagRelations.groupingId, term: Tag.tag })
        .from(TagRelations)
        .innerJoin(Tag, eq(Tag.uuid, TagRelations.tagId))
        .where(inArray(TagRelations.groupingId, ids));
      const genres = await this.db
        .select({ id: EntityGenre.groupId, term: Genre.name })
        .from(EntityGenre)
        .innerJoin(Genre, eq(Genre.uuid, EntityGenre.genreId))
        .where(inArray(EntityGenre.groupId, ids));
      for (const { id, term } of [...tags, ...genres]) {
        if (isNonEmptyString(id)) {
          add(byGrouping, id, term);
        }
      }
    }

    const result = new Map<string, string[]>();
    for (const program of programs) {
      const terms = uniq([
        ...(byProgram.get(program.uuid) ?? []),
        ...[
          program.show?.uuid ?? program.tvShowUuid,
          program.season?.uuid ?? program.seasonUuid,
        ]
          .filter(isNonEmptyString)
          .flatMap((id) => byGrouping.get(id) ?? []),
      ]);
      if (terms.length > 0) {
        result.set(program.uuid, terms);
      }
    }
    return result;
  }
}
