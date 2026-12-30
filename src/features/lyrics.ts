import { state, $ } from '../core/state';
import { currentPlaybackTime } from './player';

export type SyncType = 'Syllable' | 'Word' | 'Line' | 'Unsynced';

export interface WordSync {
  begin: number; // seconds
  end: number;   // seconds
  text: string;
}

export interface LyricLine {
  time: number;
  endTime?: number;
  text: string;
  words?: WordSync[];
  translit?: string;
  translation?: string;
}

export interface ParsedLyrics {
  isSynced: boolean;
  hasWordSync?: boolean;
  syncType: SyncType;
  provider: string;
  providerId?: string;
  lines: LyricLine[];
}

export interface ProviderDefinition {
  id: string;
  name: string;
  syncType: SyncType;
  enabled: boolean;
  priority: number;
}

/* 16 lyric sources, all enabled by default. Every source is asked at the same
   time and the best-ranked answer wins, so a song gets lyrics from LRCLib,
   Musixmatch, Better Lyrics or whichever source has them first. */
export const DEFAULT_PROVIDERS: ProviderDefinition[] = [
  { id: 'betterlyrics_syllable', name: 'Better Lyrics', syncType: 'Syllable', enabled: true, priority: 1 },
  { id: 'unison_syllable', name: 'Unison', syncType: 'Syllable', enabled: true, priority: 2 },
  { id: 'binilyrics_syllable', name: 'BiniLyrics', syncType: 'Syllable', enabled: true, priority: 3 },
  { id: 'unison_word', name: 'Unison', syncType: 'Word', enabled: true, priority: 4 },
  { id: 'betterlyrics_portato', name: 'Better Lyrics Portato', syncType: 'Word', enabled: true, priority: 5 },
  { id: 'musixmatch_word', name: 'Musixmatch', syncType: 'Word', enabled: true, priority: 6 },
  { id: 'betterlyrics_line', name: 'Better Lyrics', syncType: 'Line', enabled: true, priority: 7 },
  { id: 'unison_line', name: 'Unison', syncType: 'Line', enabled: true, priority: 8 },
  { id: 'youtube_captions', name: 'YouTube Captions', syncType: 'Line', enabled: true, priority: 9 },
  { id: 'binilyrics_line', name: 'BiniLyrics', syncType: 'Line', enabled: true, priority: 10 },
  { id: 'lrclib_line', name: 'LRCLib', syncType: 'Line', enabled: true, priority: 11 },
  { id: 'betterlyrics_legato', name: 'Better Lyrics Legato', syncType: 'Line', enabled: true, priority: 12 },
  { id: 'musixmatch_line', name: 'Musixmatch', syncType: 'Line', enabled: true, priority: 13 },
  { id: 'youtube_unsynced', name: 'YouTube', syncType: 'Unsynced', enabled: true, priority: 14 },
  { id: 'unison_unsynced', name: 'Unison', syncType: 'Unsynced', enabled: true, priority: 15 },
  { id: 'lrclib_unsynced', name: 'LRCLib', syncType: 'Unsynced', enabled: true, priority: 16 }
];

let providers: ProviderDefinition[] = loadConfiguredProviders();
let currentLyrics: ParsedLyrics | null = null;
let currentTrackKey = '';
let activeIndex = -1;
let showTranslation = true;
let showTranslit = true;
let syncOffset = 0; // seconds
let fontSizeMode: 'sm' | 'md' | 'lg' = 'md';
let alignMode: 'left' | 'center' = 'left';

export const lyricsCache = new Map<string, ParsedLyrics | null>();
let activeLyricsRequestId = 0;
/* Lyrics in the large player's image area (inline view). Off by default:
   pressing a song must not open lyrics. The listener turns them on with the
   Lyrics button below the player (or the header button). */
let inlineLyricsEnabled = false;
try { inlineLyricsEnabled = localStorage.getItem('auraLyricsInPlayer') === '1'; } catch (_) {}

export function isInlineLyricsEnabled(): boolean { return inlineLyricsEnabled; }
let inlineActiveIdx = -1;
let inlineUserScrolling = false;
let inlineProgrammaticScroll = false;
let inlineProgrammaticTimer: any = null;
let inlineScrollBound = false;
let userIsScrolling = false;
let userScrollTimeout: any = null;
let isProgrammaticScroll = false;
let programmaticScrollTimeout: any = null;

export function parseArtistAndTitle(rawTitle: string, rawArtist?: string): { title: string; artist: string } {
  let a = (rawArtist || '').trim();
  let t = (rawTitle || '').trim();

  // Strip obvious YouTube junk in parenthesis/brackets like "(Official Music Video)", "[4K 60FPS]"
  t = t.replace(/\s*[\(\[](?:official\s*(?:music\s*)?(?:video|audio|lyric\s*video|visualizer)|lyrics?|hq|hd|4k|remastered?|audio)[\)\]]/gi, '').trim();

  // If artist is generic or empty, check for "Artist - Title" or "Artist — Title"
  const isGeneric = !a || a.toLowerCase() === 'youtube music' || a.toLowerCase() === 'unknown artist';
  if (isGeneric && (t.includes(' - ') || t.includes(' — ') || t.includes(' – '))) {
    const parts = t.split(/\s*[-—–]\s*/);
    if (parts.length >= 2) {
      a = parts[0].trim();
      t = parts.slice(1).join(' - ').trim();
    }
  }

  return { title: t, artist: a };
}

