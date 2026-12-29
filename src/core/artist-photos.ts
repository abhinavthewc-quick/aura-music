/* Artist photos dropped into public/artist-photos/. A file matches an artist
   when its name contains the artist name, ignoring spaces and dashes, so the
   same photo can be saved as "a r rahman.jpg" or "ar-rahman.jpg". Only a
   file that exists is used; artists without one keep their current image. */
const PHOTO_DIR = 'artist-photos';
const PHOTO_EXT = ['.jpg', '.jpeg', '.png', '.webp'];

function nameKey(value: string): string {
  return String(value || '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '');
}

export function artistPhotoCandidates(name: string): string[] {
  const key = nameKey(name);
  if (!key) return [];
  /* Try the dashed form first, then the same name without dashes. */
  const forms = [key, key.replace(/-/g, '')];
  const urls: string[] = [];
  for (const form of forms) for (const ext of PHOTO_EXT) urls.push(`${PHOTO_DIR}/${form}${ext}`);
  return urls;
}

const existsCache = new Map<string, boolean>();

/* Non-blocking existence check. Uses a HEAD request and caches the result so
   the same file is never checked twice. Falls back to an image load when HEAD
   is unavailable (some static hosts reject it). */
export async function imageExists(url: string): Promise<boolean> {
  if (existsCache.has(url)) return existsCache.get(url) as boolean;
  try {
    const response = await fetch(url, { method: 'HEAD', cache: 'force-cache' });
    const exists = response.ok;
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
  for (const url of artistPhotoCandidates(name)) {
    if (await imageExists(url)) return url;
  }
  return current || '';
}