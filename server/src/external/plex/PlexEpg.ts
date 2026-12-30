import { isNonEmptyString } from '@tunarr/shared/util';
import type {
  GuideAiring,
  GuideSourceChannel,
  PlexGuideLineup,
} from '@tunarr/types/api';
import { z } from 'zod/v4';

/**
 * Plex guide data (EXPERIMENTAL, unverified against the live service).
 *
 * The request and response shapes come from community sources, listed with
 * each call in plans/cable-channel-mirrors.md ("Plex guide data: evidence").
 * Every schema is lenient: unknown fields pass, a malformed item is skipped
 * and counted, and only a response without the expected container fails.
 */

// The Gracenote-backed EPG provider Plex DVR uses.
export const PlexCloudEpgProvider = 'tv.plex.providers.epg.cloud';
export const PlexEpgProviderBaseUrl = 'https://epg.provider.plex.tv';
// Sent by iptv-org/epg's plex.tv grabber with its grid requests.
export const PlexEpgProviderVersion = '7.2';

const OptionalString = z
  .union([z.string(), z.number()])
  .transform((v) => String(v))
  .optional()
  .catch(undefined);

const OptionalNumber = z.coerce.number().optional().catch(undefined);

// GET {pms}/livetv/epg/countries/{country}/{epgId}/lineups?postalCode=
export const PlexEpgLineupSchema = z.looseObject({
  uuid: z.string().min(1),
  title: OptionalString,
  type: OptionalString,
  lineupType: OptionalNumber,
  location: OptionalString,
  identifier: OptionalString,
  key: OptionalString,
});

export const PlexEpgLineupsResponseSchema = z.object({
  MediaContainer: z.looseObject({
    Lineup: z.array(z.unknown()).optional(),
  }),
});

// GET {pms}/livetv/epg/channels?lineup=
export const PlexEpgChannelSchema = z.looseObject({
  title: OptionalString,
  callSign: OptionalString,
  channelVcn: OptionalString,
  identifier: OptionalString,
  gridKey: OptionalString,
  key: OptionalString,
  thumb: OptionalString,
  hd: z.boolean().optional().catch(undefined),
});

export const PlexEpgChannelsResponseSchema = z.object({
  MediaContainer: z.looseObject({
    Channel: z.array(z.unknown()).optional(),
  }),
});

// GET https://epg.provider.plex.tv/grid?channelGridKey=&date=YYYY-MM-DD
export const PlexEpgGridItemSchema = z.looseObject({
  type: OptionalString,
  title: z.string().min(1),
  grandparentTitle: OptionalString,
  parentIndex: OptionalNumber,
  index: OptionalNumber,
  year: OptionalNumber,
  originallyAvailableAt: OptionalString,
  Genre: z
    .array(z.looseObject({ tag: z.string() }))
    .optional()
    .catch(undefined),
  Media: z
    .array(
      z.looseObject({
        beginsAt: z.number(),
        endsAt: z.number(),
        premiere: z.boolean().optional().catch(undefined),
      }),
    )
    .default([]),
});

export const PlexEpgGridResponseSchema = z.object({
  MediaContainer: z.looseObject({
    Metadata: z.array(z.unknown()).optional(),
  }),
});

export type PlexEpgParseResult<T> = { items: T[]; skipped: number };

function parseEach<S extends z.ZodType>(
  schema: S,
  raw: unknown[] | undefined,
): PlexEpgParseResult<z.infer<S>> {
  const items: z.infer<S>[] = [];
  let skipped = 0;
  for (const entry of raw ?? []) {
    const parsed = schema.safeParse(entry);
    if (parsed.success) {
      items.push(parsed.data);
    } else {
      skipped++;
    }
  }
  return { items, skipped };
}

/** Thrown when a Plex guide response does not have the expected container. */
export class PlexEpgShapeError extends Error {
  constructor(what: string, error: z.ZodError) {
    super(
      `Plex guide data (experimental) returned an unexpected ${what} response: ${z.prettifyError(error)}`,
    );
    this.name = 'PlexEpgShapeError';
  }
}

