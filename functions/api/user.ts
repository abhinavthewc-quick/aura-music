import { verifyGoogleIdToken } from '../lib/google-user-token';
import { hashPassword, MAX_PAYLOAD_BYTES, newUserId, playCountsFromHistory, publicUser,
  sessionFromRequest, sessionSecret, signSession, validDisplayName, validEmail, validPassword,
  validPicture, validateSyncPayload, verifyPassword, type UserDatabase, type UserEnv } from '../lib/user-auth';

interface Context { request: Request; env: UserEnv }
const json = (body: unknown, status = 200) => Response.json(body, {status, headers: {
  'Cache-Control': 'no-store',
  'X-Content-Type-Options': 'nosniff',
}});
function error(message: string, status = 400): never { throw Object.assign(new Error(message), {status}); }
const now = () => Math.floor(Date.now() / 1000);
const MAX_HISTORY_PER_USER = 5000;

/* Per-isolate throttle only: a real deployment must also configure a Cloudflare
   WAF/rate-limit rule. This stops trivial in-process brute force, not a botnet. */
const attempts = new Map<string, number[]>();
function throttle(request: Request): void {
  const ip = request.headers.get('cf-connecting-ip') || request.headers.get('x-forwarded-for') || 'unknown';
  const at = Date.now();
  const recent = (attempts.get(ip) || []).filter(time => at - time < 5 * 60 * 1000);
  if (recent.length >= 12) error('Too many attempts; try again later', 429);
  recent.push(at);
  attempts.set(ip, recent);
  if (attempts.size > 5000) for (const [key, times] of attempts) if (!times.some(time => at - time < 5 * 60 * 1000)) attempts.delete(key);
}

function userFromRow(row: any) {
  return row ? publicUser(row) : null;
}

async function readData(db: UserDatabase, userId: string) {
  const row = await db.prepare('SELECT revision, payload, updated_at FROM user_data WHERE user_id = ?').bind(userId).first();
  if (!row) return {payload: null, revision: 0, hasData: false, updatedAt: 0};
  let payload: unknown = null;
  try { payload = typeof row.payload === 'string' ? JSON.parse(row.payload) : null; } catch { /* corrupt cache is treated as empty */ }
  return {payload, revision: Number(row.revision) || 0, hasData: payload !== null, updatedAt: Number(row.updated_at) || 0};
}

