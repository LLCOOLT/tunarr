import { faker } from '@faker-js/faker';
import { tag } from '@tunarr/types';
import type { MirrorOptions } from '@tunarr/types/api';
import { eq } from 'drizzle-orm';
import tmp from 'tmp-promise';
import { v4 } from 'uuid';
import { test as baseTest, describe, expect } from 'vitest';
import { bootstrapTunarr } from '../bootstrap.ts';
import { setGlobalOptions } from '../globals.ts';
import { copyPreMigratedDb } from '../testing/testDbFactory.ts';
import { DBAccess } from './DBAccess.ts';
import { GuideLibraryRepository } from './GuideLibraryRepository.ts';
import { GuideMirrorDB } from './GuideMirrorDB.ts';
import type { MediaSourceId, ProgramState } from './schema/base.ts';
import { Channel } from './schema/Channel.ts';
import { EntityGenre, Genre } from './schema/Genre.ts';
import { GuideMirror } from './schema/GuideMirror.ts';
import type { DrizzleDBAccess } from './schema/index.ts';
import { MediaSource } from './schema/MediaSource.ts';
import { MediaSourceLibrary } from './schema/MediaSourceLibrary.ts';
import { Program } from './schema/Program.ts';
import { ProgramGrouping } from './schema/ProgramGrouping.ts';

type Fixture = {
  db: string;
  drizzle: DrizzleDBAccess;
  mirrorDB: GuideMirrorDB;
  library: GuideLibraryRepository;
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
      throw new Error('The test database did not open');
    }
    await use(drizzle);
  },
  mirrorDB: async ({ drizzle }, use) => {
    await use(new GuideMirrorDB(drizzle));
  },
  library: async ({ drizzle }, use) => {
    await use(new GuideLibraryRepository(drizzle));
  },
});

const options: MirrorOptions = {
  keepInSync: true,
  timeBasis: 'absolute',
  exactEpisodes: true,
  fallback: { type: 'flex' },
  overrides: { 'walking dead': { type: 'show', showId: 'twd' } },
};

async function insertChannel(drizzle: DrizzleDBAccess, number: number) {
  const uuid = v4();
  await drizzle.insert(Channel).values({
    uuid,
    duration: 0,
    guideMinimumDuration: 30_000,
    icon: { path: '', width: 0, duration: 0, position: 'bottom-right' },
    name: `Channel ${number}`,
    number,
    offline: { mode: 'pic' },
    startTime: 0,
    transcodeConfigId: v4(),
  });
  return uuid;
}

describe('GuideMirrorDB', () => {
  test('stores a source and reports Plex as experimental', async ({
    mirrorDB,
  }) => {
    const xmltv = await mirrorDB.insertSource({
      name: 'Provider',
      config: { type: 'xmltv', url: 'https://example.com/guide.xml' },
      refreshHours: 12,
    });
    const plex = await mirrorDB.insertSource({
      name: 'Plex',
      config: {
        type: 'plex',
        mediaSourceId: 'm',
        country: 'usa',
        postalCode: '10001',
        lineupId: 'lineup://tv.plex.providers.epg.cloud/x',
      },
      refreshHours: 24,
    });
    expect(xmltv).toMatchObject({
      refreshHours: 12,
      lastRefreshedAt: null,
      channelCount: 0,
      experimental: false,
    });
    expect(plex.experimental).toBe(true);

    const when = new Date(1_800_000_000_000);
    const updated = await mirrorDB.updateSource(xmltv.id, {
      name: 'Renamed',
      lastRefreshedAt: when,
      lastRefreshError: 'boom',
      channelCount: 7,
    });
    expect(updated).toMatchObject({
      name: 'Renamed',
      lastRefreshedAt: +when,
      lastRefreshError: 'boom',
      channelCount: 7,
    });
    expect((await mirrorDB.getSources()).map((s) => s.id)).toEqual(
      expect.arrayContaining([xmltv.id, plex.id]),
    );
    expect(await mirrorDB.deleteSource(plex.id)).toBe(true);
    expect(await mirrorDB.getSource(plex.id)).toBeUndefined();
  });

  test('a mirror belongs to one channel and goes with it', async ({
    drizzle,
    mirrorDB,
  }) => {
    const source = await mirrorDB.insertSource({
      name: 'Provider',
      config: { type: 'xmltv' },
      refreshHours: 24,
    });
    const channelId = await insertChannel(drizzle, 9001);
    const mirror = await mirrorDB.insertMirror({
      channelId,
      sourceId: source.id,
      sourceChannelId: 'AMC.us',
      sourceChannelName: 'AMC',
      options,
    });
    expect(mirror).toMatchObject({
      channelId,
      sourceId: source.id,
      options,
      lastSyncedAt: null,
    });
    expect((await mirrorDB.getMirrorForChannel(channelId))?.id).toBe(mirror.id);
    expect(
      (await mirrorDB.getMirrorsForSource(source.id)).map((m) => m.id),
    ).toEqual([mirror.id]);

    await mirrorDB.updateMirror(mirror.id, {
      listedShowUuid: 'listed-id',
      lastSyncedAt: new Date(5),
      lastSyncError: null,
    });
    expect(await mirrorDB.getListedShowId(mirror.id)).toBe('listed-id');
    expect((await mirrorDB.getMirror(mirror.id))?.lastSyncedAt).toBe(5);

    await expect(
      mirrorDB.insertMirror({
        channelId,
        sourceId: source.id,
        sourceChannelId: 'HIST.us',
        sourceChannelName: 'History',
        options,
      }),
    ).rejects.toThrow();

    await drizzle.delete(Channel).where(eq(Channel.uuid, channelId));
    expect(await mirrorDB.getMirror(mirror.id)).toBeUndefined();
  });

  test('deleting a source removes its mirrors', async ({
    drizzle,
    mirrorDB,
  }) => {
    const source = await mirrorDB.insertSource({
      name: 'Provider',
      config: { type: 'xmltv' },
      refreshHours: 24,
    });
    const channelId = await insertChannel(drizzle, 9002);
    const mirror = await mirrorDB.insertMirror({
      channelId,
      sourceId: source.id,
      sourceChannelId: 'AMC.us',
      sourceChannelName: 'AMC',
      options,
    });
    await mirrorDB.deleteSource(source.id);
    expect(await mirrorDB.getMirror(mirror.id)).toBeUndefined();
  });

  test('skips a row whose stored options no longer parse', async ({
    drizzle,
    mirrorDB,
  }) => {
    const source = await mirrorDB.insertSource({
      name: 'Provider',
      config: { type: 'xmltv' },
      refreshHours: 24,
    });
    const channelId = await insertChannel(drizzle, 9003);
    const mirror = await mirrorDB.insertMirror({
      channelId,
      sourceId: source.id,
      sourceChannelId: 'AMC.us',
      sourceChannelName: 'AMC',
      options,
    });
    await drizzle
      .update(GuideMirror)
      .set({ options: { fallback: { type: 'nonsense' } } })
      .where(eq(GuideMirror.uuid, mirror.id));
    expect(await mirrorDB.getMirror(mirror.id)).toBeUndefined();
  });
});

