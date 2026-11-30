# Configuration

There are three configuration surfaces:

1. **Compile-time constants** in `src/core/config.ts` (public, shipped to the browser).
2. **Cloudflare Pages environment variables** (server-side secrets for `/api/admin`, `/api/audio`, `/api/bot`, and `/api/rooms`).
3. **GitHub repository secrets** (consumed by the upload/manage workflows).

Plus a few values that are currently hard-coded in more than one place — those
are listed explicitly because a fork must update each copy.

## 1. Site constants (`src/core/config.ts`)

| Constant | Current value | Purpose |
| --- | --- | --- |
| `GOOGLE_CLIENT_ID` | `563051437889-…apps.googleusercontent.com` | Google OAuth Web client used by GIS and verified server-side. |
| `ADMIN_EMAILS` | two Gmail addresses | Client-side hint for the admin gate; the server has its own copy. |

### Google OAuth setup

1. Google Cloud Console → APIs & Services → Credentials → Create credentials →
   OAuth client ID → **Web application**.
2. Authorized JavaScript origins:
   - `https://aura-music-01g.pages.dev`
   - `http://localhost:5173`
   - any custom domain you deploy to.
3. Copy the client ID into **both**:
   - `GOOGLE_CLIENT_ID` in `src/core/config.ts`
   - `GOOGLE_CLIENT_ID` in the Pages environment (for `/api/admin` verification).
4. Update the admin allow-list in **both**:
   - `ADMIN_EMAILS` in `src/core/config.ts`
   - `ALLOWED_EMAILS` in `functions/api/admin.ts`

## 2. Cloudflare Pages environment

Set these in **Pages → your project → Settings → Environment variables** for
Production (and Preview if used):

