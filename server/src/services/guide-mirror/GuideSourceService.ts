import { isNonEmptyString } from '@tunarr/shared/util';
import { tag } from '@tunarr/types';
import type {
  CreateGuideSourceRequest,
  GuideAiring,
  GuideSource,
  GuideSourceChannel,
  PlexGuideLineup,
  UpdateGuideSourceRequest,
} from '@tunarr/types/api';
import axios from 'axios';
import { inject, injectable } from 'inversify';
import type { Readable } from 'node:stream';
import { Transform } from 'node:stream';
import type { MediaSourceId } from '../../db/schema/base.ts';
import { GuideMirrorDB } from '../../db/GuideMirrorDB.ts';
import { MediaSourceApiFactory } from '../../external/MediaSourceApiFactory.ts';
import type { PlexApiClient } from '../../external/plex/PlexApiClient.ts';
import {
  parsePlexEpgChannels,
  parsePlexEpgGrid,
  parsePlexEpgLineups,
} from '../../external/plex/PlexEpg.ts';
import { GenericBadRequestError } from '../../types/errors.ts';
import dayjs from '../../util/dayjs.ts';
import { InjectLogger } from '../../util/inject.ts';
import type { Logger } from '../../util/logging/LoggerFactory.ts';
import {
  checkOutboundUrl,
  outboundRequestGuard,
} from '../../util/outboundRequests.ts';
import { GuideListingsStore } from './GuideListingsStore.ts';
import { finalizeAirings, parseXmltvStream } from './xmltvParser.ts';

/** A request that names a guide source that does not exist. */
export class GuideSourceNotFoundError extends Error {}

const MaxXmltvBytes = 1024 * 1024 * 1024;
const XmltvTimeoutMs = 5 * 60_000;
// Days of Plex grid fetched per channel.
const PlexGridDays = 7;

/**
 * Configured guide sources and their cached listings
 * (plans/cable-channel-mirrors.md).
 */
@injectable()
export class GuideSourceService {
  @InjectLogger() declare private readonly logger: Logger;

  constructor(
    @inject(GuideMirrorDB) private db: GuideMirrorDB,
    @inject(GuideListingsStore) private store: GuideListingsStore,
    @inject(MediaSourceApiFactory)
    private mediaSourceApiFactory: MediaSourceApiFactory,
  ) {}

  list() {
    return this.db.getSources();
  }

  get(id: string) {
    return this.db.getSource(id);
  }

  private async require(id: string): Promise<GuideSource> {
    const source = await this.db.getSource(id);
    if (!source) {
      throw new GuideSourceNotFoundError(`Guide source ${id} not found`);
    }
    return source;
  }

  /**
   * Saves a source and refreshes it once. A failed first refresh is kept on
   * the source rather than undoing the create, so the user can see why.
   */
  async create(request: CreateGuideSourceRequest): Promise<GuideSource> {
    await this.validateConfig(request.config);
    const source = await this.db.insertSource(request);
    if (request.config.type === 'xmltv' && !request.config.url) {
      // Waits for an upload.
      return source;
    }
    return this.refresh(source.id);
  }

  async update(
    id: string,
    request: UpdateGuideSourceRequest,
  ): Promise<GuideSource> {
    const existing = await this.require(id);
    if (request.config) {
      if (request.config.type !== existing.config.type) {
        throw new GenericBadRequestError(
          'A guide source cannot change between XMLTV and Plex',
        );
      }
      await this.validateConfig(request.config);
    }
    const updated = await this.db.updateSource(id, request);
    if (!updated) {
      throw new GuideSourceNotFoundError(`Guide source ${id} not found`);
    }
    return updated;
  }

  async delete(id: string): Promise<boolean> {
    const deleted = await this.db.deleteSource(id);
    if (deleted) {
      await this.store.clear(id);
    }
    return deleted;
  }

