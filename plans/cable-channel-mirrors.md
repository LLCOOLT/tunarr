# Copy a cable channel (guide mirrors)

> **Status (12/30/2026):** Built on the `feat/cable-guide` branch of a private fork, which is not
> going upstream as is. Upstreaming would need a `design approved` issue first (AGENTS.md: a
> migration, a new top-level feature, new cross-package API shapes). The Plex guide source is
> **unverified against the live service**: the session that built it could not reach plex.tv or
> epg.provider.plex.tv. Everything Plex-specific below is implemented from the evidence listed
> in "Plex guide data: evidence" and is labelled experimental in the UI and the docs.

A **guide mirror** is a Tunarr channel whose schedule follows a real channel's guide, filled from
the user's own library. If AMC airs _The Walking Dead_ on Sunday at 9 PM, the mirror airs the
library's _The Walking Dead_ at 9 PM on Sunday.

## Goals

- Read listings from an XMLTV file (URL or upload, gzip or plain) or from Plex's guide data for a
  country and postal code.
- Match each listed title to a show or movie in the library, with a confidence the user can see,
  and let the user fix a wrong match or pick something for an unmatched title.
- Build a one-week time-slot schedule from the listings, saved through the normal slot save path
  with **Rebuild each cycle** on, so episodes keep moving forward week to week.
- Keep following the real channel: when the source refreshes, rebuild the mirror's schedule.

## Non-goals

- Airing a real channel's stream. A mirror only copies the timetable.
- Recording or downloading anything a listing names.
- A new scheduler. The mirror compiles to a `TimeSlotSchedule`.

## Terms

- **Guide source**: a configured listings provider (an XMLTV URL or file, or a Plex lineup).
- **Source channel**: one channel inside a guide source (`<channel>` in XMLTV).
- **Airing**: one listed programme on a source channel.
- **Mirror**: the link between a Tunarr channel and a source channel, plus the user's remaps,
  fallback and options.

## Data

Two Drizzle tables (migration `0057`):

| Table          | Columns                                                                                                                                                                                                                   |
| -------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `guide_source` | `uuid`, `name`, `config` (JSON, `GuideSourceConfigSchema`), `refresh_hours`, `last_refreshed_at`, `last_refresh_error`, `channel_count`, `created_at`, `updated_at`                                                       |
| `guide_mirror` | `uuid`, `channel_uuid` (FK channel, cascade), `source_uuid` (FK guide_source, cascade), `source_channel_id`, `source_channel_name`, `options` (JSON), `listed_show_uuid`, `last_synced_at`, `last_sync_error`, timestamps |

Listings are not stored in SQLite. They are cached under
`<databaseDirectory>/guide-sources/<sourceId>/`:

- `channels.json`: the source's channels.
- `programmes/<sha1(channelId)>.json`: one channel's airings, normalized to `GuideAiring`.

An XMLTV refresh streams the whole file once and writes every channel's file, so a 100 MB guide is
never held in memory as a DOM. A Plex refresh fetches the lineup's channel list, and airings only
for channels that a mirror follows or that a preview asks for (seven `grid` calls each).

## XMLTV parsing

- Parser: `fast-xml-parser`, already a direct server dependency (NFO parsing). `@iptv/xmltv` is
  also in the tree but parses the whole document at once and mis-reads a time without an offset
  (it slices the last five characters as the offset). No new dependency.
- Streaming: the file is read as a stream (gunzipped when it starts with `1f 8b`), and a small
  scanner cuts it into top-level `<channel>` and `<programme>` elements. Each element is parsed
  on its own. XMLTV never nests either element, so the cut is exact; comments, CDATA and the
  DOCTYPE are skipped.
- Times: `YYYYMMDDhhmmss ±hhmm`, with seconds or minutes optional and the offset optional (UTC
  when missing, per the DTD). The parser keeps the listed offset as well as the instant.
- `episode-num`: `xmltv_ns` (`season.episode.part`, zero-based, `/total` allowed) and `onscreen`
  (`S01E02`, `1x02`, `Season 1 Episode 2`). `xmltv_ns` wins when both are present.
- `category`, `date` (year), `previously-shown`, `new`, `sub-title`, `length` are read.

## Matching

`titleMatching.ts` is pure:

- Normalize: Unicode NFKD without marks, lower case, `&` → `and`, apostrophes dropped, other
  punctuation → space, a leading `the` dropped (not `a`/`an`, which start real titles), trailing
  `(2019)` and country tags (`(US)`, `(UK)`, …) removed and kept as hints.
