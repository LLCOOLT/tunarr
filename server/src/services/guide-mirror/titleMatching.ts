import { isNonEmptyString } from '@tunarr/shared/util';
import { orderBy } from 'lodash-es';

/**
 * Matches listed titles to library shows and movies
 * (plans/cable-channel-mirrors.md, "Matching"). Pure, so the scoring rules
 * are tested without a database.
 */

export type LibraryShow = {
  id: string;
  title: string;
  year?: number;
  episodeCount: number;
  genres: string[];
};

export type LibraryMovie = {
  id: string;
  title: string;
  year?: number;
  duration: number;
  genres: string[];
};

export type LibraryIndex = {
  shows: LibraryShow[];
  movies: LibraryMovie[];
  showsByKey: Map<string, LibraryShow[]>;
  moviesByKey: Map<string, LibraryMovie[]>;
};

export type TitleMatch = {
  kind: 'show' | 'movie';
  id: string;
  label: string;
  year?: number;
  confidence: number;
};

export type NormalizedTitle = {
  key: string;
  year?: number;
  country?: string;
};

// Below this an automatic match is not used and the title counts as
// unmatched; the user can still pick it from the candidates.
export const MinimumAutoConfidence = 0.6;

const FuzzyThreshold = 0.85;

const CountryTags = new Set([
  'us',
  'usa',
  'uk',
  'gb',
  'ca',
  'au',
  'nz',
  'ie',
  'de',
  'fr',
]);

/**
 * Folds a title to a comparison key: no accents, lower case, `&` as "and",
 * no apostrophes, punctuation as spaces, no leading "the", and no trailing
 * `(2019)` or `(US)` tag, which come back as hints.
 */
export function normalizeTitle(title: string): NormalizedTitle {
  let rest = title
    .normalize('NFKD')
    .replace(/\p{M}+/gu, '')
    .trim();
  let year: number | undefined;
  let country: string | undefined;
  for (;;) {
    const tag = /\s*[([]\s*([^)\]]+?)\s*[)\]]\s*$/.exec(rest);
    if (!tag?.[1]) {
      break;
    }
    const value = tag[1].toLowerCase();
    if (/^(19|20)\d{2}$/.test(value)) {
      year ??= Number(value);
    } else if (CountryTags.has(value)) {
      country ??= value;
    } else {
      break;
    }
    rest = rest.slice(0, tag.index);
  }
  const key = rest
    .toLowerCase()
    .replace(/&/g, ' and ')
    .replace(/['’‘`]/g, '')
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim()
    .replace(/^the\s+/, '')
    .replace(/\s+/g, ' ');
  return { key, year, country };
}

export function buildLibraryIndex(
  shows: LibraryShow[],
  movies: LibraryMovie[],
): LibraryIndex {
  const group = <T extends { title: string }>(items: T[]) => {
    const map = new Map<string, T[]>();
    for (const item of items) {
      const { key } = normalizeTitle(item.title);
      if (!isNonEmptyString(key)) {
        continue;
      }
      const list = map.get(key) ?? [];
      list.push(item);
      map.set(key, list);
    }
    return map;
  };
  return {
    shows,
    movies,
    showsByKey: group(shows),
    moviesByKey: group(movies),
  };
}

/** 1 for equal strings, falling toward 0 with edit distance. */
export function titleSimilarity(a: string, b: string): number {
  if (a === b) {
    return 1;
  }
  const longest = Math.max(a.length, b.length);
  if (longest === 0) {
    return 1;
  }
  return 1 - levenshtein(a, b) / longest;
}

function levenshtein(a: string, b: string): number {
  let previous = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    const current = [i];
    for (let j = 1; j <= b.length; j++) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      current.push(
        Math.min(
          (previous[j] ?? 0) + 1,
          (current[j - 1] ?? 0) + 1,
          (previous[j - 1] ?? 0) + cost,
        ),
      );
    }
    previous = current;
  }
  return previous[b.length] ?? 0;
}

function fuzzyKeys<T>(
  byKey: Map<string, T[]>,
  key: string,
): { key: string; similarity: number }[] {
  const out: { key: string; similarity: number }[] = [];
  for (const candidate of byKey.keys()) {
    if (Math.abs(candidate.length - key.length) > key.length * 0.3 + 2) {
      continue;
    }
    const similarity = titleSimilarity(candidate, key);
    if (similarity >= FuzzyThreshold && candidate !== key) {
      out.push({ key: candidate, similarity });
    }
  }
  return out;
}

// Scales a fuzzy similarity in [FuzzyThreshold, 1) into [low, high).
function fuzzyConfidence(similarity: number, low: number, high: number) {
  const t = (similarity - FuzzyThreshold) / (1 - FuzzyThreshold);
  return low + t * (high - low);
}