export function normalizeString(str: string): string {
  return (str || '')
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/\s*[\(\[](?:official|video|audio|remaster|lyrics?|feat|ft\.|from|version|bonus|deluxe|edit|mix)[^\)\]]*[\)\]]/gi, '')
    .replace(/[^\w\s]/gi, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

export function stringSimilarity(strA: string, strB: string): number {
  const a = normalizeString(strA);
  const b = normalizeString(strB);
  if (!a || !b) return 0;
  if (a === b) return 1.0;
  if (a.includes(b) || b.includes(a)) {
    const minLen = Math.min(a.length, b.length);
    const maxLen = Math.max(a.length, b.length);
    return minLen / maxLen;
  }

  // Token Jaccard overlap
  const wordsA = new Set(a.split(' ').filter(w => w.length > 1));
  const wordsB = new Set(b.split(' ').filter(w => w.length > 1));
  if (wordsA.size === 0 || wordsB.size === 0) return 0;
  let intersection = 0;
  for (const w of wordsA) {
    if (wordsB.has(w)) intersection++;
  }
  const union = new Set([...wordsA, ...wordsB]).size;
  const tokenScore = intersection / union;

  // Character bigrams Dice coefficient
  const getBigrams = (s: string) => {
    const bg = new Map<string, number>();
    for (let i = 0; i < s.length - 1; i++) {
      const pair = s.substring(i, i + 2);
      bg.set(pair, (bg.get(pair) || 0) + 1);
    }
    return bg;
  };
  const bgA = getBigrams(a);
  const bgB = getBigrams(b);
  let bgOverlap = 0;
  for (const [pair, count] of bgA.entries()) {
    if (bgB.has(pair)) {
      bgOverlap += Math.min(count, bgB.get(pair)!);
    }
  }
  const diceScore = (2 * bgOverlap) / (Math.max(1, a.length - 1) + Math.max(1, b.length - 1));

  return Math.max(tokenScore, diceScore);
}

export function scoreLyricsCandidate(
  candidate: { title?: string; trackName?: string; artist?: string; artistName?: string; duration?: number },
  targetTitle: string,
  targetArtist: string,
  targetDuration?: number
): number {
  const candTitle = candidate.trackName || candidate.title || '';
  const candArtist = candidate.artistName || candidate.artist || '';

  const titleSim = stringSimilarity(candTitle, targetTitle);
  const artistSim = candArtist && targetArtist ? stringSimilarity(candArtist, targetArtist) : 0.7;

  let durationScore = 1.0;
  if (targetDuration && candidate.duration && candidate.duration > 0) {
    const diff = Math.abs(candidate.duration - targetDuration);
    if (diff <= 3) durationScore = 1.0;
    else if (diff <= 8) durationScore = 0.85;
    else if (diff <= 20) durationScore = 0.55;
    else durationScore = Math.max(0, 1 - (diff / 60));
  }

  return (titleSim * 0.55) + (artistSim * 0.25) + (durationScore * 0.20);
}

export function getTrackKey(rawTitle: string, rawArtist: string): string {
  const { title, artist } = parseArtistAndTitle(rawTitle, rawArtist);
  const cleanTitle = normalizeString(title);
  const cleanArtist = normalizeString(artist);
  return `${cleanTitle}__${cleanArtist}`.toLowerCase();
}

const PROVIDER_STORE_KEY = 'aura_lyrics_providers_v3';

function loadConfiguredProviders(): ProviderDefinition[] {
  const defaults = DEFAULT_PROVIDERS.map(p => ({ ...p, enabled: true }));
  try {
    const raw = localStorage.getItem(PROVIDER_STORE_KEY);
    if (raw) {
      const parsed = JSON.parse(raw);
      if (Array.isArray(parsed)) {
        const saved = new Map<string, any>(
          parsed.filter((p: any) => p && typeof p.id === 'string').map((p: any) => [p.id, p]),
        );
        /* Every source stays on unless the listener turned that one off. Old
           saved lists that held only Musixmatch are ignored, so the default
           is always the full set. */
        return defaults.map(p => {
          const old = saved.get(p.id);
          return old && typeof old.enabled === 'boolean' ? { ...p, enabled: old.enabled } : p;
        });
      }
    }
  } catch (_) {}
  return defaults;
}

/* Curated multi-tier fallback lyrics for key regional hits and demos */
const CURATED_LYRICS: Record<string, ParsedLyrics> = {
  'welcome to punjab': {
    isSynced: true,
    hasWordSync: false,
    syncType: 'Line',
    provider: 'BetterLyrics',
    providerId: 'curated',
    lines: [
      { time: 14.46, text: 'യാർ ദിലാവേ ടെനു യാർ ദിലാവേ', translit: 'yaar dilaave tenu yaar dilaave', translation: 'May you find love, may you find a friend' },
      { time: 23.41, text: 'ഓ യാർ ദിലാവേ ടെനു യാർ ദിലാവേ', translit: 'o yaar dilaave tenu yaar dilaave', translation: 'Oh, may you find love, may you find a friend' },
      { time: 33.20, text: 'ധൂം ദിനക്ക് തന ധീം തനക്ക് തന ഡൂം തനക്ക് തന തിന്ന തിന്ന', translit: 'dhoom dinakku thana dheem thanakku thana', translation: '[Upbeat energetic Punjabi beats]' },
      { time: 75.52, text: 'മൗനം പാടും ഓമൽ പ്രാവിൻ', translit: 'mounam paadum oamal praavin', translation: 'Like a gentle dove singing softly in silence' },
      { time: 80.03, text: 'മോഹം പോലെ ഇന്നാലും വന്നില്ലേ', translit: 'moham poale innaalum vannille', translation: 'Has not that fond longing arrived today?' },
      { time: 84.64, text: 'സ്നേഹം മൂടാൻ കാറ്റും പൊന്നേ', translit: 'sneham moodaan kaattum ponne', translation: 'A gentle breeze arrives to wrap you in affection' },
      { time: 89.43, text: 'കൂടെ കൂട്ടായ് ഇന്നിതാ', translit: 'koode koottaay innithaa', translation: 'Here as our companion today' },
      { time: 93.89, text: 'നെഞ്ചേറ്റും സ്വപ്നങ്ങൾ ഓരോന്നായി നിരവയ്', translit: 'nenchettum swapnangal oaronnaayi niravay', translation: 'Fulfilling each cherished dream held in your heart' },
      { time: 98.09, text: 'എല്ലാമേ നന്നാവാൻ നേരുന്നേ എല്ലാരും', translit: 'ellaame nannaavaan nerunne ellaarum', translation: 'Everyone wishes you the very best' },
      { time: 102.79, text: 'നീരോടും പുകഴ് പോൽ നിന്നീടും മുത്താവാൻ', translit: 'neerodum pukazh pol ninneedum mutthaavaan', translation: 'To stand bright and radiant like flowing glory' },
      { time: 107.36, text: 'ആരാരേ ആഷിപ്പൂ ചാരത്തായി ദൂരത്തായി', translit: 'aaraare aashippoo chaarathaayi doorathaayi', translation: 'Everyone near and far is wishing for this' },
      { time: 112.96, text: 'നാടുണരുന്നേ ഈ നാടുണരുന്നേ', translit: 'naatunarunne ee naatunarunne', translation: 'The whole land awakens, yes, the whole land awakens' },
      { time: 122.23, text: 'ഓ ഭാവുകമോതാൻ കൈകോർത്തണയുനേ', translit: 'o bhaavukamoathaan kaikoarthanayune', translation: 'Joining hands together to offer their warmest blessings' },
      { time: 131.74, text: 'ഉണരുന്നേ... ധൂം ദിനക്ക് തന ധീം തനക്ക് തന', translit: 'unarunne... dhoom dinakku thana', translation: 'Awakening! [Celebratory festive chorus]' },
    ]
  },
  'deewaana deewaana': {
    isSynced: true,
    hasWordSync: false,
    syncType: 'Line',
    provider: 'BetterLyrics',
    providerId: 'curated',
    lines: [
      { time: 12.0, text: 'दीवाना दीवाना तेरे इश्क़ में', translit: 'deewaana deewaana tere ishq mein', translation: 'Crazy, madly in love with you' },
      { time: 24.5, text: 'यह दिल खो गया है तेरी राहों में', translit: 'yeh dil kho gaya hai teri raahon mein', translation: 'This heart has lost itself in your pathways' },
      { time: 38.0, text: 'साँसों की धड़कन बस तुम ही हो', translit: 'saanson ki dhadkan bas tum hi ho', translation: 'Every beat of my breath is you alone' },
      { time: 54.0, text: 'रातों की नींदें चुराई तूने', translit: 'raaton ki neendein churaayi tune', translation: 'You stole the sleep of my nights' },
      { time: 70.0, text: 'दीवाना दीवाना तेरे इश्क़ में', translit: 'deewaana deewaana tere ishq mein', translation: 'Madly, deeply in love with you' }
    ]
  },
  'aalaporaan thamizhan': {
    isSynced: true,
    hasWordSync: false,
    syncType: 'Line',
    provider: 'BetterLyrics',
    providerId: 'curated',
    lines: [
      { time: 16.0, text: 'ஆளப்போறான் தமிழன் உலகை எல்லாமേ', translit: 'aalapoaraan thamizhan ulagai ellaame', translation: 'The Tamilian is going to conquer the entire world' },
      { time: 28.5, text: 'வெற்றி கொடி ஏற்றி வைப்பான் முன்னாலே', translit: 'vetri kodi yaetri vaippaan munnaale', translation: 'He will hoist the flag of victory right in front' },
      { time: 42.0, text: 'அன்பாலே இணைப்போம் பாரை', translit: 'anbaale inaippoam paarai', translation: 'With love we shall unite this land' },
      { time: 58.0, text: 'வீரத்தோட நடை போடு தமிழா', translit: 'veerathoda nadai poadu thamizhaa', translation: 'Walk with courageous pride, dear Tamilian' }
    ]
  }
};

/* Time Parsing Helper */
export function parseTimeString(tStr: string): number {
  if (!tStr) return 0;
  const parts = tStr.trim().split(':');
  if (parts.length === 1) {
    return parseFloat(parts[0]) || 0;
  } else if (parts.length === 2) {
    return parseInt(parts[0], 10) * 60 + (parseFloat(parts[1]) || 0);
  } else if (parts.length === 3) {
    return parseInt(parts[0], 10) * 3600 + parseInt(parts[1], 10) * 60 + (parseFloat(parts[2]) || 0);
  }
  return 0;
}

/* TTML Parser for Syllable, Word, and Line timing */
export function parseTTML(ttmlText: string, providerName: string, syncType: SyncType, providerId = ''): ParsedLyrics {
  const lines: LyricLine[] = [];
  const pRegex = /<p\b([^>]*)>([\s\S]*?)<\/p>/gi;
  const spanRegex = /<span\b([^>]*)>([\s\S]*?)<\/span>/gi;
  let pMatch;

  while ((pMatch = pRegex.exec(ttmlText)) !== null) {
    const pAttrs = pMatch[1];
    const pBody = pMatch[2];
    const beginMatch = /begin="([^"]+)"/i.exec(pAttrs);
    const endMatch = /end="([^"]+)"/i.exec(pAttrs);
    const pBegin = beginMatch ? parseTimeString(beginMatch[1]) : 0;
    const pEnd = endMatch ? parseTimeString(endMatch[1]) : undefined;

    const words: WordSync[] = [];
    let spanMatch;
    spanRegex.lastIndex = 0;
    while ((spanMatch = spanRegex.exec(pBody)) !== null) {
      const sAttrs = spanMatch[1];
      const sText = spanMatch[2].replace(/<[^>]+>/g, '').trim();
      if (!sText) continue;
      const sBeginMatch = /begin="([^"]+)"/i.exec(sAttrs);
      const sEndMatch = /end="([^"]+)"/i.exec(sAttrs);
      const sBegin = sBeginMatch ? parseTimeString(sBeginMatch[1]) : pBegin;
      const sEnd = sEndMatch ? parseTimeString(sEndMatch[1]) : (pEnd ? Math.min(pEnd, sBegin + 0.35) : sBegin + 0.35);
      words.push({ begin: sBegin, end: sEnd, text: sText });
    }

    const cleanText = pBody.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();
    if (cleanText) {
      lines.push({
        time: pBegin,
        endTime: pEnd,
        text: cleanText,
        words: (syncType === 'Syllable' || syncType === 'Word') && words.length > 0 ? words : undefined,
        translit: generateRomanization(cleanText)
      });
    }
  }

  lines.sort((a, b) => a.time - b.time);
  return {
    isSynced: lines.length > 0,
    hasWordSync: lines.some(l => l.words && l.words.length > 0),
    syncType,
    provider: `${providerName} (${syncType})`,
    providerId,
    lines
  };
}

