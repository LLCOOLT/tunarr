# Seasonal Programming and Events

Time slot and random slot schedules have two more optional settings below **Rebuild each cycle**
in the slot editor: **Seasonal programming** and **Events**. Both decide what later cycles contain,
so both need **Rebuild each cycle**: the controls are disabled until it is on. Neither changes what
is airing now.

## Seasonal programming

Around a holiday, slots air their own holiday episodes and movies more often. The rest of the year,
holiday programs are held back, so a Christmas episode does not air in July.

### Holidays

These holidays are built in and on by default. Dates are in the server's time zone and include
both ends.

| Holiday            | In season                                                      |
| ------------------ | -------------------------------------------------------------- |
| Christmas          | December 1 to 26                                               |
| Halloween          | October 1 to 31                                                |
| Thanksgiving       | Monday to Sunday of the week of the 4th Thursday of November   |
| New Year's         | December 31 to January 1                                       |
| Valentine's Day    | February 7 to 14                                               |
| Easter             | The seven days before Easter Sunday, and Easter Sunday         |
| St. Patrick's Day  | March 17                                                       |
| Independence Day   | July 1 to 4                                                    |

Each holiday can be turned off, renamed, given its own dates or given extra keywords (the edit
button next to it). **Add holiday** adds your own, with a name, dates and keywords; dates may wrap
the year, such as December 28 to January 3.

### Which programs are holiday programs

A program belongs to a holiday when one of the holiday's keywords appears as a whole word or phrase
in:

- its title, summary, plot or tagline, or its show's title, or
- the labels, collections or genres of the program, its season or its show, as your media server
  reports them after a library scan.

So a "Christmas Movies" collection or a "Halloween" label works even when the titles say nothing.
Matching ignores case and punctuation, and plurals and possessives count ("Christmases" does not).
Some phrases are excluded on purpose: "Christmas Island", "Santa Monica", "Easter Island" and
"easter egg" do not make a program a holiday program. Matching is English only, and a summary that
only mentions a holiday counts.

### Settings

- **In-season share of airings** (25% by default). While a holiday is in season, that share of a
  slot's airings are holiday programs from the slot's own content: at 25%, every fourth airing. A
  slot with no holiday programs is unchanged. Holiday picks are extra airings: the slot's normal
  rotation still plays everything once per pass, in order for ordered slots.
- **Hold holiday programs back out of season** (on by default). Out of season, holiday programs are
  skipped. In an ordered show, the show moves on to the next episode; the skipped episode is saved
  and is the first holiday pick when its season comes. A slot whose content is all holiday programs
  (a "Christmas specials" playlist) is never held back, because it would have nothing left to air.
- Applies to show, smart collection and playlist slots, and to block events. Filler, flex and
  redirect slots are unchanged.

## Events

An event takes over the schedule for a while. The regular schedule plays around it, and shows it
interrupts continue where they left off afterwards. **Add event** opens the event editor.

| Kind               | Plays                                                                                                         |
| ------------------ | ------------------------------------------------------------------------------------------------------------- |
| Marathon           | One show in episode order, optionally one season. A weekly marathon continues from where the last one ended    |
| Block              | A smart collection, playlist or show, shuffled or in order, such as a Saturday Movie Night                    |
| New episode night  | Episodes of the schedule's shows added within the last days (7 by default), shows with the newest first       |
| Holiday marathon   | The schedule's programs about one holiday, shuffled. Only on days of that holiday                             |

- **When.** Weekly (one or more days at a time of day, for a length) or once (a start and end date
  and time). Weekly times stay at the same local time across daylight saving changes.
- **Start.** **On time** (the default): the programs before the event only fill the time up to it,
  with the slot's filler or flex in any gap, and the event only plays programs that end by its end.
  Nothing is cut short. **After the current program finishes**: a program airing when the event
  starts plays to its end, so the event starts late, and the event's last program may run past
  its end.
- **New episode nights** read new episodes from show slots and from the episodes in smart
  collection slots. With **Only episodes not yet watched in Plex**, episodes the Plex account has
  watched are skipped (read only, refreshed at most every 10 minutes). A new episode night airs
  each episode once. When there are none, or they run out, the regular schedule plays.
- **Overlaps.** When two events overlap, the one that starts first wins and the other starts when it
  ends.
- **An event with nothing to air** (an empty collection, no new episodes, no holiday programs) is
  skipped and the regular schedule plays.
- **In the guide.** With **Show the event's name as a guide category** on (the default), XMLTV adds
  the event's name as the first `<category>` of each program in it, and keeps program titles as
  they are. The guide API and `GET /api/channels/:id/native-playback` report `eventName`.
