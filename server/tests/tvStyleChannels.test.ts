import type { FastifyInstance } from 'fastify';
import { eq } from 'drizzle-orm';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, test, vi } from 'vitest';
import { container } from '../src/container.ts';
import { ChannelDB } from '../src/db/ChannelDB.ts';
import { CustomShowDB } from '../src/db/CustomShowDB.ts';
import type { ISettingsDB } from '../src/db/interfaces/ISettingsDB.ts';
import { ChannelPrograms } from '../src/db/schema/ChannelPrograms.ts';
import type { DrizzleDBAccess } from '../src/db/schema/index.ts';
import {
  ListLineupBackupSchema,
  TvStyleChannelService,
} from '../src/services/scheduling/TvStyleChannelService.ts';
import { ChannelLineupMigratorStartupTask } from '../src/services/startup/ChannelLineupMigratorStartupTask.ts';
import { TvStyleChannelsStartupTask } from '../src/services/startup/TvStyleChannelsStartupTask.ts';
import { KEYS } from '../src/types/inject.ts';
import { getAvailablePort } from '../src/util/net.ts';
import {
  createChannelViaApi,
  defaultTranscodeConfigId,
  makeShowTimeSlotSchedule,
  saveTimeSlotSchedule,
  seedCustomShow,
  seedPrograms,
  seedShows,
} from './support/seed.ts';
import { initTestApp } from './testServer.js';

const HalfHourMs = 30 * 60 * 1000;
const TwoHoursMs = 4 * HalfHourMs;

let app: FastifyInstance;
let transcodeConfigId: string;
let showIds: string[];
let episodeIds: string[];
let movieIds: string[];
let playlistProgramIds: string[];
let playlistId: string;
let nextChannelNumber = 5000;

beforeAll(async () => {
  app = await initTestApp(await getAvailablePort(), {
    registerGuideTask: true,
  });
  transcodeConfigId = await defaultTranscodeConfigId();

  ({ showIds, episodeIds } = await seedShows({
    showCount: 2,
    seasonsPerShow: 1,
    episodesPerSeason: 4,
    showCastCount: 0,
    episodeCreditCount: 0,
  }));
  movieIds = await seedPrograms(2, { durationMs: TwoHoursMs });
  playlistProgramIds = await seedPrograms(3, { titlePrefix: 'Playlist' });
  playlistId = await seedCustomShow(playlistProgramIds);
}, 120_000);

afterAll(async () => {
  await app?.close();
});

const service = () => container.get(TvStyleChannelService);
const channelDB = () => container.get(ChannelDB);

function createChannel(opts: { onDemand?: boolean; name?: string } = {}) {
  return createChannelViaApi(app, {
    number: nextChannelNumber++,
    transcodeConfigId,
    ...opts,
  });
}

async function saveShowSchedule(
  channelId: string,
  extra: { rebuildEachCycle?: boolean } = {},
) {
  const res = await saveTimeSlotSchedule(
    app,
    channelId,
    [],
    makeShowTimeSlotSchedule({ maxDays: 1, showIds }),
    extra,
  );
  expect(res.statusCode).toBe(200);
}

async function saveManualList(channelId: string, lineup: unknown[]) {
  const res = await app.inject({
    method: 'POST',
    url: `/api/channels/${channelId}/programming`,
    payload: { type: 'manual', lineup },
  });
  expect(res.statusCode).toBe(200);
}

function channelProgramIds(channelId: string) {
  return container
    .get<DrizzleDBAccess>(KEYS.DrizzleDB)
    .select({ id: ChannelPrograms.programUuid })
    .from(ChannelPrograms)
    .where(eq(ChannelPrograms.channelUuid, channelId))
    .all()
    .map((row) => row.id)
    .sort();
}

const episode = (id: string) => ({
  type: 'content',
  id,
  duration: HalfHourMs,
});

