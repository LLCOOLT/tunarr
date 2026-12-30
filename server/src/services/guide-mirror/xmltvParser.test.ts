import { Readable } from 'node:stream';
import { gzipSync } from 'node:zlib';
import { describe, expect, test } from 'vitest';
import type { XmltvProgramme } from './xmltvParser.ts';
import {
  finalizeAirings,
  parseEpisodeNum,
  parseXmltvStream,
  parseXmltvTime,
  XmltvElementScanner,
} from './xmltvParser.ts';

const Guide = `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE tv SYSTEM "xmltv.dtd">
<tv source-info-name="test" generator-info-name="unit">
  <!-- a comment with <programme start="x"> inside -->
  <channel id="AMC.us">
    <display-name>AMC</display-name>
    <display-name>702</display-name>
    <icon src="https://example.com/amc.png" />
  </channel>
  <channel id="702.KTVU"><display-name>702 KTVU</display-name></channel>
  <programme start="20261227210000 -0500" stop="20261227220000 -0500" channel="AMC.us">
    <title lang="en">The Walking Dead</title>
    <sub-title lang="en">Days Gone Bye</sub-title>
    <category lang="en">Drama</category>
    <category lang="en">Horror</category>
    <episode-num system="onscreen">S01E01</episode-num>
    <episode-num system="xmltv_ns">0.0.0/1</episode-num>
    <date>20101031</date>
    <previously-shown start="20101031210000 -0400" />
  </programme>
  <programme start="20261227220000 -0500" channel="AMC.us">
    <title>Movie: Night &amp; Day</title>
    <category>Movie</category>
    <date>1946</date>
    <length units="minutes">128</length>
    <new />
  </programme>
  <programme start="20261228020000" stop="20261228030000" channel="702.KTVU">
    <title>Late News</title>
    <episode-num system="onscreen">Season 4 Episode 12</episode-num>
  </programme>
  <programme start="bogus" channel="AMC.us"><title>Bad time</title></programme>
</tv>
`;

async function collect(input: AsyncIterable<unknown>) {
  const channels: { id: string; name: string; number?: string }[] = [];
  const programmes: XmltvProgramme[] = [];
  const summary = await parseXmltvStream(input, {
    onChannel: (c) => channels.push(c),
    onProgramme: (p) => programmes.push(p),
  });
  return { channels, programmes, summary };
}

describe('parseXmltvTime', () => {
  test('applies a negative offset', () => {
    expect(parseXmltvTime('20261227210000 -0500')).toEqual({
      ms: Date.UTC(2026, 11, 28, 2, 0, 0),
      offsetMinutes: -300,
    });
  });

  test('applies a positive offset with a colon and half-hour', () => {
    expect(parseXmltvTime('20260601120000 +05:30')).toEqual({
      ms: Date.UTC(2026, 5, 1, 6, 30, 0),
      offsetMinutes: 330,
    });
  });

  test('reads a time without an offset as UTC, with the offset unknown', () => {
    expect(parseXmltvTime('20261228020000')).toEqual({
      ms: Date.UTC(2026, 11, 28, 2, 0, 0),
      offsetMinutes: undefined,
    });
  });

  test('reads a time without seconds, and Z', () => {
    expect(parseXmltvTime('202612280200Z')?.ms).toBe(
      Date.UTC(2026, 11, 28, 2, 0, 0),
    );
  });

  test('rejects garbage', () => {
    expect(parseXmltvTime('bogus')).toBeUndefined();
    expect(parseXmltvTime(undefined)).toBeUndefined();
  });
});

describe('parseEpisodeNum', () => {
  test('xmltv_ns is zero-based and ignores totals', () => {
    expect(
      parseEpisodeNum([{ system: 'xmltv_ns', value: '2.9/22.0/1' }]),
    ).toEqual({ season: 3, episode: 10 });
  });

  test('xmltv_ns wins over onscreen', () => {
    expect(
      parseEpisodeNum([
        { system: 'onscreen', value: 'S05E05' },
        { system: 'xmltv_ns', value: '0.1.' },
      ]),
    ).toEqual({ season: 1, episode: 2 });
  });

  test('an xmltv_ns with only an episode keeps the season unknown', () => {
    expect(parseEpisodeNum([{ system: 'xmltv_ns', value: '.4.' }])).toEqual({
      season: undefined,
      episode: 5,
    });
  });

  test.each([
    ['S01E02', { season: 1, episode: 2 }],
    ['s12 e104', { season: 12, episode: 104 }],
    ['3x07', { season: 3, episode: 7 }],
    ['Season 4 Episode 12', { season: 4, episode: 12 }],
    ['E7', { episode: 7 }],
  ])('onscreen %s', (value, expected) => {
    expect(parseEpisodeNum([{ system: 'onscreen', value }])).toEqual(expected);
  });

  test('an unreadable value gives nothing', () => {
    expect(
      parseEpisodeNum([{ system: 'dd_progid', value: 'EP0123.0045' }]),
    ).toEqual({});
  });
});

