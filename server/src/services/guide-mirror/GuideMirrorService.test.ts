import type { ChannelDB } from '@/db/ChannelDB.js';
import type { CustomShowDB } from '@/db/CustomShowDB.js';
import type { GuideLibraryRepository } from '@/db/GuideLibraryRepository.js';
import type { GuideMirrorDB } from '@/db/GuideMirrorDB.js';
import type { TranscodeConfigDB } from '@/db/TranscodeConfigDB.js';
import type { ChannelLineupLock } from '@/services/ChannelLineupLock.js';
import type { SlotProgrammingSaver } from '@/services/scheduling/SlotProgrammingSaver.js';
import type {
  GuideAiring,
  GuideMirror,
  MirrorOptions,
  UpdateChannelProgrammingRequest,
} from '@tunarr/types/api';
import { beforeEach, describe, expect, test, vi } from 'vitest';
import type { GuideSourceService } from './GuideSourceService.ts';
import { GuideMirrorService, mirrorSeed } from './GuideMirrorService.ts';

vi.mock('@/services/Scheduler.js', () => ({
  GlobalScheduler: {
    getScheduledJob: () => ({ runNow: () => Promise.resolve() }),
  },
}));

vi.mock('@/db/converters/channelConverters.js', () => ({
  dbChannelToApiChannel: (channel: { uuid: string }) => ({ id: channel.uuid }),
}));

const SourceId = '55555555-5555-4555-8555-555555555555';
const ChannelId = '66666666-6666-4666-8666-666666666666';
const MirrorId = '77777777-7777-4777-8777-777777777777';
const Hour = 3_600_000;

const options: MirrorOptions = {
  keepInSync: true,
  timeBasis: 'absolute',
  exactEpisodes: true,
  fallback: { type: 'flex' },
  overrides: {},
};

function upcoming(): GuideAiring[] {
  const base = Date.now() - (Date.now() % Hour) + Hour;
  return Array.from({ length: 14 }, (_, i) => ({
    start: base + i * 24 * Hour,
    stop: base + i * 24 * Hour + Hour,
    title: 'The Walking Dead',
    season: 1,
    episode: (i % 2) + 1,
    categories: ['Drama'],
  }));
}

