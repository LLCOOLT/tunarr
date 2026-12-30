import type { GuideAiring, MirrorOptions } from '@tunarr/types/api';
import { describe, expect, test } from 'vitest';
import type { LibraryEpisode } from '../../db/GuideLibraryRepository.ts';
import type { MirrorLabels } from './mirrorResolver.ts';
import {
  matchMirrorTitles,
  resolveMirrorAirings,
  suggestFallback,
  titleKey,
} from './mirrorResolver.ts';
import { buildLibraryIndex } from './titleMatching.ts';

const CollectionId = '33333333-3333-4333-8333-333333333333';
const PlaylistId = '44444444-4444-4444-8444-444444444444';

const index = buildLibraryIndex(
  [
    {
      id: 'twd',
      title: 'The Walking Dead',
      year: 2010,
      episodeCount: 3,
      genres: ['Drama'],
    },
    {
      id: 'bb',
      title: 'Breaking Bad',
      year: 2008,
      episodeCount: 62,
      genres: ['Crime', 'Drama'],
    },
    {
      id: 'csi',
      title: 'CSI: Miami',
      year: 2002,
      episodeCount: 232,
      genres: ['Crime'],
    },
  ],
  [
    {
      id: 'heat',
      title: 'Heat',
      year: 1995,
      duration: 170 * 60_000,
      genres: [],
    },
  ],
);

const labels: MirrorLabels = {
  customShows: new Map([[PlaylistId, 'Westerns']]),
  smartCollections: new Map([[CollectionId, 'Reality TV']]),
};

const options = (overrides: Partial<MirrorOptions> = {}): MirrorOptions => ({
  keepInSync: true,
  timeBasis: 'absolute',
  exactEpisodes: true,
  fallback: { type: 'flex' },
  overrides: {},
  ...overrides,
});

let clock = Date.UTC(2026, 11, 27, 12);
const airing = (
  title: string,
  extra: Partial<GuideAiring> = {},
): GuideAiring => {
  const start = clock;
  clock += 3_600_000;
  return { start, stop: clock, title, categories: [], ...extra };
};

const episodes = new Map<string, LibraryEpisode[]>([
  [
    'twd',
    [
      {
        id: 'twd-101',
        showId: 'twd',
        season: 1,
        episode: 1,
        title: 'Days Gone Bye',
        duration: 67 * 60_000,
      },
      {
        id: 'twd-102',
        showId: 'twd',
        season: 1,
        episode: 2,
        title: 'Guts',
        duration: 45 * 60_000,
      },
      {
        id: 'twd-103',
        showId: 'twd',
        season: 1,
        episode: 3,
        title: 'Tell It to the Frogs',
        duration: 45 * 60_000,
      },
    ],
  ],
]);

describe('matchMirrorTitles', () => {
  test('groups airings by title and matches each title once', () => {
    const airings = [
      airing('The Walking Dead'),
      airing('Walking Dead'),
      airing('Heat', { isMovie: true, year: 1995 }),
      airing('Real Housewives', { categories: ['Reality'] }),
    ];
    const titles = matchMirrorTitles(airings, index, options(), labels);
    expect(
      titles.map((t) => [t.key, t.airingCount, t.resolved.source]),
    ).toEqual([
      ['walking dead', 2, 'auto'],
      ['heat', 1, 'auto'],
      ['real housewives', 1, 'fallback'],
    ]);
    expect(titles[1]?.resolved.target).toEqual({
      type: 'movie',
      programId: 'heat',
    });
    expect(titles[2]?.resolved).toMatchObject({
      target: { type: 'flex' },
      label: 'Flex',
    });
  });

  test('an override wins over the automatic match', () => {
    const titles = matchMirrorTitles(
      [airing('The Walking Dead')],
      index,
      options({
        overrides: {
          'walking dead': { type: 'custom-show', customShowId: PlaylistId },
        },
      }),
      labels,
    );
    expect(titles[0]).toMatchObject({
      autoMatch: { target: { type: 'show', showId: 'twd' } },
      resolved: { source: 'override', label: 'Westerns', confidence: 1 },
    });
  });

  test('an override to something deleted falls back to the automatic match', () => {
    const titles = matchMirrorTitles(
      [airing('The Walking Dead')],
      index,
      options({
        overrides: { 'walking dead': { type: 'show', showId: 'gone' } },
      }),
      labels,
    );
    expect(titles[0]?.resolved.source).toBe('auto');
  });

  test('unmatched titles take the mirror fallback', () => {
    const titles = matchMirrorTitles(
      [airing('Storage Wars')],
      index,
      options({
        fallback: { type: 'smart-collection', smartCollectionId: CollectionId },
      }),
      labels,
    );
    expect(titles[0]?.resolved).toMatchObject({
      source: 'fallback',
      label: 'Reality TV',
    });
  });
});

