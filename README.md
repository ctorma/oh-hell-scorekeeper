# Oh Hell Scorekeeper

A phone-first scorecard for the card game Oh Hell. One phone sits in the middle of the table and handles bids, tricks, the hook rule and running standings. Each game is saved after every tap.

It's a static site with no build step and no server. Everything is in `index.html`.

## What's here

| Path | What it is |
|---|---|
| `index.html` | The whole app: markup, styles and script |
| `sw.js` | Service worker for offline play. Bump `VERSION` when the cached files change |
| `manifest.webmanifest`, `icons/` | Lets phones install it to the home screen |
| `fonts/` | Bricolage Grotesque and Atkinson Hyperlegible, self-hosted so the app works offline (SIL Open Font License) |
| `media/` | The two how-to videos (rules, and using the app) and their thumbnails |
| `api/feedback.js` | Files player feedback as Trello cards |
| `vercel.json` | Cache headers |
| `tools/` | Scripts that made the icons and the video (not part of the site) |

## Run it locally

```bash
python3 -m http.server 8123
```

Then open http://localhost:8123. The service worker only registers over HTTPS, so offline mode only works on the deployed site.

## Deploying

Live at **https://ohhellscore.app**. The site is deployed on Vercel from this repository. Every push to `main` goes live automatically. No framework and no build command are needed.

## Where games are stored

Games live in the browser's local storage on each device. Nothing is sent to a server, and phones don't sync with each other. To move games between devices, use **Settings → Your games**: copy a backup (or save it as a file) on one device and restore it on the other. Restoring merges games, so it never deletes anything.

## Feedback and the Trello board

Players can send feedback at the end of every game (and anytime from Settings). `api/feedback.js` turns each note into a card at the top of the **Feedback inbox** list on the [Oh Hell Scorecard board](https://trello.com/b/gWeqCjf0/oh-hell-scorecard), labeled orange (family feedback), plus red when the rating is "Something went wrong". Each card includes the note, who it's from, the game's final scores, the device and the app version.

The function needs two environment variables in the Vercel project: `TRELLO_KEY` and `TRELLO_TOKEN`. If they're missing, or Trello or the network is down, the app keeps the note on the phone and resends it automatically later.

The same board tracks development: Backlog → Up next → In progress → Shipped.

## Rules engine (for online play)

`lib/rules.js` is the Oh Hell rules engine for the online game: dealing, which cards you may play, who wins a trick, bidding with the hook rule, and scoring. It's plain JavaScript with no dependencies, so the game server and the phones run the same file. Game state is plain JSON: the server keeps everything (cards, seed) and sends each player only `viewFor(state, seat)`, which hides other players' cards (and your own in the Blind hand).

Run the tests with:

```bash
cd lib && npm test
```

The tests cover each house ruling on jokers and play out full random games for 2 to 7 players, checking every rule along the way.

## Playing online

`play/index.html` is the online table, at `ohhellscore.app/play`. Someone taps **Play online** on the home screen and starts a game, which gives a 4-letter code and a link like `ohhellscore.app/play/KRPK`. Everyone else opens the link and types their name. The host (whoever started it) sets the seat order and first dealer, then deals. Each phone shows only its own cards, and in the Blind hand everyone else's card but your own. A phone that drops off rejoins on its own when it comes back. Once the game has started, a new phone can take back an empty seat by typing the same name. In the lobby a name can't be used twice, so a locked phone's seat can't go to someone else with the same name.

When a game ends, each phone saves it into the scorekeeper's History on that phone (same storage, same format), so the scorecard, stats and share picture work as they do for table games. The game-over screen links to it with `/?game=<id>`.

It shares `lib/rules.js` with the server. Run it locally with the game server (below) on port 8787 and the app on port 8123 (`python3 -m http.server 8123`). On `localhost` the page talks to the local server and uses `/play/?g=CODE` links.

## Game server (online play)

`online/` is the game server, a Cloudflare Worker at `https://oh-hell-online.ohhellscore.workers.dev`. Each game gets a 4-letter code and its own Durable Object (a tiny server that holds that one table). Phones connect over a WebSocket, send moves, and get back only their own view of the game. A game left alone for 3 days is deleted. Only the app's own web addresses may connect.

- `POST /api/games` makes a new game and returns its code
- `GET /api/games/CODE` says whether a game exists and who's seated
- `GET /api/games/CODE/ws?token=...` is the live connection

Run it on your computer, then play robot games against it:

```bash
cd online && npm install && npm run dev
```

```bash
cd online && npm test
```

Deploy (needs a Cloudflare API token with Workers edit rights in `CLOUDFLARE_API_TOKEN`):

```bash
cd online && npx wrangler deploy
```

## Rules the app enforces

- 17 hands: 1 to 7 cards, a 7-card No Trump hand, 7 back down to 1, another 7-card No Trump hand, then a 1-card Blind hand. The schedule is editable in Settings.
- Bidding starts left of the dealer, and the deal moves clockwise each hand.
- Hook rule: the dealer bids last and can't make the bids total the number of cards dealt.
- Made bid: 4 + bid. Missed bid: −4. All three numbers are editable in Settings.
- Jokers (on by default; Settings → Jokers in the deck): the deck has both jokers. If a joker is turned up for trump, that hand is played No Trump. Tap "Turned up a joker?" on the hand card and the app marks the hand No Trump, on the scorecard and in the share picture too. The app can't see the cards, so it shows the trick rules for the current hand as a reminder:
  - Trump hands: the jokers are the two highest trumps.
  - No Trump hands: a joker is the highest card of the suit led. Whoever leads a joker calls the suit.
  - In both: a second joker played in the same trick beats the first.

## Rebuilding the video

`tools/video` renders the explainer from real app screenshots, and `tools/voice` makes the voiceover and backing track. Needs Node with Playwright, ffmpeg, and Python with `kokoro-onnx`, `numpy` and `soundfile`.

1. `node tools/video/capture.js` captures app screens into `tools/video/shots/`.
2. Voice model: the Kokoro q8 weights (npm package `kokoro-q8-shards`, concatenate the six parts into `tools/voice/kokoro-q8.onnx`) and voices from the `kokoro-js` npm package, packed into `tools/voice/voices.bin` as an `.npz` of `(510, 1, 256)` float32 arrays. These are git-ignored.
3. `python tools/voice/say.py tools/voice/lines.json tools/voice/vo`, then `python tools/voice/mix.py` writes `durs.json` and `soundtrack.wav`.
4. `node tools/video/render.js full`, then `python3 tools/video/split.py`. That cuts the render into the two in-app videos, `media/how-to-play-rules.mp4` (the rules and jokers, for new players) and `media/how-to-use-the-app.mp4` (for whoever keeps score), and makes their thumbnails. If the lengths change, update `len` in `VIDEOS` in `index.html`.   `python3 tools/video/split.py app` rebuilds only the app video and leaves the rules video as it is.

The **How to host** video (`media/how-to-host.mp4`, for whoever hosts an online game) has its own files with `-host` in the name:

1. Serve the repo (`python3 -m http.server 8123`), then `node tools/video/capture-host.js`. It runs the real online page with scripted games from `lib/rules.js` standing in for the server, and saves screens to `tools/video/shots-host/`.
2. `python tools/voice/say.py tools/voice/lines-host.json tools/voice/vo-host`, then `SET=host python tools/voice/mix.py`.
3. `SET=host node tools/video/render.js full`, then `python3 tools/video/split.py host`. Update its `len` in `VIDEOS` in `index.html` and on the Play online start screen (`play/index.html`) if it changes.