function makeService(
  opts: { airings?: GuideAiring[]; saveFails?: boolean } = {},
) {
  const mirror: GuideMirror = {
    id: MirrorId,
    channelId: ChannelId,
    sourceId: SourceId,
    sourceChannelId: 'AMC.us',
    sourceChannelName: 'AMC',
    options,
    lastSyncedAt: null,
    lastSyncError: null,
    createdAt: 0,
    updatedAt: 0,
  };
  let listedShowId: string | null = null;
  const events: string[] = [];

  const db = {
    getMirror: vi.fn(() => Promise.resolve(mirror)),
    getMirrorsForSource: vi.fn(() =>
      Promise.resolve([
        mirror,
        {
          ...mirror,
          id: 'not-synced',
          options: { ...options, keepInSync: false },
        },
      ]),
    ),
    getListedShowId: vi.fn(() => Promise.resolve(listedShowId)),
    insertMirror: vi.fn(() => Promise.resolve(mirror)),
    updateMirror: vi.fn(
      (_id: string, update: { listedShowUuid?: string | null }) => {
        if (update.listedShowUuid !== undefined) {
          listedShowId = update.listedShowUuid;
        }
        return Promise.resolve(mirror);
      },
    ),
    deleteMirror: vi.fn(() => Promise.resolve(true)),
  };
  const sources = {
    get: vi.fn(() => Promise.resolve({ id: SourceId, name: 'Provider' })),
    channel: vi.fn(() =>
      Promise.resolve({ id: 'AMC.us', name: 'AMC', icon: 'https://x/amc.png' }),
    ),
    airings: vi.fn(() => Promise.resolve(opts.airings ?? upcoming())),
  };
  const library = {
    shows: vi.fn(() =>
      Promise.resolve([
        {
          id: 'twd',
          title: 'The Walking Dead',
          year: 2010,
          episodeCount: 2,
          genres: ['Drama'],
        },
      ]),
    ),
    movies: vi.fn(() => Promise.resolve([])),
    smartCollections: vi.fn(() => Promise.resolve([])),
    customShowNames: vi.fn(() => Promise.resolve(new Map<string, string>())),
    episodes: vi.fn(() =>
      Promise.resolve([
        {
          id: 'ep1',
          showId: 'twd',
          season: 1,
          episode: 1,
          title: 'A',
          duration: 50 * 60_000,
        },
        {
          id: 'ep2',
          showId: 'twd',
          season: 1,
          episode: 2,
          title: 'B',
          duration: 50 * 60_000,
        },
      ]),
    ),
  };
  const channelDB = {
    getAllChannels: vi.fn(() =>
      Promise.resolve([{ number: 1 }, { number: 2 }]),
    ),
    getChannel: vi.fn(() => Promise.resolve({ name: 'My AMC' })),
    saveChannel: vi.fn(() => Promise.resolve({ channel: { uuid: ChannelId } })),
    deleteChannel: vi.fn(() => Promise.resolve()),
    loadChannelAndLineupOrm: vi.fn(() => Promise.resolve({ uuid: ChannelId })),
  };
  const customShowDB = {
    createShow: vi.fn(() => Promise.resolve('listed')),
    saveShow: vi.fn(() => Promise.resolve({ id: 'listed' })),
    deleteShow: vi.fn(() => Promise.resolve(true)),
  };
  const transcodeConfigDB = {
    getDefaultConfig: vi.fn(() => Promise.resolve({ uuid: 'config' })),
  };
  const saver = {
    save: vi.fn((_channelId: string, _req: UpdateChannelProgrammingRequest) => {
      events.push('save');
      return opts.saveFails
        ? Promise.reject(new Error('disk full'))
        : Promise.resolve({ lineup: [] });
    }),
  };
  const lineupLock = {
    run: vi.fn(async <T>(id: string, fn: () => Promise<T>) => {
      events.push(`lock:${id}`);
      const result = await fn();
      events.push('unlock');
      return result;
    }),
  };

  const service = new GuideMirrorService(
    db as unknown as GuideMirrorDB,
    sources as unknown as GuideSourceService,
    library as unknown as GuideLibraryRepository,
    channelDB as unknown as ChannelDB,
    customShowDB as unknown as CustomShowDB,
    transcodeConfigDB as unknown as TranscodeConfigDB,
    saver as unknown as SlotProgrammingSaver,
    lineupLock as unknown as ChannelLineupLock,
  );
  return { service, db, saver, lineupLock, channelDB, customShowDB, events };
}

