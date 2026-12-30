import type { GuideSourceConfig, MirrorOptions } from '@tunarr/types/api';
import type { InferInsertModel, InferSelectModel } from 'drizzle-orm';
import { index, integer, sqliteTable, text } from 'drizzle-orm/sqlite-core';
import { Channel } from './Channel.ts';

// Guide sources and mirrors (plans/cable-channel-mirrors.md). Listings
// themselves are cached on disk under <databaseDirectory>/guide-sources/.
export const GuideSource = sqliteTable('guide_source', {
  uuid: text().primaryKey(),
  name: text().notNull(),
  // GuideSourceConfigSchema
  config: text({ mode: 'json' }).$type<GuideSourceConfig>().notNull(),
  refreshHours: integer().notNull().default(24),
  lastRefreshedAt: integer({ mode: 'timestamp_ms' }),
  lastRefreshError: text(),
  channelCount: integer().notNull().default(0),
  createdAt: integer({ mode: 'timestamp_ms' }).notNull(),
  updatedAt: integer({ mode: 'timestamp_ms' }).notNull(),
});

export type GuideSource = InferSelectModel<typeof GuideSource>;
export type NewGuideSource = InferInsertModel<typeof GuideSource>;

export const GuideMirror = sqliteTable(
  'guide_mirror',
  {
    uuid: text().primaryKey(),
    channelUuid: text()
      .notNull()
      .unique()
      .references(() => Channel.uuid, { onDelete: 'cascade' }),
    sourceUuid: text()
      .notNull()
      .references(() => GuideSource.uuid, { onDelete: 'cascade' }),
    sourceChannelId: text().notNull(),
    sourceChannelName: text().notNull(),
    // MirrorOptionsSchema
    options: text({ mode: 'json' }).$type<MirrorOptions>().notNull(),
    // The custom show pinned airings play from, once one was needed.
    listedShowUuid: text(),
    lastSyncedAt: integer({ mode: 'timestamp_ms' }),
    lastSyncError: text(),
    createdAt: integer({ mode: 'timestamp_ms' }).notNull(),
    updatedAt: integer({ mode: 'timestamp_ms' }).notNull(),
  },
  (table) => [index('guide_mirror_source_uuid_index').on(table.sourceUuid)],
);

export type GuideMirror = InferSelectModel<typeof GuideMirror>;
export type NewGuideMirror = InferInsertModel<typeof GuideMirror>;
