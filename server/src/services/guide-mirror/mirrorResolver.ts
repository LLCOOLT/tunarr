import { isNonEmptyString } from '@tunarr/shared/util';
import type {
  GuideAiring,
  MirrorAiringPreview,
  MirrorFallback,
  MirrorMatch,
  MirrorOptions,
  MirrorTarget,
  MirrorTitle,
} from '@tunarr/types/api';
import { orderBy } from 'lodash-es';
import type { LibraryEpisode } from '../../db/GuideLibraryRepository.ts';
import type { ResolvedAiring, SlotTarget } from './mirrorSlotBuilder.ts';
import type { LibraryIndex, TitleMatch } from './titleMatching.ts';
import { matchTitle, normalizeTitle } from './titleMatching.ts';
import { isMovieCategory } from './xmltvParser.ts';

/**
 * From listings and the library to what each airing plays
 * (plans/cable-channel-mirrors.md, "Matching" and "Building the schedule").
 * Pure; the service loads the library and hands it in.
 */

export type MirrorLabels = {
  customShows: Map<string, string>;
  smartCollections: Map<string, string>;
};

export type SmartCollectionInfo = {
  id: string;
  name: string;
  filter: string | null;
};

export function titleKey(title: string) {
  return normalizeTitle(title).key || title.trim().toLowerCase();
}

function matchToMirror(match: TitleMatch, source: MirrorMatch['source']) {
  const target: MirrorTarget =
    match.kind === 'show'
      ? { type: 'show', showId: match.id }
      : { type: 'movie', programId: match.id };
  return {
    target,
    label: match.label,
    year: match.year,
    confidence: match.confidence,
    source,
  } satisfies MirrorMatch;
}

/** A display label for a target, or undefined when it no longer exists. */
export function targetLabel(
  target: MirrorTarget,
  index: LibraryIndex,
  labels: MirrorLabels,
): string | undefined {
  switch (target.type) {
    case 'show':
      return index.shows.find((s) => s.id === target.showId)?.title;
    case 'movie':
      return index.movies.find((m) => m.id === target.programId)?.title;
    case 'custom-show':
      return labels.customShows.get(target.customShowId);
    case 'smart-collection':
      return labels.smartCollections.get(target.smartCollectionId);
    case 'flex':
      return 'Flex';
  }
}

function fallbackMatch(
  fallback: MirrorFallback,
  index: LibraryIndex,
  labels: MirrorLabels,
): MirrorMatch {
  const label = targetLabel(fallback, index, labels);
  return label === undefined
    ? {
        target: { type: 'flex' },
        label: 'Flex',
        confidence: 0,
        source: 'fallback',
      }
    : { target: fallback, label, confidence: 0, source: 'fallback' };
}

/** Groups airings by title and decides what each title plays. */
export function matchMirrorTitles(
  airings: GuideAiring[],
  index: LibraryIndex,
  options: MirrorOptions,
  labels: MirrorLabels,
): MirrorTitle[] {
  const groups = new Map<string, GuideAiring[]>();
  for (const airing of airings) {
    const key = titleKey(airing.title);
    const list = groups.get(key) ?? [];
    list.push(airing);
    groups.set(key, list);
  }
  const fallback = fallbackMatch(options.fallback, index, labels);
  const titles: MirrorTitle[] = [];
  for (const [key, list] of groups) {
    const first = list[0];
    if (!first) {
      continue;
    }
    const isMovie = list.some((a) => a.isMovie);
    const years = list.flatMap((a) => (a.year === undefined ? [] : [a.year]));
    const { best, candidates } = matchTitle(index, {
      title: first.title,
      year: isMovie ? years[0] : undefined,
      isMovie,
    });
    const autoMatch = best ? matchToMirror(best, 'auto') : null;
    const override = options.overrides[key];
    const overrideLabel = override
      ? targetLabel(override, index, labels)
      : undefined;
    const resolved: MirrorMatch =
      override && overrideLabel !== undefined
        ? {
            target: override,
            label: overrideLabel,
            confidence: 1,
            source: 'override',
          }
        : (autoMatch ?? fallback);
    titles.push({
      key,
      title: first.title,
      isMovie,
      airingCount: list.length,
      categories: [...new Set(list.flatMap((a) => a.categories))],
      autoMatch,
      resolved,
      candidates: candidates.map((c) => matchToMirror(c, 'auto')),
    });
  }
  return orderBy(
    titles,
    [(t) => t.airingCount, (t) => t.title],
    ['desc', 'asc'],
  );
}

export function isUnmatched(title: MirrorTitle) {
  return title.resolved.source === 'fallback';
}

/**
 * A fallback for the titles that matched nothing: a smart collection whose
 * name or filter names their most common category, else the show with that
 * genre and the most episodes, else flex.
 */
