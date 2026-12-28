import { getPlayCount, state } from '../core/state';
import { trackAvailable } from '../core/track-identity';

/* Smart playlists: made from the library itself, with no network or account.
   Songs are read by their title, album and artist credits. Mood keywords and
   Indian-language scripts/credits sort songs into moods and language hits;
   play counts, favourites and recent plays decide which songs count as hits.
   Nothing is stored: a playlist always reflects the current library. */

export interface SmartPlaylist {
  id: string;
  title: string;
  subtitle: string;
  description: string;
  badge: string;
  covers: string[];
  songs: any[];
}

interface MoodRule {
  key: string;
  title: string;
  subtitle: string;
  description: string;
  words: RegExp;
}

const MOODS: MoodRule[] = [
  {
    key: 'feel-good', title: 'Feel Good Songs', subtitle: 'Mood · Uplifting',
    description: 'Light, happy songs picked from your library.',
    words: /\b(feel[- ]?good|happy|sunshine|sunny|smile|smiles|joy|fun|funny|party|celebrat\w*|holiday|good vibes?|happiness|khush|kushi|santhosham|anand|ponavai)\b|சந்தோஷ|குஷி|ಖುಷಿ|సంతోష/i,
  },
  {
    key: 'romantic', title: 'Romantic Hits', subtitle: 'Mood · Love',
    description: 'Love songs and soft melodies from your library.',
    words: /\b(love|loving|romantic|romance|heart|valentine|kadhal|kaadhal|kathal|ishq|pyaar|pyar|mohabbat|prema|premam|priya|sweetheart|beautiful)\b|காதல|காதல்|ప్రేమ|ప్రణయ|ಪ್ರೇಮ/i,
  },
  {
    key: 'sad', title: 'Sad & Melancholic', subtitle: 'Mood · Slow down',
    description: 'Quiet, emotional songs for slower moments.',
    words: /\b(sad|sadness|cry|crying|tears|broken|heartbreak|heartbroken|lonely|alone|pain|regret\w*|goodbye|miss you|missing you|kanneer|azhugai|biraha|viraha|judaai)\b|கண்ணீர|அழுக|దుఃఖ|ದುಃಖ/i,
  },
  {
    key: 'energetic', title: 'Energetic & Party', subtitle: 'Mood · High energy',
    description: 'Fast, loud songs that lift the room.',
    words: /\b(party|dance|dancing|beats?|mass|energy|energetic|fire|power|thunder|storm|workout|gym|burn|run|fast|rock|beast|kuthu|disco|club|anthem|king|savage)\b|குத்து|డ్యాన్స్/i,
  },
  {
    key: 'chill', title: 'Chill & Acoustic', subtitle: 'Mood · Calm',
    description: 'Soft, slow songs to relax to.',
    words: /\b(chill|chilled|melody|melodic|lofi|lo-fi|slow|calm|peace|peaceful|acoustic|sleep|dream\w*|night|moon|rain|rains|monsoon|mazha|mazhai|nilavu|thaniye)\b|மழை|நிலா|రాత్రి/i,
  },
  {
    key: 'devotional', title: 'Devotional', subtitle: 'Mood · Soulful',
    description: 'Prayers, chants and soulful devotional songs.',
    words: /\b(devotional|bhakti|god|gods|temple|prayer|mantra|sloka|slokam|stotram|bhajan|kirtan|shiva|siva|krishna|rama|hanuman|ayyappa|murugan|ganesh|ganesha|durga|lakshmi|saraswati|allah|khuda|spiritual|satsang)\b|கோவில்|இறை|దేవుడు|ಭಕ್ತಿ/i,
  },
  {
    key: 'hiphop', title: 'Rap & Hip-Hop', subtitle: 'Mood · Street',
    description: 'Rap, hip-hop and street anthems in your library.',
    words: /\b(rap|rapper|hip[- ]?hop|trap|drill|freestyle|swag|bars|cypher|beef)\b|హిప్|ராப்/i,
  },
];

interface LanguageRule {
  key: string;
  title: string;
  script: RegExp;
  words: RegExp;
  artists: RegExp;
}

