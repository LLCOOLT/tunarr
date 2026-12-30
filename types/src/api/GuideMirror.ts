import { z } from 'zod/v4';

// Guide mirrors copy a real channel's guide onto the user's library
// (plans/cable-channel-mirrors.md). A guide source provides listings, a
// mirror ties one of its channels to a Tunarr channel.

//
// Guide sources
//
export const XmltvGuideSourceConfigSchema = z.object({
  type: z.literal('xmltv'),
  // Omitted for a source the user uploads a file to.
  url: z.url().optional(),
});

export const PlexGuideSourceConfigSchema = z.object({
  type: z.literal('plex'),
  mediaSourceId: z.string().min(1),
  // Three-letter country code, as Plex Media Server takes it.
  country: z
    .string()
    .regex(/^[A-Za-z]{3}$/, 'Use the three-letter country code')
    .transform((s) => s.toLowerCase()),
  postalCode: z.string().min(1),
  // The lineup's URI, e.g. lineup://tv.plex.providers.epg.cloud/<id>#<title>
  lineupId: z.string().min(1),
  lineupTitle: z.string().optional(),
});

export const GuideSourceConfigSchema = z.discriminatedUnion('type', [
  XmltvGuideSourceConfigSchema,
  PlexGuideSourceConfigSchema,
]);

export type GuideSourceConfig = z.infer<typeof GuideSourceConfigSchema>;
export type GuideSourceType = GuideSourceConfig['type'];

export const GuideSourceSchema = z.object({
  id: z.string(),
  name: z.string(),
  config: GuideSourceConfigSchema,
  refreshHours: z.number().int().positive(),
  lastRefreshedAt: z.number().nullable(),
  lastRefreshError: z.string().nullable(),
  channelCount: z.number().int().nonnegative(),
  // True for sources built on unverified upstream APIs (Plex).
  experimental: z.boolean(),
  createdAt: z.number(),
  updatedAt: z.number(),
});

export type GuideSource = z.infer<typeof GuideSourceSchema>;

export const CreateGuideSourceRequestSchema = z.object({
  name: z.string().trim().min(1),
  config: GuideSourceConfigSchema,
  refreshHours: z.number().int().min(1).max(168).default(24),
});

export type CreateGuideSourceRequest = z.infer<
  typeof CreateGuideSourceRequestSchema
>;

export const UpdateGuideSourceRequestSchema = z.object({
  name: z.string().trim().min(1).optional(),
  config: GuideSourceConfigSchema.optional(),
  refreshHours: z.number().int().min(1).max(168).optional(),
});

export type UpdateGuideSourceRequest = z.infer<
  typeof UpdateGuideSourceRequestSchema
>;

export const UploadGuideFileRequestSchema = z.object({
  fileName: z.string().optional(),
  // The file's bytes, base64. Gzip is detected from the content.
  contentBase64: z.string().min(1),
});

export type UploadGuideFileRequest = z.infer<
  typeof UploadGuideFileRequestSchema
>;

export const GuideSourceChannelSchema = z.object({
  id: z.string(),
  name: z.string(),
  number: z.string().optional(),
  callSign: z.string().optional(),
  icon: z.string().optional(),
  airingCount: z.number().int().nonnegative().optional(),
});

export type GuideSourceChannel = z.infer<typeof GuideSourceChannelSchema>;

export const PlexGuideLineupSchema = z.object({
  id: z.string(),
  title: z.string(),
  lineupType: z.number().optional(),
  location: z.string().optional(),
});

export type PlexGuideLineup = z.infer<typeof PlexGuideLineupSchema>;

//
// Airings: a listing normalized from either source.
//
export const GuideAiringSchema = z.object({
  start: z.number(), // epoch ms
  stop: z.number(), // epoch ms
  // The UTC offset the listing was written in, in minutes, when known.
  offsetMinutes: z.number().optional(),
  title: z.string(),
  subTitle: z.string().optional(),
  season: z.number().int().optional(),
  episode: z.number().int().optional(),
  categories: z.array(z.string()).default([]),
  year: z.number().int().optional(),
  isMovie: z.boolean().optional(),
  isNew: z.boolean().optional(),
  previouslyShown: z.boolean().optional(),
});

export type GuideAiring = z.infer<typeof GuideAiringSchema>;

//
// Mirrors
//
export const MirrorTargetSchema = z.discriminatedUnion('type', [
  z.object({ type: z.literal('show'), showId: z.string() }),
  z.object({ type: z.literal('movie'), programId: z.string() }),
  z.object({ type: z.literal('custom-show'), customShowId: z.uuid() }),
  z.object({
    type: z.literal('smart-collection'),
    smartCollectionId: z.uuid(),
  }),
  z.object({ type: z.literal('flex') }),
]);

export type MirrorTarget = z.infer<typeof MirrorTargetSchema>;

// A fallback fills whole slots, so it cannot be a single movie.
export const MirrorFallbackSchema = z.discriminatedUnion('type', [
  z.object({ type: z.literal('show'), showId: z.string() }),
  z.object({ type: z.literal('custom-show'), customShowId: z.uuid() }),
  z.object({
    type: z.literal('smart-collection'),
    smartCollectionId: z.uuid(),
  }),
  z.object({ type: z.literal('flex') }),
]);