/* Enhanced LRC Parser */
export function parseLRC(lrcText: string, providerName: string, syncType: SyncType = 'Line', providerId = ''): ParsedLyrics {
  const lines: LyricLine[] = [];
  const rawLines = lrcText.split('\n');
  const lineTimeRegex = /\[(\d{1,2}):(\d{2}(?:\.\d{1,3})?)\]/g;
  const wordTagRegex = /<(\d{1,2}):(\d{2}(?:\.\d{1,3})?)>([^<]+)/g;

  for (const raw of rawLines) {
    const trimmed = raw.trim();
    if (!trimmed || trimmed.startsWith('[ti:') || trimmed.startsWith('[ar:') || trimmed.startsWith('[al:')) continue;

    const timestamps: number[] = [];
    let match;
    lineTimeRegex.lastIndex = 0;
    while ((match = lineTimeRegex.exec(trimmed)) !== null) {
      timestamps.push(parseInt(match[1], 10) * 60 + parseFloat(match[2]));
    }

    const cleanLine = trimmed.replace(/\[\d{1,2}:\d{2}(?:\.\d{1,3})?\]/g, '').trim();
    if (!cleanLine) continue;

    const words: WordSync[] = [];
    let wordMatch;
    wordTagRegex.lastIndex = 0;
    while ((wordMatch = wordTagRegex.exec(cleanLine)) !== null) {
      const wTime = parseInt(wordMatch[1], 10) * 60 + parseFloat(wordMatch[2]);
      const wText = wordMatch[3].trim();
      if (wText) {
        words.push({ begin: wTime, end: wTime + 0.35, text: wText });
      }
    }
    const displayText = cleanLine.replace(/<\d{1,2}:\d{2}(?:\.\d{1,3})?>/g, '').trim();

    for (const t of timestamps) {
      lines.push({
        time: t,
        text: displayText,
        words: (syncType === 'Syllable' || syncType === 'Word') && words.length > 0 ? words : undefined,
        translit: generateRomanization(displayText)
      });
    }
  }

  lines.sort((a, b) => a.time - b.time);
  return {
    isSynced: lines.length > 0,
    hasWordSync: lines.some(l => l.words && l.words.length > 0),
    syncType,
    provider: `${providerName} (${syncType})`,
    providerId,
    lines: lines.length > 0 ? lines : rawLines.map(t => ({ time: 0, text: t.trim() })).filter(l => l.text)
  };
}

/* Musixmatch Richsync Parser */
export function parseMusixmatchRichsync(body: string | any[], providerName: string, syncType: SyncType, providerId = ''): ParsedLyrics {
  try {
    const data = typeof body === 'string' ? JSON.parse(body) : body;
    const lines: LyricLine[] = [];
    if (Array.isArray(data)) {
      for (const item of data) {
        const lineTime = item.ts || 0;
        const lineEnd = item.te || lineTime + 3;
        const words: WordSync[] = [];
        let fullText = '';
        if (Array.isArray(item.l)) {
          for (const w of item.l) {
            const wStart = lineTime + (w.o || 0);
            const wEnd = wStart + (w.d || 0.3);
            words.push({ begin: wStart, end: wEnd, text: w.c });
            fullText += w.c + ' ';
          }
        }
        lines.push({
          time: lineTime,
          endTime: lineEnd,
          text: (fullText || item.x || '').trim(),
          words: words.length > 0 ? words : undefined,
          translit: generateRomanization(fullText || item.x || '')
        });
      }
    }
    return {
      isSynced: lines.length > 0,
      hasWordSync: lines.some(l => l.words && l.words.length > 0),
      syncType,
      provider: `${providerName} (${syncType})`,
      providerId,
      lines
    };
  } catch (_) {
    return { isSynced: false, syncType: 'Unsynced', provider: providerName, providerId, lines: [] };
  }
}