describe('turning on Rebuild each cycle for slot channels', () => {
  test('turns it on once, with a seed, and builds cycles', async () => {
    const channelId = await createChannel();
    await saveShowSchedule(channelId);
    // Lineups saved before the seed existed have none.
    await channelDB().saveLineup(channelId, { scheduleSeed: null });

    const before = await channelDB().loadLineup(channelId);
    expect(before.rebuildEachCycle).toBe(false);
    expect(before.scheduleSeed).toBeUndefined();

    expect(await service().enableRebuildEachCycle(channelId)).toBe('enabled');

    const after = await channelDB().loadLineup(channelId);
    expect(after.rebuildEachCycle).toBe(true);
    expect(after.scheduleSeed?.length).toBeGreaterThan(0);
    expect(after.cycles?.length).toBeGreaterThan(0);
    expect(after.tvStyle?.slotRebuildCheckedAt).toBeTypeOf('number');

    expect(await service().enableRebuildEachCycle(channelId)).toBe(
      'already-checked',
    );
  }, 120_000);

  test('a channel switched back off later stays off', async () => {
    const channelId = await createChannel();
    await saveShowSchedule(channelId);
    expect(await service().enableRebuildEachCycle(channelId)).toBe('enabled');

    await saveShowSchedule(channelId, { rebuildEachCycle: false });
    expect((await channelDB().loadLineup(channelId)).rebuildEachCycle).toBe(
      false,
    );

    await service().runUpgradePasses();
    expect((await channelDB().loadLineup(channelId)).rebuildEachCycle).toBe(
      false,
    );
  }, 120_000);

  test('a channel already rebuilding is only recorded', async () => {
    const channelId = await createChannel();
    await saveShowSchedule(channelId, { rebuildEachCycle: true });
    const before = await channelDB().loadLineup(channelId);

    expect(await service().enableRebuildEachCycle(channelId)).toBe(
      'already-on',
    );

    const after = await channelDB().loadLineup(channelId);
    expect(after.items).toEqual(before.items);
    expect(after.tvStyle?.slotRebuildCheckedAt).toBeTypeOf('number');
  }, 120_000);

  test('skips on-demand channels', async () => {
    const channelId = await createChannel({ onDemand: true });
    await saveShowSchedule(channelId);

    expect(await service().enableRebuildEachCycle(channelId)).toBe('on-demand');
    const lineup = await channelDB().loadLineup(channelId);
    expect(lineup.rebuildEachCycle).toBe(false);
    expect(lineup.tvStyle).toBeUndefined();
  }, 120_000);
});