async function createLibrary(drizzle: DrizzleDBAccess) {
  const mediaSourceId = v4() as MediaSourceId;
  await drizzle.insert(MediaSource).values({
    uuid: mediaSourceId,
    name: tag(faker.string.alpha(10)),
    type: 'local',
    createdAt: 0,
    updatedAt: 0,
    uri: '',
    accessToken: '',
    index: 0,
    sendChannelUpdates: false,
    sendGuideUpdates: false,
  });
  const libraryId = v4();
  await drizzle.insert(MediaSourceLibrary).values({
    uuid: libraryId,
    name: 'TV',
    mediaSourceId,
    mediaType: 'shows',
    externalKey: faker.string.alphanumeric(10),
    enabled: true,
  });
  return libraryId;
}

async function insertProgram(
  drizzle: DrizzleDBAccess,
  values: {
    type: 'episode' | 'movie';
    title: string;
    state?: ProgramState;
    tvShowUuid?: string;
    seasonNumber?: number;
    episode?: number;
    year?: number;
  },
) {
  const uuid = v4();
  await drizzle.insert(Program).values({
    uuid,
    duration: 42 * 60_000,
    sourceType: 'local',
    externalKey: faker.string.alphanumeric(16),
    externalSourceId: faker.string.alphanumeric(16),
    state: 'ok',
    ...values,
  });
  return uuid;
}

describe('GuideLibraryRepository', () => {
  test('lists shows with episodes and genres, movies, and episodes by show', async ({
    drizzle,
    library,
  }) => {
    const libraryId = await createLibrary(drizzle);
    const showId = v4();
    const emptyShowId = v4();
    await drizzle.insert(ProgramGrouping).values([
      {
        uuid: showId,
        title: 'Mirror Test Show',
        type: 'show',
        state: 'ok',
        libraryId,
        year: 2010,
      },
      {
        uuid: emptyShowId,
        title: 'Mirror Empty Show',
        type: 'show',
        state: 'ok',
        libraryId,
      },
    ]);
    const genreId = v4();
    await drizzle.insert(Genre).values({ uuid: genreId, name: 'Drama' });
    await drizzle.insert(EntityGenre).values({ genreId, groupId: showId });

    const ep1 = await insertProgram(drizzle, {
      type: 'episode',
      title: 'Pilot',
      tvShowUuid: showId,
      seasonNumber: 1,
      episode: 1,
    });
    await insertProgram(drizzle, {
      type: 'episode',
      title: 'Gone',
      tvShowUuid: showId,
      seasonNumber: 1,
      episode: 2,
      state: 'missing',
    });
    const movieId = await insertProgram(drizzle, {
      type: 'movie',
      title: 'Mirror Test Movie',
      year: 1995,
    });

    const shows = await library.shows();
    expect(shows.find((s) => s.id === showId)).toEqual({
      id: showId,
      title: 'Mirror Test Show',
      year: 2010,
      episodeCount: 1,
      genres: ['Drama'],
    });
    // A show with no playable episodes cannot fill a slot.
    expect(shows.find((s) => s.id === emptyShowId)).toBeUndefined();

    expect(
      (await library.movies()).find((m) => m.id === movieId),
    ).toMatchObject({
      title: 'Mirror Test Movie',
      year: 1995,
    });
    expect(await library.episodes([showId])).toEqual([
      {
        id: ep1,
        showId,
        season: 1,
        episode: 1,
        title: 'Pilot',
        duration: 42 * 60_000,
      },
    ]);
    expect(await library.programTitles([movieId])).toEqual(
      new Map([[movieId, 'Mirror Test Movie']]),
    );
  });
});
