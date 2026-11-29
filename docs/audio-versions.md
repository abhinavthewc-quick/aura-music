# Preprocessed song versions

Aura can play **Original**, **Bass boosted**, or **Bass + reverb** from files
already processed outside the app. The Version selector appears in the desktop
player bar and the mobile/full player for catalogue tracks.

The three waveform buttons select Original, Bass boosted, or Bass + reverb with
one tap. A sliding mark follows the selected sound. The desktop bar and full
player stay synchronized, and arrow keys, Home, End and Space work with the
radio-group control. Unavailable renditions are disabled.

The choice is remembered on this device (`auraAudioVersion_v1`). Selecting a
catalogue song starts its audio stream immediately; only the selected rendition
is then prepared into a temporary playback buffer, and any other one is prepared
the moment the listener actually asks for it. Every prepared lane runs on the
same Web Audio clock at the same elapsed position.
A warm switch changes complementary gains over 120 ms; it does not pause,
reload, seek the native transport, create another listen, or fetch the file again.
The files are already processed; browser decoding is ordinary audio playback.

## Streaming encodes

Alongside the bass renditions the bucket carries one **streaming encode per
song**: AAC-LC in an MP4 container (`+faststart`, 44.1 kHz stereo, 128 kbps,
normalised to −14 LUFS, soft-limited to −1 dBFS when the gain would push the
peak over). The player prefers it over the Opus original because it starts
faster, costs roughly a third less data, and decodes in Safari — which cannot
decode Ogg Opus at all. The original remains the fallback and the download.

Encoded in CI by [`scripts/build-streams.mjs`](../scripts/build-streams.mjs),
which for each song writes `stream/<key>.m4a` and re-encodes both renditions to
`versions/<key>/<mode>.m4a` at the same settings. Measured on the first songs
to ship: the streaming encode is about a quarter smaller than the Opus original
(3.7 MB against 5.1 MB), and a rendition is 2.8 MB against 6.5 MB for the
320 kbps MP3 it replaces — a 57 % saving per variant switch, with no audible
change on catalogue material.

Nothing here is required for a song to play: if the index is missing, stale or
unreachable, `/api/versions` and `/api/catalog` answer exactly as D1 does and
the original streams as before.

### The published index

D1 says *which* renditions exist and are ready. The encoder says *where the
current bytes live*, and it can only do that through the bucket: CI holds the
bucket token and no database credentials. `catalog/streams.json` is that
contract — one small object, uploaded after the audio it describes.

```json
{
  "v": 1,
  "updatedAt": 1795884705,
  "tracks": {
    "video:dQw4w9WgXcQ": {
      "stream": {"path": "stream/dQw4w9WgXcQ.m4a", "revision": "b016…-1795884705",
                 "duration": 162.07, "loudness": -14, "peak": -1},
      "bass": {"path": "versions/dQw4w9WgXcQ/bass.m4a", "revision": "697f…-1795884587",
               "duration": 162.07, "loudness": -14, "peak": -1}
    }
  }
}
```

Rules the reader enforces (`functions/lib/stream-index.ts`):

- Only `video:<11-char id>` and `id:hf:<path>` refs are accepted.
- Paths must be `stream/<key>.m4a` or `versions/<key>/<mode>.m4a`; revisions are
  the file's sha256 plus its upload time, so they cannot collide with a
  replaced file.
- A rendition entry may not cross into `stream/` or vice versa, and a malformed
  index is ignored whole — never half-applied.
- The overlay can only *move* renditions the registry already publishes; it
  cannot invent one. New songs therefore need their D1 rows first.
- The catalogue spends the overlay only on files the bucket listing actually
  contains, so an index that outruns an upload cannot advertise a dead URL.

`/api/versions` merges the overlay into its D1 payload; `/api/catalog` does the
same while compiling. Because the revision travels with the bytes, the audio
endpoint pins `stream/` and `versions/` responses to the published revision:
they become `immutable` for a day and populate the edge cache, so a repeat
listen is served from the same datacenter instead of the archive.

Deleting `catalog/streams.json` reverts every client to the pre-encode paths
with no deploy and no migration.

### Running the encoder

```bash
HF_TOKEN=$(hf auth token --quiet) node scripts/build-streams.mjs --limit 20 --concurrency 3
```

