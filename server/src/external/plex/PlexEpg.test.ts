import channels from '@/testing/resources/plex-epg/channels.json';
import grid from '@/testing/resources/plex-epg/grid.json';
import lineups from '@/testing/resources/plex-epg/lineups.json';
import { describe, expect, test } from 'vitest';
import {
  parsePlexEpgChannels,
  parsePlexEpgGrid,
  parsePlexEpgLineups,
  PlexEpgShapeError,
} from './PlexEpg.ts';

// The fixtures follow the shapes documented in
// plans/cable-channel-mirrors.md ("Plex guide data: evidence"): the Plex
// Media Server OpenAPI spec for lineups and channels, and iptv-org/epg's
// recorded grid response. They are not recordings of the live service.

describe('parsePlexEpgLineups', () => {
  test('reads lineups and skips one without a uuid', () => {
    const { items, skipped } = parsePlexEpgLineups(lineups);
    expect(skipped).toBe(1);
    expect(items).toEqual([
      {
        id: 'lineup://tv.plex.providers.epg.cloud/5e20b730f2f8d5003d739db7-5e20b730f2f8d5003d739dc2#Spectrum%20-%20Manhattan',
        title: 'Spectrum - Manhattan',
        lineupType: 1,
        location: 'New York',
      },
      {
        id: 'lineup://tv.plex.providers.epg.cloud/5e20b730f2f8d5003d739db7-OTA#Local%20Broadcast',
        title: 'Local Broadcast Listings',
        lineupType: 0,
        location: undefined,
      },
    ]);
  });

  test('an empty container is no lineups', () => {
    expect(parsePlexEpgLineups({ MediaContainer: { size: 0 } }).items).toEqual(
      [],
    );
  });

  test('a response without a container fails with a clear error', () => {
    expect(() => parsePlexEpgLineups('<html>Unauthorized</html>')).toThrow(
      PlexEpgShapeError,
    );
    expect(() => parsePlexEpgLineups({ errors: [] })).toThrow(
      /experimental\) returned an unexpected lineups response/,
    );
  });
});

describe('parsePlexEpgChannels', () => {
  test('keys a channel by gridKey, else identifier, and reads its number', () => {
    const { items, skipped } = parsePlexEpgChannels(channels);
    expect(items).toEqual([
      {
        id: '5e20b730f2f8d5003d739e10',
        name: 'AMC',
        number: '47',
        callSign: 'AMC',
        icon: 'https://provider-static.plex.tv/epg/images/ott_channels/logos/amc.png',
      },
      {
        id: '5e20b730f2f8d5003d739e22-grid',
        name: 'WNBCDT (WNBC-DT)',
        number: '4',
        callSign: 'WNBCDT',
        icon: undefined,
      },
      {
        id: '5e20b730f2f8d5003d739e33',
        name: 'NOTITLE',
        number: undefined,
        callSign: 'NOTITLE',
        icon: undefined,
      },
    ]);
    expect(skipped).toBe(1);
  });

  test('a channel list without a container fails', () => {
    expect(() => parsePlexEpgChannels(null)).toThrow(PlexEpgShapeError);
  });
});

describe('parsePlexEpgGrid', () => {
  test('reads airings, merging contiguous segments of one item', () => {
    const { items, skipped } = parsePlexEpgGrid(grid);
    expect(skipped).toBe(1);
    expect(items).toEqual([
      {
        start: 1798682400_000,
        stop: 1798686000_000,
        title: 'The Walking Dead',
        subTitle: 'Days Gone Bye',
        season: 1,
        episode: 1,
        categories: ['Drama', 'Horror'],
        year: 2010,
        isMovie: undefined,
        isNew: undefined,
      },
      {
        start: 1798686000_000,
        stop: 1798696800_000,
        title: 'Heat',
        subTitle: undefined,
        season: undefined,
        episode: undefined,
        categories: ['Action'],
        year: 1995,
        isMovie: true,
        isNew: true,
      },
    ]);
  });

  test('a grid without Metadata is an empty day', () => {
    expect(parsePlexEpgGrid({ MediaContainer: { size: 0 } }).items).toEqual([]);
  });

  test('a grid without a container fails', () => {
    expect(() => parsePlexEpgGrid({})).toThrow(/unexpected grid response/);
  });
});
