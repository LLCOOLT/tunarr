import type { Channel, SaveableChannel } from '@tunarr/types';
import type {
  CreateMirrorRequest,
  GuideAiring,
  GuideMirror,
  MirrorBuildSummary,
  MirrorOptions,
  MirrorPreviewRequest,
  MirrorPreviewResponse,
  MirrorTitle,
  UpdateChannelProgrammingRequest,
} from '@tunarr/types/api';
import { inject, injectable } from 'inversify';
import { createHash } from 'node:crypto';
import { v4 } from 'uuid';
import { ChannelDB } from '../../db/ChannelDB.ts';
import { dbChannelToApiChannel } from '../../db/converters/channelConverters.ts';
import { CustomShowDB } from '../../db/CustomShowDB.ts';
import type { LibraryEpisode } from '../../db/GuideLibraryRepository.ts';
import { GuideLibraryRepository } from '../../db/GuideLibraryRepository.ts';
import { GuideMirrorDB } from '../../db/GuideMirrorDB.ts';
import { TranscodeConfigDB } from '../../db/TranscodeConfigDB.ts';
import { UpdateXmlTvTask } from '../../tasks/UpdateXmlTvTask.ts';
import { GenericBadRequestError } from '../../types/errors.ts';
import { KEYS } from '../../types/inject.ts';
import type { Maybe } from '../../types/util.ts';
import { InjectLogger } from '../../util/inject.ts';
import type { Logger } from '../../util/logging/LoggerFactory.ts';
import type { ChannelLineupLock } from '../ChannelLineupLock.ts';
import { GlobalScheduler } from '../Scheduler.ts';
import {
  sanitizeProgrammingRequest,
  SlotProgrammingSaver,
} from '../scheduling/SlotProgrammingSaver.ts';
import { GuideSourceService } from './GuideSourceService.ts';
import type { MirrorLabels } from './mirrorResolver.ts';
import {
  isUnmatched,
  matchMirrorTitles,
  resolveMirrorAirings,
  suggestFallback,
} from './mirrorResolver.ts';
import type { MirrorBuildResult } from './mirrorSlotBuilder.ts';
import { buildMirrorSchedule } from './mirrorSlotBuilder.ts';
import { buildLibraryIndex } from './titleMatching.ts';

/** A request that names a mirror, source or channel that does not exist. */
export class GuideMirrorNotFoundError extends Error {}

// Listed airings outside [now - 1 day, now + 15 days] are ignored: a stale
// cache should not shape the week.
const PastWindowMs = 24 * 60 * 60 * 1000;
const FutureWindowMs = 15 * 24 * 60 * 60 * 1000;

type Analysis = {
  airings: GuideAiring[];
  titles: MirrorTitle[];
  build: MirrorBuildResult;
  preview: MirrorPreviewResponse;
};

/** A seed for the mirror's schedule that stays the same across resyncs. */
export function mirrorSeed(mirrorId: string): number[] {
  const digest = createHash('sha1').update(mirrorId).digest();
  return [digest.readUInt32BE(0), digest.readUInt32BE(4)];
}

/**
 * Guide mirrors: Tunarr channels that follow a real channel's guide
 * (plans/cable-channel-mirrors.md).
 */
@injectable()
export class GuideMirrorService {
  @InjectLogger() declare private readonly logger: Logger;

  constructor(
    @inject(GuideMirrorDB) private db: GuideMirrorDB,
    @inject(GuideSourceService) private sources: GuideSourceService,
    @inject(GuideLibraryRepository) private library: GuideLibraryRepository,
    @inject(ChannelDB) private channelDB: ChannelDB,
    @inject(CustomShowDB) private customShowDB: CustomShowDB,
    @inject(TranscodeConfigDB) private transcodeConfigDB: TranscodeConfigDB,
    @inject(SlotProgrammingSaver) private saver: SlotProgrammingSaver,
    @inject(KEYS.ChannelLineupLock) private lineupLock: ChannelLineupLock,
  ) {}

  list() {
    return this.db.getMirrors();
  }

