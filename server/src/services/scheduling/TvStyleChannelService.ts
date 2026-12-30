import { isNonEmptyString, seq } from '@tunarr/shared/util';
import { eq } from 'drizzle-orm';
import { inject, injectable } from 'inversify';
import fs from 'node:fs/promises';
import path from 'node:path';
import { createEntropy } from 'random-js';
import { z } from 'zod/v4';
import { CustomShowDB } from '../../db/CustomShowDB.ts';
import type {
  Lineup,
  LineupItem,
  TvStyleUpgrade,
} from '../../db/derived_types/Lineup.ts';
import { LineupSchema } from '../../db/derived_types/Lineup.ts';
import type { IChannelDB } from '../../db/interfaces/IChannelDB.ts';
import type { ISettingsDB } from '../../db/interfaces/ISettingsDB.ts';
import type { ProgramDB } from '../../db/ProgramDB.ts';
import { ChannelPrograms } from '../../db/schema/ChannelPrograms.ts';
import type { DrizzleDBAccess } from '../../db/schema/index.ts';
import { KEYS } from '../../types/inject.ts';
import { isDefined } from '../../util/index.ts';
import { writeFileAtomic } from '../../util/fsUtil.ts';
import { InjectLogger } from '../../util/inject.ts';
import type { Logger } from '../../util/logging/LoggerFactory.ts';
import type { ChannelLineupLock } from '../ChannelLineupLock.ts';
import { FileSystemService } from '../FileSystemService.ts';
import { TVGuideService } from '../TvGuideService.ts';
import type { ConversionProgram } from './listLineupConversion.ts';
import {
  buildConversionSchedule,
  loopPositionMs,
  planListConversion,
  standaloneShowName,
} from './listLineupConversion.ts';
import { SlotCycleBoundaryService } from './SlotCycleBoundaryService.ts';

export const ListLineupBackupsFolderName = 'list-lineups';

/**
 * Everything a restore needs to put a converted channel back exactly as it
 * was: the whole lineup file, the channel's program associations, and the
 * channel fields the conversion rewrites.
 */
export const ListLineupBackupSchema = z.object({
  version: z.literal(1),
  channelId: z.string(),
  createdAt: z.number(),
  channel: z.object({
    name: z.string(),
    startTime: z.number(),
    duration: z.number(),
  }),
  lineup: LineupSchema,
  channelProgramIds: z.string().array(),
});

export type ListLineupBackup = z.infer<typeof ListLineupBackupSchema>;

export type SlotPassOutcome =
  | 'enabled'
  | 'already-on'
  | 'already-checked'
  | 'not-a-slot-channel'
  | 'on-demand'
  | 'missing';

export type ConversionOutcome =
  | 'converted'
  | 'already-converted'
  | 'opted-out'
  | 'not-a-list-channel'
  | 'on-demand'
  | 'nothing-to-convert'
  | 'missing';

export type RestoreOutcome = 'restored' | 'no-backup' | 'missing';

export type TvStyleUpgradeReport = {
  enabled: string[];
  converted: string[];
  failed: string[];
};

/**
 * The "Make channels TV-style automatically" upgrade passes.
 *
 * - Slot channels get Rebuild each cycle turned on, through the same steps a
 *   slot save with the switch on takes: a seed, cleared cycles, then
 *   `SlotCycleBoundaryService.initializeChannel`.
 * - Manual program lists become rebuilding random-slot schedules built from
 *   what they already play (see listLineupConversion.ts), after a backup of
 *   the original that `restoreListLineup` puts back.
 *
 * Each pass touches a channel once and records it on the lineup's `tvStyle`
 * field, so a user who later changes the channel back is not overridden.
 * Every channel runs under its lineup lock, and one failing channel does not
 * stop the others.
 */
@injectable()
export class TvStyleChannelService {
  @InjectLogger() declare private readonly logger: Logger;

  constructor(
    @inject(KEYS.ChannelDB) private readonly channelDB: IChannelDB,
    @inject(KEYS.ProgramDB) private readonly programDB: ProgramDB,
    @inject(CustomShowDB) private readonly customShowDB: CustomShowDB,
    @inject(KEYS.SettingsDB) private readonly settingsDB: ISettingsDB,
    @inject(KEYS.DrizzleDB) private readonly drizzle: DrizzleDBAccess,
    @inject(KEYS.ChannelLineupLock)
    private readonly lineupLock: ChannelLineupLock,
    @inject(SlotCycleBoundaryService)
    private readonly cycleBoundary: SlotCycleBoundaryService,
    @inject(TVGuideService) private readonly tvGuideService: TVGuideService,
    @inject(FileSystemService)
    private readonly fileSystemService: FileSystemService,
  ) {}

