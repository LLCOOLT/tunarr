import { isNonEmptyString } from '@tunarr/shared/util';
import type { GuideAiring, GuideSourceChannel } from '@tunarr/types/api';
import { XMLParser } from 'fast-xml-parser';
import { pipeline, Readable } from 'node:stream';
import { createGunzip } from 'node:zlib';

/**
 * A streaming XMLTV reader (plans/cable-channel-mirrors.md, "XMLTV parsing").
 *
 * XMLTV is flat: `<tv>` holds `<channel>` and `<programme>` elements and
 * neither nests. The scanner cuts the text into those elements as it arrives
 * and each one is parsed on its own, so a large guide is never held as one
 * document.
 */

export type XmltvProgramme = GuideAiring & { channelId: string };

export type XmltvHandlers = {
  onChannel: (channel: GuideSourceChannel) => void;
  onProgramme: (programme: XmltvProgramme) => void;
};

const GzipMagic = [0x1f, 0x8b] as const;

type ParsedTime = { ms: number; offsetMinutes: number | undefined };

/**
 * Parses an XMLTV time: `YYYYMMDDhhmmss ±hhmm`. Seconds, minutes and hours may
 * be left off, and a time without an offset is UTC (the DTD's rule).
 */
export function parseXmltvTime(
  raw: string | undefined,
): ParsedTime | undefined {
  if (!isNonEmptyString(raw)) {
    return;
  }
  const match =
    /^\s*(\d{4})(\d{2})(\d{2})(\d{2})?(\d{2})?(\d{2})?\s*(?:(Z)|([+-])(\d{2}):?(\d{2}))?\s*$/.exec(
      raw,
    );
  if (!match) {
    return;
  }
  const [, y, mo, d, h, mi, s, zulu, sign, oh, om] = match;
  const utc = Date.UTC(
    Number(y),
    Number(mo) - 1,
    Number(d),
    Number(h ?? 0),
    Number(mi ?? 0),
    Number(s ?? 0),
  );
  if (Number.isNaN(utc)) {
    return;
  }
  if (zulu || !sign) {
    return { ms: utc, offsetMinutes: zulu ? 0 : undefined };
  }
  const offsetMinutes =
    (sign === '-' ? -1 : 1) * (Number(oh) * 60 + Number(om));
  return { ms: utc - offsetMinutes * 60_000, offsetMinutes };
}

export type EpisodeNumber = { season?: number; episode?: number };

/**
 * Reads `episode-num` elements. `xmltv_ns` is zero-based
 * (`season.episode.part`, each part optionally `/total`) and wins over
 * `onscreen` (`S01E02`, `1x02`, `Season 1 Episode 2`).
 */
export function parseEpisodeNum(
  entries: { system?: string; value: string }[],
): EpisodeNumber {
  const ns = entries.find((e) => e.system === 'xmltv_ns');
  if (ns) {
    const parsed = parseXmltvNs(ns.value);
    if (parsed.season !== undefined || parsed.episode !== undefined) {
      return parsed;
    }
  }
  for (const entry of entries) {
    if (entry.system === 'xmltv_ns') {
      continue;
    }
    const parsed = parseOnscreen(entry.value);
    if (parsed.season !== undefined || parsed.episode !== undefined) {
      return parsed;
    }
  }
  return {};
}

function parseXmltvNs(value: string): EpisodeNumber {
  const [seasonPart, episodePart] = value.replace(/\s+/g, '').split('.');
  const zeroBased = (part: string | undefined) => {
    const n = Number.parseInt((part ?? '').split('/')[0] ?? '', 10);
    return Number.isNaN(n) ? undefined : n + 1;
  };
  return { season: zeroBased(seasonPart), episode: zeroBased(episodePart) };
}

function parseOnscreen(value: string): EpisodeNumber {
  const patterns: RegExp[] = [
    /S(\d{1,4})\s*[.:-]?\s*E(\d{1,4})/i,
    /\b(\d{1,3})x(\d{1,4})\b/i,
    /Season\s*(\d{1,4})\D+Episode\s*(\d{1,4})/i,
  ];
  for (const pattern of patterns) {
    const match = pattern.exec(value);
    if (match) {
      return { season: Number(match[1]), episode: Number(match[2]) };
    }
  }
  const episodeOnly = /^\s*E(?:p(?:isode)?)?\.?\s*(\d{1,4})\s*$/i.exec(value);
  if (episodeOnly) {
    return { episode: Number(episodeOnly[1]) };
  }
  return {};
}

