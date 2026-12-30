import { Readable } from 'node:stream';
import { gzipSync } from 'node:zlib';
import tmp from 'tmp-promise';
import { describe, expect, test as baseTest, vi } from 'vitest';
import { bootstrapTunarr } from '../../bootstrap.ts';
import { DBAccess } from '../../db/DBAccess.ts';
import { GuideMirrorDB } from '../../db/GuideMirrorDB.ts';
import type { MediaSourceApiFactory } from '../../external/MediaSourceApiFactory.ts';
import type { GlobalOptions } from '../../globals.ts';
import { globalOptions, setGlobalOptions } from '../../globals.ts';
import { copyPreMigratedDb } from '../../testing/testDbFactory.ts';
import { GuideListingsStore } from './GuideListingsStore.ts';
import { GuideSourceService } from './GuideSourceService.ts';

const Guide = (title: string) => `<?xml version="1.0" encoding="UTF-8"?>
<tv>
  <channel id="AMC.us"><display-name>AMC</display-name><display-name>47</display-name></channel>
  <channel id="HIST.us"><display-name>History</display-name></channel>
  <programme start="20261230200000 +0000" stop="20261230210000 +0000" channel="AMC.us"><title>${title}</title></programme>
  <programme start="20261230210000 +0000" stop="20261230220000 +0000" channel="AMC.us"><title>Later</title></programme>
  <programme start="20261230200000 +0000" stop="20261230210000 +0000" channel="UNDECLARED"><title>Orphan</title></programme>
</tv>`;

// The XMLTV URL is served from memory instead of the network.
class TestGuideSourceService extends GuideSourceService {
  body: Buffer | Error = gzipSync(Buffer.from(Guide('The Walking Dead')));
  requested: string[] = [];

  protected override openXmltvUrl(url: string): Promise<Readable> {
    this.requested.push(url);
    if (this.body instanceof Error) {
      return Promise.reject(this.body);
    }
    return Promise.resolve(Readable.from([this.body]));
  }
}

type Fixture = {
  db: string;
  service: TestGuideSourceService;
  mirrorDB: GuideMirrorDB;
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
  mirrorDB: async ({ db: _ }, use) => {
    const drizzle = DBAccess.instance.drizzle;
    if (!drizzle) {
      throw new Error('The test database did not open');
    }
    await use(new GuideMirrorDB(drizzle));
  },
  service: async ({ db, mirrorDB }, use) => {
    const cache = await tmp.dir({ unsafeCleanup: true });
    const options: GlobalOptions = {
      ...globalOptions(),
      databaseDirectory: cache.path,
    };
    void db;
    const plexFactory = {
      getPlexApiClientById: vi.fn(() => Promise.resolve(undefined)),
    };
    await use(
      new TestGuideSourceService(
        mirrorDB,
        new GuideListingsStore(options),
        plexFactory as unknown as MediaSourceApiFactory,
      ),
    );
    await cache.cleanup();
  },
});

const Url = 'http://93.184.215.14/guide.xml.gz';