  get backupDirectory() {
    return path.join(
      this.fileSystemService.backupPath,
      ListLineupBackupsFolderName,
    );
  }

  /**
   * Runs both passes over every channel, unless the setting is off.
   */
  async runUpgradePasses(
    now: number = Date.now(),
  ): Promise<TvStyleUpgradeReport> {
    const report: TvStyleUpgradeReport = {
      enabled: [],
      converted: [],
      failed: [],
    };

    if (!this.settingsDB.systemSettings().autoTvStyleChannels) {
      this.logger.debug(
        'Making channels TV-style automatically is off; leaving channels alone',
      );
      return report;
    }

    const channels = await this.channelDB.getAllChannels();
    for (const channel of channels) {
      try {
        // Conversion first: a converted channel is a rebuilding slot channel
        // already, and records the slot pass as done for itself.
        const converted = await this.convertListChannel(channel.uuid, now);
        if (converted === 'converted') {
          report.converted.push(channel.uuid);
          continue;
        }

        const enabled = await this.enableRebuildEachCycle(channel.uuid, now);
        if (enabled === 'enabled') {
          report.enabled.push(channel.uuid);
        }
      } catch (e) {
        report.failed.push(channel.uuid);
        this.logger.error(
          e,
          'Unable to make channel %s (%s) TV-style; leaving it as it is',
          channel.name,
          channel.uuid,
        );
      }
    }

    if (
      report.enabled.length > 0 ||
      report.converted.length > 0 ||
      report.failed.length > 0
    ) {
      this.logger.info(
        'TV-style channels: turned on Rebuild each cycle for %d slot channel(s), converted %d program list(s), %d failed',
        report.enabled.length,
        report.converted.length,
        report.failed.length,
      );
    }

    return report;
  }

  /**
   * Turns Rebuild each cycle on for one time-slot or random-slot channel,
   * once. A channel the pass has already checked is left alone, whatever its
   * setting is now.
   */
  enableRebuildEachCycle(
    channelId: string,
    now: number = Date.now(),
  ): Promise<SlotPassOutcome> {
    return this.lineupLock.run(channelId, async () => {
      const loaded = await this.channelDB.loadChannelAndLineup(channelId);
      if (!loaded) {
        return 'missing';
      }

      const { lineup } = loaded;
      if (!lineup.schedule) {
        return 'not-a-slot-channel';
      }
      if (isDefined(lineup.tvStyle?.slotRebuildCheckedAt)) {
        return 'already-checked';
      }
      // On-demand channels loop against a cursor and can never rebuild. They
      // stay unmarked, so turning on-demand off later lets the pass run.
      if (isDefined(lineup.onDemandConfig)) {
        return 'on-demand';
      }

      if (lineup.rebuildEachCycle) {
        await this.markTvStyle(channelId, lineup, {
          slotRebuildCheckedAt: now,
        });
        return 'already-on';
      }

      // The steps a slot save with the switch on takes, minus regenerating a
      // single pass that the first cycles replace straight away. Keeping the
      // stored seed keeps the channel's shuffles; cycles need one.
      await this.channelDB.saveLineup(channelId, {
        scheduleSeed: lineup.scheduleSeed ?? createEntropy(),
        rebuildEachCycle: true,
        cycles: null,
        nextCycleSnapshot: null,
      });
      await this.cycleBoundary.initializeChannel(channelId, now);

      await this.markTvStyle(channelId, lineup, { slotRebuildCheckedAt: now });
      this.logger.info(
        'Turned on Rebuild each cycle for slot channel %s (%s)',
        loaded.channel.name,
        channelId,
      );
      return 'enabled';
    });
  }