const MovieCategories = new Set(['movie', 'movies', 'film', 'feature film']);

export function isMovieCategory(category: string) {
  return MovieCategories.has(category.trim().toLowerCase());
}

const elementParser = new XMLParser({
  ignoreAttributes: false,
  attributeNamePrefix: '@_',
  textNodeName: '#text',
  parseTagValue: false,
  parseAttributeValue: false,
  trimValues: true,
  isArray: (name) =>
    [
      'title',
      'sub-title',
      'category',
      'episode-num',
      'display-name',
      'icon',
      'lcn',
    ].includes(name),
});

type XmlNode = Record<string, unknown>;

function asNode(value: unknown): XmlNode | undefined {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? (value as XmlNode)
    : undefined;
}

function textOf(value: unknown): string | undefined {
  if (typeof value === 'string') {
    return value;
  }
  if (typeof value === 'number') {
    return String(value);
  }
  const node = asNode(value);
  const text = node?.['#text'];
  return typeof text === 'string' || typeof text === 'number'
    ? String(text)
    : undefined;
}

function attrOf(value: unknown, name: string): string | undefined {
  const attr = asNode(value)?.[`@_${name}`];
  return typeof attr === 'string' ? attr : undefined;
}

function listOf(value: unknown): unknown[] {
  if (Array.isArray(value)) {
    return value;
  }
  return value === undefined ? [] : [value];
}

function texts(value: unknown): string[] {
  return listOf(value)
    .map(textOf)
    .filter((t): t is string => isNonEmptyString(t));
}

export function parseChannelElement(
  xml: string,
): GuideSourceChannel | undefined {
  const node = asNode(asNode(elementParser.parse(xml))?.['channel']);
  const id = attrOf(node, 'id');
  if (!node || !isNonEmptyString(id)) {
    return;
  }
  const names = texts(node['display-name']);
  const isNumber = (s: string) => /^\d+(?:[.-]\d+)?$/.test(s);
  const lcn = texts(node['lcn'])[0];
  let number = lcn ?? names.find(isNumber);
  let name = names.find((n) => !isNumber(n)) ?? id;
  // "702 AMC" names a number and a channel in one display-name.
  const combined = /^(\d+(?:[.-]\d+)?)\s+(.+)$/.exec(name);
  if (combined && names.length === 1) {
    number ??= combined[1];
    name = combined[2] ?? name;
  }
  const callSign = names.find(
    (n) => n !== name && /^[A-Z]{3,5}(?:-[A-Z]{2})?$/.test(n),
  );
  const icon = listOf(node['icon'])
    .map((i) => attrOf(i, 'src'))
    .find(isNonEmptyString);
  return {
    id,
    name,
    number,
    callSign,
    icon,
  };
}

export function parseProgrammeElement(xml: string): XmltvProgramme | undefined {
  const node = asNode(asNode(elementParser.parse(xml))?.['programme']);
  if (!node) {
    return;
  }
  const channelId = attrOf(node, 'channel');
  const start = parseXmltvTime(attrOf(node, 'start'));
  const title = texts(node['title'])[0];
  if (!isNonEmptyString(channelId) || !start || !isNonEmptyString(title)) {
    return;
  }

  let stopMs = parseXmltvTime(attrOf(node, 'stop'))?.ms;
  if (stopMs === undefined || stopMs <= start.ms) {
    const length = asNode(node['length']) ?? node['length'];
    const lengthValue = Number(textOf(length));
    if (Number.isFinite(lengthValue) && lengthValue > 0) {
      const units = attrOf(length, 'units') ?? 'minutes';
      const factor =
        units === 'seconds' ? 1_000 : units === 'hours' ? 3_600_000 : 60_000;
      stopMs = start.ms + lengthValue * factor;
    } else {
      // Filled from the next airing once the channel is sorted.
      stopMs = undefined;
    }
  }

  const episodeNums = listOf(node['episode-num']).map((e) => ({
    system: attrOf(e, 'system'),
    value: textOf(e) ?? '',
  }));
  const { season, episode } = parseEpisodeNum(episodeNums);
  const categories = texts(node['category']);
  const yearText = textOf(node['date']);
  const year = yearText ? Number.parseInt(yearText.slice(0, 4), 10) : NaN;

  return {
    channelId,
    start: start.ms,
    stop: stopMs ?? start.ms,
    offsetMinutes: start.offsetMinutes,
    title,
    subTitle: texts(node['sub-title'])[0],
    season,
    episode,
    categories,
    year: Number.isNaN(year) ? undefined : year,
    isMovie: categories.some(isMovieCategory) || undefined,
    isNew: 'new' in node || undefined,
    previouslyShown: 'previously-shown' in node || undefined,
  };
}