const LANGUAGES: LanguageRule[] = [
  {
    key: 'tamil', title: 'Tamil Hits',
    script: /[\u0B80-\u0BFF]/,
    words: /\b(tamil|kollywood|kutty|chennai|vezha|veera)\b/i,
    artists: /anirudh|a\.?\s?r\.?\s?rahman|ar rahman|sai abhyankkar|sid sriram|yuvan shankar|harris jayaraj|g\.?\s?v\.?\s?prakash|santhosh narayanan|vivek[\s-]?mervin|dhibu ninan|gibran|hiphop tamizha|pradeep kumar|ilayaraja|ilaiyaraaja|s\.?\s?p\.?\s?balasubrahmanyam|shakthisree|chinmayi|saindhavi|madhan karky|leon james|karthik raja|imman|leon j/i,
  },
  {
    key: 'telugu', title: 'Telugu Hits',
    script: /[\u0C00-\u0C7F]/,
    words: /\b(telugu|tollywood)\b/i,
    artists: /devi sri prasad|dsp|thaman|s\.?\s?thaman|anirudh|a\.?\s?r\.?\s?rahman|sid sriram|mangli|ramya behara|geetha madhuri|sai charan/i,
  },
  {
    key: 'hindi', title: 'Hindi Hits',
    script: /[\u0900-\u097F]/,
    words: /\b(hindi|bollywood)\b/i,
    artists: /arijit singh|shreya ghoshal|pritam|amit trivedi|shashwat sachdev|a\.?\s?r\.?\s?rahman|ar rahman|sonu nigam|shreya|neha kakkar|badshah|diljit/i,
  },
  {
    key: 'malayalam', title: 'Malayalam Hits',
    script: /[\u0D00-\u0D7F]/,
    words: /\b(malayalam|mollywood)\b/i,
    artists: /sushin shyam|m\.?\s?jayachandran|yesudas|k\.?\s?s\.?\s?chithra|ks chithra|vidya vox|dabzee|haricharan|shaan rahman/i,
  },
  {
    key: 'kannada', title: 'Kannada Hits',
    script: /[\u0C80-\u0CFF]/,
    words: /\b(kannada|sandalwood)\b/i,
    artists: /vijay prakash|arjun janya|ravi basrur|puneeth rajkumar/i,
  },
  {
    key: 'punjabi', title: 'Punjabi Hits',
    script: /[\u0A00-\u0A7F]/,
    words: /\b(punjabi|pollywood)\b/i,
    artists: /diljit dosanjh|ammy virk|karan aujla|ap dhillon|sidhu moose|guru randhawa/i,
  },
];

const MAX_SONGS = 30;

function hashString(value: string): number {
  let hash = 2166136261;
  for (let i = 0; i < value.length; i++) hash = Math.imul(hash ^ value.charCodeAt(i), 16777619);
  return hash >>> 0;
}

function songText(song: any): string {
  return [song?.title, song?.album, song?.film, song?.genre, song?.artist].map((part) => String(part || '')).join(' ');
}

/* Hit score from real listening signals, with a stable hash tie-breaker so
   equal scores keep a fixed order between renders. */
function hitScore(song: any): number {
  const plays = getPlayCount(song) || 0;
  const recentIndex = (state.recentlyPlayed || []).findIndex((recent: any) => String(recent.id) === String(song.id));
  const recentBoost = recentIndex >= 0 ? Math.max(0, 10 - recentIndex) : 0;
  return plays * 2 + (song.favorite ? 6 : 0) + recentBoost;
}

function byHit(a: any, b: any): number {
  const diff = hitScore(b) - hitScore(a);
  if (diff !== 0) return diff;
  return hashString(`${a.id}`) - hashString(`${b.id}`);
}

function hasHitSignal(songs: any[]): boolean {
  return songs.some((song) => hitScore(song) > 0);
}

/* Songs that are listed in the catalogue but do not belong to a language
   playlist even though the artist credit matches it. */
const LANGUAGE_EXCLUDES: Record<string, RegExp> = {
  malayalam: /anjusharangalum/i,
};

/* Explicit script or language-word matches weigh 2; an artist credit alone
   weighs 1, so real language songs lead a language playlist. */
function languageOf(song: any, text: string): Array<{ key: string; score: number }> {
  const matched: Array<{ key: string; score: number }> = [];
  for (const rule of LANGUAGES) {
    if (LANGUAGE_EXCLUDES[rule.key]?.test(text)) continue;
    if (rule.script.test(text) || rule.words.test(text)) matched.push({ key: rule.key, score: 2 });
    else if (rule.artists.test(String(song?.artist || ''))) matched.push({ key: rule.key, score: 1 });
  }
  return matched;
}

