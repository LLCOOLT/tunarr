import { faker } from '@faker-js/faker';
import tmp from 'tmp-promise';
import { v4 } from 'uuid';
import { test as baseTest } from 'vitest';
import { bootstrapTunarr } from '../../bootstrap.ts';
import { DBAccess } from '../../db/DBAccess.ts';
import { EntityGenre, Genre } from '../../db/schema/Genre.ts';
import type { DrizzleDBAccess } from '../../db/schema/index.ts';
import { Program } from '../../db/schema/Program.ts';
import { ProgramGrouping } from '../../db/schema/ProgramGrouping.ts';
import { Tag, TagRelations } from '../../db/schema/Tag.ts';
import { setGlobalOptions } from '../../globals.ts';
import { copyPreMigratedDb } from '../../testing/testDbFactory.ts';
import { ProgramHolidayTermsService } from './ProgramHolidayTermsService.ts';

type Fixture = {
  db: string;
  drizzle: DrizzleDBAccess;
  service: ProgramHolidayTermsService;
};

const test = baseTest.extend<Fixture>({
  db: async ({}, use) => {
    const dbResult = await tmp.dir({ unsafeCleanup: true });
    await copyPreMigratedDb(dbResult.path);
    setGlobalOptions({
      database: dbResult.path,
      log_level: 'info',
      verbose: 0,
    });
    await bootstrapTunarr();
    await use(dbResult.path);
    await DBAccess.instance.closeConnection(`${dbResult.path}/db.db`);
    await dbResult.cleanup();
  },
  drizzle: async ({ db: _ }, use) => {
    const drizzle = DBAccess.instance.drizzle;
    if (!drizzle) {
      throw new Error('Drizzle was not initialized');
    }
    await use(drizzle);
  },
  service: async ({ drizzle }, use) => {
    await use(new ProgramHolidayTermsService(drizzle));
  },
});

async function insertProgram(
  drizzle: DrizzleDBAccess,
  values: { type: 'movie' | 'episode'; title: string; tvShowUuid?: string },
) {
  const uuid = v4();
  await drizzle.insert(Program).values({
    uuid,
    duration: 30000,
    sourceType: 'plex',
    externalKey: faker.string.alphanumeric({ length: 16 }),
    externalSourceId: faker.string.alphanumeric({ length: 16 }),
    ...values,
  });
  return uuid;
}

async function tag(
  drizzle: DrizzleDBAccess,
  name: string,
  target: { programId: string } | { groupingId: string },
  source: 'media' | 'collection' = 'media',
) {
  const uuid = v4();
  await drizzle.insert(Tag).values({ uuid, tag: name });
  await drizzle.insert(TagRelations).values({ tagId: uuid, source, ...target });
}

describe('ProgramHolidayTermsService', () => {
  test("reads a program's and its show's labels, collections and genres", async ({
    drizzle,
    service,
  }) => {
    const showUuid = v4();
    await drizzle
      .insert(ProgramGrouping)
      .values({ uuid: showUuid, title: 'Sitcom', type: 'show' });
    const episode = await insertProgram(drizzle, {
      type: 'episode',
      title: 'Episode 12',
      tvShowUuid: showUuid,
    });
    const movie = await insertProgram(drizzle, {
      type: 'movie',
      title: 'Movie',
    });
    const plain = await insertProgram(drizzle, {
      type: 'movie',
      title: 'Plain',
    });

    await tag(drizzle, 'xmas', { programId: episode });
    await tag(drizzle, 'Christmas Movies', { programId: movie }, 'collection');
    await tag(drizzle, 'Holiday Specials', { groupingId: showUuid });
    const genre = v4();
    await drizzle.insert(Genre).values({ uuid: genre, name: 'Family' });
    await drizzle
      .insert(EntityGenre)
      .values({ genreId: genre, programId: movie });

    const terms = await service.termsFor([
      { uuid: episode, tvShowUuid: showUuid },
      { uuid: movie },
      { uuid: plain },
    ]);

    expect([...(terms.get(episode) ?? [])].sort()).toEqual([
      'Holiday Specials',
      'xmas',
    ]);
    expect([...(terms.get(movie) ?? [])].sort()).toEqual([
      'Christmas Movies',
      'Family',
    ]);
    expect(terms.has(plain)).toBe(false);
  });
});
