# Gomoku Studio · 五目

**English** · [简体中文](README.zh-CN.md)

[Play online](https://5849mog.github.io/gomoku-studio/) · [Compact board](https://5849mog.github.io/gomoku-studio/?view=simple) · [About & credits](https://5849mog.github.io/gomoku-studio/about.html) · [Match data](https://5849mog.github.io/gomoku-studio/report.html)

Gomoku Studio is an open-source Gomoku and Renju board for phones, tablets, and desktops. Play against Rapfi, share a board with someone next to you, or enter a game played elsewhere and analyze it in your browser. The web app is hosted on GitHub Pages and runs the engine locally by default.

## Play a game

Open the board and choose **对局设置** (Game settings) or **对局** (Game) in the compact view. Pick a rule and mode, then choose **开始新局** (Start a new game). The board asks which side starts when the rule requires it. The interactive board currently uses Simplified Chinese. This README and the About page are available in both languages.

| Rules | What changes |
| --- | --- |
| Freestyle Gomoku | Free opening and no forbidden moves |
| Free-opening Renju | Free opening with black's forbidden-move rules |
| RIF | A three-stone opening, color swap, and two fifth-move proposals |
| Taraguchi-10 | Keeping or swapping colors during the opening, with an option to propose ten fifth moves |

| Mode | Who plays |
| --- | --- |
| Play against AI | You play one side and Rapfi plays the other. AI can take over your side for a self-play match. |
| Same-device play | Two people share the board, including swaps, proposals, and selections. AI hints stay hidden. |
| Manual recording | Enter both sides of a game and request analysis when you need it. |
| AI-assisted external play | Enter your opponent's moves from another board. The engine plays your side after you hand it over. |

On touchscreens, tap an intersection to preview the move, then tap it again to place the stone. Choose **棋盘显示** (Board display) for the aiming magnifier, board rotation, coordinates, or tactical markers. Full and compact layouts share the same current game.

## Analysis, sharing, and offline play

- **Analysis.** Ask for ranked move suggestions, inspect estimated win probability, or follow a forced finish when the engine finds one. Automatic play offers fixed thinking times or an adaptive search budget.
- **Game links and files.** Share an in-progress game with a link that opens a preview before loading. The native JSON format retains opening decisions and proposals. Freestyle SGF carries the played stones. Export a board image or use a screenshot to set up a new position with manual correction.
- **Local storage.** Recent games and preferences live in the current browser. Export a backup from Recent games to keep a separate copy. After the app and engine finish caching, you can reload and play offline.
- **Optional desktop engine.** You can use Rapfi running on your own computer for search. See the [desktop engine guide in Chinese](remote/README.md).

The [match report](https://5849mog.github.io/gomoku-studio/report.html) compares 1-, 5-, and 10-second settings in complete, color-swapped self-play games. It identifies the opponents and sample sizes. The in-game probability is the engine's position estimate. The [raw game records](reports/real-games-latest.json) contain the moves and timings behind the report.

## Moving from the old address

The published board now lives at `/gomoku-studio/`. Open it in the same browser and profile to recover games and settings from `/ai/`. A game already played at the new address takes priority, and the apps merge recent games up to the existing 50-game limit. You can [download a backup from the old address](https://5849mog.github.io/ai/backup.html) to recover any additional games. Old bookmarks and shared positions continue through the compatibility pages.

## Develop locally

Use Node.js 24 LTS. GitHub Pages serves the static files in this repository. npm is used for local development and verification.

```sh
git clone https://github.com/5849mog/gomoku-studio.git gomoku-studio
cd gomoku-studio
npm ci
npm run dev
```

Open [localhost:4186/__source__/](http://127.0.0.1:4186/__source__/). Source mode loads editable modules directly and disables offline service-worker registration. Refresh after editing; no obfuscation build is needed. The server supplies cross-origin isolation for threaded WASM; use `npm run dev -- --plain` to omit those headers. Run `npm run dev:protected` to test the actual protected bundles and offline behavior at [localhost:4187](http://127.0.0.1:4187/). The default ports give the two modes separate browser storage; overriding both to the same port can share some preferences.

| Area | Start here |
| --- | --- |
| Game UI and state | [index.html](index.html), [opening-app.js](opening-app.js) |
| Rules and formal openings | [opening-session.js](opening-session.js), [opening-flow.js](opening-flow.js), [renju-rules.js](renju-rules.js) |
| Board rendering and preferences | [board-view.js](board-view.js), [board-preferences.js](board-preferences.js) |
| Engine and model assets | [engine.js](engine.js), [engine.worker.js](engine.worker.js), [engine/](engine/) |
| Offline updates and release notes | [sw.js](sw.js), [app-release.js](app-release.js), [content/feed.json](content/feed.json) |
| Tests and published evidence | [tests/](tests/), [scripts/](scripts/), [reports/](reports/) |

Run `npm run sync:pages` after editing `index.html` and commit the generated `renju.html`. That compatibility route keeps its own default rule. For About changes, update the English and Simplified Chinese pages together, preserving their shared section links.

The published pages load the checked-in `*.bundle.js` bundles. For a release, update `APP_VERSION` in `app-release.js` and the newest `content/feed.json` entry, then run `npm run prepare:release`. It synchronizes the service-worker release and cache generation, regenerates the legacy page, bundles, hashes and exclusion list, and checks reproducibility. Review and commit the source and generated changes together. `npm run test:protected` exercises the published bundles with the real engine and offline cache (set `CHROME_PATH` if needed). The main bundle and engine worker include debugger interference; opening developer tools can pause the application. Obfuscation raises the effort needed to inspect the running site, but this public repository still exposes its source and browser-delivered code can always be analyzed.

`npm run audit:release` reports bundle sizes, common identifier signatures and source-map references. It runs locally, is included in release preparation, and does not monitor visitors or guarantee resistance to reverse engineering.

The protected build also generates `_config.yml`, which excludes unbundled root JavaScript and development/test folders from the Jekyll site. `scripts/verify-published.js _site` checks that exclusion together with the shell and engine assets. This limits what the website serves; the public GitHub repository still provides the source.

The main app and engine worker use two independent string-processing layers, indirect decoder calls and decoy code whose local results are discarded. Selected opening and remote-transport modules also have their own independently generated string tables. The generated HTML checks entry scripts with SHA-384 Subresource Integrity, and the service worker verifies its cached scripts and engine worker before activating a new shell. A failed check leaves the previous shell and saved games in place. These checks assume the HTML and service worker remain trustworthy; a person controlling their browser can change or bypass them. The decoys do not collect data or modify user files.

The obfuscation seed is derived from each bundled output so builds remain reproducible and changes to runtime code generally change identifiers. It is public, not a cryptographic secret, and does not prevent automated analysis. A debugger owner can skip or remove the breakpoint hooks, so a breakpoint-count test checks functionality only. Never put credentials, private signing keys, or privileged authorization decisions in browser-delivered code. The wordmark's public derivation material hides its contours from casual inspection; its signature can check the fetched file's integrity only while the verifier and public key remain trustworthy.

```sh
npm run check
npm test
npx playwright install chromium
npm run test:navigation
npm run test:opening-dock
npm run test:upgrade
```

Set `CHROME_PATH` to use an existing Chromium installation. The upgrade test accepts `GOMOKU_UPGRADE_FROM` to start from a specific commit. For an app release, update the app and service worker versions, bump the shell cache generation, and add the entry to `content/feed.json`. For a release-notes-only change, update the feed and increment its revision.

The [Chinese documentation](README.zh-CN.md) also covers the engine API, reproducible engine builds, and benchmark commands. Bug reports are welcome in [Issues](https://github.com/5849mog/gomoku-studio/issues). Include the browser, the selected rules and mode, and the steps needed to see the problem.

The browser fetches `content/wordmark.wm`. It requires a valid ECDSA P-256 signature from the public key pinned in `wordmark-trust.js` before AES-GCM decryption and Canvas rendering. When a newer signed copy is stored locally, the browser keeps it over older responses. The encryption material is public. The signature protects the outline file as long as the page's verification code and pinned key are trusted.

To publish a new outline, install Python FontTools and sign offline with `node scripts/build-wordmark.js <private-key.pem> <revision>`. Use a higher revision and keep the signing key outside this repository. The first production signature used a temporary key that was discarded. For the next update, generate an EC P-256 key you control and run the same command with `--rotate` before the key path. Commit the new trust anchor and payload together, and bump the app shell version to distribute the new public key. Future updates signed by that key need only the new payload.

## License

The application and Rapfi are available under GPL-3.0-or-later. The network weights use CC0-1.0, and the bundled Noto Serif SC subset uses SIL OFL 1.1. See [LICENSE](LICENSE) and [third-party notices](THIRD_PARTY.md) for the corresponding sources and build details.
