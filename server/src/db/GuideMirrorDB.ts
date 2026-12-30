import type {
  GuideMirror as ApiGuideMirror,
  GuideSource as ApiGuideSource,
  GuideSourceConfig,
  MirrorOptions,
} from '@tunarr/types/api';
import {
  GuideSourceConfigSchema,
  MirrorOptionsSchema,
} from '@tunarr/types/api';
import { eq } from 'drizzle-orm';
import { inject, injectable } from 'inversify';
import { v4 } from 'uuid';
import { KEYS } from '../types/inject.ts';
import type { Maybe } from '../types/util.ts';
import { InjectLogger } from '../util/inject.ts';
import type { Logger } from '../util/logging/LoggerFactory.ts';
import { GuideMirror, GuideSource } from './schema/GuideMirror.ts';
import type { DrizzleDBAccess } from './schema/index.ts';

/** Guide sources and the mirrors that follow them. */
@injectable()
export class GuideMirrorDB {
  @InjectLogger() declare private readonly logger: Logger;

  constructor(@inject(KEYS.DrizzleDB) private db: DrizzleDBAccess) {}

  //
  // Sources
  //
  async getSources(): Promise<ApiGuideSource[]> {
    const rows = await this.db.query.guideSource.findMany({
      orderBy: (fields, { asc }) => asc(fields.name),
    });
    return rows.flatMap((row) => this.toApiSource(row) ?? []);
  }

  async getSource(id: string): Promise<Maybe<ApiGuideSource>> {
    const row = await this.db.query.guideSource.findFirst({
      where: (fields, { eq }) => eq(fields.uuid, id),
    });
    return row ? this.toApiSource(row) : undefined;
  }

  async insertSource(input: {
    name: string;
    config: GuideSourceConfig;
    refreshHours: number;
  }): Promise<ApiGuideSource> {
    const now = new Date();
    const uuid = v4();
    await this.db.insert(GuideSource).values({
      uuid,
      name: input.name,
      config: input.config,
      refreshHours: input.refreshHours,
      channelCount: 0,
      createdAt: now,
      updatedAt: now,
    });
    const created = await this.getSource(uuid);
    if (!created) {
      throw new Error(`Guide source ${uuid} was saved but could not be read`);
    }
    return created;
  }

  async updateSource(
    id: string,
    update: Partial<{
      name: string;
      config: GuideSourceConfig;
      refreshHours: number;
      lastRefreshedAt: Date | null;
      lastRefreshError: string | null;
      channelCount: number;
    }>,
  ): Promise<Maybe<ApiGuideSource>> {
    await this.db
      .update(GuideSource)
      .set({ ...update, updatedAt: new Date() })
      .where(eq(GuideSource.uuid, id));
    return this.getSource(id);
  }

  async deleteSource(id: string): Promise<boolean> {
    const deleted = await this.db
      .delete(GuideSource)
      .where(eq(GuideSource.uuid, id))
      .returning({ uuid: GuideSource.uuid });
    return deleted.length > 0;
  }

  //
  // Mirrors
  //
  async getMirrors(): Promise<ApiGuideMirror[]> {
    const rows = await this.db.query.guideMirror.findMany();
    return rows.flatMap((row) => this.toApiMirror(row) ?? []);
  }

  async getMirrorsForSource(sourceId: string): Promise<ApiGuideMirror[]> {
    const rows = await this.db.query.guideMirror.findMany({
      where: (fields, { eq }) => eq(fields.sourceUuid, sourceId),
    });
    return rows.flatMap((row) => this.toApiMirror(row) ?? []);
  }

  async getMirror(id: string): Promise<Maybe<ApiGuideMirror>> {
    const row = await this.db.query.guideMirror.findFirst({
      where: (fields, { eq }) => eq(fields.uuid, id),
    });
    return row ? this.toApiMirror(row) : undefined;
  }

  async getMirrorForChannel(channelId: string): Promise<Maybe<ApiGuideMirror>> {
    const row = await this.db.query.guideMirror.findFirst({
      where: (fields, { eq }) => eq(fields.channelUuid, channelId),
    });
    return row ? this.toApiMirror(row) : undefined;
  }

  async getListedShowId(mirrorId: string): Promise<string | null> {
    const row = await this.db.query.guideMirror.findFirst({
      where: (fields, { eq }) => eq(fields.uuid, mirrorId),
      columns: { listedShowUuid: true },
    });
    return row?.listedShowUuid ?? null;
  }

  async insertMirror(input: {
    channelId: string;
    sourceId: string;
    sourceChannelId: string;
    sourceChannelName: string;
    options: MirrorOptions;
    uuid?: string;
  }): Promise<ApiGuideMirror> {
    const now = new Date();
    const uuid = input.uuid ?? v4();
    await this.db.insert(GuideMirror).values({
      uuid,
      channelUuid: input.channelId,
      sourceUuid: input.sourceId,
      sourceChannelId: input.sourceChannelId,
      sourceChannelName: input.sourceChannelName,
      options: input.options,
      createdAt: now,
      updatedAt: now,
    });
    const created = await this.getMirror(uuid);
    if (!created) {
      throw new Error(`Guide mirror ${uuid} was saved but could not be read`);
    }
    return created;
  }

  async updateMirror(
    id: string,
    update: Partial<{
      options: MirrorOptions;
      listedShowUuid: string | null;
      lastSyncedAt: Date | null;
      lastSyncError: string | null;
    }>,
  ): Promise<Maybe<ApiGuideMirror>> {
    await this.db
      .update(GuideMirror)
      .set({ ...update, updatedAt: new Date() })
      .where(eq(GuideMirror.uuid, id));
    return this.getMirror(id);
  }

  async deleteMirror(id: string): Promise<boolean> {
    const deleted = await this.db
      .delete(GuideMirror)
      .where(eq(GuideMirror.uuid, id))
      .returning({ uuid: GuideMirror.uuid });
    return deleted.length > 0;
  }

  // A row whose JSON no longer parses (hand-edited, or written by a newer
  // build) is skipped and logged rather than failing the whole list.
  private toApiSource(row: GuideSource): Maybe<ApiGuideSource> {
    const config = GuideSourceConfigSchema.safeParse(row.config);
    if (!config.success) {
      this.logger.warn(
        'Skipping guide source %s: %s',
        row.uuid,
        config.error.message,
      );
      return;
    }
    return {
      id: row.uuid,
      name: row.name,
      config: config.data,
      refreshHours: row.refreshHours,
      lastRefreshedAt: row.lastRefreshedAt ? +row.lastRefreshedAt : null,
      lastRefreshError: row.lastRefreshError,
      channelCount: row.channelCount,
      experimental: config.data.type === 'plex',
      createdAt: +row.createdAt,
      updatedAt: +row.updatedAt,
    };
  }

  private toApiMirror(row: GuideMirror): Maybe<ApiGuideMirror> {
    const options = MirrorOptionsSchema.safeParse(row.options);
    if (!options.success) {
      this.logger.warn(
        'Skipping guide mirror %s: %s',
        row.uuid,
        options.error.message,
      );
      return;
    }
    return {
      id: row.uuid,
      channelId: row.channelUuid,
      sourceId: row.sourceUuid,
      sourceChannelId: row.sourceChannelId,
      sourceChannelName: row.sourceChannelName,
      options: options.data,
      lastSyncedAt: row.lastSyncedAt ? +row.lastSyncedAt : null,
      lastSyncError: row.lastSyncError,
      createdAt: +row.createdAt,
      updatedAt: +row.updatedAt,
    };
  }
}
