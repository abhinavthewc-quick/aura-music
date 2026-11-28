import { expect, test } from '@playwright/test';
// @ts-ignore - plain ESM script, no declarations
import { TARGET_LUFS, encodeArgs, loudnessGain, parseArgs, parseLoudness, streamKey } from '../../scripts/build-streams.mjs';

/* The encoder runs unattended over the whole library, so its arithmetic is
   tested here rather than discovered on a 500-track run. */

const SUMMARY = `[Parsed_ebur128_0 @ 0x1] Summary:

  Integrated loudness:
    I:         -21.7 LUFS
    Threshold: -31.9 LUFS

  Loudness range:
    LRA:         5.4 LU
    Threshold: -41.9 LUFS
    LRA low:   -27.4 LUFS
    LRA high:  -22.0 LUFS

  True peak:
    Peak:      -3.2 dBFS
`;

test('reads the integrated loudness and true peak from ebur128', () => {
  expect(parseLoudness(SUMMARY)).toEqual({lufs: -21.7, peak: -3.2});
  expect(parseLoudness('')).toBeNull();
  expect(parseLoudness('I: not a number')).toBeNull();
  // The last summary wins when ffmpeg prints one per input.
  expect(parseLoudness(`${SUMMARY}\n  Integrated loudness:\n    I: -9.0 LUFS\n  True peak:\n    Peak: -0.1 dBFS`))
    .toEqual({lufs: -9.0, peak: -0.1});
});

test('gain lands on the target and only limits when the peak would clip', () => {
  // 7.7 dB of boost would put this peak at +4.5 dBTP, so the limiter comes on.
  expect(loudnessGain({lufs: -21.7, peak: -3.2})).toEqual({gainDb: 7.7, limit: true});
  // Plenty of headroom: gain only, no limiting.
  expect(loudnessGain({lufs: -18, peak: -9})).toEqual({gainDb: 4, limit: false});
  // Gain is clamped to a sane 15 dB, and even that needs the limiter.
  expect(loudnessGain({lufs: -30, peak: -2})).toEqual({gainDb: 15, limit: true});
  // Already at target: no gain, no limiter, no generation loss beyond the codec.
  expect(loudnessGain({lufs: TARGET_LUFS, peak: -2})).toEqual({gainDb: 0, limit: false});
  // A measurement failure must not silence the track.
  expect(loudnessGain(null)).toEqual({gainDb: 0, limit: false});
});

test('encodes AAC/MP4 that starts playing at byte zero', () => {
  const args = encodeArgs('in.opus', 'out.m4a', -2.5, false);
  expect(args.join(' ')).toContain('-c:a aac');
  expect(args.join(' ')).toContain('-b:a 128k');
  expect(args.join(' ')).toContain('-movflags +faststart');
  expect(args.join(' ')).toContain('-af volume=-2.50dB');
  expect(args.join(' ')).not.toContain('alimiter');
  expect(encodeArgs('in.opus', 'out.m4a', 6, true).join(' ')).toContain('alimiter=limit=0.891');
});

test('keys match the registry so a rendition path can never collide', () => {
  expect(streamKey('video:prXvpLr8WIs', 'originals/Artist - Song [prXvpLr8WIs].opus')).toBe('prXvpLr8WIs');
  const key = streamKey('id:hf:Artist - Song.opus', 'originals/Artist - Song.opus');
  expect(key).toMatch(/^track-[a-f0-9]{20}$/);
  expect(key).toBe(streamKey('id:hf:Artist - Song.opus', 'originals/Artist - Song.opus'));
});

test('arguments are parsed strictly so a typo cannot start a half-configured run', () => {
  expect(parseArgs([])).toMatchObject({bucket: 'Angelrider/sonora', batch: 20, concurrency: 3, limit: 0, dryRun: false, force: false});
  expect(parseArgs(['--limit', '5', '--only', 'a,b', '--dry-run', '--batch', '4']))
    .toMatchObject({limit: 5, only: ['a', 'b'], dryRun: true, batch: 4});
  expect(() => parseArgs(['--nope'])).toThrow('Unknown argument --nope');
});
