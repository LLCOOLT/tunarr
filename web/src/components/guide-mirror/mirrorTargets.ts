import type {
  MirrorFallback,
  MirrorMatch,
  MirrorOptions,
  MirrorTarget,
} from '@tunarr/types/api';
import dayjs from 'dayjs';

const Minute = 60_000;
const Day = 24 * 60 * Minute;

/** A select value for a target: `type:id`, or `flex`. */
export function targetKey(target: MirrorTarget): string {
  switch (target.type) {
    case 'show':
      return `show:${target.showId}`;
    case 'movie':
      return `movie:${target.programId}`;
    case 'custom-show':
      return `custom-show:${target.customShowId}`;
    case 'smart-collection':
      return `smart-collection:${target.smartCollectionId}`;
    case 'flex':
      return 'flex';
  }
}

export function parseTargetKey(key: string): MirrorTarget | undefined {
  if (key === 'flex') {
    return { type: 'flex' };
  }
  const split = key.indexOf(':');
  if (split < 0) {
    return;
  }
  const type = key.slice(0, split);
  const id = key.slice(split + 1);
  if (id.length === 0) {
    return;
  }
  switch (type) {
    case 'show':
      return { type: 'show', showId: id };
    case 'movie':
      return { type: 'movie', programId: id };
    case 'custom-show':
      return { type: 'custom-show', customShowId: id };
    case 'smart-collection':
      return { type: 'smart-collection', smartCollectionId: id };
    default:
      return;
  }
}

/** A target that can fill whole slots; a single movie cannot. */
export function asFallback(target: MirrorTarget): MirrorFallback | undefined {
  return target.type === 'movie' ? undefined : target;
}

/** Sets, or with `null` clears, the override for one title. */
export function withOverride(
  options: MirrorOptions,
  titleKey: string,
  target: MirrorTarget | null,
): MirrorOptions {
  const overrides = { ...options.overrides };
  if (target) {
    overrides[titleKey] = target;
  } else {
    delete overrides[titleKey];
  }
  return { ...options, overrides };
}

export type ConfidenceLevel = 'high' | 'medium' | 'low' | 'none';

export function confidenceLevel(match: MirrorMatch): ConfidenceLevel {
  if (match.source === 'fallback') {
    return 'none';
  }
  if (match.source === 'override' || match.confidence >= 0.9) {
    return 'high';
  }
  return match.confidence >= 0.75 ? 'medium' : 'low';
}

/** An offset into the schedule week (Sunday 00:00 first), as "Sun 20:00". */
export function formatWeekOffset(offsetMs: number): string {
  const day = Math.floor(offsetMs / Day) % 7;
  const minutes = Math.floor((offsetMs % Day) / Minute);
  return dayjs()
    .day(day)
    .hour(Math.floor(minutes / 60))
    .minute(minutes % 60)
    .format('ddd HH:mm');
}

export function formatDuration(ms: number): string {
  const minutes = Math.round(ms / Minute);
  const hours = Math.floor(minutes / 60);
  const rest = minutes % 60;
  if (hours === 0) {
    return `${rest}m`;
  }
  return rest === 0 ? `${hours}h` : `${hours}h ${rest}m`;
}
