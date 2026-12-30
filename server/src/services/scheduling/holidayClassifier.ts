import { isNonEmptyString } from '@tunarr/shared/util';
import { sortBy, uniq } from 'lodash-es';
import type { ResolvedHoliday } from './holidays.ts';

/**
 * Which holidays a program is about, from its words.
 *
 * Matching is on whole words and phrases after normalizing both sides:
 * lowercase, apostrophes dropped, and every other non-alphanumeric character
 * turned into a space. A phrase also matches with an "s" on the end, for
 * plurals and possessives. So "St. Patrick's Day", "st patricks day" and
 * "ST. PATRICK'S DAY" all read the same, "Santa's" matches "santa", and
 * "Santa" never matches inside "Santana".
 *
 * Within one text, longer phrases win over shorter ones that overlap them.
 * A holiday's exclusions take part in that, so "Christmas Island" (an
 * exclusion) hides the "christmas" inside it, while "easter egg hunt" (a
 * keyword) beats the "easter egg" exclusion.
 *
 * Known limits: no stemming ("Christmases" does not match "christmas"),
 * English keywords only, and a summary that merely mentions a holiday
 * ("...the week after Thanksgiving") counts as holiday content.
 */

export type HolidayClassifiable = {
  uuid: string;
  title: string;
  summary?: string | null;
  plot?: string | null;
  tagline?: string | null;
  showTitle?: string | null;
  show?: { title?: string | null } | null;
};

export function normalizeHolidayText(text: string): string {
  return ` ${text
    .toLowerCase()
    .replace(/[\u2018\u2019\u02bc`´]/g, "'")
    .replace(/'/g, '')
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim()} `;
}

type Phrase = { text: string; holidayId: string | null };

/**
 * Compiled matchers for a set of holidays. Build one per schedule build and
 * reuse it for every program.
 */
export class HolidayClassifier {
  // Longest first, so a greedy scan prefers the longer phrase.
  readonly #phrases: Phrase[];
  readonly #cache = new Map<string, readonly string[]>();

  constructor(holidays: readonly ResolvedHoliday[]) {
    const phrases: Phrase[] = [];
    for (const holiday of holidays) {
      for (const keyword of holiday.keywords) {
        const text = normalizeHolidayText(keyword).trim();
        if (isNonEmptyString(text)) {
          phrases.push({ text, holidayId: holiday.id });
        }
      }
      for (const exclusion of holiday.exclusions) {
        const text = normalizeHolidayText(exclusion).trim();
        if (isNonEmptyString(text)) {
          phrases.push({ text, holidayId: null });
        }
      }
    }
    this.#phrases = sortBy(phrases, (phrase) => -phrase.text.length);
  }

  /** The holidays one piece of text is about. */
  classifyText(text: string): string[] {
    const normalized = normalizeHolidayText(text);
    if (normalized.trim().length === 0) {
      return [];
    }

    // Character ranges already claimed by a longer phrase.
    const claimed: [number, number][] = [];
    const found = new Set<string>();
    for (const phrase of this.#phrases) {
      // The normalized text is padded and space-separated, so a phrase
      // surrounded by spaces is a whole-word match.
      for (const needle of [` ${phrase.text} `, ` ${phrase.text}s `]) {
        this.claim(normalized, needle, phrase, claimed, found);
      }
    }
    return [...found];
  }

  private claim(
    normalized: string,
    needle: string,
    phrase: Phrase,
    claimed: [number, number][],
    found: Set<string>,
  ) {
    let from = 0;
    for (;;) {
      const at = normalized.indexOf(needle, from);
      if (at < 0) {
        return;
      }
      const start = at + 1;
      const end = at + needle.length - 1;
      if (!claimed.some(([s, e]) => start < e && s < end)) {
        claimed.push([start, end]);
        if (phrase.holidayId) {
          found.add(phrase.holidayId);
        }
      }
      from = at + 1;
    }
  }

  /**
   * The holidays a program is about: its title, summary, plot, tagline and
   * show title, plus `terms` (labels, collections and genres from the
   * library). Cached per program for the life of this classifier.
   */
  classify(
    program: HolidayClassifiable,
    terms: readonly string[] = [],
  ): readonly string[] {
    const cached = this.#cache.get(program.uuid);
    if (cached) {
      return cached;
    }

    const texts = [
      program.title,
      program.summary,
      program.plot,
      program.tagline,
      program.show?.title ?? program.showTitle,
      ...terms,
    ].filter(isNonEmptyString);

    const result =
      this.#phrases.length === 0
        ? []
        : uniq(texts.flatMap((text) => this.classifyText(text)));
    this.#cache.set(program.uuid, result);
    return result;
  }
}