describe('GuideMirrorService', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  test('resync saves a rebuild-each-cycle time schedule under the lineup lock', async () => {
    const { service, saver, events, customShowDB, db } = makeService();
    const summary = await service.resync(MirrorId);

    expect(events).toEqual([`lock:${ChannelId}`, 'save', 'unlock']);
    expect(saver.save).toHaveBeenCalledTimes(1);
    const [channelId, request] = saver.save.mock.calls[0] ?? [];
    expect(channelId).toBe(ChannelId);
    expect(request).toMatchObject({
      type: 'time',
      programs: [],
      rebuildEachCycle: true,
      seed: mirrorSeed(MirrorId),
    });
    expect(request?.type === 'time' && request.schedule.period).toBe('week');

    // Listed episodes went into a new playlist recorded on the mirror.
    expect(customShowDB.createShow).toHaveBeenCalledTimes(1);
    expect(db.updateMirror).toHaveBeenCalledWith(
      MirrorId,
      expect.objectContaining({ listedShowUuid: expect.any(String) }),
    );
    expect(summary.pinnedCount).toBeGreaterThan(0);
    expect(db.updateMirror).toHaveBeenLastCalledWith(MirrorId, {
      lastSyncedAt: expect.any(Date),
      lastSyncError: null,
    });
  });

  test('a second sync updates the same playlist', async () => {
    const { service, customShowDB } = makeService();
    await service.resync(MirrorId);
    await service.resync(MirrorId);
    expect(customShowDB.createShow).toHaveBeenCalledTimes(1);
    expect(customShowDB.saveShow).toHaveBeenCalledTimes(1);
  });

  test('a failed save is recorded on the mirror', async () => {
    const { service, db } = makeService({ saveFails: true });
    await expect(service.resync(MirrorId)).rejects.toThrow('disk full');
    expect(db.updateMirror).toHaveBeenLastCalledWith(MirrorId, {
      lastSyncError: 'disk full',
    });
  });

  test('resyncSource syncs only mirrors that keep in sync, and never throws', async () => {
    const { service, saver, db } = makeService({ saveFails: true });
    await expect(service.resyncSource(SourceId)).resolves.toBeUndefined();
    expect(saver.save).toHaveBeenCalledTimes(1);
    expect(db.updateMirror).toHaveBeenCalledWith(MirrorId, {
      lastSyncError: 'disk full',
    });
  });

  test('a channel without current listings is a bad request', async () => {
    const old = upcoming().map((a) => ({
      ...a,
      start: a.start - 60 * 24 * Hour,
      stop: a.stop - 60 * 24 * Hour,
    }));
    const { service, saver } = makeService({ airings: old });
    await expect(service.resync(MirrorId)).rejects.toThrow(
      /no current listings/,
    );
    expect(saver.save).not.toHaveBeenCalled();
  });

  test('create takes the next free number and rolls back when the sync fails', async () => {
    const { service, channelDB, customShowDB } = makeService({
      saveFails: true,
    });
    await expect(
      service.create({
        sourceId: SourceId,
        sourceChannelId: 'AMC.us',
        options,
        channel: { name: 'My AMC' },
      }),
    ).rejects.toThrow('disk full');
    expect(channelDB.saveChannel).toHaveBeenCalledWith(
      expect.objectContaining({
        number: 3,
        groupTitle: 'Mirrors',
        icon: expect.objectContaining({ path: 'https://x/amc.png' }),
      }),
    );
    expect(channelDB.deleteChannel).toHaveBeenCalledWith(ChannelId);
    expect(customShowDB.deleteShow).toHaveBeenCalledTimes(1);
  });

  test('create refuses a number already in use', async () => {
    const { service, channelDB } = makeService();
    await expect(
      service.create({
        sourceId: SourceId,
        sourceChannelId: 'AMC.us',
        options,
        channel: { name: 'My AMC', number: 2 },
      }),
    ).rejects.toThrow(/already exists/);
    expect(channelDB.saveChannel).not.toHaveBeenCalled();
  });

  test('create returns the channel and the mirror', async () => {
    const { service } = makeService();
    const created = await service.create({
      sourceId: SourceId,
      sourceChannelId: 'AMC.us',
      options,
      channel: { name: 'My AMC' },
    });
    expect(created.channel).toEqual({ id: ChannelId });
    expect(created.mirror).toMatchObject({
      id: MirrorId,
      sourceName: 'Provider',
    });
  });

  test('preview reports the matched title and its slots', async () => {
    const { service, saver } = makeService();
    const preview = await service.preview({
      sourceId: SourceId,
      sourceChannelId: 'AMC.us',
      options,
    });
    expect(preview.titles).toHaveLength(1);
    expect(preview.titles[0]?.resolved).toMatchObject({
      source: 'auto',
      target: { type: 'show', showId: 'twd' },
    });
    expect(preview.unmatchedCount).toBe(0);
    expect(preview.slots.length).toBeGreaterThan(0);
    expect(saver.save).not.toHaveBeenCalled();
  });
});

describe('mirrorSeed', () => {
  test('is stable for an id and differs between ids', () => {
    expect(mirrorSeed(MirrorId)).toEqual(mirrorSeed(MirrorId));
    expect(mirrorSeed(MirrorId)).not.toEqual(mirrorSeed(ChannelId));
    expect(mirrorSeed(MirrorId)).toHaveLength(2);
  });
});
