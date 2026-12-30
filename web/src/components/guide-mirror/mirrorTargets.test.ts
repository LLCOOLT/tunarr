import type { MirrorMatch, MirrorOptions } from '@tunarr/types/api';
import { describe, expect, test } from 'vitest';
import {
  asFallback,
  confidenceLevel,
  formatDuration,
  formatWeekOffset,
  parseTargetKey,
  targetKey,
  withOverride,
} from './mirrorTargets.ts';

const Hour = 3_600_000;
const Id = '11111111-1111-4111-8111-111111111111';

describe('target keys', () => {
  test.each([
    { type: 'show', showId: 's1' } as const,
    { type: 'movie', programId: 'm:1' } as const,
    { type: 'custom-show', customShowId: Id } as const,
    { type: 'smart-collection', smartCollectionId: Id } as const,
    { type: 'flex' } as const,
  ])('round-trips %o', (target) => {
    expect(parseTargetKey(targetKey(target))).toEqual(target);
  });

  test('rejects an unknown or empty key', () => {
    expect(parseTargetKey('channel:1')).toBeUndefined();
    expect(parseTargetKey('show:')).toBeUndefined();
    expect(parseTargetKey('auto')).toBeUndefined();
  });

  test('a movie cannot be a fallback', () => {
    expect(asFallback({ type: 'movie', programId: 'm' })).toBeUndefined();
    expect(asFallback({ type: 'flex' })).toEqual({ type: 'flex' });
  });
});

describe('withOverride', () => {
  const options: MirrorOptions = {
    keepInSync: true,
    timeBasis: 'absolute',
    exactEpisodes: true,
    fallback: { type: 'flex' },
    overrides: { a: { type: 'flex' } },
  };

  test('sets and clears an override without touching the input', () => {
    const set = withOverride(options, 'b', { type: 'show', showId: 's' });
    expect(set.overrides).toEqual({
      a: { type: 'flex' },
      b: { type: 'show', showId: 's' },
    });
    expect(withOverride(set, 'a', null).overrides).toEqual({
      b: { type: 'show', showId: 's' },
    });
    expect(options.overrides).toEqual({ a: { type: 'flex' } });
  });
});

describe('confidenceLevel', () => {
  const match = (confidence: number, source: MirrorMatch['source']) => ({
    target: { type: 'flex' as const },
    label: 'x',
    confidence,
    source,
  });

  test('grades a match', () => {
    expect(confidenceLevel(match(1, 'auto'))).toBe('high');
    expect(confidenceLevel(match(0.8, 'auto'))).toBe('medium');
    expect(confidenceLevel(match(0.6, 'auto'))).toBe('low');
    expect(confidenceLevel(match(0.6, 'override'))).toBe('high');
    expect(confidenceLevel(match(0, 'fallback'))).toBe('none');
  });
});

describe('formatting', () => {
  test('names the weekday and time of a week offset', () => {
    expect(formatWeekOffset(0)).toBe('Sun 00:00');
    expect(formatWeekOffset(3 * 24 * Hour + 20.5 * Hour)).toBe('Wed 20:30');
  });

  test('formats durations', () => {
    expect(formatDuration(30 * 60_000)).toBe('30m');
    expect(formatDuration(2 * Hour)).toBe('2h');
    expect(formatDuration(90 * 60_000)).toBe('1h 30m');
  });
});