export function parsePlexEpgLineups(
  body: unknown,
): PlexEpgParseResult<PlexGuideLineup> {
  const container = PlexEpgLineupsResponseSchema.safeParse(body);
  if (!container.success) {
    throw new PlexEpgShapeError('lineups', container.error);
  }
  const { items, skipped } = parseEach(
    PlexEpgLineupSchema,
    container.data.MediaContainer.Lineup,
  );
  return {
    skipped,
    items: items.map((lineup) => ({
      id: lineup.uuid,
      title: lineup.title ?? lineup.uuid,
      lineupType: lineup.lineupType,
      location: lineup.location,
    })),
  };
}

/**
 * The key a channel's airings are fetched by. Plex's own channels carry a
 * `gridKey`; for a Gracenote lineup channel the `identifier` is used, which
 * community clients describe as the key the grid takes (unverified).
 */
export function plexChannelGridKey(
  channel: z.infer<typeof PlexEpgChannelSchema>,
): string | undefined {
  return [channel.gridKey, channel.identifier, channel.key].find(
    isNonEmptyString,
  );
}

export function parsePlexEpgChannels(
  body: unknown,
): PlexEpgParseResult<GuideSourceChannel> {
  const container = PlexEpgChannelsResponseSchema.safeParse(body);
  if (!container.success) {
    throw new PlexEpgShapeError('channels', container.error);
  }
  const parsed = parseEach(
    PlexEpgChannelSchema,
    container.data.MediaContainer.Channel,
  );
  const items: GuideSourceChannel[] = [];
  let skipped = parsed.skipped;
  for (const channel of parsed.items) {
    const id = plexChannelGridKey(channel);
    const name = [channel.title, channel.callSign].find(isNonEmptyString);
    if (!id || !name) {
      skipped++;
      continue;
    }
    items.push({
      id,
      name,
      number: channel.channelVcn,
      callSign: channel.callSign,
      icon: channel.thumb,
    });
  }
  return { items, skipped };
}

/**
 * One day of a channel's grid. Contiguous `Media` segments of one item are
 * merged, as iptv-org/epg does; each remaining segment is an airing.
 */
export function parsePlexEpgGrid(
  body: unknown,
): PlexEpgParseResult<GuideAiring> {
  const container = PlexEpgGridResponseSchema.safeParse(body);
  if (!container.success) {
    throw new PlexEpgShapeError('grid', container.error);
  }
  const { items, skipped } = parseEach(
    PlexEpgGridItemSchema,
    container.data.MediaContainer.Metadata,
  );
  const airings: GuideAiring[] = [];
  for (const item of items) {
    const segments = [...item.Media].sort((a, b) => a.beginsAt - b.beginsAt);
    const merged: { beginsAt: number; endsAt: number; premiere?: boolean }[] =
      [];
    for (const segment of segments) {
      const previous = merged.at(-1);
      if (previous && previous.endsAt === segment.beginsAt) {
        previous.endsAt = segment.endsAt;
      } else {
        merged.push({ ...segment });
      }
    }
    const isEpisode = isNonEmptyString(item.grandparentTitle);
    const yearFromDate = item.originallyAvailableAt
      ? Number.parseInt(item.originallyAvailableAt.slice(0, 4), 10)
      : NaN;
    for (const segment of merged) {
      if (segment.endsAt <= segment.beginsAt) {
        continue;
      }
      airings.push({
        start: segment.beginsAt * 1000,
        stop: segment.endsAt * 1000,
        title: isEpisode ? (item.grandparentTitle ?? item.title) : item.title,
        subTitle:
          isEpisode && item.title !== item.grandparentTitle
            ? item.title
            : undefined,
        season: isEpisode ? item.parentIndex : undefined,
        episode: isEpisode ? item.index : undefined,
        categories: (item.Genre ?? []).map((g) => g.tag),
        year:
          item.year ?? (Number.isNaN(yearFromDate) ? undefined : yearFromDate),
        isMovie: item.type === 'movie' || undefined,
        isNew: segment.premiere || undefined,
      });
    }
  }
  return { items: airings, skipped };
}
