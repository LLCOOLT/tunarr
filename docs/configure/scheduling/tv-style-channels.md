# TV-Style Channels

Tunarr can keep every channel feeling like broadcast TV: the guide keeps moving, shows continue
from episode to episode, and new episodes and movies from your library reach the channel without
you rebuilding it. The **Make channels TV-style automatically** setting does this for channels
you already have. It is on by default.

## What happens when the server starts

With the setting on, Tunarr looks at every channel each time it starts and changes a channel at
most once.

### Slot channels

A channel that uses [Time Slots](time-slots.md) or the [Slot Editor](random-slots.md) gets
**Rebuild each cycle** turned on, exactly as if you had saved its schedule with the switch on.
Tunarr gives it a schedule seed if it had none, builds its first cycles, and records that it did.
If you turn **Rebuild each cycle** off afterwards, Tunarr leaves it off.

### Channels programmed as a list

A channel programmed by hand, as a fixed list of programs that loops, becomes a rebuilding
random-slot schedule made from what the list already plays:

| In the list                                  | In the new schedule                                                               |
| -------------------------------------------- | --------------------------------------------------------------------------------- |
| Episodes of a show                           | One show slot per show, in episode order                                          |
| Programs added from a custom show (playlist) | One slot for that custom show, in its order                                       |
| Movies and other standalone programs         | A new custom show named "_channel_ — Movies" (or "— Movies & Specials"), shuffled |
| Flex                                         | Nothing. The schedule fills gaps with flex as usual                               |
| Redirects                                    | Nothing. Tunarr logs how many it left out                                         |
| Filler placed by hand                        | Nothing. The channel's filler lists still apply                                   |

- **The mix stays the same.** Each slot's weight is set so it gets about the same share of airtime
  it had in the list.
- **Shows continue where the list was.** Each show and custom show picks up after the episode of it
  that last aired before the conversion.
- **Each cycle is one day.** New episodes and movies in your library appear from the next day on.
- **Channel settings stay.** Offline screen, filler lists, transcoding and every other channel
  property are unchanged.
- **Left alone:** on-demand channels, and channels with nothing to convert (an empty list, or one
  with only flex and redirects).

Before converting, Tunarr saves the whole original list in
`<data directory>/backups/list-lineups/`.

## Undo a conversion

Open the channel's **Programming** page. A converted channel shows a notice with a **Restore the
original program list** button. Restoring puts back the exact list, start time and programs the
channel had, replaces the schedule Tunarr made, and marks the channel so it is never converted
again. A program deleted from your library since then airs as flex of the same length.

The custom show Tunarr created for the movies is kept. Delete it from **Custom Shows** if you don't
want it.

The same restore is available as `POST /api/channels/:id/restore-list-lineup`.

## Turn it off

Uncheck **Settings > General > Channels > Make channels TV-style automatically**. Channels Tunarr
already changed stay as they are; use the restore above for a list, or turn **Rebuild each cycle**
off in the slot editor for a slot channel.

!!! note

    While the setting is on, a list channel you create later is converted the next time the server
    starts. Restore it once to keep it as a list.