function showMatches(
  index: LibraryIndex,
  key: string,
  airingYear: number | undefined,
  airingCountry: string | undefined,
): TitleMatch[] {
  const exact = index.showsByKey.get(key) ?? [];
  const out: TitleMatch[] = [];
  const sameCountry = (show: LibraryShow) =>
    airingCountry !== undefined &&
    normalizeTitle(show.title).country === airingCountry;
  // With several shows of one title (a remake, or one library per server),
  // a country tag on both ("The Office (US)") picks one; else the year
  // breaks the tie: the show must have started by the airing's year, and the
  // closest start wins. An episode's listed date is usually its own air
  // date, so a single candidate is never marked down for its year.
  const ranked = orderBy(
    exact,
    [
      (s) => (sameCountry(s) ? 0 : 1),
      (s) =>
        airingYear !== undefined && s.year !== undefined && s.year <= airingYear
          ? airingYear - s.year
          : Number.MAX_SAFE_INTEGER,
      (s) => s.episodeCount,
    ],
    ['asc', 'asc', 'desc'],
  );
  ranked.forEach((show, i) => {
    const yearBroke =
      sameCountry(show) ||
      (airingYear !== undefined &&
        show.year !== undefined &&
        show.year <= airingYear);
    const confidence =
      exact.length === 1 ? 1 : i === 0 ? (yearBroke ? 0.95 : 0.9) : 0.7;
    out.push({
      kind: 'show',
      id: show.id,
      label: show.title,
      year: show.year,
      confidence,
    });
  });
  for (const fuzzy of fuzzyKeys(index.showsByKey, key)) {
    for (const show of index.showsByKey.get(fuzzy.key) ?? []) {
      out.push({
        kind: 'show',
        id: show.id,
        label: show.title,
        year: show.year,
        confidence: fuzzyConfidence(fuzzy.similarity, 0.6, 0.85),
      });
    }
  }
  return out;
}

function movieMatches(
  index: LibraryIndex,
  key: string,
  airingYear: number | undefined,
): TitleMatch[] {
  const out: TitleMatch[] = [];
  const score = (movie: LibraryMovie, base: number, single: boolean) => {
    if (airingYear === undefined || movie.year === undefined) {
      return single ? base * 0.85 : base * 0.75;
    }
    return Math.abs(movie.year - airingYear) <= 1 ? base : base * 0.6;
  };
  const exact = index.moviesByKey.get(key) ?? [];
  for (const movie of exact) {
    out.push({
      kind: 'movie',
      id: movie.id,
      label: movie.title,
      year: movie.year,
      confidence: score(movie, 1, exact.length === 1),
    });
  }
  for (const fuzzy of fuzzyKeys(index.moviesByKey, key)) {
    const movies = index.moviesByKey.get(fuzzy.key) ?? [];
    for (const movie of movies) {
      out.push({
        kind: 'movie',
        id: movie.id,
        label: movie.title,
        year: movie.year,
        confidence: score(
          movie,
          fuzzyConfidence(fuzzy.similarity, 0.65, 0.85),
          movies.length === 1,
        ),
      });
    }
  }
  return out;
}

export type TitleMatchResult = {
  best: TitleMatch | undefined;
  candidates: TitleMatch[];
};

/**
 * Finds the library item a listed title most likely is. A movie airing tries
 * movies first; anything else tries shows first. The best candidate is used
 * only at {@link MinimumAutoConfidence} or above.
 */
export function matchTitle(
  index: LibraryIndex,
  airing: { title: string; year?: number; isMovie?: boolean },
): TitleMatchResult {
  const normalized = normalizeTitle(airing.title);
  if (!isNonEmptyString(normalized.key)) {
    return { best: undefined, candidates: [] };
  }
  const year = airing.year ?? normalized.year;
  const shows = showMatches(index, normalized.key, year, normalized.country);
  const movies = movieMatches(index, normalized.key, year);
  // The preferred kind wins a tie at equal confidence.
  const preferred = airing.isMovie ? movies : shows;
  const other = airing.isMovie ? shows : movies;
  const candidates = orderBy(
    [
      ...preferred.map((m) => ({ m, rank: 0 })),
      ...other.map((m) => ({ m, rank: 1 })),
    ],
    [({ m }) => m.confidence, ({ rank }) => rank],
    ['desc', 'asc'],
  ).map(({ m }) => m);
  // A usable match of the preferred kind beats a better one of the other
  // kind: a listing that says "Movie" is a movie even when a show shares
  // the title.
  const usable = (m: TitleMatch) => m.confidence >= MinimumAutoConfidence;
  const best =
    orderBy(preferred, (m) => m.confidence, 'desc').find(usable) ??
    candidates.find(usable);
  return { best, candidates: candidates.slice(0, 5) };
}