| Variable | Required | Consumed by | Purpose |
| --- | --- | --- | --- |
| `GH_TOKEN` | ✅ | `functions/api/admin.ts` | GitHub token with `actions:write`, `secrets:write`, `contents:write` on this repo. Also keys the HMAC fallback sessions. |
| `GOOGLE_CLIENT_ID` | ✅ | `/api/admin`, `/api/user` | Audience check for Google ID tokens, including cloud-account sign-in. |
| `USER_SESSION_SECRET` | ✅ for cloud accounts | `/api/user` | High-entropy (>=32 chars) HMAC key for `u1.*` account sessions. Rotating it signs out every cloud account; no default exists in source. |
| `ADMIN_PASSWORD` | optional | `/api/admin` | Enables the email/password admin login. If unset, only Google sign-in works. |
| `HF_TOKEN` | for bucket mutations | `/api/admin` | Hugging Face token for rename/delete/cover/manifest actions. |
| `HF_BUCKET_ID` | for bucket mutations / custom archive | `/api/admin`, `/api/audio` | e.g. `Angelrider/sonora`; must match the client bucket. `/api/audio` uses its public default if unset. |
| `VERSION_WORKER_TOKEN` | for the Mac processor | `/api/versions` | High-entropy secret matching the private Mac token file. Public version reads do not require it. |
| `OCI_NAMESPACE` | optional hot cache, all five OCI fields together | `/api/audio` | OCI object-storage namespace, not a URL. |
| `OCI_BUCKET_NAME` | optional hot cache | `/api/audio` | Dedicated cache bucket; never mix it with valuable or unrelated storage. |
| `OCI_REGION` | optional hot cache | `/api/audio` | OCI region identifier. |
| `OCI_ACCESS_KEY` | optional hot cache | `/api/audio` | Server-only S3-compatible access key, restricted to the dedicated cache bucket. |
| `OCI_SECRET_KEY` | optional hot cache | `/api/audio` | Server-only S3-compatible secret key; no source fallback exists. |
| `AUDIO_ADMIN_TOKEN` | optional diagnostics | `/api/audio?action=status` | High-entropy bearer token for private, non-cacheable aggregate diagnostics. Without it the route returns 404. |
| `ROOMS_WORKER_URL` | for rooms | `functions/api/rooms.ts` | Public URL of `rooms-worker`, e.g. `https://aura-rooms.<sub>.workers.dev`. Without it `/api/rooms` returns 503. |
| `BOT_WORKER_URL` | for the Discord tab | `functions/api/bot.ts` | Base URL of the Aura Farmer Worker, e.g. `https://aura-farmer.<sub>.workers.dev`. |
| `BOT_ADMIN_TOKEN` | for the Discord tab | `functions/api/bot.ts` | Shared secret the Worker expects on `/v1/admin` (the Worker's `BOT_ADMIN_TOKEN`). |
| `BOT_SERVICE_TOKEN` | for Discord dispatch | `/api/admin` | Shared secret the Worker presents on `/api/admin`, limited to `search`, `expand`, `dispatch`, `runs`, `runJobs`, and `libraryIds`. Must match the Worker's `AURA_SERVICE_TOKEN`. |

The `VERSION_DB` D1 binding points to `aura-audio-versions`; the existing
`ARTIST_DB` binding is independent. Cloud accounts live in the **same** D1
database (`migrations/004_user_accounts.sql` adds `users`, `user_data` and
`user_history`) and reuse the `VERSION_DB` binding — no new binding is needed.
See [audio processing](audio-processing.md) for the schema, manual Mac command
and safe Pages configuration updates, and [user accounts](user-accounts.md) for
the account contract.

Without `USER_SESSION_SECRET`, `/api/user` returns 503 and sign-in stays
device-local. The browser never receives this secret; account tokens are bearer
credentials in `localStorage`, so treat XSS as a session compromise.

`GH_TOKEN` must not be exposed to the browser. The admin panel never receives
it: it sends either a Google ID token or a `v1.<exp>.<hmac>` session token, and
the function performs GitHub/HF calls itself.

### Optional audio hot cache

All five OCI variables must be present and valid together. Missing, partial,
blank, or malformed OCI configuration makes **zero OCI requests or writes**;
`/api/audio` continues streaming the public Hugging Face archive instead. This
is a disabled optional cache, not permission to use old embedded credentials.
Do not put OCI keys or `AUDIO_ADMIN_TOKEN` in `src/`, a `VITE_*` variable, the
browser, a query string, or a committed `.dev.vars` file.

The endpoint supports GET, HEAD, and one valid byte range. File-key segments are
RFC 3986 encoded so Unicode, `+`, `%`, `?`, `#`, and `&` remain part of a track
name rather than altering the outbound URL. Invalid paths/ranges fail locally.
Archive errors are sanitized; a missing track remains 404 and an unsatisfiable
range remains 416. Responses force the validated audio MIME type and `nosniff`
rather than serving an upstream HTML label on the application's origin.

Diagnostics require `Authorization: Bearer <AUDIO_ADMIN_TOKEN>`. Unauthenticated
requests return the same 404 regardless of cache configuration. Authenticated
responses contain aggregate counts/bytes, not track keys or credentials, and use
`Cache-Control: private, no-store`. Do not paste a real token into terminal
history or issue a live status request merely to test this implementation; the
unit suite mocks every upstream call.

Cache uploads require the host's `waitUntil` lifetime, serialize maintenance
within one Worker isolate, and refuse oversized/truncated audio or failed
capacity checks. The target of 30 audio objects is **best effort across
isolates**, not a global distributed quota. Unknown-length responses stop reading
at 25 MiB. Configure storage quotas/alerts and a dedicated bucket for any strict
infrastructure budget.

**Infrastructure action required:** revoke/rotate the OCI customer secret key
that appeared in historical source, set a replacement in both Production and
Preview environments, and review bucket/IAM activity. Deleting defaults from
this checkout does not revoke a deployed key or erase Git history. No remote
rotation or deployment is performed by the remediation code.

## 3. GitHub Actions secrets

Repository → Settings → Secrets and variables → Actions:

| Secret | Used by | Notes |
| --- | --- | --- |
| `HF_TOKEN` | upload/manage workflows, optionally admin | Hugging Face write token. |
| `HF_BUCKET_ID` | upload/manage workflows | Bucket id, e.g. `Angelrider/sonora`. |
| `YOUTUBE_COOKIES` | upload workflow | Netscape `cookies.txt` for age-restricted/members-only videos. Editable from the admin panel (encrypted via GitHub's public key). |
| `GH_TOKEN` | optional chain step | If present, used for dispatching the next batch. Otherwise the workflow uses the repository `GITHUB_TOKEN` with `actions: write`. |

`YOUTUBE_COOKIES` is the only secret the admin panel may write
(`setSecret`/`deleteSecret` in `/api/admin`). `HF_TOKEN`/`HF_BUCKET_ID` must be
set as Pages environment variables for the admin bucket actions; they are not
managed from the panel.

The `BOT_*` variables connect the Discord tab to the separate
[`AURA-FARMER`](https://github.com/angel2rider/AURA-FARMER) repository. They are
optional: without them the rest of the panel works and the Discord tab shows a
configuration error. The Worker's `AURA_SERVICE_TOKEN` and the Pages
`BOT_SERVICE_TOKEN` must be the same value; `BOT_ADMIN_TOKEN` is a different
secret shared only between Pages and the Worker.

## 4. Hard-coded values that must stay in sync

A fork/rename needs to touch these together:

| Value | Locations |
| --- | --- |
| Bucket id `Angelrider/sonora` | `src/core/catalog.ts` (`HF_BUCKET_ID`), `functions/api/admin.ts` (`HF_BUCKET`), plus `HF_BUCKET_ID` env/secret. |
| Site URL `https://aura-music-01g.pages.dev` | `vite.config.js` dev proxy, `premid` metadata/`presence.ts`, docs examples. |
| Google client id | `src/core/config.ts`, Pages env. |
| Admin allow-list | `src/core/config.ts`, `functions/api/admin.ts`. |
| Repo `abhinavthewc-quick/aura-music` | `functions/api/admin.ts` (`REPO`), admin dispatch targets, workflows. |
| PreMiD activity app id `1566089897905758259` | `premid/websites/A/Aura Music/presence.ts` only. |

## 5. Local development configuration

### Vite proxy

`vite.config.js` proxies:

| Path | Target | Why |
| --- | --- | --- |
| `/api/admin` | `https://aura-music-01g.pages.dev` | Test admin against the deployed Function so local Pages env secrets are reused. |
| `/api/rooms` | `http://localhost:8799` (override with `ROOMS_DEV_URL`) | Local rooms worker. |

```bash
# use a different rooms worker port
ROOMS_DEV_URL=http://localhost:8800 npm run dev
```

### Local-only settings

Stored in the browser, not in the repo:

| Key | Purpose |
| --- | --- |
| `auraTheme` | `light` or `dark`; applied before first paint. |
| `auraSettings_v1` | Autoplay, volume memory, and reduced-motion preference. |
| `auraVolume` | Last volume (when remember-volume is on). |
| `auraPlaylists` | Version-2 browser-local playlist store with durable track references; see [data model](data-model.md#playlists-and-export-files). |

## 6. Custom domain checklist

1. Add the domain to Cloudflare Pages (Custom domains) and DNS; wait for the
   certificate.
2. Update the Google OAuth **authorized origins**.
3. Update `SITE_URL`, `metadata.json` `url`/`regExp`/`logo`/`thumbnail`, and the
   `premid` README links.
4. Update `vite.config.js`’s `/api/admin` proxy target (dev convenience only).
5. If the domain changes, re-check `ALLOWED_EMAILS`/`GOOGLE_CLIENT_ID` are
   unchanged and that `ROOMS_WORKER_URL` is still reachable.
6. Redeploy the site; the bucket/worker do not need changes unless their URLs
   are embedded in code (they are not, apart from the bucket id).

## 7. Runtime APIs that need no configuration

These are public/keyless and are called directly from the browser:

- `https://huggingface.co` — catalogue tree, manifest, and cover bytes. Catalogue
  audio normally starts through `/api/audio`, with a direct HF fallback.
- `https://de1.api.radio-browser.info` — radio directory.
- `https://www.youtube.com/oembed` and the official IFrame API — metadata and
  playback for supported legacy/deep-linked YouTube tracks.
- Google Fonts and Font Awesome CDN — UI assets; Google Identity Services for
  sign-in.
- Lyrics provider endpoints used by the active lyrics module.

Listener search is library-only; there is no public podcast search or online
acquisition/provider fan-out. Ingestion remains the separate Discord/admin
pipeline. The Telepathy prototype is quarantined under `experiments/telepathy/`;
its API files are **not** under `functions/` and are not deployed by Pages.

If a network blocks any of them, the corresponding feature degrades with a toast
or an empty result; the rest of the app keeps working.

## 8. Validation before shipping

```bash
npm run typecheck
npm run lint
npm test
npm run build
```

Then verify on the deployed URL:

- `/` loads and the catalogue paints.
- `/admin` shows the gate and Google sign-in works.
- `/rooms` creates/joins a room (worker configured).
- `/api/rooms` returns a JSON error rather than a timeout if `ROOMS_WORKER_URL`
  is missing.
- PreMiD activity shows the current track (see [presence](presence.md)).