/**
 * Cuts XMLTV text into its top-level `<channel>` and `<programme>`
 * elements. Feed it text as it arrives; it keeps a partial element until the
 * rest comes in.
 */
export class XmltvElementScanner {
  private buffer = '';

  push(chunk: string): { kind: 'channel' | 'programme'; xml: string }[] {
    this.buffer += chunk;
    const out: { kind: 'channel' | 'programme'; xml: string }[] = [];
    let pos = 0;
    for (;;) {
      const lt = this.buffer.indexOf('<', pos);
      if (lt < 0) {
        pos = this.buffer.length;
        break;
      }
      const rest = (prefix: string, at: number) =>
        this.buffer.startsWith(prefix, at);
      let end: number;
      if (rest('<!--', lt)) {
        end = this.find('-->', lt + 4, 3);
      } else if (rest('<![CDATA[', lt)) {
        end = this.find(']]>', lt + 9, 3);
      } else if (rest('<?', lt)) {
        end = this.find('?>', lt + 2, 2);
      } else if (rest('<!', lt)) {
        end = this.doctypeEnd(lt);
      } else {
        const kind = this.elementKind(lt);
        if (kind === 'incomplete') {
          pos = lt;
          break;
        }
        if (kind === undefined) {
          end = this.tagEnd(lt);
        } else {
          const startTagEnd = this.tagEnd(lt);
          if (startTagEnd < 0) {
            pos = lt;
            break;
          }
          if (this.buffer[startTagEnd - 2] === '/') {
            end = startTagEnd;
          } else {
            end = this.find(`</${kind}>`, startTagEnd, kind.length + 3);
          }
          if (end >= 0) {
            out.push({ kind, xml: this.buffer.slice(lt, end) });
          }
        }
      }
      if (end < 0) {
        pos = lt;
        break;
      }
      pos = end;
    }
    this.buffer = this.buffer.slice(pos);
    return out;
  }

  /** Text left over when the input ended, if any. */
  get remainder() {
    return this.buffer.trim();
  }

  // The index just past `needle`, or -1 when it has not arrived yet.
  private find(needle: string, from: number, length: number) {
    const at = this.buffer.indexOf(needle, from);
    return at < 0 ? -1 : at + length;
  }

  private elementKind(
    lt: number,
  ): 'channel' | 'programme' | undefined | 'incomplete' {
    for (const kind of ['channel', 'programme'] as const) {
      const next = this.buffer[lt + 1 + kind.length];
      if (this.buffer.startsWith(kind, lt + 1)) {
        if (next === undefined) {
          return 'incomplete';
        }
        if (/[\s/>]/.test(next)) {
          return kind;
        }
      } else if (
        lt + 1 + kind.length > this.buffer.length &&
        kind.startsWith(this.buffer.slice(lt + 1))
      ) {
        return 'incomplete';
      }
    }
    return;
  }

  // The index just past the `>` that closes the tag at `lt`, skipping quoted
  // attribute values.
  private tagEnd(lt: number) {
    let quote: string | undefined;
    for (let i = lt + 1; i < this.buffer.length; i++) {
      const c = this.buffer[i];
      if (quote) {
        if (c === quote) {
          quote = undefined;
        }
      } else if (c === '"' || c === "'") {
        quote = c;
      } else if (c === '>') {
        return i + 1;
      }
    }
    return -1;
  }

  private doctypeEnd(lt: number) {
    const close = this.tagEnd(lt);
    const bracket = this.buffer.indexOf('[', lt);
    if (bracket >= 0 && (close < 0 || bracket < close)) {
      return this.find(']>', bracket, 2);
    }
    return close;
  }
}

function encodingLabel(head: Buffer): string {
  const declaration = /<\?xml[^>]*encoding\s*=\s*["']([^"']+)["']/i.exec(
    head.toString('latin1', 0, Math.min(head.length, 256)),
  );
  const label = declaration?.[1]?.toLowerCase();
  if (!label) {
    return 'utf-8';
  }
  try {
    new TextDecoder(label);
    return label;
  } catch {
    return 'utf-8';
  }
}

function isGzip(head: Buffer) {
  return head[0] === GzipMagic[0] && head[1] === GzipMagic[1];
}

async function* prepend(
  first: Buffer,
  rest: AsyncIterator<unknown>,
): AsyncGenerator<Buffer> {
  yield first;
  for (;;) {
    const next = await rest.next();
    if (next.done) {
      return;
    }
    yield toBuffer(next.value);
  }
}

