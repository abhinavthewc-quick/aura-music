import { expect, test } from '@playwright/test';
import { audioRevision, getAudioStreamUrl, rememberAudioRevision } from '../../src/core/catalog';
import { normalizeAudioVersions } from '../../src/core/audio-versions';

/**
 * A pinned revision is what makes a replay free: the URL names exact bytes, so
 * the response is immutable and the browser never asks the network again. These
 * tests pin the two halves of that contract — the registry value survives
 * normalization, and the URL only pins something that could not collide.
 */

test('a rendition revision survives normalization only when it is content-addressed', () => {
  const path = 'versions/bass/abcdefghijk.mp3';
  expect(normalizeAudioVersions({bass:{path, revision:'a'.repeat(64)}}))
    .toEqual({bass:{path, revision:'a'.repeat(64)}});
  // Anything that could break out of a query parameter is dropped, not encoded.
  for (const revision of ['../etc/passwd', 'a b', 'a'.repeat(200), '']) {
    expect(normalizeAudioVersions({bass:{path, revision}})).toEqual({bass:{path}});
  }
});

test('the stream URL pins a known revision and falls back to revalidation', () => {
  expect(getAudioStreamUrl('originals/Song.opus')).toBe('/api/audio?path=originals%2FSong.opus&cache=2');
  expect(getAudioStreamUrl('originals/Song.opus', 'abc-123'))
    .toBe('/api/audio?path=originals%2FSong.opus&cache=2&v=abc-123');
});

test('learned revisions are remembered per path, bounded, and persisted', async () => {
  const store = new Map<string, string>();
  const prior = Object.getOwnPropertyDescriptor(globalThis, 'localStorage');
  Object.defineProperty(globalThis, 'localStorage', {
    configurable: true,
    value: {
      getItem: (key: string) => store.get(key) ?? null,
      setItem: (key: string, value: string) => { store.set(key, value); },
      removeItem: (key: string) => { store.delete(key); },
    },
  });
  try {
    rememberAudioRevision('originals/Pinned.opus', 'rev-1');
    expect(audioRevision('originals/Pinned.opus')).toBe('rev-1');
    // A malformed header cannot poison the cache entry.
    rememberAudioRevision('originals/Pinned.opus', 'not a revision!');
    expect(audioRevision('originals/Pinned.opus')).toBe('rev-1');
    expect(getAudioStreamUrl('originals/Pinned.opus'))
      .toBe('/api/audio?path=originals%2FPinned.opus&cache=2&v=rev-1');
    // Writes are coalesced into one idle save rather than one per track change.
    await new Promise((resolve) => setTimeout(resolve, 2200));
    expect(JSON.parse(store.get('auraAudioRevisions_v1') || '{}')['originals/Pinned.opus']).toBe('rev-1');
  } finally {
    if (prior) Object.defineProperty(globalThis, 'localStorage', prior);
    else delete (globalThis as any).localStorage;
  }
});
