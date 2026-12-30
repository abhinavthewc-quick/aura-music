/* Artist photos dropped into public/artist-photos/. A file matches an artist
   when its name contains the artist name, ignoring spaces and dashes, so the
   same photo can be saved as "a r rahman.jpg" or "ar-rahman.jpg". Only a
   file that exists is used; artists without one keep their current image. */
const PHOTO_DIR = 'artist-photos';
const PHOTO_EXT = ['.jpg', '.jpeg', '.png', '.webp'];

function nameKey(value: string): string {
  return String(value || '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '');
}

/* Spellings that differ between a catalogue credit and the saved file. */
const PHOTO_ALIASES: Record<string, string[]> = {
  'sai-abhyankkar': ['sai-abhyankar'],
  'a-r-rahman': ['ar-rahman', 'a-r-rahman'],
};

export function artistPhotoKeys(name: string): string[] {
  const key = nameKey(name);
  if (!key) return [];
  const forms = new Set<string>([key, key.replace(/-/g, '')]);
  for (const alias of PHOTO_ALIASES[key] || []) forms.add(alias);
  return [...forms];
}

export function artistPhotoCandidates(name: string): string[] {
  const urls: string[] = [];
  for (const form of artistPhotoKeys(name)) for (const ext of PHOTO_EXT) urls.push(`${PHOTO_DIR}/${form}${ext}`);
  return urls;
}

/* Photos that ship with the app. Surfaces that render synchronously (the
   Library artist grid, tiles and cards) use these immediately. */
const KNOWN_PHOTOS: Record<string, string> = {
  'a-r-rahman': `${PHOTO_DIR}/a-r-rahman.jpg`,
  'jakes-bejoy': `${PHOTO_DIR}/jakes-bejoy.jpg`,
  'anirudh-ravichander': `${PHOTO_DIR}/anirudh-ravichander.jpg`,
  'm-g-sreekumar': `${PHOTO_DIR}/m-g-sreekumar.jpg`,
  'sai-abhyankkar': `${PHOTO_DIR}/sai-abhyankar.jpg`,
  'sai-abhyankar': `${PHOTO_DIR}/sai-abhyankar.jpg`,
};

export function knownArtistPhoto(name: string): string {
  for (const form of artistPhotoKeys(name)) {
    if (KNOWN_PHOTOS[form]) return KNOWN_PHOTOS[form];
  }
  return '';
}

const existsCache = new Map<string, boolean>();

/* Non-blocking existence check. Uses a HEAD request and caches the result so
   the same file is never checked twice. A static host can answer 200 with an
   HTML fallback for a missing file, so the content type must be an image. */
export async function imageExists(url: string): Promise<boolean> {
  if (existsCache.has(url)) return existsCache.get(url) as boolean;
  try {
    const response = await fetch(url, { method: 'HEAD', cache: 'force-cache' });
    const type = response.headers.get('content-type') || '';
    const exists = response.ok && (!type || type.toLowerCase().startsWith('image/'));
    existsCache.set(url, exists);
    return exists;
  } catch {
    return new Promise<boolean>((resolve) => {
      const image = new Image();
      image.onload = () => { existsCache.set(url, true); resolve(true); };
      image.onerror = () => { existsCache.set(url, false); resolve(false); };
      image.src = url;
    });
  }
}

export async function artistPhotoFor(name: string, current?: string): Promise<string> {
  const known = knownArtistPhoto(name);
  if (known) return known;
  for (const url of artistPhotoCandidates(name)) {
    if (await imageExists(url)) return url;
  }
  return current || '';
}