  async get(id: string): Promise<GuideMirror> {
    const mirror = await this.db.getMirror(id);
    if (!mirror) {
      throw new GuideMirrorNotFoundError(`Guide mirror ${id} not found`);
    }
    return this.withSourceName(mirror);
  }

  async forChannel(channelId: string): Promise<Maybe<GuideMirror>> {
    const mirror = await this.db.getMirrorForChannel(channelId);
    return mirror ? this.withSourceName(mirror) : undefined;
  }

  async preview(request: MirrorPreviewRequest): Promise<MirrorPreviewResponse> {
    const analysis = await this.analyze(
      request.sourceId,
      request.sourceChannelId,
      request.options,
      // The playlist does not exist yet; any id lets the preview pin.
      v4(),
    );
    return analysis.preview;
  }

  /**
   * Creates a channel that follows a source channel, builds its schedule and
   * returns it. A failure removes the channel again.
   */
  async create(
    request: CreateMirrorRequest,
  ): Promise<{ channel: Channel; mirror: GuideMirror }> {
    const sourceChannel = await this.requireSourceChannel(
      request.sourceId,
      request.sourceChannelId,
    );
    // Fail on an empty guide before anything is written.
    await this.analyze(
      request.sourceId,
      request.sourceChannelId,
      request.options,
      v4(),
    );

    const transcodeConfig = await this.transcodeConfigDB.getDefaultConfig();
    if (!transcodeConfig) {
      throw new Error('No default transcode config exists');
    }
    const number = await this.resolveChannelNumber(request.channel.number);
    const channelData: SaveableChannel = {
      id: v4(),
      name: request.channel.name,
      number,
      duration: 0,
      startTime: Date.now(),
      groupTitle: request.channel.groupTitle ?? 'Mirrors',
      icon: {
        path: request.channel.icon ?? sourceChannel.icon ?? '',
        width: 0,
        duration: 0,
        position: 'bottom-right',
      },
      stealth: false,
      disableFillerOverlay: false,
      guideMinimumDuration: 30000,
      offline: { mode: 'pic', picture: undefined, soundtrack: undefined },
      streamMode: 'hls',
      transcodeConfigId: transcodeConfig.uuid,
      subtitlesEnabled: false,
      useEtvNext: false,
    };

    const saved = await this.channelDB.saveChannel(channelData);
    const channelId = saved.channel.uuid;
    let mirror: GuideMirror | undefined;
    try {
      mirror = await this.db.insertMirror({
        channelId,
        sourceId: request.sourceId,
        sourceChannelId: request.sourceChannelId,
        sourceChannelName: sourceChannel.name,
        options: request.options,
      });
      await this.sync(mirror, { throwOnError: true });
    } catch (e) {
      await this.rollBack(channelId, mirror?.id);
      throw e;
    }

    this.refreshGuide(channelId);
    const channelAndLineup =
      await this.channelDB.loadChannelAndLineupOrm(channelId);
    if (!channelAndLineup) {
      throw new Error('Channel was created but could not be retrieved');
    }
    return {
      channel: dbChannelToApiChannel(channelAndLineup),
      mirror: await this.get(mirror.id),
    };
  }

  /** Saves new remaps, fallback or options and resyncs at once. */
  async update(id: string, options: MirrorOptions): Promise<GuideMirror> {
    await this.get(id);
    const updated = await this.db.updateMirror(id, { options });
    if (!updated) {
      throw new GuideMirrorNotFoundError(`Guide mirror ${id} not found`);
    }
    await this.sync(updated, { throwOnError: true });
    return this.get(id);
  }

  async resync(id: string): Promise<MirrorBuildSummary> {
    const mirror = await this.get(id);
    return this.sync(mirror, { throwOnError: true });
  }

  /** Unlinks a mirror. The channel keeps the schedule it has. */
  async delete(id: string): Promise<boolean> {
    return this.db.deleteMirror(id);
  }