describe('parseXmltvStream', () => {
  test('reads channels and programmes from a plain document', async () => {
    const { channels, programmes, summary } = await collect(
      Readable.from([Buffer.from(Guide)]),
    );

    expect(channels).toEqual([
      {
        id: 'AMC.us',
        name: 'AMC',
        number: '702',
        callSign: undefined,
        icon: 'https://example.com/amc.png',
      },
      {
        id: '702.KTVU',
        name: 'KTVU',
        number: '702',
        callSign: undefined,
        icon: undefined,
      },
    ]);
    expect(summary).toEqual({
      channelCount: 2,
      programmeCount: 3,
      skippedProgrammes: 1,
    });

    const [twd, movie, news] = programmes;
    expect(twd).toMatchObject({
      channelId: 'AMC.us',
      start: Date.UTC(2026, 11, 28, 2),
      stop: Date.UTC(2026, 11, 28, 3),
      offsetMinutes: -300,
      title: 'The Walking Dead',
      subTitle: 'Days Gone Bye',
      season: 1,
      episode: 1,
      categories: ['Drama', 'Horror'],
      year: 2010,
      previouslyShown: true,
    });
    expect(twd?.isMovie).toBeUndefined();
    expect(movie).toMatchObject({
      title: 'Movie: Night & Day',
      isMovie: true,
      isNew: true,
      year: 1946,
      // No stop: the length gives it.
      stop: Date.UTC(2026, 11, 28, 3) + 128 * 60_000,
    });
    expect(news).toMatchObject({
      season: 4,
      episode: 12,
      offsetMinutes: undefined,
    });
  });

  test('reads the same document one character at a time', async () => {
    const chars = [...Guide].map((c) => Buffer.from(c));
    const whole = await collect(Readable.from([Buffer.from(Guide)]));
    const split = await collect(Readable.from(chars));
    expect(split.programmes).toEqual(whole.programmes);
    expect(split.channels).toEqual(whole.channels);
  });

  test('gunzips a gzipped document', async () => {
    const gz = gzipSync(Buffer.from(Guide));
    // Chunked so the gzip header and body arrive separately.
    const chunks = [gz.subarray(0, 1), gz.subarray(1, 50), gz.subarray(50)];
    const { programmes } = await collect(Readable.from(chunks));
    expect(programmes.map((p) => p.title)).toEqual([
      'The Walking Dead',
      'Movie: Night & Day',
      'Late News',
    ]);
  });

  test('decodes a declared ISO-8859-1 document', async () => {
    const xml = `<?xml version="1.0" encoding="ISO-8859-1"?><tv><programme start="20260101000000 +0000" stop="20260101010000 +0000" channel="c"><title>Caf\u00e9 Society</title></programme></tv>`;
    const { programmes } = await collect(
      Readable.from([Buffer.from(xml, 'latin1')]),
    );
    expect(programmes[0]?.title).toBe('Café Society');
  });

  test('refuses a file that is not XMLTV', async () => {
    await expect(
      collect(Readable.from([Buffer.from('<html><body>nope</body></html>')])),
    ).rejects.toThrow(/not an XMLTV guide/);
  });

  test('fails on a corrupt gzip stream', async () => {
    const gz = gzipSync(Buffer.from(Guide));
    const corrupt = Buffer.concat([gz.subarray(0, 20), Buffer.alloc(40, 7)]);
    await expect(collect(Readable.from([corrupt]))).rejects.toThrow();
  });
});

describe('XmltvElementScanner', () => {
  test('keeps a partial element until it completes', () => {
    const scanner = new XmltvElementScanner();
    expect(scanner.push('<tv><progra')).toEqual([]);
    expect(scanner.push('mme start="1" channel="a"><title>A</ti')).toEqual([]);
    expect(scanner.push('tle></programme><channel id="x"/>')).toEqual([
      {
        kind: 'programme',
        xml: '<programme start="1" channel="a"><title>A</title></programme>',
      },
      { kind: 'channel', xml: '<channel id="x"/>' },
    ]);
  });

  test('does not mistake a longer tag name for an element', () => {
    const scanner = new XmltvElementScanner();
    expect(
      scanner.push('<channels><channel id="a"></channel></channels>'),
    ).toEqual([{ kind: 'channel', xml: '<channel id="a"></channel>' }]);
  });

  test('skips a > inside an attribute value', () => {
    const scanner = new XmltvElementScanner();
    expect(
      scanner.push(
        '<channel id="a>b"><display-name>X</display-name></channel>',
      ),
    ).toEqual([
      {
        kind: 'channel',
        xml: '<channel id="a>b"><display-name>X</display-name></channel>',
      },
    ]);
  });
});

describe('finalizeAirings', () => {
  test('sorts, drops duplicate starts and fills a missing stop', () => {
    const base = { title: 'X', categories: [] };
    const out = finalizeAirings([
      { ...base, start: 3_000, stop: 3_000 },
      { ...base, start: 1_000, stop: 2_000 },
      { ...base, start: 1_000, stop: 2_000 },
      { ...base, start: 2_000, stop: 2_000 },
    ]);
    expect(out.map((a) => [a.start, a.stop])).toEqual([
      [1_000, 2_000],
      [2_000, 3_000],
      [3_000, 3_000 + 30 * 60_000],
    ]);
  });
});
