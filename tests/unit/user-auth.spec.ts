import { expect, test } from '@playwright/test';
import {
  constantTimeEqual, hashPassword, playCountsFromHistory, signSession, validDisplayName,
  validEmail, validPassword, validateSyncPayload, verifyPassword, verifySession,
} from '../../functions/lib/user-auth';

const SECRET = 'a-long-test-only-session-secret-0123456789';

test('password hashing verifies only the matching password', async () => {
  const {salt, hash} = await hashPassword('correct-horse');
  expect(salt).toMatch(/^[0-9a-f]{32}$/);
  expect(hash).toMatch(/^[0-9a-f]{64}$/);
  expect(await verifyPassword('correct-horse', salt, hash)).toBe(true);
  expect(await verifyPassword('wrong-horse', salt, hash)).toBe(false);
  expect(await verifyPassword('correct-horse', 'not-hex', hash)).toBe(false);
});

test('sessions are signed, bounded and tamper-evident', async () => {
  const token = await signSession('usr_' + 'a'.repeat(32), SECRET, 1_000_000);
  expect(token.split('.')).toHaveLength(4);
  expect(token.startsWith('u1.')).toBe(true);
  expect(await verifySession(token, SECRET, 1_000_001)).toBe('usr_' + 'a'.repeat(32));
  expect(await verifySession(token.slice(0, -1) + '0', SECRET, 1_000_001)).toBeNull();
  expect(await verifySession(token, SECRET, 1_000_000 + 8 * 24 * 3600)).toBeNull();
  expect(await verifySession('u1.bad.user', SECRET, 1_000_001)).toBeNull();
});

test('input validation matches the existing local account policy', () => {
  expect(constantTimeEqual('abc', 'abc')).toBe(true);
  expect(constantTimeEqual('abc', 'abd')).toBe(false);
  expect(validEmail('Listener@example.com')).toBe(true);
  expect(validEmail('not-an-email')).toBe(false);
  expect(validPassword('123456')).toBe(true);
  expect(validPassword('12345')).toBe(false);
  expect(validDisplayName('Night Listener')).toBe(true);
  expect(validDisplayName('x')).toBe(false);
  expect(validDisplayName('<script>')).toBe(false);
});

test('sync payload validation keeps only the allowed envelope', () => {
  const clean = validateSyncPayload({
    version: 1,
    userName: 'Listener',
    settings: {reduceMotion: true},
    extraneous: 'dropped',
  });
  expect(clean).toEqual({version: 1, userName: 'Listener', settings: {reduceMotion: true}});
  expect(validateSyncPayload({version: 2})).toBeNull();
  expect(validateSyncPayload({version: 1, likes: 'no'})).toBeNull();
  expect(validateSyncPayload({version: 1, playlists: {version: 1, playlists: []}})).toBeNull();
  expect(validateSyncPayload(JSON.parse('{"version":1,"__proto__":{"polluted":true}}'))).toBeNull();
  expect(validateSyncPayload({
    version: 1,
    playlists: {version: 2, revision: 1, playlists: [{id: 'pl_1', title: 'Night', tracks: [{ref: 'video:dQw4w9WgXcQ', title: 'Song', artist: 'Artist'}]}]},
  })).not.toBeNull();
});

test('play counts are derived from history rows', () => {
  expect(playCountsFromHistory([
    {track_ref: 'video:abc'}, {track_ref: 'video:abc'}, {track_ref: 'id:hf:x'},
  ])).toEqual({'video:abc': 2, 'id:hf:x': 1});
});
