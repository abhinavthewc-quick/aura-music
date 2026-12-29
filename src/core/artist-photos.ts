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

function imageExists(url: string): boolean {
  try {
    const request = new XMLHttpRequest();
    request.open('GET', url, false);
    request.send();
    return request.status >= 200 && request.status < 300;
  } catch { return false; }
}

export function artistPhotoFor(name: string, current?: string): string {
  for (const url of artistPhotoCandidates(name)) {
    if (imageExists(url)) return url;
  }
  return current || '';
}