/* Mood score per song: explicit keyword hits weigh 2, and the song's stable
   fallback mood weighs 1 so every song has a home when keywords are absent. */
function moodScores(song: any, text: string): Record<string, number> {
  const scores: Record<string, number> = {};
  for (const rule of MOODS) if (rule.words.test(text)) scores[rule.key] = 2;
  const fallback = MOODS[hashString(String(song?.album || song?.artist || song?.title || song?.id || '')) % MOODS.length].key;
  scores[fallback] = (scores[fallback] || 0) + 1;
  return scores;
}

function coversOf(songs: any[]): string[] {
  return songs.map((song) => String(song?.img || '')).filter(Boolean).slice(0, 4);
}

export function getSmartPlaylists(): SmartPlaylist[] {
  const library = (state.songs || []).filter((song: any) => trackAvailable(song) && !song.isWebResult && !song.isYouTube);
  if (library.length < 2) return [];

  const playlists: SmartPlaylist[] = [];
  const textBySong = new Map<any, string>();
  for (const song of library) textBySong.set(song, songText(song));

  /* 1. Top hits: the songs this listener actually plays and likes most. */
  const hits = [...library].sort(byHit);
  if (hasHitSignal(library)) {
    playlists.push({
      id: 'smart:top-hits', title: 'Top Hits', subtitle: 'Hits · Your most played',
      description: 'Your most played, most liked and most recent songs in one place.',
      badge: 'Hits', covers: coversOf(hits), songs: hits.slice(0, MAX_SONGS),
    });
  }

  /* 2. Language hits: Tamil Hits, Telugu Hits, Hindi Hits and so on, built
     from song scripts, film credits and credited artists. */
  const byLanguage = new Map<string, Array<{ song: any; score: number }>>();
  for (const song of library) {
    for (const { key, score } of languageOf(song, textBySong.get(song) || '')) {
      const list = byLanguage.get(key) || [];
      list.push({ song, score });
      byLanguage.set(key, list);
    }
  }
  for (const rule of LANGUAGES) {
    const entries = byLanguage.get(rule.key);
    if (!entries || !entries.length) continue;
    /* Language playlists keep every matching song, so nothing in the library
       is cut off by an arbitrary cap. */
    const ordered = [...entries]
      .sort((a, b) => (b.score - a.score) || byHit(a.song, b.song))
      .map((entry) => entry.song);
    playlists.push({
      id: `smart:${rule.key}-hits`, title: rule.title, subtitle: 'Language · Hits',
      description: `Popular ${rule.title.replace(/ Hits$/, '')} songs from your library, led by your most played tracks.`,
      badge: 'Language hits', covers: coversOf(ordered), songs: ordered,
    });
  }

  /* 3. Mood mixes: Feel Good, Romantic, Sad, Energetic, Chill, Devotional,
     Rap and Hip-Hop. */
  const moodBuckets = new Map<string, Array<{ song: any; score: number }>>();
  for (const song of library) {
    const scores = moodScores(song, textBySong.get(song) || '');
    for (const [key, score] of Object.entries(scores)) {
      const bucket = moodBuckets.get(key) || [];
      bucket.push({ song, score });
      moodBuckets.set(key, bucket);
    }
  }
  for (const rule of MOODS) {
    const bucket = moodBuckets.get(rule.key);
    if (!bucket || !bucket.length) continue;
    const ordered = [...bucket]
      .sort((a, b) => (b.score - a.score) || byHit(a.song, b.song) || hashString(String(a.song.id)) - hashString(String(b.song.id)))
      .map((entry) => entry.song);
    const explicit = bucket.filter((entry) => entry.score >= 2).length;
    playlists.push({
      id: `smart:mood-${rule.key}`, title: rule.title, subtitle: rule.subtitle,
      description: explicit ? rule.description : `${rule.description} Songs are grouped from album, artist and title clues.`,
      badge: 'Mood mix', covers: coversOf(ordered), songs: ordered.slice(0, MAX_SONGS),
    });
  }

  return playlists;
}

export function findSmartPlaylist(id: string): SmartPlaylist | null {
  if (!id || !id.startsWith('smart:')) return null;
  return getSmartPlaylists().find((playlist) => playlist.id === id) || null;
}