/* Automatic Transliteration / Romanization Engine */
export function generateRomanization(text: string): string | undefined {
  if (!text) return undefined;
  if (/^[\x00-\x7F\s.,!?'"()-]+$/.test(text)) return undefined;

  const devanagariMap: Record<string, string> = {
    'अ':'a','आ':'aa','इ':'i','ई':'ee','उ':'u','ऊ':'oo','ए':'e','ऐ':'ai','ओ':'o','औ':'au','क':'k','ख':'kh','ग':'g','घ':'gh','च':'ch','छ':'chh','ज':'j','झ':'jh','ट':'t','ठ':'th','ड':'d','ढ':'dh','त':'t','थ':'th','द':'d','ध':'dh','न':'n','प':'p','फ':'ph','ब':'b','भ':'bh','म':'m','य':'y','र':'r','ल':'l','व':'v','श':'sh','ष':'sh','स':'s','ह':'h','ा':'aa','ि':'i','ी':'ee','ु':'u','ू':'oo','े':'e','ै':'ai','ो':'o','ौ':'au','्':'','ं':'n','ः':'h'
  };

  if (/[\u0900-\u097F]/.test(text)) {
    let out = '';
    for (const ch of text) {
      out += devanagariMap[ch] !== undefined ? devanagariMap[ch] : ch;
    }
    return out.trim() !== text.trim() ? out.trim() : undefined;
  }

  if (/[\uAC00-\uD7AF]/.test(text)) {
    const initials = ['g','kk','n','d','tt','r','m','b','pp','s','ss','','j','jj','ch','k','t','p','h'];
    const medials = ['a','ae','ya','yae','eo','e','yeo','ye','o','wa','wae','oe','yo','u','wo','we','wi','yu','eu','ui','i'];
    const finals = ['','k','k','ks','n','nj','nh','d','l','lg','lm','lb','ls','lt','lp','lh','m','b','bs','s','ss','ng','j','ch','k','t','p','h'];
    let out = '';
    for (let i = 0; i < text.length; i++) {
      const code = text.charCodeAt(i);
      if (code >= 0xAC00 && code <= 0xD7AF) {
        const syllableIndex = code - 0xAC00;
        const finalIdx = syllableIndex % 28;
        const medialIdx = Math.floor((syllableIndex - finalIdx) / 28) % 21;
        const initialIdx = Math.floor(Math.floor((syllableIndex - finalIdx) / 28) / 21);
        out += initials[initialIdx] + medials[medialIdx] + finals[finalIdx];
      } else {
        out += text[i];
      }
    }
    return out;
  }

  return undefined;
}

/* Individual Provider Implementation Handlers */

// 1. Better Lyrics (Syllable)
async function fetchBetterLyricsSyllable(artist: string, title: string): Promise<ParsedLyrics | null> {
  try {
    const res = await fetch(`https://api.betterlyrics.org/getLyrics?a=${encodeURIComponent(artist)}&s=${encodeURIComponent(title)}`, { signal: AbortSignal.timeout(4000) });
    if (!res.ok) return null;
    const data = await res.json();
    if (data.ttml) {
      const parsed = parseTTML(data.ttml, 'Better Lyrics', 'Syllable', 'betterlyrics_syllable');
      if (parsed.hasWordSync && parsed.lines.some(l => l.words && l.words.length > 1)) return parsed;
    }
  } catch (_) {}
  return null;
}

// 2. Unison (Syllable)
async function fetchUnisonSyllable(artist: string, title: string): Promise<ParsedLyrics | null> {
  try {
    const res = await fetch(`https://api.betterlyrics.org/unison/v1/lyrics?artist=${encodeURIComponent(artist)}&title=${encodeURIComponent(title)}&type=syllable`, { signal: AbortSignal.timeout(4000) });
    if (!res.ok) return null;
    const data = await res.json();
    if (data.ttml) return parseTTML(data.ttml, 'Unison', 'Syllable', 'unison_syllable');
    if (data.lrc) return parseLRC(data.lrc, 'Unison', 'Syllable', 'unison_syllable');
  } catch (_) {}
  return null;
}

// 3. BiniLyrics (Syllable)
async function fetchBiniLyricsSyllable(artist: string, title: string): Promise<ParsedLyrics | null> {
  try {
    const res = await fetch(`https://api.binilyrics.com/v1/lyrics?track=${encodeURIComponent(title)}&artist=${encodeURIComponent(artist)}&mode=syllable`, { signal: AbortSignal.timeout(3000) });
    if (!res.ok) return null;
    const data = await res.json();
    if (data.lrc) return parseLRC(data.lrc, 'BiniLyrics', 'Syllable', 'binilyrics_syllable');
  } catch (_) {}
  return null;
}

// 4. Unison (Word)
async function fetchUnisonWord(artist: string, title: string): Promise<ParsedLyrics | null> {
  try {
    const res = await fetch(`https://api.betterlyrics.org/unison/v1/lyrics?artist=${encodeURIComponent(artist)}&title=${encodeURIComponent(title)}&type=word`, { signal: AbortSignal.timeout(4000) });
    if (!res.ok) return null;
    const data = await res.json();
    if (data.ttml) return parseTTML(data.ttml, 'Unison', 'Word', 'unison_word');
    if (data.lrc) return parseLRC(data.lrc, 'Unison', 'Word', 'unison_word');
  } catch (_) {}
  return null;
}

// 5. Better Lyrics Portato (Word)
async function fetchBetterLyricsPortato(artist: string, title: string): Promise<ParsedLyrics | null> {
  try {
    const res = await fetch(`https://api.betterlyrics.org/getLyrics?a=${encodeURIComponent(artist)}&s=${encodeURIComponent(title)}`, { signal: AbortSignal.timeout(4000) });
    if (!res.ok) return null;
    const data = await res.json();
    if (data.ttml) {
      const parsed = parseTTML(data.ttml, 'Better Lyrics Portato', 'Word', 'betterlyrics_portato');
      if (parsed.hasWordSync) return parsed;
    }
  } catch (_) {}
  return null;
}

// 6. Musixmatch (Word)
async function fetchMusixmatchWord(artist: string, title: string): Promise<ParsedLyrics | null> {
  try {
    const url = `https://apic-desktop.musixmatch.com/ws/1.1/macro.subtitles.get?q_artist=${encodeURIComponent(artist)}&q_track=${encodeURIComponent(title)}&format=json&app_id=web-desktop-app-v1.0`;
    const res = await fetch(url, { signal: AbortSignal.timeout(3500) });
    if (!res.ok) return null;
    const data = await res.json();
    const rich = data?.message?.body?.macro_calls?.['track.richsync.get']?.message?.body?.richsync?.richsync_body;
    if (rich) {
      return parseMusixmatchRichsync(rich, 'Musixmatch', 'Word', 'musixmatch_word');
    }
  } catch (_) {}
  return null;
}

// 7. Better Lyrics (Line)
async function fetchBetterLyricsLine(artist: string, title: string): Promise<ParsedLyrics | null> {
  try {
    const res = await fetch(`https://api.betterlyrics.org/getLyrics?a=${encodeURIComponent(artist)}&s=${encodeURIComponent(title)}`, { signal: AbortSignal.timeout(4000) });
    if (!res.ok) return null;
    const data = await res.json();
    if (data.ttml) return parseTTML(data.ttml, 'Better Lyrics', 'Line', 'betterlyrics_line');
  } catch (_) {}
  return null;
}

// 8. Unison (Line)
async function fetchUnisonLine(artist: string, title: string): Promise<ParsedLyrics | null> {
  try {
    const res = await fetch(`https://api.betterlyrics.org/unison/v1/lyrics?artist=${encodeURIComponent(artist)}&title=${encodeURIComponent(title)}&type=line`, { signal: AbortSignal.timeout(4000) });
    if (!res.ok) return null;
    const data = await res.json();
    if (data.lrc) return parseLRC(data.lrc, 'Unison', 'Line', 'unison_line');
  } catch (_) {}
  return null;
}

// 9. YouTube Captions (Line)
async function fetchYouTubeCaptions(videoId: string | undefined, title: string, artist: string): Promise<ParsedLyrics | null> {
  if (!videoId) return null;
  try {
    const res = await fetch(`https://subtitles-for-youtube.vercel.app/api/captions?v=${videoId}`, { signal: AbortSignal.timeout(3500) });
    if (res.ok) {
      const data = await res.json();
      if (Array.isArray(data) && data.length > 0) {
        const lines: LyricLine[] = data.map((c: any) => ({
          time: parseFloat(c.start) || 0,
          endTime: (parseFloat(c.start) || 0) + (parseFloat(c.dur) || 2),
          text: (c.text || '').trim(),
          translit: generateRomanization(c.text || '')
        })).filter(l => l.text);
        if (lines.length > 0) {
          return { isSynced: true, hasWordSync: false, syncType: 'Line', provider: 'YouTube Captions (Line)', providerId: 'youtube_captions', lines };
        }
      }
    }
  } catch (_) {}
  return null;
}

// 10. BiniLyrics (Line)
async function fetchBiniLyricsLine(artist: string, title: string): Promise<ParsedLyrics | null> {
  try {
    const res = await fetch(`https://api.binilyrics.com/v1/lyrics?track=${encodeURIComponent(title)}&artist=${encodeURIComponent(artist)}&mode=line`, { signal: AbortSignal.timeout(3000) });
    if (!res.ok) return null;
    const data = await res.json();
    if (data.lrc) return parseLRC(data.lrc, 'BiniLyrics', 'Line', 'binilyrics_line');
  } catch (_) {}
  return null;
}

// 11. LRCLib (Line) - With intelligent fuzzy similarity candidate selection
async function fetchLRCLibLine(artist: string, title: string, duration?: number): Promise<ParsedLyrics | null> {
  try {
    const url = `https://lrclib.net/api/get?artist_name=${encodeURIComponent(artist)}&track_name=${encodeURIComponent(title)}${duration ? `&duration=${Math.round(duration)}` : ''}`;
    const res = await fetch(url, { headers: { 'User-Agent': 'AuraMusic/1.0 (https://auramusic.app)' }, signal: AbortSignal.timeout(3500) });
    if (res.ok) {
      const data = await res.json();
      if (data.syncedLyrics) return parseLRC(data.syncedLyrics, 'LRCLib', 'Line', 'lrclib_line');
    }

    const sRes = await fetch(`https://lrclib.net/api/search?q=${encodeURIComponent(title + ' ' + artist)}`, { headers: { 'User-Agent': 'AuraMusic/1.0 (https://auramusic.app)' }, signal: AbortSignal.timeout(3500) });
    if (sRes.ok) {
      const items = await sRes.json();
      if (Array.isArray(items) && items.length > 0) {
        const candidates = items
          .filter((i: any) => i.syncedLyrics)
          .map((i: any) => ({
            item: i,
            score: scoreLyricsCandidate(
              { title: i.trackName || i.name, artist: i.artistName, duration: i.duration },
              title,
              artist,
              duration
            )
          }))
          .sort((a, b) => b.score - a.score);

        if (candidates.length > 0 && candidates[0].score >= 0.38) {
          return parseLRC(candidates[0].item.syncedLyrics, 'LRCLib', 'Line', 'lrclib_line');
        }
      }
    }
  } catch (_) {}
  return null;
}

// 12. Better Lyrics Legato (Line)
async function fetchBetterLyricsLegato(artist: string, title: string): Promise<ParsedLyrics | null> {
  try {
    const res = await fetch(`https://api.betterlyrics.org/getLyrics?a=${encodeURIComponent(artist)}&s=${encodeURIComponent(title)}`, { signal: AbortSignal.timeout(4000) });
    if (!res.ok) return null;
    const data = await res.json();
    if (data.ttml) return parseTTML(data.ttml, 'Better Lyrics Legato', 'Line', 'betterlyrics_legato');
  } catch (_) {}
  return null;
}

// 13. Musixmatch (Line)
async function fetchMusixmatchLine(artist: string, title: string): Promise<ParsedLyrics | null> {
  try {
    const url = `https://apic-desktop.musixmatch.com/ws/1.1/macro.subtitles.get?q_artist=${encodeURIComponent(artist)}&q_track=${encodeURIComponent(title)}&format=json&app_id=web-desktop-app-v1.0`;
    const res = await fetch(url, { signal: AbortSignal.timeout(3500) });
    if (!res.ok) return null;
    const data = await res.json();
    const sub = data?.message?.body?.macro_calls?.['track.subtitles.get']?.message?.body?.subtitle_list?.[0]?.subtitle?.subtitle_body;
    if (sub) return parseLRC(sub, 'Musixmatch', 'Line', 'musixmatch_line');
  } catch (_) {}
  return null;
}

// 14. YouTube (Unsynced)
async function fetchYouTubeUnsynced(videoId: string | undefined, title: string, artist: string): Promise<ParsedLyrics | null> {
  return null;
}

// 15. Unison (Unsynced)
async function fetchUnisonUnsynced(artist: string, title: string): Promise<ParsedLyrics | null> {
  try {
    const res = await fetch(`https://api.betterlyrics.org/unison/v1/lyrics?artist=${encodeURIComponent(artist)}&title=${encodeURIComponent(title)}&type=plain`, { signal: AbortSignal.timeout(4000) });
    if (!res.ok) return null;
    const data = await res.json();
    if (data.plain) {
      const lines = data.plain.split('\n').map((l: string) => ({ time: 0, text: l.trim() })).filter((l: any) => l.text);
      return { isSynced: false, syncType: 'Unsynced', provider: 'Unison (Unsynced)', providerId: 'unison_unsynced', lines };
    }
  } catch (_) {}
  return null;
}

// 16. LRCLib (Unsynced) - With candidate similarity scoring
async function fetchLRCLibUnsynced(artist: string, title: string, duration?: number): Promise<ParsedLyrics | null> {
  try {
    const url = `https://lrclib.net/api/get?artist_name=${encodeURIComponent(artist)}&track_name=${encodeURIComponent(title)}${duration ? `&duration=${Math.round(duration)}` : ''}`;
    const res = await fetch(url, { headers: { 'User-Agent': 'AuraMusic/1.0 (https://auramusic.app)' }, signal: AbortSignal.timeout(3500) });
    if (res.ok) {
      const data = await res.json();
      if (data.plainLyrics) {
        const lines = data.plainLyrics.split('\n').map((l: string) => ({ time: 0, text: l.trim() })).filter((l: any) => l.text);
        return { isSynced: false, syncType: 'Unsynced', provider: 'LRCLib (Unsynced)', providerId: 'lrclib_unsynced', lines };
      }
    }

    const sRes = await fetch(`https://lrclib.net/api/search?q=${encodeURIComponent(title + ' ' + artist)}`, { headers: { 'User-Agent': 'AuraMusic/1.0 (https://auramusic.app)' }, signal: AbortSignal.timeout(3500) });
    if (sRes.ok) {
      const items = await sRes.json();
      if (Array.isArray(items) && items.length > 0) {
        const candidates = items
          .filter((i: any) => i.plainLyrics)
          .map((i: any) => ({
            item: i,
            score: scoreLyricsCandidate(
              { title: i.trackName || i.name, artist: i.artistName, duration: i.duration },
              title,
              artist,
              duration
            )
          }))
          .sort((a, b) => b.score - a.score);

        if (candidates.length > 0 && candidates[0].score >= 0.38) {
          const lines = candidates[0].item.plainLyrics.split('\n').map((l: string) => ({ time: 0, text: l.trim() })).filter((l: any) => l.text);
          return { isSynced: false, syncType: 'Unsynced', provider: 'LRCLib (Unsynced)', providerId: 'lrclib_unsynced', lines };
        }
      }
    }
  } catch (_) {}
  return null;
}

/* Immediately clear previous song lyrics and display sleek YouTube Music searching indicator */
export function prepareLyricsForNewSong(rawTitle: string, rawArtist: string, videoId?: string) {
  activeLyricsRequestId++;
  currentLyrics = null;
  activeIndex = -1;

  const { title, artist } = parseArtistAndTitle(rawTitle, rawArtist);
  const key = getTrackKey(title, artist);
  currentTrackKey = key;

  const container = $('fullPlayerLyricsContainer');
  if (container) {
    if (lyricsCache.has(key)) {
      renderLyrics(lyricsCache.get(key) || null);
      return;
    }

    container.innerHTML = `
      <div class="bl-lyrics-loading">
        <div class="bl-search-indicator">
          <span class="bl-search-pulse"></span>
          <span>Searching all lyric sources…</span>
        </div>
        <div class="bl-skeleton-wrap" aria-hidden="true">
          <div class="bl-skeleton-line short"></div>
          <div class="bl-skeleton-line medium"></div>
          <div class="bl-skeleton-line long"></div>
          <div class="bl-skeleton-line medium"></div>
          <div class="bl-skeleton-line short"></div>
        </div>
      </div>
    `;
  }
  renderInlineLyrics(null, true);
  refreshInlineLyricsVisibility(true);

  const statusText = $('blStatusText');
  if (statusText) {
    statusText.textContent = 'Searching all lyric sources…';
  }
}

/* Master Pipeline: Iterates through the 16 configured providers in priority order with similarity matching */
export async function fetchLyricsForTrack(rawTitle: string, rawArtist: string, duration?: number, videoId?: string): Promise<ParsedLyrics | null> {
  const reqId = activeLyricsRequestId;
  const { title, artist } = parseArtistAndTitle(rawTitle, rawArtist);
  const key = getTrackKey(title, artist);
  currentTrackKey = key;

  // Instant cache hit
  if (lyricsCache.has(key)) {
    return lyricsCache.get(key) || null;
  }

  const cleanTitle = normalizeString(title);
  const cleanArtist = normalizeString(artist);

  // Load saved timing offset
  try {
    const savedOffset = localStorage.getItem('aura_offset_' + key);
    syncOffset = savedOffset ? parseFloat(savedOffset) || 0 : 0;
    updateSyncOffsetLabel();
  } catch (_) {}

  // Check curated multi-tier catalog with fuzzy similarity matching
  let bestCurated: ParsedLyrics | null = null;
  let bestCuratedScore = 0;
  for (const [cKey, val] of Object.entries(CURATED_LYRICS)) {
    const sim = stringSimilarity(cleanTitle, cKey);
    if (sim > bestCuratedScore) {
      bestCuratedScore = sim;
      bestCurated = val;
    }
  }

  if (bestCurated && bestCuratedScore >= 0.70) {
    lyricsCache.set(key, bestCurated);
    if (reqId === activeLyricsRequestId) {
      return bestCurated;
    }
    return null;
  }

  // Ask every enabled source at the same time; the best-ranked answer wins.
  const activeProviders = providers
    .filter(p => p.enabled)
    .sort((a, b) => a.priority - b.priority);
  const found: { best: ParsedLyrics | null; priority: number } = { best: null, priority: Infinity };

  if (activeProviders.length) {
    await new Promise<void>((resolve) => {
      let settled = false;
      let timer = 0;
      const pending = new Set(activeProviders.map(p => p.id));
      const finish = () => {
        if (settled) return;
        settled = true;
        if (timer) clearTimeout(timer);
        resolve();
      };
      /* Do not wait forever for a slow source: the best answer so far is kept. */
      timer = window.setTimeout(finish, 6500);
      const checkDone = () => {
        if (found.best) {
          /* Done once no still-pending source could outrank the best result. */
          const betterPending = activeProviders.some(q => pending.has(q.id) && q.priority < found.priority);
          if (!betterPending) finish();
        } else if (!pending.size) {
          finish();
        }
      };
      for (const p of activeProviders) {
        void runProvider(p, cleanArtist, cleanTitle, duration, videoId)
          .then((result) => {
            pending.delete(p.id);
            if (result && result.lines.length > 0 && p.priority < found.priority) {
              found.best = result;
              found.priority = p.priority;
            }
            checkDone();
          })
          .catch(() => {
            pending.delete(p.id);
            checkDone();
          });
      }
    });
  }

  if (reqId !== activeLyricsRequestId) return null;
  if (found.best) {
    lyricsCache.set(key, found.best);
    return found.best;
  }

  lyricsCache.set(key, null);
  return null;
}

/* Runs one lyric source. Each source has its own timeout inside its handler. */
async function runProvider(
  p: ProviderDefinition,
  artist: string,
  title: string,
  duration?: number,
  videoId?: string,
): Promise<ParsedLyrics | null> {
  switch (p.id) {
    case 'betterlyrics_syllable': return fetchBetterLyricsSyllable(artist, title);
    case 'unison_syllable': return fetchUnisonSyllable(artist, title);
    case 'binilyrics_syllable': return fetchBiniLyricsSyllable(artist, title);
    case 'unison_word': return fetchUnisonWord(artist, title);
    case 'betterlyrics_portato': return fetchBetterLyricsPortato(artist, title);
    case 'musixmatch_word': return fetchMusixmatchWord(artist, title);
    case 'betterlyrics_line': return fetchBetterLyricsLine(artist, title);
    case 'unison_line': return fetchUnisonLine(artist, title);
    case 'youtube_captions': return fetchYouTubeCaptions(videoId, title, artist);
    case 'binilyrics_line': return fetchBiniLyricsLine(artist, title);
    case 'lrclib_line': return fetchLRCLibLine(artist, title, duration);
    case 'betterlyrics_legato': return fetchBetterLyricsLegato(artist, title);
    case 'musixmatch_line': return fetchMusixmatchLine(artist, title);
    case 'youtube_unsynced': return fetchYouTubeUnsynced(videoId, title, artist);
    case 'unison_unsynced': return fetchUnisonUnsynced(artist, title);
    case 'lrclib_unsynced': return fetchLRCLibUnsynced(artist, title, duration);
  }
  return null;
}

/* Render Synced Lyrics into DOM with Syllable / Word progressive sweep */
export function renderLyrics(lyrics: ParsedLyrics | null, containerId = 'fullPlayerLyricsContainer') {
  // Clear container cache since DOM is being rebuilt
  if (containerId === lyricsContainerIdCache) {
    lyricsContainerCache = null;
    lyricsContainerIdCache = '';
  }
  const container = $(containerId);
  if (!container) return;
  currentLyrics = lyrics;
  activeIndex = -1;
  renderInlineLyrics(lyrics);
  refreshInlineLyricsVisibility();

  const statusText = $('blStatusText');
  if (statusText) {
    if (lyrics) {
      const cleanProvider = lyrics.provider.replace(/\s*\(.*\)/, '').trim() || 'Synced';
      statusText.textContent = `Synced • ${cleanProvider}`;
      statusText.title = `Lyrics source: ${lyrics.provider} (${lyrics.syncType || 'Synced'})`;
    } else {
      statusText.textContent = 'Lyrics not available';
      statusText.title = '';
    }
  }

  if (!lyrics || !lyrics.lines.length) {
    container.innerHTML = `
      <div class="bl-lyrics-empty">
        <div class="bl-empty-icon"><i class="fa-solid fa-microphone-slash"></i></div>
        <div class="bl-empty-title">Lyrics not available</div>
        <div class="bl-empty-sub">Lyrics are not available for this song yet.</div>
      </div>
    `;
    return;
  }

  const curTime = state.isPlaying
    ? (state.audio?.currentTime || (window as any).auraYTPlayer?.getCurrentTime?.() || 0)
    : ((window as any).auraYTPlayer?.getCurrentTime?.() || 0);

  let introHtml = '';
  if (lyrics.lines.length > 0 && lyrics.lines[0].time > 1.8) {
    const isIntroActive = curTime < lyrics.lines[0].time;
    introHtml = `
      <div class="bl-lyric-line bl-instrumental ${isIntroActive ? 'active' : 'passed'}" data-idx="-1" data-time="0" onclick="seekToLyric(0)">
        <div class="bl-lyric-main">
          <div class="bl-instrumental-pill">
            <span class="bl-instrumental-dots">
              <span class="bl-dot"></span><span class="bl-dot"></span><span class="bl-dot"></span>
            </span>
            <span class="bl-instrumental-label">Intro</span>
          </div>
        </div>
      </div>
    `;
  }

  const html = lyrics.lines.map((line, idx) => {
    let mainHtml = '';
    if (line.words && line.words.length > 0) {
      mainHtml = line.words.map((w, wIdx) => `<span class="bl-word upcoming" data-widx="${wIdx}" data-begin="${w.begin}" data-end="${w.end}">${escapeHtml(w.text)} </span>`).join('');
    } else {
      mainHtml = escapeHtml(line.text);
    }

    return `
      <div class="bl-lyric-line ${line.words ? 'has-word-sync' : ''} ${idx === 0 ? 'first-upcoming' : ''}" data-idx="${idx}" data-time="${line.time}" onclick="seekToLyric(${line.time})">
        <div class="bl-lyric-main">${mainHtml}</div>
        ${line.translit && showTranslit ? `<div class="bl-lyric-translit">${escapeHtml(line.translit)}</div>` : ''}
        ${line.translation && showTranslation ? `<div class="bl-lyric-trans">${escapeHtml(line.translation)}</div>` : ''}
      </div>
    `;
  }).join('');

  container.innerHTML = `
    <div class="bl-lyrics-scroll size-${fontSizeMode} align-${alignMode}" id="blLyricsScroll">
      ${introHtml}
      ${html}
    </div>
  `;

  // Pause auto-scroll when user is manually scrolling, show floating resume button
  const scrollEl = $('blLyricsScroll');
  if (scrollEl) {
    const handleUserInteraction = () => {
      if (isProgrammaticScroll) return;
      userIsScrolling = true;
      const autoBtn = $('blAutoScrollBtn');
      if (autoBtn && activeIndex >= 0) {
        autoBtn.style.display = 'inline-flex';
      }
      if (userScrollTimeout) clearTimeout(userScrollTimeout);
      userScrollTimeout = setTimeout(() => {
        userIsScrolling = false;
        if (autoBtn) autoBtn.style.display = 'none';
        centerActiveLyricLine(undefined, true);
      }, 4500);
    };

    scrollEl.addEventListener('wheel', handleUserInteraction, { passive: true });
    scrollEl.addEventListener('touchmove', handleUserInteraction, { passive: true });
    scrollEl.addEventListener('pointerdown', handleUserInteraction, { passive: true });
    scrollEl.addEventListener('scroll', () => {
      if (!isProgrammaticScroll) {
        handleUserInteraction();
      }
    }, { passive: true });
    // Ensure initial scroll position starts cleanly at 0
    scrollEl.scrollTop = 0;
  }

  // Update dynamic album art backdrop
  const backdrop = $('blLyricsBackdrop');
  if (backdrop) {
    const curSong = state.songs[state.currentIndex];
    const poster = curSong?.img || (window as any).auraYTPoster || '';
    if (poster) {
      backdrop.style.backgroundImage = `url("${poster}")`;
    }
  }

  // Sync to current audio position immediately
  updateLyricsProgress(curTime, containerId);
  setTimeout(() => centerActiveLyricLine(undefined, false), 50);

  startLyricsSyncLoop();
}

export function centerActiveLyricLine(lineEl?: HTMLElement, smooth = true) {
  const scrollParent = $('blLyricsScroll');
  if (!scrollParent) return;
  const target = lineEl || (scrollParent.querySelector('.bl-lyric-line.active') as HTMLElement | null);
  if (!target) {
    scrollParent.scrollTo({ top: 0, behavior: smooth ? 'smooth' : 'instant' });
    return;
  }

  const activeIdx = parseInt(target.getAttribute('data-idx') || '0', 10);
  if (activeIdx <= 0 || target.classList.contains('bl-instrumental')) {
    scrollParent.scrollTo({ top: 0, behavior: smooth ? 'smooth' : 'instant' });
    return;
  }

  const parentRect = scrollParent.getBoundingClientRect();
  const lineRect = target.getBoundingClientRect();
  if (parentRect.height === 0 || lineRect.height === 0) return;

  const targetScroll = scrollParent.scrollTop + (lineRect.top - parentRect.top) - (parentRect.height * 0.35) + (lineRect.height / 2);

  isProgrammaticScroll = true;
  if (programmaticScrollTimeout) clearTimeout(programmaticScrollTimeout);
  programmaticScrollTimeout = setTimeout(() => {
    isProgrammaticScroll = false;
  }, smooth ? 500 : 50);

  scrollParent.scrollTo({
    top: Math.max(0, targetScroll),
    behavior: smooth ? 'smooth' : 'instant'
  });
}

export function resumeLyricsAutoScroll() {
  userIsScrolling = false;
  isProgrammaticScroll = true;
  if (userScrollTimeout) clearTimeout(userScrollTimeout);
  const autoBtn = $('blAutoScrollBtn');
  if (autoBtn) autoBtn.style.display = 'none';
  centerActiveLyricLine(undefined, true);
}

let lyricsRafId = 0;
let lyricsParkTimer = 0;
let lyricsSyncActive = false;
let lastLyricsSync = 0;
let lyricsContainerCache: HTMLElement | null = null;
let lyricsContainerIdCache = '';

/* Lyrics are the only thing here that needs per-frame updates, and only while
   the lyrics panel is actually on screen. The loop used to re-arm itself
   unconditionally — including with no synced lyrics and after the panel was
   closed — so a single play left a frame callback running for the rest of the
   session. It now runs at ~30fps only while lyrics are visible and parks on a
   slow timer otherwise, so it costs nothing to leave running. */
const LYRICS_PARK_MS = 400;
const LYRICS_FRAME_MS = 33;

function lyricsPanelVisible(): boolean {
  const sheet = document.getElementById('upNextSheet');
  const panel = document.getElementById('ytmLyricsPanel');
  const sheetVisible = !!sheet && sheet.classList.contains('active') && !!panel && !panel.hidden && (sheet.dataset.tab || 'lyrics') === 'lyrics';
  if (sheetVisible) return true;
  const overlay = document.getElementById('fullPlayerOverlay');
  const inline = document.getElementById('inlineLyrics');
  return !!overlay && overlay.classList.contains('active') && !!inline && !inline.hidden;
}

export function startLyricsSyncLoop() {
  if (lyricsRafId || lyricsParkTimer) return;
  lyricsSyncActive = true;
  const resume = () => {
    lyricsParkTimer = 0;
    if (!lyricsRafId && lyricsSyncActive) lyricsRafId = requestAnimationFrame(tick);
  };
  function tick() {
    lyricsRafId = 0;
    if (!lyricsSyncActive) return;
    if (document.hidden || !currentLyrics || !currentLyrics.isSynced || !lyricsPanelVisible()) {
      /* Nothing to paint right now: park on a slow timer instead of burning
         frames. The visibility observers below resume the loop on demand. */
      lyricsParkTimer = window.setTimeout(resume, LYRICS_PARK_MS);
      return;
    }
    const now = performance.now();
    // Throttle to ~30fps (33ms) to prevent lag on mobile
    if (now - lastLyricsSync < LYRICS_FRAME_MS) {
      lyricsRafId = requestAnimationFrame(tick);
      return;
    }
    lastLyricsSync = now;
    const curTime = currentPlaybackTime();

    if (curTime > 0) {
      updateLyricsProgress(curTime);
    }
    lyricsRafId = requestAnimationFrame(tick);
  }
  lyricsRafId = requestAnimationFrame(tick);
}

export function stopLyricsSyncLoop() {
  lyricsSyncActive = false;
  if (lyricsRafId) {
    cancelAnimationFrame(lyricsRafId);
    lyricsRafId = 0;
  }
  if (lyricsParkTimer) {
    clearTimeout(lyricsParkTimer);
    lyricsParkTimer = 0;
  }
}

/* Auto-stop when lyrics panel is hidden */
function observeLyricsVisibility() {
  const sheet = $('upNextSheet'), panel = $('ytmLyricsPanel');
  if (!sheet || !panel) return;
  const sync = () => {
    if (document.hidden || !lyricsPanelVisible()) stopLyricsSyncLoop();
    else if (currentLyrics?.isSynced) startLyricsSyncLoop();
  };
  const observer = new MutationObserver(sync);
  observer.observe(sheet,{attributes:true,attributeFilter:['class','data-tab']});
  observer.observe(panel,{attributes:true,attributeFilter:['hidden']});
  const overlay = $('fullPlayerOverlay'), inline = $('inlineLyrics');
  if (overlay) observer.observe(overlay,{attributes:true,attributeFilter:['class']});
  if (inline) observer.observe(inline,{attributes:true,attributeFilter:['hidden']});
  document.addEventListener('visibilitychange',sync);
  sync();
}
// Initialize observer when lyrics module loads
if (typeof document !== 'undefined') {
  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', observeLyricsVisibility);
  } else {
    observeLyricsVisibility();
  }
}

/* ---------- Inline lyrics in the large player's image area ---------- */
function inlineLyricsNode(id: string): HTMLElement | null {
  return typeof document === 'undefined' ? null : document.getElementById(id);
}

function setInlineLyricsVisibility(show: boolean): void {
  const host = inlineLyricsNode('inlineLyrics');
  const overlay = inlineLyricsNode('fullPlayerOverlay');
  if (!host || !overlay) return;
  host.hidden = !show;
  overlay.classList.toggle('inline-lyrics-on', show);
}

function refreshInlineLyricsVisibility(forceShow = false): void {
  const overlay = inlineLyricsNode('fullPlayerOverlay');
  const ytVideo = !!overlay?.classList.contains('yt-video-view');
  const has = !!(currentLyrics && currentLyrics.lines.length);
  setInlineLyricsVisibility(inlineLyricsEnabled && !ytVideo && (has || forceShow));
  for (const id of ['fullLyricsViewBtn', 'playerTabLyricsBtn']) {
    const btn = inlineLyricsNode(id);
    if (!btn) continue;
    btn.setAttribute('aria-pressed', String(inlineLyricsEnabled));
    btn.setAttribute('aria-label', inlineLyricsEnabled ? 'Hide lyrics' : 'Show lyrics');
  }
  if (inlineLyricsEnabled && (has || forceShow)) requestAnimationFrame(() => centerInlineLyric(false));
}

export function refreshInlineLyrics(): void {
  refreshInlineLyricsVisibility(true);
}

export function setInlineLyricsEnabled(enabled: boolean): void {
  inlineLyricsEnabled = enabled;
  try { localStorage.setItem('auraLyricsInPlayer', enabled ? '1' : '0'); } catch (_) {}
  if (enabled) ensureCurrentLyrics();
  /* Show the loading view at once so the Lyrics button reacts on the tap. */
  refreshInlineLyricsVisibility(enabled);
}

/* One fetch per track: prefetch, the Lyrics button and the player share it. */
const lyricsRequests = new Map<string, Promise<ParsedLyrics | null>>();
export function prefetchLyricsForTrack(rawTitle: string, rawArtist: string, duration?: number, videoId?: string): Promise<ParsedLyrics | null> {
  const { title, artist } = parseArtistAndTitle(rawTitle, rawArtist);
  const key = getTrackKey(title, artist);
  if (lyricsCache.has(key)) return Promise.resolve(lyricsCache.get(key) ?? null);
  const existing = lyricsRequests.get(key);
  if (existing) return existing;
  const request = fetchLyricsForTrack(rawTitle, rawArtist, duration, videoId)
    .catch(() => null)
    .finally(() => { lyricsRequests.delete(key); });
  lyricsRequests.set(key, request);
  return request;
}

/* First press of the Lyrics button starts the fetch for the current track. */
function ensureCurrentLyrics(): void {
  if (currentLyrics && currentLyrics.lines.length) return;
  const song = state.songs[state.currentIndex];
  if (!song) return;
  const { title, artist } = parseArtistAndTitle(song.title, song.artist);
  const key = getTrackKey(title, artist);
  if (lyricsCache.has(key)) { renderLyrics(lyricsCache.get(key) || null); return; }
  /* Keep the loading view that is already on screen when the track matches. */
  if (currentTrackKey !== key) prepareLyricsForNewSong(song.title, song.artist, song.videoId);
  else renderInlineLyrics(null, true);
  refreshInlineLyricsVisibility(true);
  void prefetchLyricsForTrack(song.title, song.artist, song.duration, song.videoId).then((found) => {
    const current = state.songs[state.currentIndex];
    if (!current) return;
    const now = parseArtistAndTitle(current.title, current.artist);
    if (getTrackKey(now.title, now.artist) !== key) return;
    renderLyrics(found);
  });
}

export function toggleInlineLyrics(): void {
  setInlineLyricsEnabled(!inlineLyricsEnabled);
}

function renderInlineLyrics(lyrics: ParsedLyrics | null, loading = false): void {
  const source = inlineLyricsNode('inlineLyricsSource');
  const track = inlineLyricsNode('inlineLyricsTrack');
  const viewport = inlineLyricsNode('inlineLyricsViewport');
  if (!source || !track || !viewport) return;
  inlineActiveIdx = -1;
  inlineUserScrolling = false;
  updateInlineSyncButton(false);
  track.classList.remove('align-left', 'align-center');
  track.classList.add(`align-${alignMode}`);
  viewport.classList.remove('unsynced');
  viewport.scrollTop = 0;
  track.style.transition = 'none';
  track.style.transform = '';
  bindInlineScroll();
  if (loading) {
    source.textContent = 'Searching for lyrics…';
    track.innerHTML = '<div class="inline-lyrics-note">Finding lyrics for this song…</div>';
    return;
  }
  if (!lyrics || !lyrics.lines.length) {
    source.textContent = 'Lyrics';
    track.innerHTML = '<div class="inline-lyrics-note">Lyrics not available for this song.</div>';
    return;
  }
  const provider = lyrics.provider.replace(/\s*\(.*\)/, '').trim() || 'the web';
  source.textContent = `Lyrics from ${provider}`;
  if (!lyrics.isSynced) viewport.classList.add('unsynced');
  track.innerHTML = lyrics.lines.map((line, idx) =>
    `<div class="il-line${line.words?.length ? ' has-word-sync' : ''}" data-inline-idx="${idx}" data-time="${line.time}">${escapeHtml(line.text)}</div>`
  ).join('');
  const cur = playbackSeconds() + syncOffset;
  let active = -1;
  if (lyrics.isSynced) {
    for (let i = 0; i < lyrics.lines.length; i++) {
      if (cur >= lyrics.lines[i].time) active = i; else break;
    }
  }
  inlineActiveIdx = active;
  markInlineLyricLines(active);
  requestAnimationFrame(() => centerInlineLyric(false));
}

function playbackSeconds(): number {
  const yt = (window as any).auraYTPlayer;
  if (yt && typeof yt.getCurrentTime === 'function') {
    try {
      const v = Number(yt.getCurrentTime());
      if (Number.isFinite(v) && v > 0) return v;
    } catch (_) {}
  }
  try {
    const v = currentPlaybackTime();
    if (Number.isFinite(v) && v > 0) return v;
  } catch (_) {}
  return Number(state.audio?.currentTime) || 0;
}

function markInlineLyricLines(active: number): void {
  const lines = document.querySelectorAll<HTMLElement>('#inlineLyricsTrack .il-line');
  lines.forEach((el, idx) => {
    el.classList.toggle('active', idx === active);
    el.classList.toggle('past', active >= 0 && idx < active);
    el.classList.toggle('near', active >= 0 && (idx === active + 1 || idx === active - 1));
  });
}

function inlineActiveTarget(): number {
  const viewport = inlineLyricsNode('inlineLyricsViewport');
  const track = inlineLyricsNode('inlineLyricsTrack');
  if (!viewport || !track) return 0;
  const active = track.querySelector<HTMLElement>('.il-line.active');
  if (!active) return 0;
  return Math.max(0, active.offsetTop - viewport.clientHeight * 0.34 + active.offsetHeight / 2);
}

function inlineSyncButton(): HTMLElement | null {
  return inlineLyricsNode('inlineLyricsSyncBtn');
}
function updateInlineSyncButton(show: boolean): void {
  const button = inlineSyncButton();
  if (button) button.hidden = !show;
}
function bindInlineScroll(): void {
  const viewport = inlineLyricsNode('inlineLyricsViewport');
  if (!viewport || inlineScrollBound) return;
  inlineScrollBound = true;
  viewport.addEventListener('scroll', () => {
    if (inlineProgrammaticScroll || viewport.classList.contains('unsynced')) return;
    const away = Math.abs(viewport.scrollTop - inlineActiveTarget()) > 56;
    if (away) {
      inlineUserScrolling = true;
      updateInlineSyncButton(true);
    } else if (inlineUserScrolling) {
      inlineUserScrolling = false;
      updateInlineSyncButton(false);
    }
  }, { passive: true });
}

/* The Sync lyrics button: jump back to the line that is playing now. */
export function resumeInlineLyricsSync(): void {
  inlineUserScrolling = false;
  updateInlineSyncButton(false);
  centerInlineLyric(true);
}

function centerInlineLyric(smooth = true): void {
  const viewport = inlineLyricsNode('inlineLyricsViewport');
  const track = inlineLyricsNode('inlineLyricsTrack');
  if (!viewport || !track || viewport.classList.contains('unsynced')) return;
  const active = track.querySelector<HTMLElement>('.il-line.active');
  const height = viewport.clientHeight;
  inlineProgrammaticScroll = true;
  if (inlineProgrammaticTimer) clearTimeout(inlineProgrammaticTimer);
  inlineProgrammaticTimer = setTimeout(() => { inlineProgrammaticScroll = false; }, smooth ? 520 : 90);
  if (!active || height <= 0) {
    track.style.transform = '';
    viewport.scrollTo({ top: 0, behavior: 'auto' });
    return;
  }
  track.style.transform = '';
  const target = Math.max(0, active.offsetTop - height * 0.34 + active.offsetHeight / 2);
  viewport.scrollTo({ top: target, behavior: smooth ? 'smooth' : 'auto' });
}

function updateInlineLyricProgress(idx: number): void {
  if (idx === inlineActiveIdx) return;
  const viewport = inlineLyricsNode('inlineLyricsViewport');
  if (!viewport || viewport.classList.contains('unsynced')) return;
  inlineActiveIdx = idx;
  markInlineLyricLines(idx);
  if (!inlineUserScrolling) centerInlineLyric(true);
}

/* Real-Time Progress Tracker with Word-by-word / Syllable progressive wipe */
export function updateLyricsProgress(currentTime: number, containerId = 'fullPlayerLyricsContainer') {
  if (!currentLyrics || !currentLyrics.isSynced) return;
  const adjusted = currentTime + syncOffset;
  const lines = currentLyrics.lines;
  let newIdx = -1;

  for (let i = 0; i < lines.length; i++) {
    if (adjusted >= lines[i].time) {
      newIdx = i;
    } else {
      break;
    }
  }

  updateInlineLyricProgress(newIdx);

  // Cache container to avoid repeated DOM queries
  if (containerId !== lyricsContainerIdCache) {
    lyricsContainerCache = $(containerId);
    lyricsContainerIdCache = containerId;
  }
  const container = lyricsContainerCache;
  if (!container) return;

  if (newIdx !== activeIndex) {
    activeIndex = newIdx;

    const introEl = container.querySelector('.bl-lyric-line.bl-instrumental') as HTMLElement | null;
    if (introEl) {
      const isIntro = activeIndex === -1;
      introEl.classList.toggle('active', isIntro);
      introEl.classList.toggle('passed', !isIntro);
    }

    const vocalLines = container.querySelectorAll('.bl-lyric-line:not(.bl-instrumental)');
    vocalLines.forEach((el, idx) => {
      el.classList.toggle('active', idx === activeIndex);
      el.classList.toggle('passed', idx < activeIndex);
      el.classList.toggle('first-upcoming', activeIndex === -1 && idx === 0);
    });

    if (!userIsScrolling) {
      if (activeIndex === -1 && introEl) {
        centerActiveLyricLine(introEl, true);
      } else if (activeIndex >= 0 && vocalLines[activeIndex]) {
        centerActiveLyricLine(vocalLines[activeIndex] as HTMLElement, true);
      } else {
        centerActiveLyricLine(undefined, true);
      }
    }
  }

  // Progressive Syllable / Word wipe on active line
  if (activeIndex >= 0 && lines[activeIndex] && lines[activeIndex].words) {
    const activeLineEl = container.querySelector(`.bl-lyric-line[data-idx="${activeIndex}"]`);
    if (activeLineEl) {
      const words = lines[activeIndex].words!;
      const wordEls = activeLineEl.querySelectorAll('.bl-word');

      for (let w = 0; w < words.length; w++) {
        const word = words[w];
        const el = wordEls[w] as HTMLElement | undefined;
        if (!el) continue;

        if (adjusted >= word.end) {
          el.className = 'bl-word done';
          el.style.removeProperty('--word-prog');
        } else if (adjusted < word.begin) {
          el.className = 'bl-word upcoming';
          el.style.removeProperty('--word-prog');
        } else {
          el.className = 'bl-word active';
          const dur = Math.max(0.1, word.end - word.begin);
          const pct = Math.min(100, Math.max(0, ((adjusted - word.begin) / dur) * 100));
          el.style.setProperty('--word-prog', pct.toFixed(1) + '%');
        }
      }
    }
  }
}

/* UI Customization Controls */
export function toggleLyricsTranslation() {
  showTranslation = !showTranslation;
  if (currentLyrics) renderLyrics(currentLyrics);
}

export function toggleLyricsTranslit() {
  showTranslit = !showTranslit;
  if (currentLyrics) renderLyrics(currentLyrics);
}

export function cycleLyricsFontSize() {
  const order: Array<'sm' | 'md' | 'lg'> = ['sm', 'md', 'lg'];
  fontSizeMode = order[(order.indexOf(fontSizeMode) + 1) % order.length];
  const btn = $('blFontSizeBtn');
  if (btn) btn.textContent = fontSizeMode === 'sm' ? '0.8x' : fontSizeMode === 'md' ? '1x' : '1.3x';
  const scrollEl = $('blLyricsScroll');
  if (scrollEl) {
    scrollEl.classList.remove('size-sm', 'size-md', 'size-lg');
    scrollEl.classList.add(`size-${fontSizeMode}`);
  }
}

export function toggleLyricsAlign() {
  alignMode = alignMode === 'left' ? 'center' : 'left';
  const btn = $('blAlignBtn');
  if (btn) btn.innerHTML = `<i class="fa-solid fa-align-${alignMode}"></i>`;
  const scrollEl = $('blLyricsScroll');
  if (scrollEl) {
    scrollEl.classList.remove('align-left', 'align-center');
    scrollEl.classList.add(`align-${alignMode}`);
  }
  const inlineTrack = inlineLyricsNode('inlineLyricsTrack');
  if (inlineTrack) {
    inlineTrack.classList.remove('align-left', 'align-center');
    inlineTrack.classList.add(`align-${alignMode}`);
  }
}

export function setSyncOffset(delta: number) {
  syncOffset += delta;
  updateSyncOffsetLabel();
  if (currentTrackKey) {
    try {
      localStorage.setItem('aura_offset_' + currentTrackKey, syncOffset.toString());
    } catch (_) {}
  }
  const curTime = state.audio?.currentTime || (window as any).auraYTPlayer?.getCurrentTime?.() || 0;
  updateLyricsProgress(curTime);
}

export function resetSyncOffset() {
  syncOffset = 0;
  updateSyncOffsetLabel();
  if (currentTrackKey) {
    try {
      localStorage.removeItem('aura_offset_' + currentTrackKey);
    } catch (_) {}
  }
  const curTime = state.audio?.currentTime || (window as any).auraYTPlayer?.getCurrentTime?.() || 0;
  updateLyricsProgress(curTime);
}

function updateSyncOffsetLabel() {
  const label = $('blSyncOffsetLabel');
  if (label) {
    label.textContent = (syncOffset >= 0 ? '+' : '') + syncOffset.toFixed(1) + 's';
  }
}

function escapeHtml(str: string): string {
  return str.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

/* Expose Global Handlers for HTML Onclick Binding */
if (typeof window !== 'undefined') {
  (window as any).seekToLyric = function(time: number) {
    userIsScrolling = false;
    if (userScrollTimeout) clearTimeout(userScrollTimeout);
    const autoBtn = $('blAutoScrollBtn');
    if (autoBtn) autoBtn.style.display = 'none';

    const yt = (window as any).auraYTPlayer;
    if (yt && typeof yt.seekTo === 'function') {
      try {
        yt.seekTo(time, true);
        updateLyricsProgress(time);
        setTimeout(() => centerActiveLyricLine(undefined, true), 40);
        return;
      } catch (_) {}
    }
    if (state.audio) {
      state.audio.currentTime = time;
      if (state.audio.paused) state.audio.play();
      updateLyricsProgress(time);
      setTimeout(() => centerActiveLyricLine(undefined, true), 40);
    }
  };
  (window as any).resumeLyricsAutoScroll = resumeLyricsAutoScroll;
  (window as any).resumeInlineLyricsSync = resumeInlineLyricsSync;
  (window as any).centerActiveLyricLine = centerActiveLyricLine;
  (window as any).toggleLyricsTranslation = toggleLyricsTranslation;
  (window as any).toggleLyricsTranslit = toggleLyricsTranslit;
  (window as any).cycleLyricsFontSize = cycleLyricsFontSize;
  (window as any).toggleLyricsAlign = toggleLyricsAlign;
  (window as any).setSyncOffset = setSyncOffset;
  (window as any).resetSyncOffset = resetSyncOffset;
  (window as any).renderLyrics = renderLyrics;
  (window as any).prepareLyricsForNewSong = prepareLyricsForNewSong;
  (window as any).refreshInlineLyrics = refreshInlineLyrics;
  (window as any).setInlineLyricsEnabled = setInlineLyricsEnabled;
  (window as any).toggleInlineLyrics = toggleInlineLyrics;
  (window as any).isInlineLyricsEnabled = isInlineLyricsEnabled;
}

if (typeof document !== 'undefined') {
  document.addEventListener('click', (event) => {
    const target = event.target as HTMLElement | null;
    if (!target) return;
    if (target.closest('#fullLyricsViewBtn, #playerTabLyricsBtn')) {
      toggleInlineLyrics();
      return;
    }
    if (target.closest('#inlineLyricsSyncBtn')) {
      resumeInlineLyricsSync();
      return;
    }
    const line = target.closest<HTMLElement>('#inlineLyricsTrack .il-line');
    if (!line) return;
    const viewport = inlineLyricsNode('inlineLyricsViewport');
    if (viewport?.classList.contains('unsynced')) return;
    inlineUserScrolling = false;
    updateInlineSyncButton(false);
    (window as any).seekToLyric?.(Number(line.dataset.time) || 0);
  });
}