function toBuffer(value: unknown): Buffer {
  if (Buffer.isBuffer(value)) {
    return value;
  }
  if (typeof value === 'string') {
    return Buffer.from(value, 'utf-8');
  }
  if (value instanceof Uint8Array) {
    return Buffer.from(value);
  }
  throw new Error('XMLTV input produced a chunk that is not bytes');
}

// Reads at least `min` bytes (or everything, if the input is shorter), so the
// gzip magic and the XML declaration can be checked whatever the chunking.
async function readHead(
  iterator: AsyncIterator<unknown>,
  min: number,
): Promise<Buffer | undefined> {
  const parts: Buffer[] = [];
  let length = 0;
  while (length < min) {
    const next = await iterator.next();
    if (next.done) {
      break;
    }
    const chunk = toBuffer(next.value);
    parts.push(chunk);
    length += chunk.length;
  }
  return parts.length === 0 ? undefined : Buffer.concat(parts);
}

const HeadBytes = 256;

/** Decodes XMLTV bytes, gunzipping them first when they start gzipped. */
export async function* decodeXmltv(
  input: AsyncIterable<unknown>,
): AsyncGenerator<string> {
  const iterator = input[Symbol.asyncIterator]();
  let head = await readHead(iterator, HeadBytes);
  if (!head) {
    return;
  }
  let bytes: AsyncIterable<unknown> = prepend(head, iterator);
  if (isGzip(head)) {
    const gunzip = createGunzip();
    // pipeline() destroys the gunzip stream when the source fails, so the
    // error surfaces in the loop below instead of hanging it.
    pipeline(Readable.from(bytes), gunzip, () => {});
    const unzipped = gunzip[Symbol.asyncIterator]();
    head = await readHead(unzipped, HeadBytes);
    if (!head) {
      return;
    }
    bytes = prepend(head, unzipped);
  }
  const decoder = new TextDecoder(encodingLabel(head));
  for await (const chunk of bytes) {
    yield decoder.decode(toBuffer(chunk), { stream: true });
  }
  const tail = decoder.decode();
  if (tail.length > 0) {
    yield tail;
  }
}

export type XmltvParseSummary = {
  channelCount: number;
  programmeCount: number;
  skippedProgrammes: number;
};

/**
 * Streams an XMLTV document (plain or gzipped bytes) into the handlers.
 * Throws when the input holds no `<tv>` content at all.
 */
export async function parseXmltvStream(
  input: AsyncIterable<unknown>,
  handlers: XmltvHandlers,
): Promise<XmltvParseSummary> {
  const scanner = new XmltvElementScanner();
  const summary: XmltvParseSummary = {
    channelCount: 0,
    programmeCount: 0,
    skippedProgrammes: 0,
  };
  let sawTv = false;
  for await (const text of decodeXmltv(input)) {
    if (!sawTv && /<tv[\s>]/.test(text)) {
      sawTv = true;
    }
    for (const element of scanner.push(text)) {
      if (element.kind === 'channel') {
        const channel = parseChannelElement(element.xml);
        if (channel) {
          summary.channelCount++;
          handlers.onChannel(channel);
        }
      } else {
        const programme = parseProgrammeElement(element.xml);
        if (programme) {
          summary.programmeCount++;
          handlers.onProgramme(programme);
        } else {
          summary.skippedProgrammes++;
        }
      }
    }
  }
  if (!sawTv && summary.channelCount === 0 && summary.programmeCount === 0) {
    throw new Error('This file is not an XMLTV guide (no <tv> element)');
  }
  return summary;
}

/**
 * Sorts one channel's airings, drops exact duplicates, and fills a missing
 * stop time from the next airing (or 30 minutes for the last one).
 */
export function finalizeAirings(airings: GuideAiring[]): GuideAiring[] {
  const sorted = [...airings].sort((a, b) => a.start - b.start);
  const out: GuideAiring[] = [];
  for (let i = 0; i < sorted.length; i++) {
    const airing = sorted[i];
    if (!airing) {
      continue;
    }
    const previous = out.at(-1);
    if (previous && previous.start === airing.start) {
      continue;
    }
    const next = sorted.slice(i + 1).find((a) => a.start > airing.start);
    const stop =
      airing.stop > airing.start
        ? airing.stop
        : (next?.start ?? airing.start + 30 * 60_000);
    out.push({ ...airing, stop });
  }
  return out;
}
