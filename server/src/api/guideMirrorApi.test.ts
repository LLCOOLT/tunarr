import type { Channel } from '@tunarr/types';
import type {
  GuideMirror,
  GuideSource,
  MirrorPreviewResponse,
} from '@tunarr/types/api';
import Fastify from 'fastify';
import {
  serializerCompiler,
  validatorCompiler,
} from 'fastify-type-provider-zod';
import { gzipSync } from 'node:zlib';
import { describe, expect, test, vi } from 'vitest';
import type * as GuideMirrorServiceModule from '../services/guide-mirror/GuideMirrorService.ts';
import type { GuideMirrorService } from '../services/guide-mirror/GuideMirrorService.ts';
import type * as GuideSourceServiceModule from '../services/guide-mirror/GuideSourceService.ts';
import type { GuideSourceService } from '../services/guide-mirror/GuideSourceService.ts';
import { GenericBadRequestError } from '../types/errors.ts';
import type { ZodTypeProvider } from '../util/zod.ts';
import { GuideMirrorApiController } from './guideMirrorApi.ts';

// The real service modules pull in the DI container and the scheduler.
vi.mock(
  '../services/guide-mirror/GuideMirrorService.ts',
  async (importOriginal) => {
    const actual = await importOriginal<typeof GuideMirrorServiceModule>();
    return {
      GuideMirrorService: class {},
      GuideMirrorNotFoundError: actual.GuideMirrorNotFoundError,
    };
  },
);
vi.mock(
  '../services/guide-mirror/GuideSourceService.ts',
  async (importOriginal) => {
    const actual = await importOriginal<typeof GuideSourceServiceModule>();
    return {
      GuideSourceService: class {},
      GuideSourceNotFoundError: actual.GuideSourceNotFoundError,
    };
  },
);
vi.mock('../services/Scheduler.js', () => ({
  GlobalScheduler: {
    getScheduledJob: () => ({ runNow: () => Promise.resolve() }),
  },
}));

const { GuideMirrorNotFoundError } = await vi.importActual<
  typeof GuideMirrorServiceModule
>('../services/guide-mirror/GuideMirrorService.ts');
const { GuideSourceNotFoundError } = await vi.importActual<
  typeof GuideSourceServiceModule
>('../services/guide-mirror/GuideSourceService.ts');

const SourceId = '55555555-5555-4555-8555-555555555555';
const ChannelId = '66666666-6666-4666-8666-666666666666';
const MirrorId = '77777777-7777-4777-8777-777777777777';

const source: GuideSource = {
  id: SourceId,
  name: 'Provider',
  config: { type: 'xmltv', url: 'https://example.com/guide.xml' },
  refreshHours: 24,
  lastRefreshedAt: 1,
  lastRefreshError: null,
  channelCount: 2,
  experimental: false,
  createdAt: 0,
  updatedAt: 0,
};

const mirror: GuideMirror = {
  id: MirrorId,
  channelId: ChannelId,
  sourceId: SourceId,
  sourceName: 'Provider',
  sourceChannelId: 'AMC.us',
  sourceChannelName: 'AMC',
  options: {
    keepInSync: true,
    timeBasis: 'absolute',
    exactEpisodes: true,
    fallback: { type: 'flex' },
    overrides: {},
  },
  lastSyncedAt: null,
  lastSyncError: null,
  createdAt: 0,
  updatedAt: 0,
};

const channel: Channel = {
  id: ChannelId,
  name: 'AMC',
  number: 3,
  duration: 0,
  startTime: 0,
  groupTitle: 'Mirrors',
  icon: { path: '', width: 0, duration: 0, position: 'bottom-right' },
  stealth: false,
  disableFillerOverlay: false,
  guideMinimumDuration: 30000,
  offline: { mode: 'pic' },
  onDemand: { enabled: false },
  programCount: 0,
  streamMode: 'hls',
  transcodeConfigId: '5f0e7c2a-3b1d-4e8f-9a6c-1d2b3c4d5e6f',
  subtitlesEnabled: false,
  useEtvNext: false,
  streamSelectionProfileId: null,
};

const preview: MirrorPreviewResponse = {
  window: { start: 0, end: 1 },
  airings: [],
  titles: [],
  slots: [],
  filledDays: [],
  unmatchedCount: 0,
  suggestedFallback: null,
};