- Shows: an exact normalized title is confidence 1.0; several candidates are ranked by a country
  tag both carry, then by year (the show must have started by the listing's `date`; the closest
  start wins, 0.95), then by episode count (0.9); the rest score 0.7. A close title (Levenshtein
  ratio ≥ 0.85) scores 0.6–0.85.
- Movies: an airing is a movie when a category says so (`Movie`, `Film`, `Feature Film`), Plex
  says `type: movie`, or no show matches and a movie does. Title plus a year within one scores
  1.0; a year further off 0.6 of that; no year 0.85 for the only movie of that title, 0.75 when
  there are several. Automatic matches below 0.6 are not used.
- An override from the user (per title, keyed by the normalized title) always wins, at 1.0.

## Building the schedule

`mirrorSlotBuilder.ts` is pure and takes resolved airings:

1. Each airing's start is mapped to the server's local week (the clock time slots use): weekday
   × 24 h + time of day, Sunday first, as `dayjs().startOf('week')` in `slotCycles.ts`.
   `timeBasis: 'listed'` keeps the wall-clock time the listing was written in instead.
2. A window can be shorter or longer than a week. For each weekday the date with the most listed
   time is kept. A weekday without listings, or a gap inside a day, is filled from the same hours
   on the nearest weekday of the same kind (weekday or weekend), then any day.
3. Each airing becomes a time slot at its offset; it lasts until the next slot starts. A gap
   with nothing to copy becomes a flex slot.
4. Targets:
   - Matched show: a `show` slot, order `next`. Every slot of the same show shares one link
     group (`continue`), so the show advances across all its airings in a week.
   - Listed episode: when the airing names a season and episode (or an episode title) the library
     has, and that episode fills more than half the slot, it is pinned. Pinned airings go into the
     mirror's **Listed airings** custom show, in week order, and their slots share one link group
     with order `next`; the k-th pinned slot of a week airs the k-th pinned item. A time slot
     cannot name one episode, so this is the only way the slot model expresses it. An episode that
     already airs earlier in the week is not pinned again.
   - Movie: pinned the same way. A movie airing with no match goes to the fallback.
   - Unmatched: the per-title override if set, else the mirror's fallback (a show, a smart
     collection, a custom show, or flex). The suggested fallback is a smart collection whose name
     or filter names the unmatched airings' most common category, else a show with that genre,
     else flex.
5. Schedule: `period: 'week'`, `padMs: 1` (no padding), `latenessMs: 15 min`,
   `flexPreference: 'end'`, `maxDays: 7`, overflow `0`.

The save goes through `SlotProgrammingSaver.save` (extracted from `POST /channels/:id/programming`
so both callers share the strict validation, the lineup lock and the first cycle build) with
`rebuildEachCycle: true` and a seed derived from the mirror id.

## Keep in sync

`GuideSourceRefreshTask` runs hourly. It refreshes each source whose `refresh_hours` has passed,
then resyncs every mirror of that source with `keepInSync` on. A resync rebuilds the slots from the
new listings, rewrites the listed-airings custom show and saves through the same path, under the
channel's lineup lock. A failure is stored on the mirror and shown in the UI; the old schedule
keeps playing.

## API (`server/src/api/guideMirrorApi.ts`)

| Method and path                                                | Does                                                      |
| -------------------------------------------------------------- | --------------------------------------------------------- |
| `GET /api/guide-sources`                                       | List sources                                              |
| `POST /api/guide-sources`                                      | Create (XMLTV URL or Plex lineup); refreshes at once      |
| `PUT /api/guide-sources/:id`                                   | Rename, change URL or refresh interval                    |
| `DELETE /api/guide-sources/:id`                                | Delete the source, its cache and its mirrors' links       |
| `POST /api/guide-sources/:id/upload`                           | Replace an XMLTV source's file (base64 body, gzip or not) |
| `POST /api/guide-sources/:id/refresh`                          | Refresh now                                               |
| `GET /api/guide-sources/:id/channels?q=`                       | Source channels, filtered by name or number               |
| `GET /api/guide-sources/plex/lineups`                          | Plex lineups for a media source, country and postal code  |
| `POST /api/guide-mirrors/preview`                              | Matches, confidence, unmatched titles and slots           |
| `POST /api/guide-mirrors`                                      | Create the channel and its mirror                         |
| `GET /api/guide-mirrors`, `GET /api/channels/:id/guide-mirror` | Read mirrors                                              |
| `PUT /api/guide-mirrors/:id`                                   | Update remaps, fallback and options, then resync          |
| `POST /api/guide-mirrors/:id/resync`                           | Resync now                                                |
| `DELETE /api/guide-mirrors/:id`                                | Unlink (the channel keeps its schedule)                   |

