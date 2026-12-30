import { and, count, eq, inArray, isNotNull } from 'drizzle-orm';
import { inject, injectable } from 'inversify';
import { chunk } from 'lodash-es';
import type {
  LibraryMovie,
  LibraryShow,
} from '../services/guide-mirror/titleMatching.ts';
import { KEYS } from '../types/inject.ts';
import { CustomShow } from './schema/CustomShow.ts';
import { EntityGenre, Genre } from './schema/Genre.ts';
import type { DrizzleDBAccess } from './schema/index.ts';
import { Program } from './schema/Program.ts';
import { ProgramGrouping } from './schema/ProgramGrouping.ts';
import { SmartCollection } from './schema/SmartCollection.ts';

export type LibraryEpisode = {
  id: string;
  showId: string;
  season: number | null;
  episode: number | null;
  title: string;
  duration: number;
};

// SQLite's bound-parameter limit is far above this, but keep IN lists small.
const InChunk = 500;

/**
 * The library lookups a guide mirror matches against
 * (plans/cable-channel-mirrors.md, "Matching"): every show and movie with
 * its year and genres, and a show's episodes by season and number.
 */
@injectable()
export class GuideLibraryRepository {
  constructor(@inject(KEYS.DrizzleDB) private db: DrizzleDBAccess) {}

  async shows(): Promise<LibraryShow[]> {
    const rows = await this.db
      .select({
        id: ProgramGrouping.uuid,
        title: ProgramGrouping.title,
        year: ProgramGrouping.year,
      })
      .from(ProgramGrouping)
      .where(
        and(eq(ProgramGrouping.type, 'show'), eq(ProgramGrouping.state, 'ok')),
      );
    const counts = await this.db
      .select({ showId: Program.tvShowUuid, count: count() })
      .from(Program)
      .where(
        and(
          eq(Program.type, 'episode'),
          eq(Program.state, 'ok'),
          isNotNull(Program.tvShowUuid),
        ),
      )
      .groupBy(Program.tvShowUuid);
    const countById = new Map(counts.map((c) => [c.showId, c.count]));
    const genres = await this.groupingGenres();
    return rows
      .map((row) => ({
        id: row.id,
        title: row.title,
        year: row.year ?? undefined,
        episodeCount: countById.get(row.id) ?? 0,
        genres: genres.get(row.id) ?? [],
      }))
      .filter((show) => show.episodeCount > 0);
  }

  async movies(): Promise<LibraryMovie[]> {
    const rows = await this.db
      .select({
        id: Program.uuid,
        title: Program.title,
        year: Program.year,
        duration: Program.duration,
      })
      .from(Program)
      .where(and(eq(Program.type, 'movie'), eq(Program.state, 'ok')));
    return rows.map((row) => ({
      id: row.id,
      title: row.title,
      year: row.year ?? undefined,
      duration: row.duration,
      genres: [],
    }));
  }

  async episodes(showIds: string[]): Promise<LibraryEpisode[]> {
    const out: LibraryEpisode[] = [];
    for (const ids of chunk(showIds, InChunk)) {
      const rows = await this.db
        .select({
          id: Program.uuid,
          showId: Program.tvShowUuid,
          season: Program.seasonNumber,
          episode: Program.episode,
          title: Program.title,
          duration: Program.duration,
        })
        .from(Program)
        .where(
          and(
            eq(Program.type, 'episode'),
            eq(Program.state, 'ok'),
            inArray(Program.tvShowUuid, ids),
          ),
        );
      for (const row of rows) {
        if (row.showId) {
          out.push({ ...row, showId: row.showId });
        }
      }
    }
    return out;
  }

  async smartCollections(): Promise<
    { id: string; name: string; filter: string | null }[]
  > {
    return this.db
      .select({
        id: SmartCollection.uuid,
        name: SmartCollection.name,
        filter: SmartCollection.filter,
      })
      .from(SmartCollection);
  }

  async customShowNames(ids: string[]): Promise<Map<string, string>> {
    const out = new Map<string, string>();
    for (const part of chunk(ids, InChunk)) {
      const rows = await this.db
        .select({ id: CustomShow.uuid, name: CustomShow.name })
        .from(CustomShow)
        .where(inArray(CustomShow.uuid, part));
      for (const row of rows) {
        out.set(row.id, row.name);
      }
    }
    return out;
  }

  async programTitles(ids: string[]): Promise<Map<string, string>> {
    const out = new Map<string, string>();
    for (const part of chunk(ids, InChunk)) {
      const rows = await this.db
        .select({ id: Program.uuid, title: Program.title })
        .from(Program)
        .where(inArray(Program.uuid, part));
      for (const row of rows) {
        out.set(row.id, row.title);
      }
    }
    return out;
  }

  private async groupingGenres(): Promise<Map<string, string[]>> {
    const rows = await this.db
      .select({ groupId: EntityGenre.groupId, name: Genre.name })
      .from(EntityGenre)
      .innerJoin(Genre, eq(EntityGenre.genreId, Genre.uuid))
      .where(isNotNull(EntityGenre.groupId));
    const out = new Map<string, string[]>();
    for (const row of rows) {
      if (!row.groupId) {
        continue;
      }
      const list = out.get(row.groupId) ?? [];
      list.push(row.name);
      out.set(row.groupId, list);
    }
    return out;
  }
}