describe('resolveMirrorAirings', () => {
  test('pins a listed episode by number, then by episode title', () => {
    const airings = [
      airing('The Walking Dead', { season: 1, episode: 2 }),
      airing('The Walking Dead', { subTitle: 'Tell it to the frogs' }),
      airing('The Walking Dead', { season: 9, episode: 9 }),
    ];
    const titles = matchMirrorTitles(airings, index, options(), labels);
    const { resolved, previews } = resolveMirrorAirings(
      airings,
      titles,
      options(),
      index,
      labels,
      episodes,
    );
    expect(resolved.map((r) => r.pin?.programId)).toEqual([
      'twd-102',
      'twd-103',
      undefined,
    ]);
    expect(resolved.every((r) => r.target.type === 'show')).toBe(true);
    expect(previews[0]?.pinnedLabel).toBe('The Walking Dead S01E02');
  });

  test('does not pin episodes when exact episodes are off', () => {
    const airings = [airing('The Walking Dead', { season: 1, episode: 2 })];
    const opts = options({ exactEpisodes: false });
    const titles = matchMirrorTitles(airings, index, opts, labels);
    const { resolved } = resolveMirrorAirings(
      airings,
      titles,
      opts,
      index,
      labels,
      episodes,
    );
    expect(resolved[0]?.pin).toBeUndefined();
  });

  test('a movie pins the movie and falls back for its slot', () => {
    const airings = [airing('Heat', { isMovie: true, year: 1995 })];
    const opts = options({
      fallback: { type: 'custom-show', customShowId: PlaylistId },
    });
    const titles = matchMirrorTitles(airings, index, opts, labels);
    const { resolved } = resolveMirrorAirings(
      airings,
      titles,
      opts,
      index,
      labels,
      episodes,
    );
    expect(resolved[0]).toMatchObject({
      pin: { programId: 'heat', durationMs: 170 * 60_000 },
      target: { type: 'custom-show', customShowId: PlaylistId },
    });
  });
});

describe('suggestFallback', () => {
  test('prefers a smart collection named for the main unmatched category', () => {
    const airings = [
      airing('Storage Wars', { categories: ['Reality'] }),
      airing('Pawn Stars', { categories: ['Reality', 'Crime'] }),
    ];
    const titles = matchMirrorTitles(airings, index, options(), labels);
    const suggestion = suggestFallback(titles, index, [
      { id: CollectionId, name: 'Reality TV', filter: null },
    ]);
    expect(suggestion).toMatchObject({
      target: { type: 'smart-collection', smartCollectionId: CollectionId },
    });
  });

  test('a collection whose filter names the genre counts too', () => {
    const titles = matchMirrorTitles(
      [airing('Cops', { categories: ['Crime'] })],
      index,
      options(),
      labels,
    );
    expect(
      suggestFallback(titles, index, [
        { id: CollectionId, name: 'Cop shows', filter: 'genre = "crime"' },
      ])?.label,
    ).toBe('Cop shows');
  });

  test('else the show with that genre and the most episodes', () => {
    const titles = matchMirrorTitles(
      [airing('Cops', { categories: ['Crime'] })],
      index,
      options(),
      labels,
    );
    expect(suggestFallback(titles, index, [])).toMatchObject({
      target: { type: 'show', showId: 'csi' },
    });
  });

  test('nothing to suggest without categories', () => {
    const titles = matchMirrorTitles(
      [airing('Mystery')],
      index,
      options(),
      labels,
    );
    expect(suggestFallback(titles, index, [])).toBeNull();
  });
});

describe('titleKey', () => {
  test('is the normalized title', () => {
    expect(titleKey('The Walking Dead (2010)')).toBe('walking dead');
  });
});
