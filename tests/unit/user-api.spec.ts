import { expect, test } from '@playwright/test';
import { readFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { onRequestPost } from '../../functions/api/user';

function fixture() {
  const db = new DatabaseSync(':memory:');
  db.exec(readFileSync('migrations/004_user_accounts.sql', 'utf8'));
  const statement = (sql: string, values: any[] = []): any => ({
    bind: (...args: any[]) => statement(sql, args),
    all: async () => ({results: db.prepare(sql).all(...values), meta: {changes: 0}}),
    first: async () => (db.prepare(sql).get(...values) as any) || null,
    run: async () => ({meta: {changes: Number((db.prepare(sql).run(...values) as any).changes)}}),
  });
  const adapter: any = {
    prepare: statement,
    batch: async (statements: any[]) => {
      db.exec('BEGIN');
      try {
        const results = [];
        for (const item of statements) results.push(await item.run());
        db.exec('COMMIT');
        return results;
      } catch (error) { db.exec('ROLLBACK'); throw error; }
    },
  };
  return {
    db,
    env: {VERSION_DB: adapter, USER_SESSION_SECRET: 'a-long-test-only-session-secret-0123456789', GOOGLE_CLIENT_ID: 'test-client'},
  };
}
function call(env: any, action: string, payload: Record<string, unknown> = {}, token = ''): Promise<Response> {
  return onRequestPost({
    request: new Request('https://aura.test/api/user', {
      method: 'POST',
      headers: token ? {authorization: `Bearer ${token}`} : {},
      body: JSON.stringify({action, ...payload}),
    }),
    env,
  } as any);
}
async function register(env: any, email = 'listener@example.com', password = 'secret123') {
  const response = await call(env, 'register', {email, password, displayName: 'Listener'});
  expect(response.status).toBe(200);
  return response.json();
}

test('register stores a hash, issues a session and never echoes secrets', async () => {
  const {db, env} = fixture();
  const body = await register(env);
  expect(body.token.startsWith('u1.')).toBe(true);
  expect(JSON.stringify(body)).not.toContain('secret123');
  expect(JSON.stringify(body)).not.toContain('password_hash');
  const row = db.prepare('SELECT email, password_hash, password_salt FROM users').get() as any;
  expect(row.email).toBe('listener@example.com');
  expect(row.password_hash).toMatch(/^[0-9a-f]{64}$/);
  expect(row.password_salt).toMatch(/^[0-9a-f]{32}$/);
});

test('duplicate emails are refused and local login checks the password', async () => {
  const {env} = fixture();
  await register(env);
  expect((await call(env, 'register', {email: 'listener@example.com', password: 'secret123', displayName: 'Listener'})).status).toBe(409);
  expect((await call(env, 'loginLocal', {email: 'listener@example.com', password: 'wrong-pass'})).status).toBe(401);
  const ok = await call(env, 'loginLocal', {email: 'listener@example.com', password: 'secret123'});
  expect(ok.status).toBe(200);
  expect((await ok.json()).token.startsWith('u1.')).toBe(true);
  expect((await call(env, 'loginGoogle', {idToken: 'not-a-jwt'})).status).toBe(401);
});

test('push is cloud-authoritative and conflicts resolve to the server copy', async () => {
  const {env} = fixture();
  const account = await register(env);
  const token = account.token as string;
  expect((await call(env, 'push', {revision: 0, payload: {version: 1, userName: 'Listener'}})).status).toBe(401);
  const first = await call(env, 'push', {revision: 0, payload: {version: 1, userName: 'Listener'}}, token);
  expect(first.status).toBe(200);
  expect((await first.json()).revision).toBe(1);
  const pulled = await (await call(env, 'pull', {}, token)).json();
  expect(pulled).toMatchObject({revision: 1, hasData: true, payload: {version: 1, userName: 'Listener'}});
  const conflict = await call(env, 'push', {revision: 0, payload: {version: 1, userName: 'Stale'}}, token);
  expect(conflict.status).toBe(409);
  const body = await conflict.json();
  expect(body.conflict).toBe(true);
  expect(body.payload.userName).toBe('Listener');
  expect((await call(env, 'push', {revision: 1, payload: {version: 1, likes: 'bad'}}, token)).status).toBe(400);
  expect(await verifySessionWorks(env, token)).toBe(true);
  expect((await call(env, 'push', {revision: 1, payload: {version: 1}}, token.slice(0, -1) + '0')).status).toBe(401);
});

async function verifySessionWorks(env: any, token: string): Promise<boolean> {
  return (await call(env, 'me', {}, token)).status === 200;
}

test('history records plays and derives play counts', async () => {
  const {env} = fixture();
  const account = await register(env);
  const token = account.token as string;
  const snapshot = {title: 'Song', artist: 'Artist', img: '', videoId: 'dQw4w9WgXcQ', url: ''};
  expect((await call(env, 'recordPlay', {trackRef: 'video:dQw4w9WgXcQ', snapshot}, token)).status).toBe(200);
  expect((await call(env, 'recordPlay', {trackRef: 'video:dQw4w9WgXcQ', snapshot}, token)).status).toBe(200);
  expect((await call(env, 'recordPlay', {trackRef: 'id:hf:other', snapshot}, token)).status).toBe(200);
  const me = await (await call(env, 'me', {}, token)).json();
  expect(me.history).toBe(3);
  const history = await (await call(env, 'history', {limit: 10}, token)).json();
  expect(history.plays).toHaveLength(3);
  expect(history.playCounts).toEqual({'video:dQw4w9WgXcQ': 2, 'id:hf:other': 1});
  const limited = await (await call(env, 'history', {limit: 1}, token)).json();
  expect(limited.plays).toHaveLength(1);
});

test('profile updates and account deletion remove every row', async () => {
  const {db, env} = fixture();
  const account = await register(env);
  const token = account.token as string;
  const updated = await call(env, 'updateProfile', {displayName: 'New Name'}, token);
  expect(updated.status).toBe(200);
  expect((await updated.json()).user.displayName).toBe('New Name');
  expect((await call(env, 'updateProfile', {displayName: '<script>'}, token)).status).toBe(400);
  expect((await call(env, 'deleteAccount', {}, token)).status).toBe(200);
  expect(db.prepare('SELECT COUNT(*) AS count FROM users').get()).toEqual({count: 0});
  expect((await call(env, 'me', {}, token)).status).toBe(401);
});