export const onRequestPost = async ({request, env}: Context): Promise<Response> => {
  try {
    const secret = sessionSecret(env);
    if (!secret) return json({error: 'Account service is not configured'}, 503);
    if (!env.VERSION_DB) return json({error: 'Account database unavailable'}, 503);
    const db = env.VERSION_DB;
    const length = Number(request.headers.get('content-length'));
    if (Number.isFinite(length) && length > MAX_PAYLOAD_BYTES + 64 * 1024) error('Request too large', 413);
    const text = await request.text();
    if (text.length > MAX_PAYLOAD_BYTES + 64 * 1024) error('Request too large', 413);
    let body: any;
    try { body = JSON.parse(text); } catch { error('Invalid JSON'); }
    if (!body || typeof body.action !== 'string') error('Invalid request');
    const stamp = now();

    /* Unauthenticated actions can create or resume an account. */
    if (body.action === 'register' || body.action === 'loginLocal' || body.action === 'loginGoogle') throttle(request);
    if (body.action === 'register') {
      if (!validEmail(body.email) || !validPassword(body.password) || !validDisplayName(body.displayName)) error('Enter a valid email, password (6+ characters) and name (3-20 characters)');
      const email = body.email.toLowerCase();
      const existing = await db.prepare('SELECT id FROM users WHERE email = ?').bind(email).first();
      if (existing) error('An account with that email already exists', 409);
      const {salt, hash} = await hashPassword(body.password);
      const id = newUserId();
      try {
        await db.prepare(`INSERT INTO users (id,email,display_name,picture,google_sub,password_salt,password_hash,created_at,updated_at,last_login_at)
          VALUES (?,?,?,'',NULL,?,?,?,?,?)`).bind(id, email, body.displayName.trim(), salt, hash, stamp, stamp, stamp).run();
      } catch { error('An account with that email already exists', 409); }
      const row = await db.prepare('SELECT * FROM users WHERE id = ?').bind(id).first();
      return json({token: await signSession(id, secret, stamp), user: userFromRow(row)});
    }
    if (body.action === 'loginLocal') {
      if (!validEmail(body.email) || typeof body.password !== 'string') error('Invalid email or password', 401);
      const row = await db.prepare('SELECT * FROM users WHERE email = ?').bind(body.email.toLowerCase()).first();
      if (!row || !(await verifyPassword(body.password, row.password_salt, row.password_hash))) error('Invalid email or password', 401);
      await db.prepare('UPDATE users SET last_login_at = ? WHERE id = ?').bind(stamp, row.id).run();
      return json({token: await signSession(String(row.id), secret, stamp), user: userFromRow(row)});
    }
    if (body.action === 'loginGoogle') {
      const audience = env.GOOGLE_CLIENT_ID;
      if (!audience) return json({error: 'Google sign-in is not configured'}, 503);
      const claims = await verifyGoogleIdToken(body.idToken, audience);
      if (!claims) error('Google verification failed', 401);
      let row = await db.prepare('SELECT * FROM users WHERE google_sub = ?').bind(claims.sub).first();
      if (!row) {
        const emailRow = await db.prepare('SELECT * FROM users WHERE email = ?').bind(claims.email).first();
        if (emailRow) {
          await db.prepare('UPDATE users SET google_sub = ?, picture = ?, last_login_at = ?, updated_at = ? WHERE id = ?')
            .bind(claims.sub, validPicture(claims.picture), stamp, stamp, emailRow.id).run();
          row = await db.prepare('SELECT * FROM users WHERE id = ?').bind(emailRow.id).first();
        } else {
          const id = newUserId();
          const name = validDisplayName(claims.name) ? claims.name.trim() : claims.email.split('@')[0].slice(0, 20);
          await db.prepare(`INSERT INTO users (id,email,display_name,picture,google_sub,password_salt,password_hash,created_at,updated_at,last_login_at)
            VALUES (?,?,?,?,?,NULL,NULL,?,?,?)`).bind(id, claims.email, name, validPicture(claims.picture), claims.sub, stamp, stamp, stamp).run();
          row = await db.prepare('SELECT * FROM users WHERE id = ?').bind(id).first();
        }
      } else {
        await db.prepare('UPDATE users SET last_login_at = ? WHERE id = ?').bind(stamp, row.id).run();
      }
      return json({token: await signSession(String(row.id), secret, stamp), user: userFromRow(row)});
    }

    /* Everything below is bound to a server-issued account session. */
    const userId = await sessionFromRequest(request, secret);
    if (!userId) error('Sign in required', 401);
    const account = await db.prepare('SELECT * FROM users WHERE id = ?').bind(userId).first();
    if (!account) error('Account not found', 401);

    switch (body.action) {
      case 'me': {
        const [data, count] = await Promise.all([
          readData(db, userId),
          db.prepare('SELECT COUNT(*) AS total FROM user_history WHERE user_id = ?').bind(userId).first(),
        ]);
        return json({user: userFromRow(account), data, history: Number(count?.total) || 0});
      }
      case 'pull': {
        return json(await readData(db, userId));
      }
      case 'push': {
        const payload = validateSyncPayload(body.payload);
        if (!payload) error('Invalid sync payload');
        if (!Number.isInteger(body.revision) || body.revision < 0) error('Invalid revision');
        const current = await db.prepare('SELECT revision FROM user_data WHERE user_id = ?').bind(userId).first();
        const stored = Number(current?.revision) || 0;
        if (body.revision !== stored) {
          const server = await readData(db, userId);
          return json({error: 'Sync conflict: server copy is authoritative', conflict: true, ...server}, 409);
        }
        const revision = stored + 1;
        await db.prepare(`INSERT INTO user_data (user_id,revision,payload,updated_at) VALUES (?,?,?,?)
          ON CONFLICT(user_id) DO UPDATE SET revision = excluded.revision, payload = excluded.payload, updated_at = excluded.updated_at`)
          .bind(userId, revision, JSON.stringify(payload), stamp).run();
        return json({revision});
      }
      case 'recordPlay': {
        if (typeof body.trackRef !== 'string' || body.trackRef.length > 512 || /[\x00-\x1f\x7f]/.test(body.trackRef)) error('Invalid track reference');
        const snapshot = body.snapshot;
        if (!snapshot || typeof snapshot !== 'object' || typeof snapshot.title !== 'string' || typeof snapshot.artist !== 'string' ||
            snapshot.title.length > 500 || snapshot.artist.length > 500) error('Invalid track snapshot');
        const snapshotText = JSON.stringify({
          title: snapshot.title, artist: snapshot.artist,
          img: typeof snapshot.img === 'string' ? snapshot.img.slice(0, 2048) : '',
          videoId: typeof snapshot.videoId === 'string' ? snapshot.videoId.slice(0, 16) : '',
          url: typeof snapshot.url === 'string' ? snapshot.url.slice(0, 2048) : '',
        });
        if (snapshotText.length > 8192) error('Invalid track snapshot');
        const playedAt = Number.isInteger(body.playedAt) && Math.abs(body.playedAt - stamp) < 86_400
          ? body.playedAt : stamp;
        await db.prepare('INSERT INTO user_history (user_id,track_ref,snapshot,played_at) VALUES (?,?,?,?)')
          .bind(userId, body.trackRef, snapshotText, playedAt).run();
        await db.prepare(`DELETE FROM user_history WHERE user_id = ? AND id NOT IN
          (SELECT id FROM user_history WHERE user_id = ? ORDER BY played_at DESC, id DESC LIMIT ?)`)
          .bind(userId, userId, MAX_HISTORY_PER_USER).run();
        return json({ok: true});
      }
      case 'history': {
        const limit = Number.isInteger(body.limit) ? Math.min(200, Math.max(1, body.limit)) : 100;
        const before = Number.isInteger(body.before) && body.before > 0 ? body.before : Number.MAX_SAFE_INTEGER;
        const {results} = await db.prepare(`SELECT id,track_ref,snapshot,played_at FROM user_history
          WHERE user_id = ? AND id < ? ORDER BY played_at DESC, id DESC LIMIT ?`).bind(userId, before, limit).all();
        const plays = results.map((row: any) => {
          let snapshot: unknown = {};
          try { snapshot = JSON.parse(row.snapshot); } catch { /* keep a malformed row readable */ }
          return {id: Number(row.id), trackRef: String(row.track_ref), snapshot, playedAt: Number(row.played_at)};
        });
        return json({plays, playCounts: playCountsFromHistory(plays.map((play: any) => ({track_ref: play.trackRef})))});
      }
      case 'updateProfile': {
        const fields: string[] = [];
        const values: unknown[] = [];
        if (body.displayName !== undefined) {
          if (!validDisplayName(body.displayName)) error('Invalid display name');
          fields.push('display_name = ?'); values.push(body.displayName.trim());
        }
        if (body.picture !== undefined) {
          fields.push('picture = ?'); values.push(validPicture(body.picture));
        }
        if (!fields.length) error('Nothing to update');
        fields.push('updated_at = ?'); values.push(stamp, userId);
        await db.prepare(`UPDATE users SET ${fields.join(', ')} WHERE id = ?`).bind(...values).run();
        const updated = await db.prepare('SELECT * FROM users WHERE id = ?').bind(userId).first();
        return json({user: userFromRow(updated)});
      }
      case 'deleteAccount': {
        await db.batch([
          db.prepare('DELETE FROM user_history WHERE user_id = ?').bind(userId),
          db.prepare('DELETE FROM user_data WHERE user_id = ?').bind(userId),
          db.prepare('DELETE FROM users WHERE id = ?').bind(userId),
        ]);
        return json({ok: true});
      }
      default:
        error('Unknown account action');
    }
  } catch (caught: any) {
    const status = Number(caught?.status) || 500;
    if (status >= 500) return json({error: 'Account service error'}, 500);
    return json({error: caught?.message || 'Request failed'}, status);
  }
};