export type MirrorFallback = z.infer<typeof MirrorFallbackSchema>;

export const MirrorOptionsSchema = z.object({
  keepInSync: z.boolean().default(true),
  // 'absolute' airs at the same instant, in the server's time zone; 'listed'
  // keeps the wall-clock time the listing was written in.
  timeBasis: z.enum(['absolute', 'listed']).default('absolute'),
  // Air the exact episode a listing names when the library has it.
  exactEpisodes: z.boolean().default(true),
  fallback: MirrorFallbackSchema.default({ type: 'flex' }),
  // Keyed by the normalized title (MirrorTitleSchema.key).
  overrides: z.record(z.string(), MirrorTargetSchema).default({}),
});

export type MirrorOptions = z.infer<typeof MirrorOptionsSchema>;
export type MirrorOptionsInput = z.input<typeof MirrorOptionsSchema>;

export const MirrorMatchSchema = z.object({
  target: MirrorTargetSchema,
  label: z.string(),
  year: z.number().optional(),
  confidence: z.number().min(0).max(1),
  source: z.enum(['auto', 'override', 'fallback']),
});

export type MirrorMatch = z.infer<typeof MirrorMatchSchema>;

export const MirrorTitleSchema = z.object({
  key: z.string(),
  title: z.string(),
  isMovie: z.boolean(),
  airingCount: z.number().int(),
  categories: z.array(z.string()),
  // The automatic match, before any override.
  autoMatch: MirrorMatchSchema.nullable(),
  // What the mirror will air for this title.
  resolved: MirrorMatchSchema,
  // Other library items the title could be.
  candidates: z.array(MirrorMatchSchema),
});

export type MirrorTitle = z.infer<typeof MirrorTitleSchema>;

export const MirrorAiringPreviewSchema = z.object({
  start: z.number(),
  stop: z.number(),
  title: z.string(),
  subTitle: z.string().optional(),
  season: z.number().optional(),
  episode: z.number().optional(),
  titleKey: z.string(),
  // Set when this airing plays one specific library item.
  pinnedLabel: z.string().optional(),
});

export type MirrorAiringPreview = z.infer<typeof MirrorAiringPreviewSchema>;

export const MirrorSlotPreviewSchema = z.object({
  startTime: z.number(), // offset into the week, Sunday 00:00 first
  durationMs: z.number(),
  label: z.string(),
  type: z.enum(['show', 'custom-show', 'smart-collection', 'flex']),
  pinned: z.boolean(),
  // True when the slot was copied from another day to fill a gap.
  filled: z.boolean(),
});

export type MirrorSlotPreview = z.infer<typeof MirrorSlotPreviewSchema>;

export const MirrorPreviewRequestSchema = z.object({
  sourceId: z.string(),
  sourceChannelId: z.string(),
  options: MirrorOptionsSchema.default({
    keepInSync: true,
    timeBasis: 'absolute',
    exactEpisodes: true,
    fallback: { type: 'flex' },
    overrides: {},
  }),
});

export type MirrorPreviewRequest = z.infer<typeof MirrorPreviewRequestSchema>;

export const MirrorPreviewResponseSchema = z.object({
  window: z.object({ start: z.number(), end: z.number() }).nullable(),
  airings: z.array(MirrorAiringPreviewSchema),
  titles: z.array(MirrorTitleSchema),
  slots: z.array(MirrorSlotPreviewSchema),
  // Weekdays (0 = Sunday) with no listings of their own.
  filledDays: z.array(z.number().int().min(0).max(6)),
  unmatchedCount: z.number().int(),
  suggestedFallback: MirrorMatchSchema.nullable(),
});

export type MirrorPreviewResponse = z.infer<typeof MirrorPreviewResponseSchema>;

export const CreateMirrorRequestSchema = MirrorPreviewRequestSchema.extend({
  channel: z.object({
    name: z.string().trim().min(1),
    number: z.number().int().positive().optional(),
    icon: z.string().optional(),
    groupTitle: z.string().optional(),
  }),
});

export type CreateMirrorRequest = z.infer<typeof CreateMirrorRequestSchema>;

export const GuideMirrorSchema = z.object({
  id: z.string(),
  channelId: z.string(),
  sourceId: z.string(),
  sourceName: z.string().optional(),
  sourceChannelId: z.string(),
  sourceChannelName: z.string(),
  options: MirrorOptionsSchema,
  lastSyncedAt: z.number().nullable(),
  lastSyncError: z.string().nullable(),
  createdAt: z.number(),
  updatedAt: z.number(),
});

export type GuideMirror = z.infer<typeof GuideMirrorSchema>;

export const UpdateMirrorRequestSchema = z.object({
  options: MirrorOptionsSchema,
});

export type UpdateMirrorRequest = z.infer<typeof UpdateMirrorRequestSchema>;

// What a mirror build produced, returned by a resync.
export const MirrorBuildSummarySchema = z.object({
  slotCount: z.number().int(),
  pinnedCount: z.number().int(),
  unmatchedCount: z.number().int(),
});

export type MirrorBuildSummary = z.infer<typeof MirrorBuildSummarySchema>;
