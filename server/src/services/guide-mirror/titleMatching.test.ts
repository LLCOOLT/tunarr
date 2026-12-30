import { describe, expect, test } from 'vitest';
import type { LibraryMovie, LibraryShow } from './titleMatching.ts';
import {
  buildLibraryIndex,
  matchTitle,
  MinimumAutoConfidence,
  normalizeTitle,
  titleSimilarity,
} from './titleMatching.ts';

const show = (
  id: string,
  title: string,
  year?: number,
  episodeCount = 10,
): LibraryShow => ({ id, title, year, episodeCount, genres: [] });

const movie = (id: string, title: string, year?: number): LibraryMovie => ({
  id,
  title,
  year,
  duration: 6_000_000,
  genres: [],
});

describe('normalizeTitle', () => {
  test.each([
    ['The Walking Dead', 'walking dead'],
    ['Law & Order: SVU', 'law and order svu'],
    ["Grey's Anatomy", 'greys anatomy'],
    ['Pokémon', 'pokemon'],
    ['  THE   office  ', 'office'],
    ['Mr. Robot', 'mr robot'],
  ])('%s -> %s', (title, key) => {
    expect(normalizeTitle(title).key).toBe(key);
  });

  test('strips a trailing year and country tag and keeps them as hints', () => {
    expect(normalizeTitle('Ghosts (US) (2021)')).toEqual({
      key: 'ghosts',
      year: 2021,
      country: 'us',
    });
    expect(normalizeTitle('Doctor Who [2005]')).toEqual({
      key: 'doctor who',
      year: 2005,
      country: undefined,
    });
  });

  test('keeps a parenthesised part that is not a tag', () => {
    expect(normalizeTitle('Untitled (Director’s Cut)').key).toBe(
      'untitled directors cut',
    );
  });
});

describe('titleSimilarity', () => {
  test('is 1 for equal keys and falls with edits', () => {
    expect(titleSimilarity('abc', 'abc')).toBe(1);
    expect(titleSimilarity('walking dead', 'walkin dead')).toBeGreaterThan(0.9);
    expect(titleSimilarity('friends', 'frasier')).toBeLessThan(0.6);
  });
});

describe('matchTitle', () => {
  const index = buildLibraryIndex(
    [
      show('twd', 'The Walking Dead', 2010, 177),
      show('office-uk', 'The Office (UK)', 2001, 14),
      show('office-us', 'The Office (US)', 2005, 201),
      show('ghosts-uk', 'Ghosts', 2019, 34),
      show('ghosts-us', 'Ghosts', 2021, 60),
      show('lo', 'Law & Order', 1990, 456),
    ],
    [
      movie('heat', 'Heat', 1995),
      movie('heat-86', 'Heat', 1986),
      movie('casablanca', 'Casablanca', 1942),
      movie('office-space', 'Office Space', 1999),
    ],
  );

  test('an exact show title is a full-confidence match', () => {
    expect(matchTitle(index, { title: 'Walking Dead' }).best).toMatchObject({
      kind: 'show',
      id: 'twd',
      confidence: 1,
    });
  });

  test('"and" matches "&"', () => {
    expect(matchTitle(index, { title: 'Law and Order' }).best?.id).toBe('lo');
  });

  test('the year breaks a tie between shows of one title', () => {
    // A 2020 airing cannot be of a show that started in 2021.
    expect(
      matchTitle(index, { title: 'Ghosts', year: 2020 }).best,
    ).toMatchObject({ id: 'ghosts-uk', confidence: 0.95 });
    expect(
      matchTitle(index, { title: 'Ghosts', year: 2023 }).best,
    ).toMatchObject({ id: 'ghosts-us', confidence: 0.95 });
  });

  test('without a year, the show with more episodes wins, at lower confidence', () => {
    const { best, candidates } = matchTitle(index, { title: 'The Office' });
    expect(best).toMatchObject({ id: 'office-us', confidence: 0.9 });
    expect(candidates.map((c) => c.id)).toContain('office-uk');
  });

  test('a country tag picks between shows of one title', () => {
    expect(matchTitle(index, { title: 'The Office (UK)' }).best).toMatchObject({
      id: 'office-uk',
      confidence: 0.95,
    });
    expect(matchTitle(index, { title: 'The Office (US)' }).best?.id).toBe(
      'office-us',
    );
  });

  test('a movie matches on title and year', () => {
    expect(
      matchTitle(index, { title: 'Heat', year: 1995, isMovie: true }).best,
    ).toMatchObject({ kind: 'movie', id: 'heat', confidence: 1 });
    expect(
      matchTitle(index, { title: 'Heat', year: 1986, isMovie: true }).best?.id,
    ).toBe('heat-86');
  });

  test('a movie without a year is a weaker match', () => {
    const best = matchTitle(index, { title: 'Casablanca', isMovie: true }).best;
    expect(best?.id).toBe('casablanca');
    expect(best?.confidence).toBeLessThan(1);
    expect(best?.confidence).toBeGreaterThanOrEqual(MinimumAutoConfidence);
  });

  test('a movie listing prefers a movie over a show of the same title', () => {
    const library = buildLibraryIndex(
      [show('s', 'Fargo', 2014)],
      [movie('m', 'Fargo', 1996)],
    );
    expect(
      matchTitle(library, { title: 'Fargo', year: 1996, isMovie: true }).best
        ?.kind,
    ).toBe('movie');
    expect(matchTitle(library, { title: 'Fargo' }).best?.kind).toBe('show');
  });

  test('a near miss matches below full confidence', () => {
    const best = matchTitle(index, { title: 'The Walkng Dead' }).best;
    expect(best?.id).toBe('twd');
    expect(best?.confidence).toBeLessThan(0.9);
  });

  test('an unknown title matches nothing', () => {
    const result = matchTitle(index, { title: 'Breaking Bad' });
    expect(result.best).toBeUndefined();
  });

  test('an empty title matches nothing', () => {
    expect(matchTitle(index, { title: '!!!' })).toEqual({
      best: undefined,
      candidates: [],
    });
  });
});