  /** Resyncs every mirror of a source that keeps in sync. Never throws. */
  async resyncSource(sourceId: string) {
    for (const mirror of await this.db.getMirrorsForSource(sourceId)) {
      if (!mirror.options.keepInSync) {
        continue;
      }
      await this.sync(mirror, { throwOnError: false });
    }
  }

  /**
   * Rebuilds a mirror's schedule from the cached listings and saves it
   * through the slot save path, all under the channel's lineup lock. A
   * failure is recorded on the mirror; the old schedule keeps playing.
   */
  private async sync(
    mirror: GuideMirror,
    opts: { throwOnError: boolean },
  ): Promise<MirrorBuildSummary> {
    try {
      const summary = await this.lineupLock.run(mirror.channelId, async () => {
        const existingListed = await this.db.getListedShowId(mirror.id);
        const listedId = existingListed ?? v4();
        const analysis = await this.analyze(
          mirror.sourceId,
          mirror.sourceChannelId,
          mirror.options,
          listedId,
        );
        const { build } = analysis;

        if (build.pinned.length > 0 || existingListed) {
          await this.writeListedShow(mirror, listedId, build, !existingListed);
        }

        const request: UpdateChannelProgrammingRequest = {
          type: 'time',
          programs: [],
          schedule: build.schedule,
          seed: mirrorSeed(mirror.id),
          rebuildEachCycle: true,
        };
        const sanitized = sanitizeProgrammingRequest(request);
        if (!sanitized.valid) {
          throw new GenericBadRequestError(
            `The mirror's schedule is invalid: ${sanitized.message}`,
          );
        }
        const saved = await this.saver.save(
          mirror.channelId,
          sanitized.request,
        );
        if (!saved) {
          throw new GuideMirrorNotFoundError(
            `Channel ${mirror.channelId} not found`,
          );
        }
        return {
          slotCount: build.schedule.slots.length,
          pinnedCount: build.pinned.length,
          unmatchedCount: analysis.preview.unmatchedCount,
        };
      });
      await this.db.updateMirror(mirror.id, {
        lastSyncedAt: new Date(),
        lastSyncError: null,
      });
      this.refreshGuide(mirror.channelId);
      return summary;
    } catch (e) {
      const message = e instanceof Error ? e.message : String(e);
      this.logger.warn(e, 'Syncing guide mirror %s failed', mirror.id);
      await this.db.updateMirror(mirror.id, { lastSyncError: message });
      if (opts.throwOnError) {
        throw e;
      }
      return { slotCount: 0, pinnedCount: 0, unmatchedCount: 0 };
    }
  }

  private async writeListedShow(
    mirror: GuideMirror,
    listedId: string,
    build: MirrorBuildResult,
    create: boolean,
  ) {
    const programs = build.pinned.map((pin) => ({
      type: 'content' as const,
      id: pin.programId,
      duration: Math.max(1, pin.durationMs),
    }));
    if (create) {
      const channel = await this.channelDB.getChannel(mirror.channelId);
      await this.customShowDB.createShow(
        {
          name: `${channel?.name ?? mirror.sourceChannelName} · Listed airings`,
          programs,
          syncMediaSourceId: null,
          syncMediaSourceType: null,
          syncExternalPlaylistId: null,
        },
        listedId,
      );
      await this.db.updateMirror(mirror.id, { listedShowUuid: listedId });
      return;
    }
    const updated = await this.customShowDB.saveShow(listedId, {
      programs,
      enableSync: false,
    });
    if (!updated) {
      // The user deleted the playlist; make a new one under the same id.
      await this.writeListedShow(mirror, listedId, build, true);
    }
  }