  async upload(id: string, bytes: Buffer): Promise<GuideSource> {
    const source = await this.require(id);
    if (source.config.type !== 'xmltv') {
      throw new GenericBadRequestError('Only an XMLTV source takes a file');
    }
    if (bytes.length === 0) {
      throw new GenericBadRequestError('The uploaded file is empty');
    }
    await this.store.writeUpload(id, bytes);
    return this.refresh(id);
  }

  /**
   * Fetches the source's listings again and replaces the cache. Never
   * throws for a provider failure: the error is stored on the source and the
   * old cache stays.
   */
  async refresh(id: string): Promise<GuideSource> {
    const source = await this.require(id);
    try {
      const channelCount =
        source.config.type === 'xmltv'
          ? await this.refreshXmltv(source)
          : await this.refreshPlex(source);
      return (
        (await this.db.updateSource(id, {
          lastRefreshedAt: new Date(),
          lastRefreshError: null,
          channelCount,
        })) ?? source
      );
    } catch (e) {
      const message = e instanceof Error ? e.message : String(e);
      this.logger.warn(e, 'Refreshing guide source %s failed', source.name);
      return (
        (await this.db.updateSource(id, {
          lastRefreshedAt: new Date(),
          lastRefreshError: message,
        })) ?? source
      );
    }
  }

  async channels(id: string, query?: string): Promise<GuideSourceChannel[]> {
    await this.require(id);
    const channels = await this.store.readChannels(id);
    if (!isNonEmptyString(query)) {
      return channels;
    }
    const q = query.trim().toLowerCase();
    return channels.filter((c) =>
      [c.name, c.number, c.callSign, c.id].some(
        (field) => isNonEmptyString(field) && field.toLowerCase().includes(q),
      ),
    );
  }

  async channel(id: string, channelId: string) {
    const channels = await this.store.readChannels(id);
    return channels.find((c) => c.id === channelId);
  }

  /**
   * A source channel's cached airings. A Plex source fetches a channel it
   * has not fetched yet, since its refresh only covers followed channels.
   */
  async airings(id: string, channelId: string): Promise<GuideAiring[]> {
    const source = await this.require(id);
    const cached = await this.store.readAirings(id, channelId);
    if (cached) {
      return cached;
    }
    if (source.config.type === 'plex') {
      const client = await this.plexClient(source.config.mediaSourceId);
      const airings = await this.fetchPlexAirings(client, channelId);
      await this.store.writeAirings(id, channelId, airings);
      return airings;
    }
    return [];
  }

  async plexLineups(
    mediaSourceId: string,
    country: string,
    postalCode: string,
  ): Promise<PlexGuideLineup[]> {
    const client = await this.plexClient(mediaSourceId);
    const result = await client.getEpgLineups(
      country.toLowerCase(),
      postalCode,
    );
    if (result.isFailure()) {
      throw new GenericBadRequestError(
        `Plex guide data (experimental) could not list lineups: ${result.error.message}`,
      );
    }
    return parsePlexEpgLineups(result.get()).items;
  }

  private async validateConfig(config: CreateGuideSourceRequest['config']) {
    switch (config.type) {
      case 'xmltv':
        if (config.url) {
          const rejection = await checkOutboundUrl(config.url);
          if (rejection) {
            throw new GenericBadRequestError(
              `Tunarr will not fetch that URL (${rejection})`,
            );
          }
        }
        return;
      case 'plex':
        await this.plexClient(config.mediaSourceId);
        return;
    }
  }

  private async plexClient(mediaSourceId: string): Promise<PlexApiClient> {
    const client = await this.mediaSourceApiFactory.getPlexApiClientById(
      tag<MediaSourceId>(mediaSourceId),
    );
    if (!client) {
      throw new GenericBadRequestError(
        `No Plex media source with id ${mediaSourceId}`,
      );
    }
    return client;
  }