async function makeApp() {
  const sources = {
    list: vi.fn(() => Promise.resolve([source])),
    create: vi.fn(() => Promise.resolve(source)),
    update: vi.fn(() => Promise.resolve(source)),
    delete: vi.fn(() => Promise.resolve(true)),
    upload: vi.fn((_id: string, _bytes: Buffer) => Promise.resolve(source)),
    refresh: vi.fn(() => Promise.resolve(source)),
    channels: vi.fn(() => Promise.resolve([{ id: 'AMC.us', name: 'AMC' }])),
    plexLineups: vi.fn(() =>
      Promise.resolve([{ id: 'lineup://x', title: 'Cable' }]),
    ),
  };
  const mirrors = {
    list: vi.fn(() => Promise.resolve([mirror])),
    preview: vi.fn(() => Promise.resolve(preview)),
    create: vi.fn(() => Promise.resolve({ channel, mirror })),
    forChannel: vi.fn(() => Promise.resolve<GuideMirror | undefined>(mirror)),
    update: vi.fn(() => Promise.resolve(mirror)),
    resync: vi.fn(() =>
      Promise.resolve({ slotCount: 3, pinnedCount: 1, unmatchedCount: 0 }),
    ),
    delete: vi.fn(() => Promise.resolve(true)),
    resyncSource: vi.fn(() => Promise.resolve()),
  };
  const app = Fastify().withTypeProvider<ZodTypeProvider>();
  app.setValidatorCompiler(validatorCompiler);
  app.setSerializerCompiler(serializerCompiler);
  await app.register(
    new GuideMirrorApiController(
      sources as unknown as GuideSourceService,
      mirrors as unknown as GuideMirrorService,
    ).mount,
  );
  return { app, sources, mirrors };
}

describe('guide sources', () => {
  test('lists sources', async () => {
    const { app } = await makeApp();
    const res = await app.inject({ method: 'GET', url: '/guide-sources' });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual([source]);
  });

  test('creates a source with the default refresh interval', async () => {
    const { app, sources } = await makeApp();
    const res = await app.inject({
      method: 'POST',
      url: '/guide-sources',
      payload: {
        name: 'Provider',
        config: { type: 'xmltv', url: 'https://example.com/g.xml' },
      },
    });
    expect(res.statusCode).toBe(201);
    expect(sources.create).toHaveBeenCalledWith({
      name: 'Provider',
      config: { type: 'xmltv', url: 'https://example.com/g.xml' },
      refreshHours: 24,
    });
  });

  test('rejects a source with a bad URL before calling the service', async () => {
    const { app, sources } = await makeApp();
    const res = await app.inject({
      method: 'POST',
      url: '/guide-sources',
      payload: { name: 'x', config: { type: 'xmltv', url: 'not a url' } },
    });
    expect(res.statusCode).toBe(400);
    expect(sources.create).not.toHaveBeenCalled();
  });

  test('answers 400 with the reason the service refused', async () => {
    const { app, sources } = await makeApp();
    sources.create.mockRejectedValueOnce(
      new GenericBadRequestError('No Plex media source with id m'),
    );
    const res = await app.inject({
      method: 'POST',
      url: '/guide-sources',
      payload: {
        name: 'Plex',
        config: {
          type: 'plex',
          mediaSourceId: 'm',
          country: 'USA',
          postalCode: '10001',
          lineupId: 'lineup://x',
        },
      },
    });
    expect(res.statusCode).toBe(400);
    expect(res.json()).toEqual({ message: 'No Plex media source with id m' });
  });

  test('lineups is not mistaken for a source id', async () => {
    const { app, sources } = await makeApp();
    const res = await app.inject({
      method: 'GET',
      url: '/guide-sources/plex/lineups?mediaSourceId=m&country=usa&postalCode=10001',
    });
    expect(res.statusCode).toBe(200);
    expect(sources.plexLineups).toHaveBeenCalledWith('m', 'usa', '10001');
  });

  test('uploads a base64 file as bytes', async () => {
    const { app, sources } = await makeApp();
    const bytes = gzipSync(Buffer.from('<tv></tv>'));
    const res = await app.inject({
      method: 'POST',
      url: `/guide-sources/${SourceId}/upload`,
      payload: {
        fileName: 'guide.xml.gz',
        contentBase64: bytes.toString('base64'),
      },
    });
    expect(res.statusCode).toBe(200);
    expect(sources.upload.mock.calls[0]?.[1].equals(bytes)).toBe(true);
  });

  test('a refresh that worked resyncs the source mirrors', async () => {
    const { app, mirrors } = await makeApp();
    const res = await app.inject({
      method: 'POST',
      url: `/guide-sources/${SourceId}/refresh`,
    });
    expect(res.statusCode).toBe(200);
    expect(mirrors.resyncSource).toHaveBeenCalledWith(SourceId);
  });

  test('a refresh that failed does not resync', async () => {
    const { app, sources, mirrors } = await makeApp();
    sources.refresh.mockResolvedValueOnce({
      ...source,
      lastRefreshError: '503',
    });
    const res = await app.inject({
      method: 'POST',
      url: `/guide-sources/${SourceId}/refresh`,
    });
    expect(res.statusCode).toBe(200);
    expect(mirrors.resyncSource).not.toHaveBeenCalled();
  });

  test('searches a source channels', async () => {
    const { app, sources } = await makeApp();
    const res = await app.inject({
      method: 'GET',
      url: `/guide-sources/${SourceId}/channels?q=amc`,
    });
    expect(res.statusCode).toBe(200);
    expect(sources.channels).toHaveBeenCalledWith(SourceId, 'amc');
  });

  test('a missing source is 404', async () => {
    const { app, sources } = await makeApp();
    sources.channels.mockRejectedValueOnce(
      new GuideSourceNotFoundError('Guide source x not found'),
    );
    const res = await app.inject({
      method: 'GET',
      url: '/guide-sources/x/channels',
    });
    expect(res.statusCode).toBe(404);
  });

  test('deleting a missing source is 404', async () => {
    const { app, sources } = await makeApp();
    sources.delete.mockResolvedValueOnce(false);
    const res = await app.inject({ method: 'DELETE', url: '/guide-sources/x' });
    expect(res.statusCode).toBe(404);
  });
});

