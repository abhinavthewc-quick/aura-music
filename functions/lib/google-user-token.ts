/* Server-side Google ID-token verification for cloud accounts. The browser also
   verifies the token for UI purposes, but that check is not an authorization
   boundary; this one runs before any account is created or session issued.
   JWKS is cached per isolate to avoid a network round trip on every login. */

interface GoogleKey { kid?: string; alg?: string; kty?: string; n?: string; e?: string }
export interface GoogleClaims {
  sub: string;
  email: string;
  emailVerified: boolean;
  name: string;
  picture: string;
  exp: number;
  iat: number;
}

let cachedKeys: {keys: GoogleKey[]; at: number} | undefined;

function decodeBase64Url(value: string): Uint8Array {
  const padded = value.replace(/-/g, '+').replace(/_/g, '/').padEnd(Math.ceil(value.length / 4) * 4, '=');
  const binary = atob(padded);
  const out = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) out[i] = binary.charCodeAt(i);
  return out;
}
function decodeJson(value: string): any {
  return JSON.parse(new TextDecoder().decode(decodeBase64Url(value)));
}

async function googleKeys(): Promise<GoogleKey[]> {
  if (cachedKeys && Date.now() - cachedKeys.at < 60 * 60 * 1000) return cachedKeys.keys;
  const response = await fetch('https://www.googleapis.com/oauth2/v3/certs', {signal: AbortSignal.timeout(10_000)});
  if (!response.ok) throw new Error('Google keys unavailable');
  const data: any = await response.json();
  if (!Array.isArray(data?.keys)) throw new Error('Invalid Google keys');
  cachedKeys = {keys: data.keys, at: Date.now()};
  return cachedKeys.keys;
}

export async function verifyGoogleIdToken(token: unknown, audience: string): Promise<GoogleClaims | null> {
  if (typeof token !== 'string' || token.length > 8192 || !audience) return null;
  const parts = token.split('.');
  if (parts.length !== 3) return null;
  let header: any, claims: any;
  try { header = decodeJson(parts[0]); claims = decodeJson(parts[1]); } catch { return null; }
  if (header?.alg !== 'RS256' || typeof header.kid !== 'string') return null;
  if (claims?.iss !== 'https://accounts.google.com' && claims?.iss !== 'accounts.google.com') return null;
  if (claims?.aud !== audience) return null;
  const now = Math.floor(Date.now() / 1000);
  if (typeof claims.exp !== 'number' || claims.exp <= now || typeof claims.iat !== 'number' || claims.iat > now + 60) return null;
  if (claims.email_verified !== true || typeof claims.sub !== 'string' || !claims.sub ||
      typeof claims.email !== 'string' || !claims.email) return null;
  try {
    const key = (await googleKeys()).find(candidate => candidate.kid === header.kid && candidate.kty === 'RSA');
    if (!key) return null;
    if (typeof key.n !== 'string' || typeof key.e !== 'string' || key.kty !== 'RSA') return null;
    const jwk: JsonWebKey = {kty: 'RSA', n: key.n, e: key.e, alg: 'RS256', ext: true};
    const cryptoKey = await crypto.subtle.importKey('jwk', jwk,
      {name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256'}, false, ['verify']);
    const valid = await crypto.subtle.verify('RSASSA-PKCS1-v1_5', cryptoKey,
      decodeBase64Url(parts[2]) as BufferSource, new TextEncoder().encode(`${parts[0]}.${parts[1]}`));
    if (!valid) return null;
    return {
      sub: claims.sub,
      email: claims.email.toLowerCase(),
      emailVerified: true,
      name: typeof claims.name === 'string' ? claims.name : '',
      picture: typeof claims.picture === 'string' ? claims.picture : '',
      exp: claims.exp,
      iat: claims.iat,
    };
  } catch {
    return null;
  }
}