  private async analyze(
    sourceId: string,
    sourceChannelId: string,
    options: MirrorOptions,
    listedCustomShowId: string,
  ): Promise<Analysis> {
    await this.requireSourceChannel(sourceId, sourceChannelId);
    const now = Date.now();
    const airings = (
      await this.sources.airings(sourceId, sourceChannelId)
    ).filter(
      (a) => a.stop > now - PastWindowMs && a.start < now + FutureWindowMs,
    );
    if (airings.length === 0) {
      throw new GenericBadRequestError(
        'This channel has no current listings. Refresh the guide source, or pick another channel.',
      );
    }

    const [shows, movies, smartCollections] = await Promise.all([
      this.library.shows(),
      this.library.movies(),
      this.library.smartCollections(),
    ]);
    const index = buildLibraryIndex(shows, movies);
    const customShowIds = [
      ...Object.values(options.overrides),
      options.fallback,
    ].flatMap((t) => (t.type === 'custom-show' ? [t.customShowId] : []));
    const labels: MirrorLabels = {
      customShows: await this.library.customShowNames(customShowIds),
      smartCollections: new Map(smartCollections.map((c) => [c.id, c.name])),
    };

    const titles = matchMirrorTitles(airings, index, options, labels);
    const showIds = [
      ...new Set(
        titles.flatMap((t) =>
          t.resolved.target.type === 'show' ? [t.resolved.target.showId] : [],
        ),
      ),
    ];
    const episodesByShow = new Map<string, LibraryEpisode[]>();
    if (options.exactEpisodes) {
      for (const episode of await this.library.episodes(showIds)) {
        const list = episodesByShow.get(episode.showId) ?? [];
        list.push(episode);
        episodesByShow.set(episode.showId, list);
      }
    }
    const { resolved, previews } = resolveMirrorAirings(
      airings,
      titles,
      options,
      index,
      labels,
      episodesByShow,
    );
    const build = buildMirrorSchedule(resolved, {
      timeBasis: options.timeBasis,
      listedCustomShowId,
    });
    const starts = airings.map((a) => a.start);
    const stops = airings.map((a) => a.stop);
    const unmatchedCount = titles
      .filter(isUnmatched)
      .reduce((sum, t) => sum + t.airingCount, 0);
    return {
      airings,
      titles,
      build,
      preview: {
        window: { start: Math.min(...starts), end: Math.max(...stops) },
        airings: previews,
        titles,
        slots: build.previews,
        filledDays: build.filledDays,
        unmatchedCount,
        suggestedFallback: suggestFallback(titles, index, smartCollections),
      },
    };
  }

  private async requireSourceChannel(
    sourceId: string,
    sourceChannelId: string,
  ) {
    const source = await this.sources.get(sourceId);
    if (!source) {
      throw new GuideMirrorNotFoundError(`Guide source ${sourceId} not found`);
    }
    const channel = await this.sources.channel(sourceId, sourceChannelId);
    if (!channel) {
      throw new GuideMirrorNotFoundError(
        `Guide source ${source.name} has no channel ${sourceChannelId}`,
      );
    }
    return channel;
  }

  private async withSourceName(mirror: GuideMirror): Promise<GuideMirror> {
    const source = await this.sources.get(mirror.sourceId);
    return { ...mirror, sourceName: source?.name };
  }

  private async resolveChannelNumber(requested: number | undefined) {
    const channels = await this.channelDB.getAllChannels();
    const used = new Set(channels.map((c) => c.number));
    if (requested !== undefined) {
      if (used.has(requested)) {
        throw new GenericBadRequestError(
          `Channel with number ${requested} already exists`,
        );
      }
      return requested;
    }
    let next = 1;
    while (used.has(next)) {
      next++;
    }
    return next;
  }

  private async rollBack(channelId: string, mirrorId: string | undefined) {
    try {
      const listed = mirrorId ? await this.db.getListedShowId(mirrorId) : null;
      await this.channelDB.deleteChannel(channelId);
      if (listed) {
        await this.customShowDB.deleteShow(listed);
      }
    } catch (e) {
      this.logger.error(e, 'Failed to clean up after a mirror create failed');
    }
  }

  private refreshGuide(channelId: string) {
    try {
      GlobalScheduler.getScheduledJob(UpdateXmlTvTask.ID)
        .runNow(true, { channelId })
        .catch((err) =>
          this.logger.error(err, 'Error regenerating guide after mirror sync'),
        );
    } catch (e) {
      this.logger.error(e, 'Unable to trigger guide update after mirror sync');
    }
  }
}