  /**
   * Converts one manual program list into a rebuilding random-slot schedule,
   * once, after backing the list up.
   */
  convertListChannel(
    channelId: string,
    now: number = Date.now(),
  ): Promise<ConversionOutcome> {
    return this.lineupLock.run(channelId, async () => {
      const loaded = await this.channelDB.loadChannelAndLineup(channelId);
      if (!loaded) {
        return 'missing';
      }

      const { channel, lineup } = loaded;
      if (lineup.tvStyle?.neverConvert) {
        return 'opted-out';
      }
      if (lineup.tvStyle?.listConversion) {
        return 'already-converted';
      }
      if (lineup.schedule) {
        return 'not-a-list-channel';
      }
      if (isDefined(lineup.onDemandConfig)) {
        return 'on-demand';
      }

      const programsById = await this.loadConversionPrograms(lineup.items);
      const plan = planListConversion({
        items: lineup.items,
        programsById,
        usableCustomShowIds: await this.usableCustomShowIds(lineup.items),
        positionMs: loopPositionMs(lineup.items, channel.startTime, now),
      });

      if (!plan) {
        this.logger.debug(
          'Channel %s has nothing to convert to a TV-style schedule',
          channelId,
        );
        return 'nothing-to-convert';
      }

      if (plan.redirectCount > 0) {
        this.logger.warn(
          'Channel %s (%s): leaving %d redirect item(s) out of its TV-style schedule',
          channel.name,
          channelId,
          plan.redirectCount,
        );
      }
      if (plan.skippedItemCount > 0) {
        this.logger.warn(
          'Channel %s (%s): leaving %d filler or missing program item(s) out of its TV-style schedule',
          channel.name,
          channelId,
          plan.skippedItemCount,
        );
      }

      const backupFile = await this.writeBackup(channelId, now, {
        version: 1,
        channelId,
        createdAt: now,
        channel: {
          name: channel.name,
          startTime: channel.startTime,
          duration: channel.duration,
        },
        lineup,
        channelProgramIds: this.channelProgramIds(channelId),
      });

      const standalone = plan.groups.find(
        (group) => group.kind === 'standalone',
      );
      const customShowId = standalone
        ? await this.customShowDB.createShow({
            name: standaloneShowName(channel.name, standalone.allMovies),
            programs: seq.collect(standalone.programIds, (id) => {
              const program = programsById.get(id);
              return program
                ? { type: 'content' as const, id, duration: program.duration }
                : undefined;
            }),
            syncMediaSourceId: null,
            syncMediaSourceType: null,
            syncExternalPlaylistId: null,
          })
        : undefined;

      const { schedule, firstSnapshot } = buildConversionSchedule(
        plan,
        customShowId,
      );

      // The same save a random-slot schedule with Rebuild each cycle on goes
      // through in the slot editor.
      try {
        await this.channelDB.updateLineup(channelId, {
          type: 'random',
          programs: plan.programIds,
          schedule,
          rebuildEachCycle: true,
        });
      } catch (e) {
        if (customShowId) {
          await this.customShowDB.deleteShow(customShowId);
        }
        throw e;
      }

      // Recorded before the first cycles are built: the lineup is a schedule
      // now, so a failure below must still leave the restore available. The
      // five-minute cycle pass retries the build.
      await this.markTvStyle(channelId, lineup, {
        slotRebuildCheckedAt: now,
        listConversion: {
          convertedAt: now,
          backupFile,
          customShowId,
        },
      });

      await this.cycleBoundary.initializeChannel(channelId, now, firstSnapshot);

      this.logger.info(
        'Converted the program list of channel %s (%s) into a TV-style schedule with %d slot(s); backup at %s',
        channel.name,
        channelId,
        schedule.slots.length,
        path.join(this.backupDirectory, backupFile),
      );
      return 'converted';
    });
  }