describe('GuideSourceService', () => {
  test('creating a URL source fetches and caches its listings', async ({
    service,
  }) => {
    const source = await service.create({
      name: 'Provider',
      config: { type: 'xmltv', url: Url },
      refreshHours: 24,
    });
    expect(service.requested).toEqual([Url]);
    expect(source).toMatchObject({
      name: 'Provider',
      channelCount: 3,
      lastRefreshError: null,
      experimental: false,
    });
    expect(source.lastRefreshedAt).not.toBeNull();

    expect(await service.channels(source.id)).toEqual([
      expect.objectContaining({
        id: 'AMC.us',
        name: 'AMC',
        number: '47',
        airingCount: 2,
      }),
      expect.objectContaining({ id: 'HIST.us', airingCount: 0 }),
      expect.objectContaining({
        id: 'UNDECLARED',
        name: 'UNDECLARED',
        airingCount: 1,
      }),
    ]);
    expect(
      (await service.channels(source.id, 'hist')).map((c) => c.id),
    ).toEqual(['HIST.us']);
    expect((await service.channels(source.id, '47')).map((c) => c.id)).toEqual([
      'AMC.us',
    ]);
    expect(
      (await service.airings(source.id, 'AMC.us')).map((a) => a.title),
    ).toEqual(['The Walking Dead', 'Later']);
  });

  test('a failed refresh keeps the old listings and records the error', async ({
    service,
  }) => {
    const source = await service.create({
      name: 'Provider',
      config: { type: 'xmltv', url: Url },
      refreshHours: 24,
    });
    service.body = new Error('Request failed with status code 503');
    const refreshed = await service.refresh(source.id);
    expect(refreshed.lastRefreshError).toBe(
      'Request failed with status code 503',
    );
    expect(await service.airings(source.id, 'AMC.us')).toHaveLength(2);

    service.body = Buffer.from(Guide('Breaking Bad'));
    const again = await service.refresh(source.id);
    expect(again.lastRefreshError).toBeNull();
    expect((await service.airings(source.id, 'AMC.us'))[0]?.title).toBe(
      'Breaking Bad',
    );
  });

  test('an upload-only source waits for a file, then reads it', async ({
    service,
  }) => {
    const source = await service.create({
      name: 'My file',
      config: { type: 'xmltv' },
      refreshHours: 24,
    });
    expect(source.lastRefreshedAt).toBeNull();
    expect(await service.channels(source.id)).toEqual([]);

    const uploaded = await service.upload(
      source.id,
      Buffer.from(Guide('Uploaded')),
    );
    expect(uploaded.channelCount).toBe(3);
    // A later refresh reads the stored upload again.
    const refreshed = await service.refresh(source.id);
    expect(refreshed.lastRefreshError).toBeNull();
    expect((await service.airings(source.id, 'AMC.us'))[0]?.title).toBe(
      'Uploaded',
    );
    expect(service.requested).toEqual([]);
  });

  test('a file that is not XMLTV is reported on the source', async ({
    service,
  }) => {
    const source = await service.create({
      name: 'My file',
      config: { type: 'xmltv' },
      refreshHours: 24,
    });
    const result = await service.upload(
      source.id,
      Buffer.from('{"json":true}'),
    );
    expect(result.lastRefreshError).toMatch(/not an XMLTV guide/);
  });

  test('refuses a cloud metadata URL', async ({ service }) => {
    await expect(
      service.create({
        name: 'Local',
        config: {
          type: 'xmltv',
          url: 'http://169.254.169.254/latest/meta-data',
        },
        refreshHours: 24,
      }),
    ).rejects.toThrow(/will not fetch that URL/);
  });

  test('refuses a Plex source without that Plex server', async ({
    service,
  }) => {
    await expect(
      service.create({
        name: 'Plex',
        config: {
          type: 'plex',
          mediaSourceId: 'missing',
          country: 'usa',
          postalCode: '10001',
          lineupId: 'lineup://x',
        },
        refreshHours: 24,
      }),
    ).rejects.toThrow(/No Plex media source/);
  });

  test('cannot change a source between XMLTV and Plex', async ({ service }) => {
    const source = await service.create({
      name: 'My file',
      config: { type: 'xmltv' },
      refreshHours: 24,
    });
    await expect(
      service.update(source.id, {
        config: {
          type: 'plex',
          mediaSourceId: 'm',
          country: 'usa',
          postalCode: '1',
          lineupId: 'l',
        },
      }),
    ).rejects.toThrow(/cannot change/);
  });

  test('deleting a source removes its cache', async ({ service }) => {
    const source = await service.create({
      name: 'Provider',
      config: { type: 'xmltv', url: Url },
      refreshHours: 24,
    });
    expect(await service.delete(source.id)).toBe(true);
    expect(await service.get(source.id)).toBeUndefined();
    await expect(service.channels(source.id)).rejects.toThrow(/not found/);
    expect(await service.delete(source.id)).toBe(false);
  });
});