  /** Opens an XMLTV URL as a byte stream, capped at {@link MaxXmltvBytes}. */
  protected async openXmltvUrl(url: string): Promise<Readable> {
    const response = await axios.request<Readable>({
      method: 'get',
      url,
      responseType: 'stream',
      timeout: XmltvTimeoutMs,
      ...outboundRequestGuard,
    });
    let received = 0;
    const limit = new Transform({
      transform(chunk: Buffer, _encoding, callback) {
        received += chunk.length;
        if (received > MaxXmltvBytes) {
          callback(new Error('The XMLTV file is larger than 1 GB'));
          return;
        }
        callback(null, chunk);
      },
    });
    response.data.on('error', (e) => limit.destroy(e));
    return response.data.pipe(limit);
  }

  private async refreshXmltv(source: GuideSource): Promise<number> {
    if (source.config.type !== 'xmltv') {
      return 0;
    }
    const input = source.config.url
      ? await this.openXmltvUrl(source.config.url)
      : await this.store.openUpload(source.id);
    if (!input) {
      throw new Error('No XMLTV file has been uploaded for this source yet');
    }

    const channels = new Map<string, GuideSourceChannel>();
    const airings = new Map<string, GuideAiring[]>();
    const summary = await parseXmltvStream(input, {
      onChannel: (channel) => {
        if (!channels.has(channel.id)) {
          channels.set(channel.id, channel);
        }
      },
      onProgramme: ({ channelId, ...airing }) => {
        const list = airings.get(channelId) ?? [];
        list.push(airing);
        airings.set(channelId, list);
      },
    });
    // A programme may name a channel the file never declares.
    for (const channelId of airings.keys()) {
      if (!channels.has(channelId)) {
        channels.set(channelId, { id: channelId, name: channelId });
      }
    }
    const channelList = [...channels.values()].map((channel) => ({
      ...channel,
      airingCount: airings.get(channel.id)?.length ?? 0,
    }));
    await this.store.replaceAll(source.id, async (staging) => {
      await staging.writeChannels(channelList);
      for (const [channelId, list] of airings) {
        await staging.writeAirings(channelId, finalizeAirings(list));
      }
    });
    this.logger.info(
      'Refreshed XMLTV source %s: %d channels, %d programmes (%d skipped)',
      source.name,
      channelList.length,
      summary.programmeCount,
      summary.skippedProgrammes,
    );
    return channelList.length;
  }

  private async refreshPlex(source: GuideSource): Promise<number> {
    if (source.config.type !== 'plex') {
      return 0;
    }
    const client = await this.plexClient(source.config.mediaSourceId);
    const result = await client.getEpgLineupChannels(source.config.lineupId);
    if (result.isFailure()) {
      throw new Error(
        `Plex guide data (experimental) could not list the lineup's channels: ${result.error.message}`,
      );
    }
    const { items: channels } = parsePlexEpgChannels(result.get());
    const followed = new Set(
      (await this.db.getMirrorsForSource(source.id)).map(
        (m) => m.sourceChannelId,
      ),
    );
    const airingsByChannel = new Map<string, GuideAiring[]>();
    for (const channelId of followed) {
      airingsByChannel.set(
        channelId,
        await this.fetchPlexAirings(client, channelId),
      );
    }
    await this.store.replaceAll(source.id, async (staging) => {
      await staging.writeChannels(channels);
      for (const [channelId, airings] of airingsByChannel) {
        await staging.writeAirings(channelId, airings);
      }
    });
    return channels.length;
  }

  private async fetchPlexAirings(
    client: PlexApiClient,
    channelId: string,
  ): Promise<GuideAiring[]> {
    const airings: GuideAiring[] = [];
    const today = dayjs().startOf('day');
    for (let i = 0; i < PlexGridDays; i++) {
      const date = today.add(i, 'day').format('YYYY-MM-DD');
      const result = await client.getEpgGrid(channelId, date);
      if (result.isFailure()) {
        if (result.error.type === 'not_found') {
          throw new Error(
            `Plex guide data (experimental) has no grid for channel ${channelId}. The channel's key may not be the one the grid takes.`,
          );
        }
        throw new Error(
          `Plex guide data (experimental) could not load ${date}: ${result.error.message}`,
        );
      }
      airings.push(...parsePlexEpgGrid(result.get()).items);
    }
    return finalizeAirings(airings);
  }
}