| Flag | Meaning |
| --- | --- |
| `--limit N` | Encode at most N new songs (`0` = all). |
| `--only a,b` | Restrict to specific video ids. |
| `--force` | Re-encode songs the index already covers. |
| `--batch N` | Uploads per index update (default 20). |
| `--concurrency N` | Parallel ffmpeg jobs (default 3). |

It is incremental: a rerun resumes from whatever the index already covers, and
each batch verifies every object with a HEAD before it rewrites the index.

The first full pass ran from a temporary `workflow_dispatch` job in CI, which
encoded all 493 catalogue songs (about 85 minutes at three lanes) and published
the index after every 20 tracks. That workflow has been removed now that the
library is covered; new arrivals are picked up by the same command locally, or
by re-adding a workflow that runs it with `HF_TOKEN` and `HF_BUCKET_ID`.

## Loudness matching

The encoder normalises every stream and rendition to −14 LUFS and publishes the
measured figure next to the file, so levels are already aligned before anything
is played: a variant switch needs no correction, and in particular the player no
longer downloads a song's original just to measure it.

For renditions that predate the encoder — or arrive without a published
figure — the deck falls back to measuring. Prepared renditions used to ship
quieter than their own song's original: the render chain added a large
low-frequency gain, then scaled the entire render down so its decoded peak fit
under −1 dBFS, and that linear attenuation took the untouched mid and high
content down with the bass (measured −8.5 LU on average across the catalogue,
worst case ~12 LU). Without correction, switching from Bass to Original made the
song jump louder and the listener reach for the system volume.

While such a song's renditions decode, the player measures each one with the
ITU-R BS.1770-4 algorithm (K-weighting, 400 ms blocks, absolute and relative
gates) and lifts it to the measured loudness of the same song's original. The
original itself is only measured, never altered — per-song anchoring is what
keeps level relationships between songs intact. Corrections are clamped to
±15 dB, corrections under 0.5 dB are skipped, and boosted passages pass through
a soft-knee shaper that holds peaks at the −1 dBFS ceiling instead of clipping.

The result is inaudible as processing: switching variants keeps the perceived
level within ±0.5 LU of the original, verified on real catalogue material and
by an automated test that plays a −10 dB rendition through the real output
chain.

The sound the listener has chosen is the first thing heard. A remembered
rendition starts its download when the song loads, and if the first note is
pressed before it is in memory the transport starts silently rather than
playing the original and swapping it out; the chosen sound fades in from the
song's own start. That wait is bounded at 900 ms — beyond it the original simply
plays, which is the pre-existing behaviour. If a requested sound is still
loading later in a song, the current sound continues until it is ready. The
newest selection wins, including while paused. Play/Pause, seeks,
volume, repeat and queue advancement retain the canonical original transport.
Radio, local files, YouTube and listening rooms retain their existing sources.
The version lanes share the existing Muffle output filter.

Only the current song has prepared buffers. Selecting another song, YouTube,
Radio or a Room aborts pending preparations and releases its old buffers and
playback nodes. Preparing full versions uses additional bandwidth and decoded
memory; the original native stream can overlap its background fetch. There is
no persistent audio download, and the whole library is not preloaded. Each
preparation tries the edge proxy and direct Hugging Face independently. A failed
alternate leaves the current sound available, and selecting it again retries.
Browsers without Web Audio retain Original playback.

## Database and archive

Cloudflare D1 now records version paths, readiness, recipes and processing jobs.
The listener reads `/api/versions`; only ready renditions of active originals
are selectable, and the bucket index above may move their bytes to the AAC
encodes. The legacy `versions.json` fallback has been retired; the
listener, worker and importer use D1 for version records. An unavailable
registry leaves original playback available.

```text
originals/Artist - Song [abcdefghijk].opus
covers/Artist - Song [abcdefghijk].webp
versions/abcdefghijk/bass.m4a
versions/abcdefghijk/bass-reverb.m4a
stream/abcdefghijk.m4a
catalog/streams.json
manifest.json
```

Original song identities remain stable when storage paths move. Processed files
are attachments, excluded from the listener and admin libraries — `versions/`
and `stream/` are filtered out of every catalogue build, so an encode can never
appear as a second song. Old stream
URLs resolve through the proxy after the migration.

See [Mac audio processing](audio-processing.md) for the installed **manual**
worker, configuration, D1 schema, upload/retry lifecycle, one-time migration and
verification commands. It downloads only eligible originals, uses the existing
aubatch tool and saved presets, uploads with `hf buckets sync`, and marks files
ready only after upload verification. There is no background login service.