describe('guide mirrors', () => {
  test('previews with default options', async () => {
    const { app, mirrors } = await makeApp();
    const res = await app.inject({
      method: 'POST',
      url: '/guide-mirrors/preview',
      payload: { sourceId: SourceId, sourceChannelId: 'AMC.us' },
    });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual(preview);
    expect(mirrors.preview).toHaveBeenCalledWith({
      sourceId: SourceId,
      sourceChannelId: 'AMC.us',
      options: mirror.options,
    });
  });

  test('creates a mirror channel', async () => {
    const { app } = await makeApp();
    const res = await app.inject({
      method: 'POST',
      url: '/guide-mirrors',
      payload: {
        sourceId: SourceId,
        sourceChannelId: 'AMC.us',
        channel: { name: 'AMC' },
      },
    });
    expect(res.statusCode).toBe(201);
    expect(
      res.json<{ channel: Channel; mirror: GuideMirror }>().mirror.id,
    ).toBe(MirrorId);
  });

  test('a channel without a mirror answers null', async () => {
    const { app, mirrors } = await makeApp();
    mirrors.forChannel.mockResolvedValueOnce(undefined);
    const res = await app.inject({
      method: 'GET',
      url: `/channels/${ChannelId}/guide-mirror`,
    });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toBeNull();
  });

  test('updates remaps', async () => {
    const { app, mirrors } = await makeApp();
    const options = {
      ...mirror.options,
      overrides: { heat: { type: 'movie', programId: 'p' } },
    };
    const res = await app.inject({
      method: 'PUT',
      url: `/guide-mirrors/${MirrorId}`,
      payload: { options },
    });
    expect(res.statusCode).toBe(200);
    expect(mirrors.update).toHaveBeenCalledWith(MirrorId, options);
  });

  test('a resync that fails reports why', async () => {
    const { app, mirrors } = await makeApp();
    mirrors.resync.mockRejectedValueOnce(
      new GenericBadRequestError('This channel has no current listings.'),
    );
    const res = await app.inject({
      method: 'POST',
      url: `/guide-mirrors/${MirrorId}/resync`,
    });
    expect(res.statusCode).toBe(400);
    expect(res.json()).toEqual({
      message: 'This channel has no current listings.',
    });
  });

  test('a missing mirror is 404', async () => {
    const { app, mirrors } = await makeApp();
    mirrors.resync.mockRejectedValueOnce(new GuideMirrorNotFoundError('gone'));
    const res = await app.inject({
      method: 'POST',
      url: `/guide-mirrors/${MirrorId}/resync`,
    });
    expect(res.statusCode).toBe(404);
  });

  test('an unexpected failure is 500 with its message', async () => {
    const { app, mirrors } = await makeApp();
    mirrors.create.mockRejectedValueOnce(new Error('disk full'));
    const res = await app.inject({
      method: 'POST',
      url: '/guide-mirrors',
      payload: {
        sourceId: SourceId,
        sourceChannelId: 'AMC.us',
        channel: { name: 'AMC' },
      },
    });
    expect(res.statusCode).toBe(500);
    expect(res.json()).toEqual({ message: 'disk full' });
  });

  test('deletes a mirror', async () => {
    const { app } = await makeApp();
    const res = await app.inject({
      method: 'DELETE',
      url: `/guide-mirrors/${MirrorId}`,
    });
    expect(res.statusCode).toBe(204);
  });
});