describe('converting a manual program list', () => {
  let channelId: string;
  let redirectTarget: string;
  let originalItems: unknown;
  let originalStartTime: number;
  let originalProgramIds: string[];

  beforeAll(async () => {
    redirectTarget = await createChannel();
    channelId = await createChannel({ name: 'Saturday' });

    const [a1, a2, a3] = episodeIds;
    const b1 = episodeIds[4];
    await saveManualList(channelId, [
      episode(a1 ?? ''),
      episode(a2 ?? ''),
      { type: 'content', id: movieIds[0], duration: TwoHoursMs },
      episode(b1 ?? ''),
      {
        type: 'custom',
        id: playlistProgramIds[0],
        customShowId: playlistId,
        index: 0,
        duration: HalfHourMs,
      },
      {
        type: 'redirect',
        channel: redirectTarget,
        channelNumber: 1,
        channelName: 'elsewhere',
        duration: HalfHourMs,
      },
      { type: 'flex', duration: HalfHourMs },
      episode(a3 ?? ''),
    ]);

    const loaded = await channelDB().loadChannelAndLineup(channelId);
    originalItems = structuredClone(loaded?.lineup.items);
    originalStartTime = loaded?.channel.startTime ?? 0;
    originalProgramIds = channelProgramIds(channelId);
  }, 120_000);

  test('becomes a rebuilding random-slot schedule with the same mix', async () => {
    expect(await service().convertListChannel(channelId)).toBe('converted');

    const lineup = await channelDB().loadLineup(channelId);
    expect(lineup.rebuildEachCycle).toBe(true);
    expect(lineup.scheduleSeed?.length).toBeGreaterThan(0);
    expect(lineup.cycles?.length).toBeGreaterThan(0);
    expect(lineup.items.length).toBeGreaterThan(0);

    const schedule = lineup.schedule;
    if (schedule?.type !== 'random') {
      throw new Error('expected a random-slot schedule');
    }

    const conversion = lineup.tvStyle?.listConversion;
    const moviesShowId = conversion?.customShowId;
    expect(moviesShowId).toBeTypeOf('string');

    expect(
      schedule.slots.map((slot) => {
        switch (slot.type) {
          case 'show':
            return ['show', slot.showId, slot.order, slot.weight];
          case 'custom-show':
            return ['custom-show', slot.customShowId, slot.order, slot.weight];
          case 'flex':
          case 'redirect':
          case 'filler':
          case 'smart-collection':
            return [slot.type];
        }
      }),
    ).toEqual([
      // Three of show A's six content items, one movie, one of show B, one
      // playlist item.
      ['show', showIds[0], 'next', 50],
      ['custom-show', moviesShowId, 'shuffle', 16.67],
      ['show', showIds[1], 'next', 16.67],
      ['custom-show', playlistId, 'next', 16.67],
    ]);

    const moviesShow = await container
      .get(CustomShowDB)
      .getShow(moviesShowId ?? '');
    expect(moviesShow?.name).toBe('Saturday — Movies');
    expect(moviesShow?.content.map((c) => c.contentUuid)).toEqual([
      movieIds[0],
    ]);
  }, 120_000);

  test('backs up the original lineup and program list', async () => {
    const lineup = await channelDB().loadLineup(channelId);
    const backupFile = lineup.tvStyle?.listConversion?.backupFile ?? '';

    const raw = await readFile(
      path.join(service().backupDirectory, backupFile),
      'utf-8',
    );
    const backup = ListLineupBackupSchema.parse(JSON.parse(raw));
    expect(backup.channelId).toBe(channelId);
    expect(backup.lineup.items).toEqual(originalItems);
    expect(backup.channel.startTime).toBe(originalStartTime);
    expect([...backup.channelProgramIds].sort()).toEqual(originalProgramIds);
  });

  test('the schedule endpoint reports the conversion', async () => {
    const res = await app.inject({
      method: 'GET',
      url: `/api/channels/${channelId}/schedule`,
    });
    expect(res.statusCode).toBe(200);
    expect(res.json().listConversion?.convertedAt).toBeTypeOf('number');
  });

  test('is converted only once', async () => {
    expect(await service().convertListChannel(channelId)).toBe(
      'already-converted',
    );
  });

  test('restores the original list exactly and never converts it again', async () => {
    const res = await app.inject({
      method: 'POST',
      url: `/api/channels/${channelId}/restore-list-lineup`,
    });
    expect(res.statusCode).toBe(204);

    const loaded = await channelDB().loadChannelAndLineup(channelId);
    expect(loaded?.lineup.items).toEqual(originalItems);
    expect(loaded?.lineup.schedule).toBeUndefined();
    expect(loaded?.lineup.scheduleSeed).toBeUndefined();
    expect(loaded?.lineup.rebuildEachCycle).toBeUndefined();
    expect(loaded?.lineup.cycles).toBeUndefined();
    expect(loaded?.channel.startTime).toBe(originalStartTime);
    expect(channelProgramIds(channelId)).toEqual(originalProgramIds);
    expect(loaded?.lineup.tvStyle?.neverConvert).toBe(true);

    expect(await service().convertListChannel(channelId)).toBe('opted-out');
    await service().runUpgradePasses();
    expect((await channelDB().loadLineup(channelId)).schedule).toBeUndefined();

    const again = await app.inject({
      method: 'POST',
      url: `/api/channels/${channelId}/restore-list-lineup`,
    });
    expect(again.statusCode).toBe(404);

    const schedule = await app.inject({
      method: 'GET',
      url: `/api/channels/${channelId}/schedule`,
    });
    expect(schedule.body === '' || !schedule.json().listConversion).toBe(true);
  }, 120_000);

  test('a channel that was never converted has nothing to restore', async () => {
    const plain = await createChannel();
    const res = await app.inject({
      method: 'POST',
      url: `/api/channels/${plain}/restore-list-lineup`,
    });
    expect(res.statusCode).toBe(404);
  });
});

