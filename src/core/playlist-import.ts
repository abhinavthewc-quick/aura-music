/* Reading playlists from other apps. TXT and CSV files hold song names and
   artist names only, so everything here stays plain text: no network, no
   storage. The playlists feature matches each row against the library. */

export interface ImportedTrack { title: string; artist: string; plain?: boolean }
export interface ImportedPlaylist { title: string; tracks: ImportedTrack[] }

const TITLE_HEADERS = new Set(['title', 'track', 'track name', 'track title', 'song', 'song title', 'song name', 'name']);
const ARTIST_HEADERS = new Set(['artist', 'artists', 'artist name', 'artist names', 'album artist', 'albumartist', 'creator', 'band', 'author']);
const TIME_PREFIX = /^(?:\[\d{1,3}:\d{2}(?::\d{2})?\]|\d{1,3}:\d{2}(?::\d{2})?)\s*[-–—]?\s*/;
const LIST_MARKER = /^(?:[-–—*•·]+|\d{1,3}[.)])\s*/;

function unquote(value: string): string {
  const text = value.trim();
  return /^".*"$/s.test(text) ? text.slice(1, -1).replace(/""/g, '"').trim() : text;
}

function cleanCell(value: string): string {
  return unquote(String(value ?? '')).replace(TIME_PREFIX, '').trim();
}

function splitRow(line: string, delimiter: string): string[] {
  const cells: string[] = [];
  let cell = '';
  let quoted = false;
  for (let index = 0; index < line.length; index += 1) {
    const character = line[index];
    if (quoted) {
      if (character === '"' && line[index + 1] === '"') { cell += '"'; index += 1; }
      else if (character === '"') quoted = false;
      else cell += character;
    } else if (character === '"') quoted = true;
    else if (character === delimiter) { cells.push(cell); cell = ''; }
    else cell += character;
  }
  cells.push(cell);
  return cells.map(cleanCell);
}

function pairFromLine(line: string): ImportedTrack | null {
  const text = cleanCell(line.replace(LIST_MARKER, ''));
  if (!text || text.startsWith('#')) return null;
  const parts = text.split(/\s+(?:[-–—|]|\/)\s+|\t+|\s*\|\s*/).map((part) => part.trim()).filter(Boolean);
  if (parts.length >= 2) return { title: parts[0], artist: parts.slice(1).join(' ') };
  return { title: text, artist: '' };
}

function isHeaderRow(cells: string[]): boolean {
  const lower = cells.map((cell) => cell.toLowerCase().trim());
  return lower.some((cell) => TITLE_HEADERS.has(cell) || ARTIST_HEADERS.has(cell));
}

export function parseImportedPlaylist(content: string, fallbackTitle = 'Imported playlist'): ImportedPlaylist {
  const text = String(content || '').replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n');
  const lines = text.split('\n').map((line) => line.trim()).filter(Boolean).slice(0, 5000);
  const tracks: ImportedTrack[] = [];
  const seen = new Set<string>();
  const add = (title: string, artist: string, plain = false) => {
    const cleanTitle = title.trim().slice(0, 200);
    const cleanArtist = artist.trim().slice(0, 200);
    if (!cleanTitle || TITLE_HEADERS.has(cleanTitle.toLowerCase())) return;
    const key = `${cleanTitle.toLowerCase()}|${cleanArtist.toLowerCase()}`;
    if (seen.has(key)) return;
    seen.add(key);
    tracks.push(plain && cleanArtist ? { title: cleanTitle, artist: cleanArtist, plain: true } : { title: cleanTitle, artist: cleanArtist });
  };

  const first = lines[0] || '';
  const delimiter = [',', ';', '\t'].find((mark) => first.split(mark).length > 1) || '';
  if (delimiter) {
    const header = splitRow(first, delimiter);
    let titleIndex = 0;
    let artistIndex = header.length > 1 ? 1 : -1;
    if (isHeaderRow(header)) {
      const lower = header.map((cell) => cell.toLowerCase().trim());
      titleIndex = lower.findIndex((cell) => TITLE_HEADERS.has(cell));
      artistIndex = lower.findIndex((cell) => ARTIST_HEADERS.has(cell));
      if (titleIndex < 0) titleIndex = artistIndex === 0 ? 1 : 0;
      lines.shift();
    }
    for (const line of lines) {
      const cells = splitRow(line, delimiter);
      const title = cells[titleIndex] ?? '';
      const artist = artistIndex >= 0 ? cells[artistIndex] ?? '' : '';
      add(title, artist);
    }
  } else {
    for (const line of lines) {
      const pair = pairFromLine(line);
      if (pair) add(pair.title, pair.artist, true);
    }
  }
  return { title: fallbackTitle.trim().slice(0, 60) || 'Imported playlist', tracks };
}
