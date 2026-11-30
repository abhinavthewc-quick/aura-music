-- Cloud accounts for Aura Music. The browser keeps a cache for offline use, but
-- this database is authoritative: after sign-in the server copy wins conflicts.
-- No Google ID token, raw password or site session token is ever stored here.
PRAGMA foreign_keys = ON;

CREATE TABLE IF NOT EXISTS users (
  id TEXT PRIMARY KEY,
  email TEXT NOT NULL UNIQUE COLLATE NOCASE,
  display_name TEXT NOT NULL,
  picture TEXT,
  google_sub TEXT UNIQUE,
  password_salt TEXT,
  password_hash TEXT,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  last_login_at INTEGER NOT NULL,
  CHECK ((google_sub IS NOT NULL) OR (password_hash IS NOT NULL))
);
CREATE INDEX IF NOT EXISTS users_google_sub ON users(google_sub);

-- One versioned JSON document per account: playlists, likes, settings, recent
-- plays, added-track metadata, audio-version preference and play counts. Its
-- inner schema is validated in src/core/user-sync.ts and functions/api/user.ts.
CREATE TABLE IF NOT EXISTS user_data (
  user_id TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  revision INTEGER NOT NULL DEFAULT 0,
  payload TEXT,
  updated_at INTEGER NOT NULL
);

-- Append-only listening history; play counts and stats are derived from it.
CREATE TABLE IF NOT EXISTS user_history (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  track_ref TEXT NOT NULL,
  snapshot TEXT NOT NULL,
  played_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS user_history_user_time ON user_history(user_id, played_at DESC);
