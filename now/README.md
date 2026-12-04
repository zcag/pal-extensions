# Now playing

What plays on every device your **Now server** hears from, in pal, each the
same way: Spotify on any device, YouTube on the TV or in a browser, your
phone's players, a web player of your own. The server is
[Wisp](https://github.com/zcag/wisp)'s Now playing today; the extension
talks only to its Now API (`/api/v1/player*` and `/api/v1/lyrics`, Wisp's
`docs/MEDIA.md`), the part meant to become a service of its own, so moving
to that service is a new address under Settings and nothing else.

## Setup

Settings › Extensions › Now playing:

- **Now server**: the server's address, as you open it in a browser.
- **Token**: a token from Wisp's Accounts › Agent tokens. *App of yours*
  controls every player as you would; *Read + send* controls only the
  players whose account lets agents act; *Read only* shows and controls
  nothing.

## What it gives

- **Bar item `now/playing`**: the lyric line playing, changed on time,
  whatever device it plays on; the track and artist when it has no synced
  lyrics (or with the item's **Lyrics** setting off). Paused, the track is
  muted and off the strip (the `paused` rule); nothing playing hides it.
  The popover is the Now Playing view in a compact layout, ticking while it
  is up: `space` play or pause, `cmd+right` / `cmd+left` next or previous,
  `left` / `right` seek 10 s, `cmd+c` the line playing.
- **Now Playing** (`now-now-playing`), a view: the cover, a ticking
  progress bar, where it plays and its volume, and the synced lyrics around
  the line playing, moving up as the song goes on; unsynced lyrics scroll
  with the position. It is the view Spotify's lyrics are drawn with. The keys
  are the transport the player takes, nothing it does not: `space`,
  `cmd+right` / `cmd+left`, `left` / `right`, `up` / `down` volume, `s`
  shuffle, `r` repeat, `d` the next player (⌘K names them all), `cmd+c`,
  `cmd+o` the track in its player, `f` lrclib's search when no lyrics were
  found. From pal's Now Playing (the `media` extension), `cmd+l` on a system
  player (Music, a browser) opens this view on it: the track and position
  from the system, the lyrics from the server's lookup.
- **The root's Now row**: the session on, Enter its view, `cmd+enter` play
  or pause.
- **The `player` control** (`docs/design/controls.md`): media's Now
  Playing lists it, runs its transport, and leaves the bar to this item.
  pal holds one player per extension, so it is the server's first session
  (the playing ones come first).

Lyrics come from the server: a player's own, its LRCLIB lookup, or lyrics
you set there (Wisp's `PUT /api/v1/lyrics`), which show at once.

## With the Spotify extension

Spotify sessions are shown like any other. The Spotify extension keeps its
search, library, queue and devices; while this item shows the song Spotify
is playing, Spotify's own item and Now row step aside (this player names
Spotify's as the same playback, `same: ["ext:spotify"]`), and media lists
it once. Without this extension, or with this item off the strips, Spotify's
are as they were. Spotify's **Lyrics from** can ask this server first too.

## Live

The extension follows the server's live view (`/api/v1/player/live`,
server-sent events, the whole view on every change), so a track, a pause or
lyrics found reach the bar at once; positions move along by the clock
between views. A wake or a network change reconnects it.
