# Copy a Cable Channel

Copy a Cable Channel builds a channel that follows a real channel's TV guide. Tunarr reads the channel's listings, finds each listed show or movie in your library, and makes a weekly [time-slot schedule](programming.md) that airs them at the listed times. Open it with the **COPY A CABLE CHANNEL** button on the Channels page.

## Guide sources

A guide source is where the listings come from. Add one from the first step of the flow.

### XMLTV

[XMLTV](https://wiki.xmltv.org/index.php/XMLTVFormat) is the common file format for TV listings. Give Tunarr a URL to fetch or upload a file. Both can be plain or gzipped (`.xml.gz`). Some places to get one:

- **Schedules Direct.** A paid listings service for North America. Its data reaches XMLTV through a grabber such as `tv_grab_zz_sdjson` (from the XMLTV project) or `tv_grab_zz_sdjson_sqlite`. Run the grabber on a schedule and point Tunarr at the file it writes, served over HTTP, or upload it.
- **iptv-org/epg.** A free, community project that grabs listings from many TV guide websites. Run its grabber for the channels you want, then use the `guide.xml` it writes.
- **Your provider or IPTV service.** Many publish an XMLTV URL next to their M3U playlist.

A URL source is fetched again every **Refresh every (hours)** (24 by default). An uploaded file changes only when you upload a new one.

Tunarr reads the channel list (`<channel>`: name, number, logo) and each `<programme>`: start and stop time with its UTC offset, title, episode title, `<episode-num>` in the `xmltv_ns` and `onscreen` forms (`S01E02`, `1x02`, `Season 1 Episode 2`), categories, year, and the new and previously-shown flags. A programme without a stop time ends when the next one starts. A time without an offset is read as UTC.

### Plex (experimental)

Plex's own guide, the one Plex Live TV uses, through one of your Plex media sources: pick the server, enter your country (three letters, such as `usa`) and postal code, find lineups, and pick yours.

!!! warning

    Plex does not document this service. Tunarr calls it the way Plex's apps appear to, with your Plex server's sign-in, but it could not be tested against Plex. It may return nothing or stop working. When it fails, the source shows the reason and the channel keeps its last schedule. XMLTV is the dependable choice.

A Plex source loads a week of listings for the channels you copy.

## Matching

Tunarr groups the listings by title and looks each title up in your library:

- Titles are compared after lowercasing, removing accents, punctuation and a leading "The", and reading "&" as "and". "The Walking Dead", "Walking Dead" and "walking dead!" are the same title. A trailing year or country, as in "Ghosts (US) (2021)", helps pick between shows of the same name.
- A show with one exact match is a full-confidence match. Two shows of the same title are told apart by a country tag both carry, else by the listing's year, else by which has more episodes, at lower confidence.
- A listing marked as a movie matches a movie by title and year. Without a year it is a weaker match.
- A close spelling ("The Walkng Dead") is a match below 90%. Anything less similar does not match.

The review step shows every title with how many times it airs and how sure the match is. Change what any title plays with its picker: another library match, a custom show, a smart collection, or flex. Your choice is kept and wins over the automatic match the next time the mirror rebuilds.

### Fallback

A title that is not in your library plays the mirror's **fallback**: flex by default, or a show, custom show or smart collection you pick. Tunarr suggests one from the categories of the unmatched listings, such as a smart collection named "Reality" when most of them are reality shows.

## The schedule

The mirror is a weekly time-slot schedule:

- Each listing becomes a slot at its weekday and time, and the slot lasts until the next listing.
- Every slot of one show is linked, so the show plays its episodes in order across the week instead of starting over in each slot.
- With **Air the listed episode when I have it** on (the default), a listing that names an episode you have (by season and episode number, or by episode title) plays that exact episode, and a listed movie plays that movie. Tunarr keeps these in a custom show named "<channel> · Listed airings" that the mirror manages.
- A day with no listings of its own copies the nearest similar day (a weekday from another weekday, a weekend day from the other weekend day). Gaps of five minutes or more inside a day are filled the same way, else become flex.
- **Times:** "Same moment, my time zone" airs a programme at the same instant as the listing, in the Tunarr server's time zone. "Same clock time as listed" keeps the listing's own clock time, so an 8 PM Eastern listing airs at 8 PM wherever the server is.

The channel is created with **Rebuild each cycle** on, so it builds a fresh week from the schedule as it goes.

## Keep in sync

With **Keep in sync** on (the default), the mirror rebuilds each time its source refreshes, so the channel follows schedule changes on the real channel. Each rebuild re-matches the listings, so a show you add to your library later is picked up. **Resync now** on the channel's page rebuilds at once from the cached listings, and **Edit matches** changes titles and the fallback after the channel exists.

If a rebuild fails, for example because the source returned no listings, the channel keeps its last schedule and its page shows the error.

**Stop copying** unlinks the channel. It keeps its schedule and becomes an ordinary slot channel. Deleting a guide source unlinks every channel that copies it.

## Limitations

- A mirror copies the shape of the week, not the guide minute by minute. The schedule repeats weekly; specials, sports and one-off events become whatever their title matches, or the fallback.
- A show airs back to back when a slot is long enough for two episodes, as in any time-slot schedule.
- Exact episodes play only when the listing names the episode and the library has it. Other airings continue the show in order.
- Listings outside a window from a day ago to 15 days ahead are ignored.
- Plex guide data is experimental and unverified (see above).
