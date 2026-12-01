# Wisp

Every inbox you keep in **[Wisp](https://github.com/zcag/wisp)** from pal:
WhatsApp, Gmail, Slack, Telegram, SMS, Instagram, LinkedIn and X in one list,
a conversation to read and answer, Wisp's To do and Done on a key, search
across every account, one bar item that counts unread per network, and what
Wisp's players play with the synced lyrics following the song.

Wisp is a self-hosted inbox server: it keeps the connections to each network
and their read state, sorts conversations into its own views (Inbox, To do,
All) and sections (People, Work, Groups, Feed, Paper), and has an
integration API this extension speaks (`/api/v1`, Wisp's `docs/API.md`).
Nothing is kept here: read, unread, To do and Done are Wisp's, so they match
its web page and its phone app.

## Setup

1. In Wisp, Accounts › Agent tokens: make a token with the scope **App of
   yours**. Such a token acts as you, like Wisp's own page: it sends and
   marks read on every account whose policy lets you send. A **Read + send**
   token works too, but acts as an agent: it only sends and marks read on
   accounts that let agents act.
2. Under Settings › Extensions › Wisp, set **Wisp server** (the address you
   open in a browser) and **Token**.

A server behind a private CA (Caddy's `tls internal`) works when this machine
trusts that CA, as a browser would.

## Palettes

**Inbox** (`wisp-inbox`): one of Wisp's views with every account in it. The
Inbox (unread, and To dos whose day came) is under Wisp's sections, a due To
do first; To do and All are filters. A row is the picture, the
title, the last line ("You:" before yours), the unread count in the network's
colour, a To do's state and
date, and the time. The pane is the latest messages. Enter opens the
conversation; Tab types a message that `cmd+shift+r` sends. `cmd+enter` marks
read (unread on a read one, where the network keeps an unread mark: Gmail,
WhatsApp, Telegram), `cmd+t` To do (clears one), `cmd+shift+t` To do tomorrow
at 9, `cmd+shift+w` waiting on them (a To do again in three days unless they
answer), `cmd+e` Done (archives, on the network too where it has an archive),
`cmd+o` opens it in Wisp. Each of those runs over marked rows too.

**Conversations** (`wisp-conversations`): every recent conversation on every
account, newest first, among the rows pal's root search ranks first, so a
name typed anywhere reaches the chat. The same keys as the Inbox.

**New Message** (`wisp-new`): Wisp's people, everyone you have talked with on
any network, found as you type. Enter on a person with one conversation opens
it; otherwise a form asks which account to write from (the conversations you
already have first, then the addresses a new one can start on) and the
message, sends it (a new conversation through Wisp's compose) and opens it.

**Conversation** (`wisp-conversation`): one conversation to read and answer,
opened at its newest message: the messages by day, theirs on the left and
yours on the right, each sender named in a group, photos inline, other
attachments as a line (a click opens the message in Wisp), reactions, a
mail's subject. The search row is the message field: type and Enter sends,
through Wisp's outbox (its undo delay applies). Opening it marks it read, as
in Wisp (the **Opening reads** setting turns that off). New messages arrive
as they come. `cmd+[` loads older ones.

Where Wisp has a model, its summary of the conversation is a card on top
(saying when newer messages came after it), `cmd+shift+s` asks for a fresh
one, and `cmd+shift+d` asks for a suggested reply, which fills the message
field when it is ready to edit or send. A voice message shows its words once
transcribed; a click on one without them asks for them. `cmd+up` and
`cmd+down` move a cursor over the messages; `cmd+r` replies to the one under
it (a line over the field says to whom, `cmd+backspace` or Escape stops),
`cmd+shift+e` reacts to it.

**Search Wisp** (`wisp-search`): Wisp's own search over every account, with
its language: words as prefixes, `"phrases"`, `-word`, `from:`, `in:slack`,
`is:unread`, `has:attachment`, `before:`, `after:7d`. Enter opens the
conversation, `cmd+o` opens Wisp at that message.

**Wisp Accounts** (`wisp-accounts`): each account with its state and unread,
the ones that need attention (degraded, disconnected, waiting on setup)
first. Enter opens the account in Wisp.

## The bar item

**Inbox** (`wisp/inbox`): a run per network with something unread, its mark and
the count in the bar's own ink, and the To dos
that are due. A person you gave a badge in Wisp (on their page) has their own
count, under their network's logo with the badge on its corner (the badge alone when they wrote on several), and that count leaves the network's own: one per person, or one for them
all, as Wisp's Settings › Notifications › Badges says. It counts even where
the account or the conversation does not count unread. The names, brand colours and logos come from Wisp
(`/api/v1/networks`: each connector's brand mark, or Wisp's line drawing), so
a network Wisp gains shows up with its logo and nothing here changes; a server
before that endpoint gets the font's glyphs. On the macOS menu bar the logos
make each network a status item of its own (no capsule there). A click on a
network opens the popover on its tab; the badge and To do counts open it on All.
Hidden while nothing is unread, from a badged person or due (its `quiet` rule). Its settings:
**Look**, Mono (the default), Capsule (the same on a faint capsule), Colour
(each logo and count in its network's colours) or Glyphs (the font's marks); count **per network** (two Gmail
accounts are one), **per account**, or **one count** (after the Wisp glyph);
**Every account** counts the accounts Wisp leaves out of its total.

The popover is the whole Inbox: one row of chips over the rows (All, then
each network with something unread; past six the rest fold into a `+N`
chip that steps through them and are listed in the actions; `1` all, `2` to
`9` each network, Tab cycles), then Unread,
the To dos that are due (a badged person's rows wear the badge after the
name), and the read conversations a line each (the first
four; `a` shows the rest, up to 40 rows in all, past which `p` opens the
Inbox palette), and a line per account that needs attention. Enter opens the conversation in the
popover, Space previews it, `r` replies in a field, `m` marks read (or
unread), `t` To do, `l` tomorrow, `e` Done, `w` Wisp, `p` the Inbox palette;
`m`, `t`, `l`, `e` and `w` run over marked rows.

The states `wisp/unread`, `wisp/todo`,
`wisp/badged` and `wisp/trouble` are published with every render, for a rule or a state of
your own.

## Now Playing

Wisp hears from players: a web player of your own, a phone's media
sessions, a streaming account (Wisp's `/api/v1/player`). What they play
reaches pal in three places:

- **pal's Now Playing** (the `media` extension) lists it next to the
  system's players, as the `player` control (`docs/design/controls.md`):
  play, pause, skip and seek through Wisp, where that player takes them.
  pal holds one player per extension, so the one listed is Wisp's first
  (the playing ones come first). **Spotify's own sessions are left to the
  Spotify extension while it is on and signed in** (its `spotify/signed_in`
  state): it has the Web API's controls, search, queue and devices, and the
  same playback twice would be noise. Signed out or not installed, Wisp's
  Spotify sessions are listed like any other.
- **Now Playing** (`wisp-now-playing`), a view: the cover, a ticking
  progress bar, the device and its volume, and the synced lyrics around the
  line playing, moving up as the song goes on; unsynced lyrics scroll with
  the position. It is the same view Spotify's lyrics are drawn with. The
  keys are the transport the player takes, nothing it does not: `space`
  play or pause, `cmd+right` / `cmd+left` next or previous, `left` /
  `right` seek 10 s, `up` / `down` volume, `s` shuffle, `r` repeat, `d` the
  next player (⌘K names them all), `cmd+c` the line playing, `cmd+o` the
  track in its player, `f` lrclib's search when no lyrics were found.
  While it is open it is pushed every second, and Wisp's `player.changed`
  on the event stream reads the players again at once (a lyrics lookup
  still running is followed by another one when it is done).
  From pal's Now Playing, `cmd+l` on a system player (Music, a browser)
  opens this view on it: the track and position from the system, the
  lyrics from Wisp's lookup (`/api/v1/lyrics`, its LRCLIB matcher and its
  cache), play, pause and skip through the system as before.
- **Lyric line** (bar item `wisp/lyrics`): the line playing on Wisp's first
  player, changed on time, the track and artist when it has no synced
  lyrics, hidden while nothing plays. Its popover is the Now Playing view in
  a compact layout. It is **off the strips until you give it a target**
  (Settings › Bar).

Spotify's lyrics can come from Wisp too: the Spotify extension's **Lyrics
from** setting.

## Links

- `pal://wisp/open?conversation=<id or words of its title>` opens it; bare,
  the Inbox.
- `pal://wisp/search?q=<query>` opens Search with the query.
- `pal://wisp/send?conversation=<…>&text=<…>` sends a message.
- `pal://wisp/new?to=<words of a name>` opens New Message with them typed.

## Live

The extension follows Wisp's event stream (`/api/v1/events`): a new message,
a change in the unread total or a To do coming back redraws the bar and any
open conversation at once; a player changing reads the players again. The bar's own two-minute render is the safety
net; a wake or a network change reconnects the stream.
