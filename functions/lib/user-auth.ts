/* Server-only helpers for cloud accounts. Workers forbid runtime WASM, so all
   password and session cryptography uses the Web Crypto API. No token value or
   raw password is ever persisted: the database stores a PBKDF2 hash and salt,
   and sessions are stateless HMAC bearer tokens. */

export const SESSION_TTL_SEC = 7 * 24 * 60 * 60;
export const SESSION_PREFIX = 'u1';
export const PBKDF2_ITERATIONS = 150_000;
export const MAX_PAYLOAD_BYTES = 16 * 1024 * 1024;

export interface D1Statement {
  bind(...values: unknown[]): D1Statement;
  all<T = any>(): Promise<{results: T[]; meta: {changes: number}}>;
  run(): Promise<{meta: {changes: number}}>;
  first<T = any>(): Promise<T | null>;
}
export interface UserDatabase {
  prepare(sql: string): D1Statement;
  batch(statements: D1Statement[]): Promise<{results: any[]; meta: {changes: number}}[]>;
}
export interface UserEnv {
  VERSION_DB?: UserDatabase;
  USER_SESSION_SECRET?: string;
  GOOGLE_CLIENT_ID?: string;
}

const encoder = new TextEncoder();

export function toHex(bytes: Uint8Array): string {
  let out = '';
  for (const byte of bytes) out += byte.toString(16).padStart(2, '0');
  return out;
}

export function fromHex(value: unknown): Uint8Array | null {
  if (typeof value !== 'string' || value.length % 2 !== 0 || !/^[0-9a-f]+$/i.test(value)) return null;
  return Uint8Array.from(value.match(/../g)!, pair => parseInt(pair, 16));
}

export function constantTimeEqual(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let difference = 0;
  for (let i = 0; i < a.length; i++) difference |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return difference === 0;
}

export function randomHex(bytes: number): string {
  return toHex(crypto.getRandomValues(new Uint8Array(bytes)));
}

export function newUserId(): string {
  return `usr_${randomHex(16)}`;
}

export function validEmail(value: unknown): value is string {
  return typeof value === 'string' && value.length <= 254 && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value);
}
export function validPassword(value: unknown): value is string {
  // Matches the existing device-local fallback policy so an old 6-character
  // password can be migrated without forcing a password reset.
  return typeof value === 'string' && value.length >= 6 && value.length <= 256;
}
export function validDisplayName(value: unknown): value is string {
  return typeof value === 'string' && /^[\p{L}\p{N} _-]{3,20}$/u.test(value);
}
export function validPicture(value: unknown): string {
  if (typeof value !== 'string' || value.length > 2048) return '';
  try {
    const url = new URL(value);
    return url.protocol === 'https:' ? url.toString() : '';
  } catch { return ''; }
}

async function pbkdf2(password: string, salt: Uint8Array): Promise<string> {
  const key = await crypto.subtle.importKey('raw', encoder.encode(password), 'PBKDF2', false, ['deriveBits']);
  const bits = await crypto.subtle.deriveBits(
    {name: 'PBKDF2', salt: salt as BufferSource, iterations: PBKDF2_ITERATIONS, hash: 'SHA-256'},
    key, 256,
  );
  return toHex(new Uint8Array(bits));
}

export async function hashPassword(password: string): Promise<{salt: string; hash: string}> {
  const salt = crypto.getRandomValues(new Uint8Array(16));
  return {salt: toHex(salt), hash: await pbkdf2(password, salt)};
}

export async function verifyPassword(password: string, salt: unknown, expected: unknown): Promise<boolean> {
  const saltBytes = fromHex(salt);
  if (!saltBytes || saltBytes.length !== 16 || typeof expected !== 'string' || !/^[0-9a-f]{64}$/i.test(expected)) return false;
  return constantTimeEqual(await pbkdf2(password, saltBytes), expected.toLowerCase());
}

async function hmac(secret: string, message: string): Promise<string> {
  const key = await crypto.subtle.importKey('raw', encoder.encode(secret), {name: 'HMAC', hash: 'SHA-256'}, false, ['sign']);
  return toHex(new Uint8Array(await crypto.subtle.sign('HMAC', key, encoder.encode(message))));
}

export function sessionSecret(env: UserEnv): string | null {
  const secret = env.USER_SESSION_SECRET;
  return typeof secret === 'string' && secret.length >= 32 ? secret : null;
}

export async function signSession(userId: string, secret: string, nowSec = Math.floor(Date.now() / 1000)): Promise<string> {
  const exp = nowSec + SESSION_TTL_SEC;
  const message = `${SESSION_PREFIX}.${userId}.${exp}`;
  return `${message}.${await hmac(secret, message)}`;
}

export async function verifySession(token: unknown, secret: string, nowSec = Math.floor(Date.now() / 1000)): Promise<string | null> {
  if (typeof token !== 'string') return null;
  const parts = token.split('.');
  if (parts.length !== 4) return null;
  const [prefix, userId, expRaw, signature] = parts;
  if (prefix !== SESSION_PREFIX || !/^usr_[0-9a-f]{32}$/.test(userId) || !/^\d+$/.test(expRaw)) return null;
  const exp = Number(expRaw);
  if (!Number.isSafeInteger(exp) || exp <= nowSec || exp > nowSec + SESSION_TTL_SEC + 60) return null;
  const message = `${prefix}.${userId}.${expRaw}`;
  const expected = await hmac(secret, message);
  return constantTimeEqual(signature.toLowerCase(), expected) ? userId : null;
}

export function sessionFromRequest(request: Request, secret: string): Promise<string | null> {
  const header = request.headers.get('authorization') || '';
  const match = /^Bearer\s+(.+)$/i.exec(header.trim());
  return match ? verifySession(match[1], secret) : Promise.resolve(null);
}

