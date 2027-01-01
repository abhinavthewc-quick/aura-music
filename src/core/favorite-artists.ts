import { artistMatchKey } from './artist-names';

/* Artists the listener chose as favourites. Home shows a recommendation
   rail with songs by these artists only; with no favourites the Home feed
   stays unchanged. Stored in this browser, never on a server. */
const KEY = 'auraFavoriteArtists_v1';

let cache: string[] | null = null;

function read(): string[] {
  if (cache) return cache;
  try {
    const parsed = JSON.parse(localStorage.getItem(KEY) || '[]');
    cache = Array.isArray(parsed)
      ? parsed.filter((value): value is string => typeof value === 'string' && value.trim().length > 0)
      : [];
  } catch {
    cache = [];
  }
  return cache;
}

export function favoriteArtists(): string[] {
  return [...read()];
}

export function isFavoriteArtist(name: string): boolean {
  const match = artistMatchKey(name);
  if (!match) return false;
  return read().some((entry) => artistMatchKey(entry) === match);
}

export function toggleFavoriteArtist(name: string): boolean {
  const clean = String(name || '').trim();
  if (!clean) return false;
  const match = artistMatchKey(clean);
  const current = read();
  const exists = current.some((entry) => artistMatchKey(entry) === match);
  const next = exists ? current.filter((entry) => artistMatchKey(entry) !== match) : [...current, clean];
  cache = next;
  try { localStorage.setItem(KEY, JSON.stringify(next)); } catch { /* the selection still holds for this tab */ }
  window.dispatchEvent(new CustomEvent('aura:favorite-artists-changed'));
  return !exists;
}

window.addEventListener('storage', (event) => {
  if (event.key === KEY) cache = null;
});
