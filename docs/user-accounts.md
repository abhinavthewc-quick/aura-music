# User accounts and cloud sync

Cloud accounts are **optional**. The app still works fully as a guest: the
catalogue is public and likes, playlists, settings, local files and history stay
in `localStorage`/IndexedDB. Signing in lifts that browser data into the shared
D1 database and keeps subsequent changes in sync across devices. The model is
**cloud-authoritative**: after an account exists, the server copy wins
conflicts; a device that loses a race pulls and applies the server state rather
than overwriting it.

This replaces the earlier "no user database" design constraint. The shared
catalogue and the browser cache are unchanged; only personal data has a server
home.

## Enabling it

1. Apply `migrations/004_user_accounts.sql` to `aura-audio-versions` (it reuses
   the existing `VERSION_DB` Pages binding — no new binding):
   `npx wrangler d1 migrations apply aura-audio-versions --remote`.
2. Set `USER_SESSION_SECRET` (≥32 random characters) in Production/Preview.
   Without it `/api/user` returns 503 and sign-in remains device-local.
3. Redeploy. See [deployment](deployment.md#cloud-account-database) and
   [configuration](configuration.md#2-cloudflare-pages-environment).

## Data model

### D1 tables

| Table | Purpose |
| --- | --- |
| `users` | `id` (`usr_<32 hex>`), unique `email`, `display_name`, `picture`, unique `google_sub`, `password_salt`/`password_hash` (hex PBKDF2-SHA256, 150k iterations, 16-byte salt), timestamps. A row has Google or password credentials (or both after linking). |
| `user_data` | One versioned JSON document per user: `revision`, `payload`, `updated_at`. |
| `user_history` | Append-only `track_ref`, `snapshot`, `played_at`, pruned to 5,000 rows per user. Play counts are derived from it, not stored twice. |

No Google ID token, raw password, or site session token is stored. Passwords
are hashed server-side with Web Crypto; Workers forbid runtime WASM, so
`libsodium` is not used here.

### Sync payload (version 1)

```json
{
  "version": 1,
  "playlists": {"version": 2, "revision": 3, "playlists": []},
  "likes": [],
  "recentlyPlayed": [],
  "addedTracks": [],
  "settings": {"autoplayNext": true, "rememberVolume": true, "reduceMotion": false},
  "playCounts": {},
  "audioVersion": "original",
  "ambientEffect": [],
  "sidebarCollapsed": "0",
  "profiles": {},
  "userName": "Listener"
}
```

Every key is optional. The server drops unknown keys, caps arrays (200
playlists, 2,000 tracks each, 5,000 likes/added tracks, 10 recent items) and
rejects payloads over 16 MiB. Playlist snapshots keep the same durable
`video:`/`id:` references and strict validation as the local store. Audio
blobs and credentials are never synced: local file rows keep their metadata and
must still be restored from the device.

### Browser keys

`auraUserSession_v1` holds the server-issued session
(`{userId, email, displayName, picture, token, exp}`); `auraUserSync_v1` caches
the last applied `revision`, timestamp and payload hash. Credentials are bearer
tokens in `localStorage` — XSS can read them, and there is no HttpOnly cookie
because the site is static.

## Sign-in and account creation

| Flow | Behaviour |
| --- | --- |
| Google | After browser verification, `loginGoogle` sends the raw ID token to `/api/user`; the Function verifies it again against Google's JWKS and upserts by `google_sub`, linking to an existing email when needed. |
| Email + password | `register` creates a cloud account with the same 6-character minimum as the existing local fallback; `loginLocal` verifies the stored PBKDF2 hash in constant time. |
| Device-local migration | Existing `auraLocalAccounts_v1` hashes are **base64**, not the server's hex format. On the next local sign-in the plaintext password (already in the form) is used to register/login the cloud account. No password reset is required. A cloud outage never blocks the local login. |
| Session | `u1.<userId>.<exp>.<hmac>` HMAC-SHA256 bearer token, 7 days. Rotating `USER_SESSION_SECRET` signs out every account; local data is not deleted. |
| Sign out | Clears both the site session and `auraUserSession_v1`. Nothing is deleted from D1; use `deleteAccount` for that. |

The site session (`auraSession_v2`) and admin allow-list are unchanged: a cloud
account does not grant admin access.

## `/api/user`

`POST /api/user` with a JSON body. All actions except `register`, `loginLocal`
and `loginGoogle` require `Authorization: Bearer <u1 token>` and return 401
without it. Responses are `no-store`.

| Action | Body | Result |
| --- | --- | --- |
| `register` | `email`, `password`, `displayName` | New account + token. 409 on duplicate email. |
| `loginLocal` | `email`, `password` | Token + public profile. 401 on mismatch. |
| `loginGoogle` | `idToken` | Verified Google identity, account + token. |
| `me` | — | Public profile, `data` (`payload`, `revision`, `hasData`, `updatedAt`), history count. |
| `pull` | — | Current server document. |
| `push` | `revision`, `payload` | Atomically bumps revision. On a stale revision returns 409 with the authoritative server document. |
| `recordPlay` | `trackRef`, `snapshot`, `playedAt` | Appends one history row; best-effort from the client. |
| `history` | `limit`, `before` | Recent plays (newest first) plus play counts derived from those rows. |
| `updateProfile` | `displayName` and/or `picture` | Updated public profile. |
| `deleteAccount` | — | Deletes all history, data and the user row. |

The Function keeps a small per-isolate login/register throttle (12 attempts per
5 minutes per IP). That is not a distributed rate limit: configure a Cloudflare
WAF/rate-limit rule for `/api/user` as well.

## Sync algorithm

`src/core/user-sync.ts` owns the client side:

1. **First sign-in** (`me.data.hasData === false`): collect the browser's
   existing playlists/likes/settings/recent/added/counts/preferences into a
   version-1 payload and `push` it at revision 0. This is the one migration that
   writes local data upward.
2. **Returning sign-in / reload**: `pull` and apply the server payload with the
   strict local parsers, then dispatch `aura:library-changed`.
3. **Local edits**: `storage` events on synced keys, page hide and the return
   of `online` schedule a debounced `push` with the last known revision.
4. **Conflict**: a 409 means the client pulls and applies the server copy.
   Local library data is replaced; a corrupt or unsupported payload is rejected
   without mutating storage.
5. **Offline**: all account calls fail soft. The local cache keeps working, and
   the next successful sync reconciles it.

In-memory settings are read at boot, so a change made on another device may need
a reload before every surface updates. Playlists and library lists react to
`aura:library-changed` without reloading audio.

## Privacy and limitations

- This is a personal deployment, not a multi-tenant product. Accounts gate
  personal data only; there is no following, public profile or sharing unless a
  future feature adds it.
- Server-side storage increases what a breach would expose: email, display name,
  optional avatar URL, a password hash and listening history. Use a strong,
  unique password; Google sign-in stores no password at all.
- No CSP and no HttpOnly cookies: an XSS on the origin can read the bearer token.
  Adding a CSP remains the highest-value hardening item.
- History rows are capped, but there is no per-user storage quota beyond the
  payload limits; D1 usage should be monitored.
- `deleteAccount` is immediate and irreversible. Export playlists first if you
  want a copy.

## Verification

```bash
npm run typecheck
npm run lint
npm run test:unit       # user-auth.spec.ts + user-api.spec.ts use in-memory D1
npm run build
```

The unit suite applies the real migration to an in-memory SQLite database and
calls the handler directly with a fake `env`; it never needs a deployed Worker
or real credentials.