describe('channels with nothing to convert', () => {
  test('empty and flex-only lists are left alone', async () => {
    const empty = await createChannel();
    const flexOnly = await createChannel();
    await saveManualList(flexOnly, [{ type: 'flex', duration: HalfHourMs }]);
    const before = await channelDB().loadLineup(flexOnly);

    expect(await service().convertListChannel(empty)).toBe(
      'nothing-to-convert',
    );
    expect(await service().convertListChannel(flexOnly)).toBe(
      'nothing-to-convert',
    );

    const after = await channelDB().loadLineup(flexOnly);
    expect(after.items).toEqual(before.items);
    expect(after.schedule).toBeUndefined();
    expect(after.tvStyle).toBeUndefined();
  });

  test('on-demand lists are left alone', async () => {
    const channelId = await createChannel({ onDemand: true });
    await saveManualList(channelId, [
      { type: 'content', id: movieIds[1], duration: TwoHoursMs },
    ]);
    expect(await service().convertListChannel(channelId)).toBe('on-demand');
  });
});

describe('the upgrade passes', () => {
  test('one failing channel does not stop the others', async () => {
    const failing = await createChannel();
    const healthy = await createChannel();
    for (const id of [failing, healthy]) {
      await saveManualList(id, [
        { type: 'content', id: movieIds[1], duration: TwoHoursMs },
      ]);
    }

    const svc = service();
    const original = svc.convertListChannel.bind(svc);
    const spy = vi
      .spyOn(svc, 'convertListChannel')
      .mockImplementation((id, now) =>
        id === failing
          ? Promise.reject(new Error('simulated failure'))
          : original(id, now),
      );

    try {
      const report = await svc.runUpgradePasses();
      expect(report.failed).toContain(failing);
      expect(report.converted).toContain(healthy);
    } finally {
      spy.mockRestore();
    }

    expect((await channelDB().loadLineup(failing)).schedule).toBeUndefined();
    expect((await channelDB().loadLineup(healthy)).schedule?.type).toBe(
      'random',
    );
  }, 120_000);

  test('do nothing while the setting is off', async () => {
    const settingsDB = container.get<ISettingsDB>(KEYS.SettingsDB);
    const listChannel = await createChannel();
    await saveManualList(listChannel, [
      { type: 'content', id: movieIds[1], duration: TwoHoursMs },
    ]);

    await settingsDB.directUpdate((file) => {
      file.system.autoTvStyleChannels = false;
      return file;
    });
    try {
      const report = await service().runUpgradePasses();
      expect(report).toEqual({ enabled: [], converted: [], failed: [] });
      expect(
        (await channelDB().loadLineup(listChannel)).schedule,
      ).toBeUndefined();
    } finally {
      await settingsDB.directUpdate((file) => {
        file.system.autoTvStyleChannels = true;
        return file;
      });
    }
  }, 120_000);
});

describe('startup wiring', () => {
  test('the startup task resolves from the container after the lineup migrator', () => {
    const task = container.get(TvStyleChannelsStartupTask);
    expect(task).toBeInstanceOf(TvStyleChannelsStartupTask);
    expect(task.dependencies).toEqual([ChannelLineupMigratorStartupTask.name]);
  });
});