export function suggestFallback(
  titles: MirrorTitle[],
  index: LibraryIndex,
  smartCollections: SmartCollectionInfo[],
): MirrorMatch | null {
  const weights = new Map<string, number>();
  for (const title of titles.filter(isUnmatched)) {
    for (const category of title.categories) {
      if (isMovieCategory(category)) {
        continue;
      }
      const key = category.trim().toLowerCase();
      weights.set(key, (weights.get(key) ?? 0) + title.airingCount);
    }
  }
  if (weights.size === 0) {
    return null;
  }
  const categories = orderBy(
    [...weights.entries()],
    [([, w]) => w, ([c]) => c],
    ['desc', 'asc'],
  ).map(([c]) => c);
  for (const category of categories) {
    const collection = smartCollections.find(
      (c) =>
        normalizeTitle(c.name).key.split(' ').includes(category) ||
        normalizeTitle(c.name).key === normalizeTitle(category).key ||
        (c.filter ?? '').toLowerCase().includes(`"${category}"`),
    );
    if (collection) {
      return {
        target: { type: 'smart-collection', smartCollectionId: collection.id },
        label: collection.name,
        confidence: 0.5,
        source: 'fallback',
      };
    }
    const show = orderBy(
      index.shows.filter((s) =>
        s.genres.some((g) => g.trim().toLowerCase() === category),
      ),
      (s) => s.episodeCount,
      'desc',
    )[0];
    if (show) {
      return {
        target: { type: 'show', showId: show.id },
        label: show.title,
        year: show.year,
        confidence: 0.4,
        source: 'fallback',
      };
    }
  }
  return null;
}

function findEpisode(
  airing: GuideAiring,
  episodes: LibraryEpisode[],
): LibraryEpisode | undefined {
  if (airing.season !== undefined && airing.episode !== undefined) {
    const exact = episodes.find(
      (e) => e.season === airing.season && e.episode === airing.episode,
    );
    if (exact) {
      return exact;
    }
  }
  if (isNonEmptyString(airing.subTitle)) {
    const wanted = normalizeTitle(airing.subTitle).key;
    const byTitle = episodes.filter(
      (e) => normalizeTitle(e.title).key === wanted,
    );
    // An episode title shared by two episodes ("Pilot") pins neither.
    if (byTitle.length === 1) {
      return byTitle[0];
    }
  }
  return;
}

function episodeLabel(show: string, episode: LibraryEpisode) {
  const pad = (n: number) => String(n).padStart(2, '0');
  return episode.season !== null && episode.episode !== null
    ? `${show} S${pad(episode.season)}E${pad(episode.episode)}`
    : `${show}: ${episode.title}`;
}

/** What each airing plays: a slot target, and an item to pin when known. */
export function resolveMirrorAirings(
  airings: GuideAiring[],
  titles: MirrorTitle[],
  options: MirrorOptions,
  index: LibraryIndex,
  labels: MirrorLabels,
  episodesByShow: Map<string, LibraryEpisode[]>,
): { resolved: ResolvedAiring[]; previews: MirrorAiringPreview[] } {
  const byKey = new Map(titles.map((t) => [t.key, t]));
  const fallback = fallbackMatch(options.fallback, index, labels);
  const slotTarget = (match: MirrorMatch): SlotTarget => {
    switch (match.target.type) {
      case 'show':
        return {
          type: 'show',
          showId: match.target.showId,
          label: match.label,
        };
      case 'custom-show':
        return {
          type: 'custom-show',
          customShowId: match.target.customShowId,
          label: match.label,
        };
      case 'smart-collection':
        return {
          type: 'smart-collection',
          smartCollectionId: match.target.smartCollectionId,
          label: match.label,
        };
      case 'flex':
        return { type: 'flex', label: 'Flex' };
      case 'movie':
        // A movie fills its slot only by pinning; without the pin the slot
        // plays the fallback.
        return slotTarget(fallback);
    }
  };

  const resolved: ResolvedAiring[] = [];
  const previews: MirrorAiringPreview[] = [];
  for (const airing of airings) {
    const key = titleKey(airing.title);
    const title = byKey.get(key);
    const match = title?.resolved ?? fallback;
    let pin: ResolvedAiring['pin'];
    if (match.target.type === 'movie') {
      const movieId = match.target.programId;
      const movie = index.movies.find((m) => m.id === movieId);
      if (movie) {
        pin = {
          programId: movie.id,
          label: movie.title,
          durationMs: movie.duration,
        };
      }
    } else if (match.target.type === 'show' && options.exactEpisodes) {
      const episode = findEpisode(
        airing,
        episodesByShow.get(match.target.showId) ?? [],
      );
      if (episode) {
        pin = {
          programId: episode.id,
          label: episodeLabel(match.label, episode),
          durationMs: episode.duration,
        };
      }
    }
    resolved.push({
      start: airing.start,
      stop: airing.stop,
      offsetMinutes: airing.offsetMinutes,
      target: slotTarget(match),
      pin,
    });
    previews.push({
      start: airing.start,
      stop: airing.stop,
      title: airing.title,
      subTitle: airing.subTitle,
      season: airing.season,
      episode: airing.episode,
      titleKey: key,
      pinnedLabel: pin?.label,
    });
  }
  return { resolved, previews };
}