## Plex guide data: evidence

The session that built this could reach only GitHub (raw files and web pages); plex.tv, forums.plex.tv,
developer.plex.tv and epg.provider.plex.tv were all outside its network. Nothing here was sent to
Plex. What each call is based on:

1. **Lineups by postal code**: `GET {pms}/livetv/epg/countries/{country}/{epgId}/lineups?postalCode=…`
   on the user's own Plex Media Server, `epgId = tv.plex.providers.epg.cloud`.
   - The community OpenAPI spec of Plex Media Server, `LukeHagar/plex-api-spec`
     (`plex-api-spec.yaml`, operation `getCountriesLineups`): path, `country` "3 letter country
     code", `epgId` "The `providerIdentifier` of the provider", `postalCode` query, response
     `MediaContainer.Lineup[]` with `uuid`, `title`, `type`, `lineupType` (0 OTA, 1 cable, 2
     satellite, 3 IPTV, 4 virtual), `location`, `key`, `identifier`.
   - A Plex forum post quoted in search results shows the same path with
     `tv.plex.providers.epg.cloud` for an Australian postcode.
   - The lineup URI form `lineup://tv.plex.providers.epg.cloud/<id>#<title>` is quoted in
     `l984-451/Rivulet` PR #301; the spec's DVR example uses
     `lineup://tv.plex.providers.epg.onconnect/USA-HI51418-DEFAULT`.
2. **A lineup's channels**: `GET {pms}/livetv/epg/channels?lineup=<lineup uuid>`.
   - The same spec, operation `getChannels`: `lineup` query ("The URI describing the lineup"),
     response `MediaContainer.Channel[]` with `title`, `callSign`, `channelVcn`, `identifier`,
     `key`, `thumb`, `hd`, `language`.
3. **Airings for a channel and date**: `GET https://epg.provider.plex.tv/grid?channelGridKey=<key>&date=YYYY-MM-DD`
   with `X-Plex-Token`, `X-Plex-Provider-Version: 7.2` and `Accept: application/json`.
   - `iptv-org/epg`, `sites/plex.tv/plex.tv.config.js` and its test: the URL, the headers, and the
     response `MediaContainer.Metadata[]` with `type`, `title`, `grandparentTitle`, `parentIndex`
     (season), `index` (episode), `year`, `originallyAvailableAt`, `Genre[].tag`, and
     `Media[].beginsAt` / `endsAt` in Unix seconds. Its `__data__/content.json` is a real response
     (the test fixtures here are trimmed, re-typed copies of that shape).
   - That site reads Plex's own free channels (`lineups/plex/channels`, key `gridKey`). Whether a
     Gracenote lineup channel's grid key is its `identifier` (Rivulet calls it
     `channelIdentifier`, "used by the grid and tune endpoints") or a separate `gridKey` field is
     **not established**; the client sends `gridKey` when the channel has one and `identifier`
     otherwise, and reports a clear error when the grid answers 404.

Requests carry only the token and the parameters above. The token is sent as a header, never in a
URL, so it cannot reach a log line; `PlexRequestRedacter` already strips it from logged configs.

## Limitations

- A time slot cannot name an episode; pinning uses an ordered custom show and a link group, so a
  pinned item shorter than half its slot is not pinned, and a repeat of an episode already pinned
  that week plays the show's next episode.
- Slots last until the next slot starts. A library episode shorter than its listing leaves flex
  (or filler, if the user adds it) at the end of the slot, which is how a channel without ads looks.
- An episode longer than its listing runs over and the next slot starts late (up to 15 minutes);
  a slot reached later than that plays flex until the slot after it.
- Mirrors follow the server's time zone, like every time-slot schedule.
- The Plex source is experimental and unverified (above).
- Custom shows a mirror creates stay when the channel is deleted (they are ordinary playlists).

## Design issue draft

**Problem.** Users want channels that feel like real TV: a known channel's timetable, filled from
their own library, that keeps up with that channel's schedule.

**Approach.** Guide sources (XMLTV, experimental Plex) cached on disk; a pure matcher and slot
builder; mirrors saved through the existing slot save path with rebuild-each-cycle; an hourly
refresh task that resyncs mirrors.

**Rejected.** Writing lineups directly (bypasses validation and cycles); one custom show per airing
(clutters the playlist list and loops a single item); storing listings in SQLite (large, churns daily).

**PRs.** 1) types, parsers and matcher with tests; 2) DB, sources, refresh task; 3) mirrors and
API; 4) web flow and docs.
