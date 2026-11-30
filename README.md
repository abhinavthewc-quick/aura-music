<p align="center">
  <img src="public/aura-logo.png" width="96" height="96" alt="Aura Music logo">
</p>

<h1 align="center">Aura Music</h1>

<p align="center">
  A personal, local-first music player for the web — your own library, live radio,
  synchronized listening rooms and a Discord status that follows what you play.
</p>

<p align="center">
  <a href="https://aura-music-01g.pages.dev">Live app</a> ·
  <a href="docs/README.md">Documentation</a> ·
  <a href="premid/README.md">PreMiD activity</a>
</p>

<p align="center">
  <img src="docs/assets/home-desktop.webp" alt="Aura Music home screen showing quick access tiles, soundscape card and Aura Picks">
</p>

## What it is

Aura Music is a single-page music app built with plain TypeScript and Vite. It
does not run a streaming service: the library is a public
[Hugging Face storage bucket](https://huggingface.co/buckets/Angelrider/sonora)
maintained by a small admin pipeline. Personal data starts in your browser, and
optional cloud accounts can back it up to the project's D1 database for
cross-device sync and listening history. Guest use still works with no account.

- **Your library** — tracks and cover art streamed from the bucket, with album,
  year and duration metadata from `manifest.json`.
- **Library search** — filters the Aura catalogue by title, artist, album,
  film, favourites, and recent plays. It never mixes preview tracks from other
  services into the library. Local files is an actual filter; search does not
  promise podcasts or a new acquisition service. Result rows use a scoped button
  reset so they stay transparent and aligned with the dark theme.
- **Local audio** — import device files into IndexedDB with filename-based
  title/artist metadata; Restore reconnects a missing blob without losing its
  playlist identity. This is personal audio, not shared-catalogue acquisition.
- **Cloud accounts** — optional Google or email/password accounts stored in D1,
  with cloud-authoritative cross-device sync of playlists, likes, settings and
  listening history. See [user accounts](docs/user-accounts.md).
- **Playlists** — ordered local collections with scoped transport, missing-track
  recovery, pointer/keyboard reorder, and versioned JSON export/import. Sharing
  transfers an importable file, not a misleading public/private cloud link.
  Strict validation/recovery protects saved data; Web Locks or short IndexedDB
  transaction locks coordinate cross-tab writes.
- **Player** — one collection/queue/history domain for Next/Previous, shuffle,
  off/all/one repeat, natural end and media keys; HTML audio and the official
  YouTube iframe remain playback backends inside that domain. The full-screen
  Now Playing view uses a deep-red record-sleeve design with large cover art and
  title, a sound-mode dropdown, prominent transport controls and Lyrics / Related
  / Up next actions. It adapts from phones to the desktop queue panel.
- **Direct boot** — signed-in visitors go straight to Home. There is no intro
  splash and no unstyled flash: the Home shell, skeleton rails and first-paint
  CSS ship in the document, and the catalogue fills the rails in place. Guests
  still see only the sign-in screen.
- **Likes** — favourites stay local to the browser, survive a full localStorage
  by falling back to a compact record, and keep every heart surface in sync.
  A fixed broken-heart icon and guarded DOM lookups avoid broken states.
- **Live radio** — thousands of stations via radio-browser.info plus custom
  stream URLs.
- **Listen Together** — synchronized rooms over WebSocket + a Cloudflare
  Durable Object, with clock sync, shared queue and chat.
- **Discord presence** — a companion [PreMiD activity](premid/README.md) shows
  the current track, artist, cover art and progress, with a deep link back to
  the exact song.
- **Archive streaming** — catalogue audio starts immediately through
  `/api/audio` using progressive HTTP Range requests, with direct Hugging Face
  fallback. The Worker uses revision-aware cache keys, promotes range misses into
  a bounded full-body edge warm, and reads OCI/HF through short timeouts so later
  listeners are served from the local edge. OCI hot caching is optional, uses
  server environment credentials only, and exposes private aggregate diagnostics.
- **Song versions** — switch between Original, Bass boosted, and Bass + reverb
  from preprocessed catalogue files, keeping the song's identity and timestamp.
  The selected sound is the one that streams and downloads: other variants are
  fetched only when you choose them. Loudness matching runs in a Web Worker rather
  than blocking playback, and processed variants use compensated gain with peak
  limiting. See [preprocessed versions](docs/audio-versions.md) for bucket
  preparation.
- **Canonical design** — true black, graphite surfaces and restrained brass
  across the app; artwork supplies the player color instead of competing
  glass/gradient themes. The full-screen player is the one deliberate exception:
  a deep red sleeve frames the artwork while the controls stay quiet and legible.
- **Submission pipeline** — AURA FARMER accepts YouTube links in Discord, while
  the private admin panel moderates the queue and GitHub Actions downloads,
  tags, uploads, and updates `manifest.json`.

## Stack

| Layer | Technology |
| --- | --- |
| UI | Vanilla TypeScript, hand-written CSS (no framework) |
| Build | Vite 7, multi-page (`index.html`, `admin.html`, `rooms.html`) |
| Hosting | Cloudflare Pages + Pages Functions |
| Rooms backend | Cloudflare Workers + Durable Objects (SQLite) |
| Library storage | Hugging Face storage bucket |
| Upload pipeline | GitHub Actions, `yt-dlp`, ffmpeg, `mutagen`, `huggingface_hub` |
| Auth | Google Identity Services + local PBKDF2 fallback |
| User database | Cloudflare D1 (`aura-audio-versions`, `VERSION_DB`) |
| Audio | HTMLAudioElement Range streaming, Web Audio crossfade deck, loudness Web Worker |
| Presence | PreMiD v2 activity (Discord OAuth `activities.write`) |

## Quick start

Requirements: Node.js 20 LTS or newer (Vite 7 works best on 20.19+/22.12+), npm,
and a modern browser.

```bash
git clone https://github.com/abhinavthewc-quick/aura-music.git
cd aura-music
npm install
npm run dev
```

Open <http://localhost:5173>. The library, library search, playlists, and radio
work with no provider keys. Rooms need the worker running locally — see
[development](docs/development.md#rooms).

### Scripts

| Command | What it does |
| --- | --- |
| `npm run dev` | Vite dev server on `:5173` |
| `npm run build` | Production build into `dist/` |
| `npm run preview` | Preview the built site |
| `npm run typecheck` | `tsc --noEmit` |
| `npm run lint` | Zero-dependency project lint ([`scripts/lint.mjs`](scripts/lint.mjs)) |
| `npm test` | Playwright domain/security tests and isolated browser regressions |
| `npm run test:unit` / `npm run test:e2e` | Focused frontend subsets |
| `bash experiments/telepathy/run-tests.sh -q` | Optional isolated/offline Python research tests after `.venv` setup |

## Repository map

```text
aura-music/
├── index.html            # main app shell + first-paint markup
├── admin.html            # library/download admin panel
├── rooms.html            # Listen Together page
├── src/
│   ├── main.ts           # app entry
│   ├── app.ts            # boot, catalogue, global error/online states
│   ├── expose.ts         # exposes inline-handler functions on globalThis
│   ├── core/             # config, state, catalogue, auth, cloud accounts, presence, DOM utils
│   ├── features/         # player, queue, library, search, radio, home, ambience…
│   ├── ui/               # orb, login, navigation, mini player, a11y
│   ├── workers/          # loudness measurement/matching Web Worker
│   ├── rooms/            # room client, referee, sync, Web Audio engine
│   ├── admin/            # admin panel logic
│   └── styles/           # inlined critical + app-chunk CSS, one cascade order
├── functions/api/        # Pages: /api/admin, /api/audio, /api/bot, /api/rooms, /api/user
├── functions/lib/        # server-only OCI signing/cache + account auth helpers
├── migrations/           # D1 schemas, incl. 004_user_accounts.sql
├── lib/                  # sealed-box helper for GitHub secret encryption
├── rooms-worker/         # Cloudflare Worker + Durable Object for rooms
├── scripts/              # manifest/tagging Python + project lint
├── premid/               # PreMiD activity source and setup guide
├── public/               # stable assets (logo, thumbnail)
├── tests/                # pure-domain/security and browser regressions
├── experiments/telepathy/# quarantined research service (not bundled/deployed)
└── docs/                 # this documentation
```

## Documentation

Start at the [documentation index](docs/README.md).

| Guide | Read it when you want to… |
| --- | --- |
| [Architecture](docs/architecture.md) | understand how the modules, data and playback paths fit together |
| [Features](docs/features.md) | see everything the app can do and how each flow behaves |
| [Configuration](docs/configuration.md) | set up Google auth, keys, Pages env vars and secrets |
| [Development](docs/development.md) | run the app, rooms worker, tests and debug tools |
| [Deployment](docs/deployment.md) | ship the site, functions, worker and upload pipeline |
| [Data model](docs/data-model.md) | understand tracks, bucket layout, manifests and storage keys |
| [Listen Together](docs/rooms.md) | work on the real-time rooms, sync and protocol |
| [Discord presence](docs/presence.md) | understand the presence contract and the PreMiD activity |
| [Admin panel](docs/admin.md) | queue, download and curate the library |
| [Admin API](docs/admin-api.md) | call or extend `/api/admin` |
| [Security](docs/security.md) | review auth, secrets, XSS handling and privacy |
| [Remediation](docs/remediation.md) | review the scoped playback/playlist/design changes, verification gate, and remaining owner infrastructure actions |
| [Troubleshooting](docs/troubleshooting.md) | diagnose a broken deploy, playback or room |
| [Contributing](docs/contributing.md) | make a safe change and ship it |
| [User accounts](docs/user-accounts.md) | enable cloud accounts, cloud-authoritative sync and listening history |

## Deployment at a glance

- **Site** — build with `npm run build`, publish `dist/` on Cloudflare Pages;
  `functions/` supplies the archive, admin, bot, rooms and account endpoints.
  Experimental Telepathy endpoints are deliberately outside that deployment directory.
- **Accounts** — apply `migrations/004_user_accounts.sql` to `aura-audio-versions`
  and set `USER_SESSION_SECRET` before cloud sign-in works; see
  [user accounts](docs/user-accounts.md).
- **Rooms** — deploy `rooms-worker/` with Wrangler, then point the Pages
  environment variable `ROOMS_WORKER_URL` at it.
- **Uploads** — the admin panel dispatches the `upload-music.yml` GitHub Action,
  which pushes files to the bucket and chains batches of 25.
- **Presence** — copy `premid/websites/A/Aura Music` into the PreMiD Activities
  repo and load it in developer mode. See [premid/README.md](premid/README.md).

Detailed steps, env vars and verification checklists live in
[deployment](docs/deployment.md).

## Screenshots

Captured from the current production build with a seeded test library.

| Desktop library | Settings | Mobile home |
| --- | --- | --- |
| <img src="docs/assets/library-desktop.webp" width="420" alt="Library with transparent track rows and favourite controls"> | <img src="docs/assets/settings-desktop.webp" width="420" alt="Settings dialog"> | <img src="docs/assets/home-mobile.webp" width="200" alt="Mobile home with search and quick picks"> |

| Now playing — desktop | Now playing — mobile |
| --- | --- |
| <img src="docs/assets/now-playing-desktop.webp" width="620" alt="Desktop Now Playing view with red record sleeve, transport controls and lyrics panel"> | <img src="docs/assets/now-playing-mobile.webp" width="260" alt="Mobile Now Playing view with red artwork and sound-mode controls"> |

## Project status

This is a personal project, not a multi-tenant product. Optional cloud accounts
store personal data in the owner's D1 database; signing in does not grant admin
access, which remains a separate allow-list. The library bucket and the Pages
deployment are configured for one owner; a fork needs its own bucket, Google
client ID, D1 migration, Pages env vars (including `USER_SESSION_SECRET`) and
worker URL. An application-wide license is not declared; bundled third-party
code and the project-local design skill retain their own notices. The unused
React wrapper was removed, and the licensed vanilla loader renderer is no longer
used at boot now that the app goes straight to Home.

The [Telepathy experiment](experiments/telepathy/README.md) is kept only for
research, with explicit packaging, pinned tested dependencies and **14 passing
offline Python tests** in a CPython 3.12 virtual environment. It is not imported
by the listener app or deployed by Pages.

**Owner infrastructure action remains:** revoke/rotate the OCI customer key
that appeared in historical source, set new environment-only values in
Production/Preview, and review IAM/storage activity. Removing defaults locally
neither revokes a remote credential nor deploys the changes; see
[security](docs/security.md#audio-cache-security).

Useful references:

- [Mac audio processing](docs/audio-processing.md) — manual aubatch worker,
  Cloudflare D1 version registry, clean HF layout and resumable uploads.
- [YOUTUBE_SEARCH_IMPL_GUIDE.md](YOUTUBE_SEARCH_IMPL_GUIDE.md) — the InnerTube
  search notes behind the admin search endpoint.
- [premid/README.md](premid/README.md) — the Discord activity setup in detail.