export interface PublicUser {
  id: string;
  email: string;
  displayName: string;
  picture: string;
  hasPassword: boolean;
  createdAt: number;
  updatedAt: number;
  lastLoginAt: number;
}

export function publicUser(row: any): PublicUser {
  return {
    id: String(row.id),
    email: String(row.email),
    displayName: String(row.display_name),
    picture: typeof row.picture === 'string' ? row.picture : '',
    hasPassword: typeof row.password_hash === 'string' && row.password_hash.length > 0,
    createdAt: Number(row.created_at) || 0,
    updatedAt: Number(row.updated_at) || 0,
    lastLoginAt: Number(row.last_login_at) || 0,
  };
}

/* Client and server must accept the same envelope. Unknown keys are dropped so
   a forged payload cannot smuggle storage fields into a future schema. */
const BLOCKED_KEYS = new Set(['__proto__', 'constructor', 'prototype']);
function isPlainObject(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}
function shortString(value: unknown, limit: number): value is string {
  return typeof value === 'string' && value.length <= limit;
}

export interface SyncPayload {
  version: 1;
  playlists?: any;
  likes?: any[];
  recentlyPlayed?: any[];
  addedTracks?: any[];
  settings?: Record<string, unknown>;
  playCounts?: Record<string, unknown>;
  audioVersion?: string;
  ambientEffect?: string[];
  sidebarCollapsed?: string;
  profiles?: Record<string, unknown>;
  userName?: string;
}

export function validateSyncPayload(input: unknown): SyncPayload | null {
  if (!isPlainObject(input) || input.version !== 1) return null;
  if (Object.keys(input).some(key => BLOCKED_KEYS.has(key))) return null;
  if (JSON.stringify(input).length > MAX_PAYLOAD_BYTES) return null;
  const clean: SyncPayload = {version: 1};

  if (input.playlists !== undefined) {
    const store = input.playlists;
    if (!isPlainObject(store) || store.version !== 2 || !Number.isInteger(store.revision) ||
        !Array.isArray(store.playlists) || store.playlists.length > 200) return null;
    for (const playlist of store.playlists) {
      if (!isPlainObject(playlist) || !shortString(playlist.id, 128) || !shortString(playlist.title, 200) ||
          !Array.isArray(playlist.tracks) || playlist.tracks.length > 2000) return null;
      for (const track of playlist.tracks) {
        if (!isPlainObject(track) || !shortString(track.ref, 512) || !shortString(track.title, 500) ||
            !shortString(track.artist, 500)) return null;
      }
    }
    clean.playlists = store;
  }
  const arrayLimit = (value: unknown, limit: number, check: (item: any) => boolean) => {
    if (!Array.isArray(value) || value.length > limit || !value.every(check)) return false;
    return true;
  };
  if (input.likes !== undefined) {
    if (!arrayLimit(input.likes, 5000, item => isPlainObject(item) && shortString(item.id, 512) &&
        shortString(item.title, 500) && shortString(item.artist, 500))) return null;
    clean.likes = input.likes as any[];
  }
  if (input.recentlyPlayed !== undefined) {
    if (!arrayLimit(input.recentlyPlayed, 10, item => isPlainObject(item) && shortString(item.id, 512))) return null;
    clean.recentlyPlayed = input.recentlyPlayed as any[];
  }
  if (input.addedTracks !== undefined) {
    if (!arrayLimit(input.addedTracks, 5000, item => isPlainObject(item) && shortString(item.id, 512) &&
        shortString(item.title, 500))) return null;
    clean.addedTracks = input.addedTracks as any[];
  }
  const primitiveMap = (value: unknown, maxEntries: number): Record<string, unknown> | null => {
    if (!isPlainObject(value)) return null;
    const keys = Object.keys(value);
    if (keys.length > maxEntries || keys.some(key => key.length > 512 || BLOCKED_KEYS.has(key))) return null;
    for (const item of Object.values(value)) {
      if (typeof item !== 'boolean' && typeof item !== 'number' && !shortString(item, 2048)) return null;
    }
    return value as Record<string, unknown>;
  };
  if (input.settings !== undefined) {
    const settings = primitiveMap(input.settings, 100);
    if (!settings) return null;
    clean.settings = settings;
  }
  if (input.playCounts !== undefined) {
    const counts = primitiveMap(input.playCounts, 10_000);
    if (!counts || Object.values(counts).some(value => typeof value !== 'number' || value < 0 || !Number.isFinite(value))) return null;
    clean.playCounts = counts;
  }
  if (input.audioVersion !== undefined) {
    if (!shortString(input.audioVersion, 32)) return null;
    clean.audioVersion = input.audioVersion;
  }
  if (input.ambientEffect !== undefined) {
    if (!arrayLimit(input.ambientEffect, 20, item => shortString(item, 64))) return null;
    clean.ambientEffect = input.ambientEffect as string[];
  }
  if (input.sidebarCollapsed !== undefined) {
    if (!shortString(input.sidebarCollapsed, 2) || !/^[01]$/.test(input.sidebarCollapsed)) return null;
    clean.sidebarCollapsed = input.sidebarCollapsed;
  }
  if (input.profiles !== undefined) {
    const profiles = primitiveMap(input.profiles, 1000);
    if (!profiles) return null;
    clean.profiles = profiles;
  }
  if (input.userName !== undefined) {
    if (!shortString(input.userName, 20)) return null;
    clean.userName = input.userName;
  }
  return clean;
}

export function playCountsFromHistory(rows: Array<{track_ref: string}>): Record<string, number> {
  const counts: Record<string, number> = {};
  for (const row of rows) counts[row.track_ref] = (counts[row.track_ref] || 0) + 1;
  return counts;
}
