/* Cloud account client. The site session (auraSession_v2) still gates the UI and
   admin panel; this is the separate, server-issued account credential used for
   cross-device sync and listening history. A failed/expired credential is
   cleared locally, but browser data is never deleted automatically. */

export const USER_SESSION_KEY = 'auraUserSession_v1';
export const USER_SESSION_TTL_MS = 7 * 24 * 60 * 60 * 1000;

export interface CloudSession {
  userId: string;
  email: string;
  displayName: string;
  picture: string;
  token: string;
  exp: number;
}

export interface CloudUser {
  id: string;
  email: string;
  displayName: string;
  picture: string;
  hasPassword: boolean;
  createdAt: number;
  updatedAt: number;
  lastLoginAt: number;
}

export function getCloudSession(): CloudSession | null {
  try {
    const raw = localStorage.getItem(USER_SESSION_KEY);
    if (!raw) return null;
    const value = JSON.parse(raw);
    if (!value || typeof value.token !== 'string' || typeof value.userId !== 'string' ||
        typeof value.exp !== 'number' || value.exp <= Date.now() / 1000) {
      localStorage.removeItem(USER_SESSION_KEY);
      return null;
    }
    return value as CloudSession;
  } catch {
    try { localStorage.removeItem(USER_SESSION_KEY); } catch { /* storage disabled */ }
    return null;
  }
}

export function setCloudSession(session: CloudSession): void {
  localStorage.setItem(USER_SESSION_KEY, JSON.stringify(session));
  window.dispatchEvent(new CustomEvent('aura:user-signed-in', {detail: session}));
}

export function clearCloudSession(): void {
  localStorage.removeItem(USER_SESSION_KEY);
  window.dispatchEvent(new CustomEvent('aura:user-signed-out'));
}

export function hasCloudAccount(): boolean {
  return !!getCloudSession();
}

function sessionFromResult(result: any): CloudSession {
  if (!result || typeof result.token !== 'string' || !result.user?.id) throw new Error('Invalid account response');
  const exp = Date.now() / 1000 + 6.9 * 24 * 60 * 60;
  const tokenParts = result.token.split('.');
  const tokenExp = Number(tokenParts[2]);
  return {
    userId: String(result.user.id),
    email: String(result.user.email || ''),
    displayName: String(result.user.displayName || ''),
    picture: String(result.user.picture || ''),
    token: result.token,
    exp: Number.isFinite(tokenExp) && tokenExp > 0 ? tokenExp : exp,
  };
}

export async function userApi(action: string, body: Record<string, unknown> = {}, authenticated = true): Promise<any> {
  const session = getCloudSession();
  const headers: Record<string, string> = {'content-type': 'application/json'};
  if (authenticated) {
    if (!session) throw new Error('Sign in to sync first');
    headers.authorization = `Bearer ${session.token}`;
  }
  let response: Response;
  try {
    response = await fetch('/api/user', {
      method: 'POST',
      headers,
      body: JSON.stringify({action, ...body}),
      signal: AbortSignal.timeout(30_000),
    });
  } catch {
    throw new Error('Account service unavailable');
  }
  let result: any = {};
  try { result = await response.json(); } catch { /* empty or non-JSON error */ }
  if (!response.ok) {
    if (response.status === 401 && authenticated) clearCloudSession();
    const message = typeof result?.error === 'string' ? result.error : `Account request failed (${response.status})`;
    throw new Error(message);
  }
  return result;
}

export async function cloudRegister(email: string, password: string, displayName: string): Promise<CloudSession> {
  const session = sessionFromResult(await userApi('register', {email, password, displayName}, false));
  setCloudSession(session);
  return session;
}

export async function cloudLoginLocal(email: string, password: string): Promise<CloudSession> {
  const session = sessionFromResult(await userApi('loginLocal', {email, password}, false));
  setCloudSession(session);
  return session;
}

export async function cloudLoginGoogle(idToken: string): Promise<CloudSession> {
  const session = sessionFromResult(await userApi('loginGoogle', {idToken}, false));
  setCloudSession(session);
  return session;
}

export interface CloudData {
  payload: any | null;
  revision: number;
  hasData: boolean;
  updatedAt: number;
}

export async function cloudMe(): Promise<{user: CloudUser; data: CloudData; history: number}> {
  return userApi('me');
}

export async function cloudPull(): Promise<CloudData> {
  return userApi('pull');
}

export async function cloudPush(payload: unknown, revision: number): Promise<{revision: number; conflict?: boolean; payload?: any}> {
  return userApi('push', {payload, revision});
}

export interface PlaySnapshot {
  title: string;
  artist: string;
  img?: string;
  videoId?: string;
  url?: string;
}

export async function cloudRecordPlay(trackRef: string, snapshot: PlaySnapshot, playedAt = Date.now()): Promise<void> {
  await userApi('recordPlay', {trackRef, snapshot, playedAt});
}

export async function cloudHistory(limit = 100, before = 0): Promise<{plays: Array<{id: number; trackRef: string; snapshot: any; playedAt: number}>}> {
  return userApi('history', {limit, before});
}

export async function cloudUpdateProfile(patch: {displayName?: string; picture?: string}): Promise<CloudUser> {
  const result = await userApi('updateProfile', patch);
  return result.user as CloudUser;
}

export async function cloudDeleteAccount(): Promise<void> {
  await userApi('deleteAccount');
  clearCloudSession();
}