  /**
   * Puts a converted channel's original program list back and keeps the
   * conversion from ever running on it again.
   *
   * Programs deleted since the backup are aired as flex of the same length,
   * so the rest of the list keeps its times.
   */
  restoreListLineup(channelId: string): Promise<RestoreOutcome> {
    return this.lineupLock.run(channelId, async () => {
      const loaded = await this.channelDB.loadChannelAndLineup(channelId);
      if (!loaded) {
        return 'missing';
      }

      const conversion = loaded.lineup.tvStyle?.listConversion;
      if (!conversion || isDefined(conversion.restoredAt)) {
        return 'no-backup';
      }

      const backup = await this.readBackup(conversion.backupFile);
      // A copied channel carries no marker, but a backup for some other
      // channel must never be written over this one.
      if (!backup || backup.channelId !== channelId) {
        this.logger.warn(
          'No usable program list backup %s for channel %s',
          conversion.backupFile,
          channelId,
        );
        return 'no-backup';
      }

      const original = backup.lineup;
      const existingIds = await this.existingProgramIds([
        ...original.items.flatMap((item) =>
          item.type === 'content' ? [item.id] : [],
        ),
        ...backup.channelProgramIds,
      ]);
      const items = original.items.map(
        (item): LineupItem =>
          item.type === 'content' && !existingIds.has(item.id)
            ? { type: 'offline', durationMs: item.durationMs }
            : item,
      );

      const current = loaded.lineup;
      await this.channelDB.saveLineup(channelId, {
        items,
        schedule: original.schedule ?? null,
        scheduleSeed: original.scheduleSeed ?? null,
        rebuildEachCycle: original.rebuildEachCycle ?? null,
        cycles: original.cycles ?? null,
        nextCycleSnapshot: original.nextCycleSnapshot ?? null,
        // The list loops from the start of an on-demand channel's cursor if
        // the channel turned on-demand after the conversion.
        onDemandConfig: current.onDemandConfig
          ? { ...current.onDemandConfig, cursor: 0 }
          : undefined,
      });
      this.channelDB.replaceChannelPrograms(
        channelId,
        backup.channelProgramIds.filter((id) => existingIds.has(id)),
      );
      await this.channelDB.updateChannelStartTime(
        channelId,
        backup.channel.startTime,
      );

      await this.markTvStyle(channelId, current, {
        listConversion: { ...conversion, restoredAt: Date.now() },
        neverConvert: true,
      });

      await this.tvGuideService.updateCachedChannel(channelId, true);

      this.logger.info(
        'Restored the original program list of channel %s (%s)',
        loaded.channel.name,
        channelId,
      );
      return 'restored';
    });
  }

  private async markTvStyle(
    channelId: string,
    lineup: Lineup,
    update: TvStyleUpgrade,
  ) {
    // Re-read: the cycle build in between rewrote the lineup file.
    const latest = await this.channelDB.loadLineup(channelId);
    await this.channelDB.updateLineupConfig(channelId, 'tvStyle', {
      ...(latest.tvStyle ?? lineup.tvStyle),
      ...update,
    });
  }

  private async loadConversionPrograms(items: readonly LineupItem[]) {
    const ids = [
      ...new Set(
        items.flatMap((item) => (item.type === 'content' ? [item.id] : [])),
      ),
    ];
    const programs =
      ids.length > 0 ? await this.programDB.getProgramsByIds(ids) : [];
    return new Map<string, ConversionProgram>(
      programs.map((program) => [
        program.uuid,
        {
          uuid: program.uuid,
          type: program.type,
          tvShowUuid: program.tvShowUuid,
          duration: program.duration,
        },
      ]),
    );
  }

  private async usableCustomShowIds(items: readonly LineupItem[]) {
    const ids = [
      ...new Set(
        seq.collect(items, (item) =>
          item.type === 'content' && isNonEmptyString(item.customShowId)
            ? item.customShowId
            : undefined,
        ),
      ),
    ];
    const shows = await this.customShowDB.getShows(ids);
    return new Set(
      shows.filter((show) => show.contentCount > 0).map((show) => show.uuid),
    );
  }

  private async existingProgramIds(ids: string[]) {
    const unique = [...new Set(ids)];
    if (unique.length === 0) {
      return new Set<string>();
    }
    const programs = await this.programDB.getProgramsByIds(unique);
    return new Set(programs.map((program) => program.uuid));
  }

  private channelProgramIds(channelId: string) {
    return this.drizzle
      .select({ programUuid: ChannelPrograms.programUuid })
      .from(ChannelPrograms)
      .where(eq(ChannelPrograms.channelUuid, channelId))
      .all()
      .map((row) => row.programUuid);
  }

  private async writeBackup(
    channelId: string,
    now: number,
    backup: ListLineupBackup,
  ) {
    await fs.mkdir(this.backupDirectory, { recursive: true });
    const fileName = `${channelId}_list_lineup_${now}.json`;
    await writeFileAtomic(
      path.join(this.backupDirectory, fileName),
      JSON.stringify(backup),
    );
    return fileName;
  }

  private async readBackup(fileName: string) {
    // The name comes from the lineup file; never let it leave the folder.
    if (path.basename(fileName) !== fileName) {
      return;
    }
    try {
      const raw = await fs.readFile(
        path.join(this.backupDirectory, fileName),
        'utf-8',
      );
      const parsed = ListLineupBackupSchema.safeParse(JSON.parse(raw));
      if (!parsed.success) {
        this.logger.warn(
          parsed.error,
          'Program list backup %s is not readable',
          fileName,
        );
        return;
      }
      return parsed.data;
    } catch (e) {
      this.logger.warn(e, 'Unable to read program list backup %s', fileName);
      return;
    }
  }
}
