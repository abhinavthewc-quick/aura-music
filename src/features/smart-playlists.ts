import { getPlayCount, state } from '../core/state';
import { trackAvailable } from '../core/track-identity';

/* Smart playlists: made from the library itself, with no network or account.
   Songs are read by their title, album, genre and artist credits. Mood and
   genre keywords, release years, soundtrack credits and Indian-language
   scripts/credits sort songs into moods, genres, decades and language hits;
   play counts, favourites and recent plays decide which songs count as hits.
   Nothing is stored: a playlist always reflects the current library. */

export interface SmartPlaylist {
  id: string;
  title: string;
  subtitle: string;
  description: string;
  badge: string;
  cover: string;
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
    words: /\b(feel[- ]?good|happy|happiness|sunshine|sunny|smile|smiles|joy|joyful|fun|funny|party|celebrat\w*|festival|wedding|sangeet|masti|mazaa|maja|enjoy|holiday|mela|utsav|jashn|good vibes?|khush|khushi|santhosham|santhosha|anand|ponavai|friends|friendship|colourful|colorful|dance)\b|சந்தோஷ|குஷி|ಖುಷಿ|సంతోష/i,
  },
  {
    key: 'romantic', title: 'Romantic Hits', subtitle: 'Mood · Love',
    description: 'Love songs and soft melodies from your library.',
    words: /\b(love|loving|lovestory|love story|romanc\w*|romantic|heart|valentine|kadhal|kaadhal|kathal|kannamma|kannae|ishq|pyaar|pyar|mohabbat|prema|premam|prem|priya|sweetheart|beautiful|marriage|wedding|crush|flirt\w*|chemistry|dear|sweet|uyire|uyir|nenjam|manam|manase|manas|snehithane)\b|காதல|காதல்|ప్రేమ|ప్రణయ|ಪ್ರೇಮ/i,
  },
  {
    key: 'sad', title: 'Sad & Melancholic', subtitle: 'Mood · Slow down',
    description: 'Quiet, emotional songs for slower moments.',
    words: /\b(sad|sadness|cry|crying|tears|broken|breakup|break-up|heartbreak|heartbroken|lonely|alone|pain|hurt|wound|regret\w*|goodbye|farewell|miss you|missing you|separation|sorry|kanneer|kaneer|azhugai|biraha|viraha|judaai|tanhai|akela|ansu)\b|கண்ணீர|அழுக|దుఃఖ|ದುಃಖ/i,
  },
  {
    key: 'energetic', title: 'Energetic & Party', subtitle: 'Mood · High energy',
    description: 'Fast, loud songs that lift the room.',
    words: /\b(party|dance|dancing|beats?|mass|energy|energetic|fire|power|thunder|storm|workout|gym|burn|run|fast|rock|beast|kuthu|disco|club|anthem|king|savage|swag|jailer|theme|bgm|interval|thandavam|verappa|war|fight|action|arasan|badass|kala|massive)\b|குத்து|డ్యాన్స్/i,
  },
  {
    key: 'chill', title: 'Chill & Acoustic', subtitle: 'Mood · Calm',
    description: 'Soft, slow songs to relax to.',
    words: /\b(chill|chilled|melody|melodic|melodies|lofi|lo-fi|slow|calm|peace|peaceful|acoustic|unplugged|instrumental|flute|piano|sleep|dream\w*|night|moon|rain|rains|monsoon|mazha|mazhai|nilavu|thaniye|90'?s|90s|80'?s|80s|soft|gentle|quiet|serene|breeze|evening|sunset|coffee)\b|மழை|நிலா|రాత్రి/i,
  },
  {
    key: 'devotional', title: 'Devotional', subtitle: 'Mood · Soulful',
    description: 'Prayers, chants and soulful devotional songs.',
    words: /\b(devotional|bhakti|god|gods|temple|prayer|mantra|sloka|slokam|stotram|bhajan|kirtan|shiva|siva|krishna|rama|hanuman|ayyappa|murugan|ganesh|ganesha|durga|lakshmi|saraswati|allah|khuda|spiritual|satsang|swagatham|aarti|arati|namam|pooja|puja|havan)\b|கோவில்|இறை|దేవుడు|ಭಕ್ತಿ/i,
  },
  {
    key: 'hiphop', title: 'Rap & Hip-Hop', subtitle: 'Mood · Street',
    description: 'Rap, hip-hop and street anthems in your library.',
    words: /\b(rap|rapper|hip[- ]?hop|hiphop|trap|drill|freestyle|swag|bars|cypher|beef|badass)\b|హిప్|ராப்/i,
  },
];

interface GenreRule {
  key: string;
  title: string;
  subtitle: string;
  description: string;
  words: RegExp;
}

const GENRES: GenreRule[] = [
  {
    key: 'rock', title: 'Rock Hits', subtitle: 'Genre · Rock',
    description: 'Rock, metal and punk songs from your library.',
    words: /\b(rock|metal|punk|grunge|hard rock|heavy metal)\b/i,
  },
  {
    key: 'classical', title: 'Classical & Instrumental', subtitle: 'Genre · Classical',
    description: 'Classical, instrumental and traditional music.',
    words: /\b(classical|carnatic|hindustani|instrumental|flute|violin|veena|sitar|tabla|mridangam|piano|orchestra|orchestral|symphony|raga|ragam|thillana|bgm|background score)\b/i,
  },
  {
    key: 'folk', title: 'Folk Songs', subtitle: 'Genre · Folk',
    description: 'Folk and village songs from your library.',
    words: /\b(folk|naadan|nadan|janapada|bhavageethe|villu|oppari|kummi|kolattam|dappankuthu)\b/i,
  },
  {
    key: 'electronic', title: 'Electronic & Remix', subtitle: 'Genre · Electronic',
    description: 'EDM, remixes and electronic tracks.',
    words: /\b(edm|electronic|electro|remix|dj|house|techno|trance|dubstep|synth\w*|club mix)\b/i,
  },
  {
    key: 'jazz', title: 'Jazz & Blues', subtitle: 'Genre · Jazz',
    description: 'Jazz, blues and easy swing tracks.',
    words: /\b(jazz|blues|bossa|swing)\b/i,
  },
  {
    key: 'pop', title: 'Pop Hits', subtitle: 'Genre · Pop',
    description: 'Pop songs from your library.',
    words: /\b(pop|pop music|boy band|girl group)\b/i,
  },
];

/* Cover photos for the auto playlists. Each playlist gets one full photo cover
   instead of a collage of four sleeves. */
const SMART_COVERS: Record<string, string> = {
  'smart:top-hits': '/playlist-covers/top-hits.jpg',
  'smart:tamil-hits': '/playlist-covers/tamil-hits.jpg',
  'smart:telugu-hits': '/playlist-covers/telugu-hits.jpg',
  'smart:hindi-hits': '/playlist-covers/hindi-hits.jpg',
  'smart:malayalam-hits': '/playlist-covers/malayalam-hits.jpg',
  'smart:kannada-hits': '/playlist-covers/kannada-hits.jpg',
  'smart:english-hits': '/playlist-covers/english-hits.jpg',
  'smart:mood-feel-good': '/playlist-covers/mood-feel-good.jpg',
  'smart:mood-romantic': '/playlist-covers/mood-romantic.jpg',
  'smart:mood-sad': '/playlist-covers/mood-sad.jpg',
  'smart:mood-energetic': '/playlist-covers/mood-energetic.jpg',
  'smart:mood-chill': '/playlist-covers/mood-chill.jpg',
  'smart:mood-devotional': '/playlist-covers/mood-devotional.jpg',
  'smart:mood-hiphop': '/playlist-covers/mood-hiphop.jpg',
};

function coverFor(id: string, songs: any[]): string {
  return SMART_COVERS[id] || String(songs.find((song) => song?.img)?.img || '');
}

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
  {
    key: 'english', title: 'English Hits',
    script: /(?!)/,
    words: /\b(english|hollywood)\b/i,
    artists: /\ba-?ha\b|\bed sheeran\b|\bbruno mars\b|the ?weeknd|\blana del rey\b|\bdua lipa\b|\blinkin park\b|imagine ?dragons|shawn ?mendes|\barctic monkeys\b|\bpassenger\b|\bmichael jackson\b|billie ?eilish|\bcoldplay\b|lady ?gaga|\bchainsmokers\b|justin ?bieber|kendrick ?lamar|post ?malone|\bqueen official\b|maroon ?5|\bone direction\b|the ?kid ?laroi|\balex warren\b|\bcharlie puth\b|\bchristina perri\b|\bduncan laurence\b|\bgigi perez\b|\bravyn lenae\b|\bricky montgomery\b|\bsheandhim\b|the ?neighbourhood|\byung kai\b|\bsia\b|\baurora\b|\begzod\b|\bwarriyo\b|\bmetro boomin\b|travis ?scott|\bsza\b|\bglass animals\b|lewis ?capaldi|\bfuture\b|\bmatthew ifield\b|\bshakira\b|\balexandra stan\b|\bthe beach boys\b|\bavicii\b|\beminem\b|harry ?styles|\bmacklemore\b|\bproximity\b|\bradiohead\b|\btones and i\b|\bbenson boone\b|\bclean car jams\b|\bdjo\b|\bdrake\b|french ?montana|\bfueled by ramen\b|john ?legend|\blyrical lemonade\b|miley ?cyrus|\bnirvana\b|\boasis\b|olivia ?rodrigo|\bjourney\b|britney ?spears|calvin ?harris|elton ?john|guns ?n'? ?roses|\bmajor lazer\b|mark ?ronson|\btoto\b|\bhozier\b|james ?arthur|\blord huron\b|one ?republic|\bthe killers\b|\bvance joy\b|\bthe police\b|taylor ?swift|\bgoo goo dolls\b|\bjustice\b|\bmichael hunter\b|\boh no\b|\blost sky\b|\bk-391\b|\bsapphire\b|\bava max\b|\balan walker\b|\balok\b|sabrina ?carpenter|\bhans zimmer\b/i,
  },
];

/* Top Hits and the other "best of" lists are capped so they stay a short
   list. Language, mood, genre and decade playlists keep every song that
   matches, so adding a bigger library adds songs to them. */
const MAX_TOP_HITS = 60;

function hashString(value: string): number {
  let hash = 2166136261;
  for (let i = 0; i < value.length; i++) hash = Math.imul(hash ^ value.charCodeAt(i), 16777619);
  return hash >>> 0;
}

function songText(song: any): string {
  return [song?.title, song?.album, song?.film, song?.genre, song?.artist].map((part) => String(part || '')).join(' ');
}

function yearOf(song: any): number {
  const match = String(song?.year || '').match(/\b(19|20)\d{2}\b/);
  return match ? Number(match[0]) : 0;
}

function genreSlug(value: string): string {
  return String(value || '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '');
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

function byHitThenYear(a: any, b: any): number {
  return byHit(a, b) || (yearOf(b) - yearOf(a)) || String(a.title || '').localeCompare(String(b.title || ''));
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

const SOUNDTRACK_RE = /\(\s*from\s+[“"「＂]|(original motion picture|soundtrack|\bost\b|motion picture)/i;

function isSoundtrack(song: any): boolean {
  return SOUNDTRACK_RE.test(`${song?.album || ''} ${song?.title || ''}`);
}

function coversOf(songs: any[]): string[] {
  return songs.map((song) => String(song?.img || '')).filter(Boolean).slice(0, 4);
}

const DECADES = [
  { key: '2020s', from: 2020, to: 2029, title: '2020s Hits' },
  { key: '2010s', from: 2010, to: 2019, title: '2010s Hits' },
  { key: '2000s', from: 2000, to: 2009, title: '2000s Hits' },
  { key: '1990s', from: 1990, to: 1999, title: '1990s Hits' },
];

export function getSmartPlaylists(): SmartPlaylist[] {
  const library = (state.songs || []).filter((song: any) => trackAvailable(song) && !song.isWebResult && !song.isYouTube);
  if (library.length < 2) return [];

  const playlists: SmartPlaylist[] = [];
  const textBySong = new Map<any, string>();
  for (const song of library) textBySong.set(song, songText(song));

  /* 1. Top hits: the songs this listener actually plays and likes most. */
  const hits = [...library].sort(byHitThenYear);
  if (hasHitSignal(library)) {
    playlists.push({
      id: 'smart:top-hits', title: 'Top Hits', subtitle: 'Hits · Your most played',
      description: 'Your most played, most liked and most recent songs in one place.', badge: 'Hits',
      cover: coverFor('smart:top-hits', hits), covers: coversOf(hits), songs: hits.slice(0, MAX_TOP_HITS),
    });
  }

  /* 2. Liked Songs: every heart the listener gave. */
  const liked = library.filter((song: any) => song.favorite).sort(byHitThenYear);
  if (liked.length) {
    playlists.push({
      id: 'smart:liked', title: 'Liked Songs', subtitle: 'Hits · Your favourites',
      description: 'Every song you liked, led by the ones you play most.', badge: 'Liked',
      cover: coverFor('smart:liked', liked), covers: coversOf(liked), songs: liked,
    });
  }

  /* 3. Language hits: Tamil Hits, Telugu Hits, Hindi Hits and so on, built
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
      .sort((a, b) => (b.score - a.score) || byHitThenYear(a.song, b.song))
      .map((entry) => entry.song);
    playlists.push({
      id: `smart:${rule.key}-hits`, title: rule.title, subtitle: 'Language · Hits',
      description: `Popular ${rule.title.replace(/ Hits$/, '')} songs from your library, led by your most played tracks.`,
      badge: 'Language hits', cover: coverFor(`smart:${rule.key}-hits`, ordered), covers: coversOf(ordered), songs: ordered,
    });
  }

  /* 4. Mood mixes: Feel Good, Romantic, Sad, Energetic, Chill, Devotional,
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
      .sort((a, b) => (b.score - a.score) || byHitThenYear(a.song, b.song))
      .map((entry) => entry.song);
    const explicit = bucket.filter((entry) => entry.score >= 2).length;
    playlists.push({
      id: `smart:mood-${rule.key}`, title: rule.title, subtitle: rule.subtitle,
      description: explicit ? rule.description : `${rule.description} Songs are grouped from album, artist and title clues.`,
      badge: 'Mood mix', cover: coverFor(`smart:mood-${rule.key}`, ordered),
      covers: coversOf(ordered), songs: ordered,
    });
  }

  /* 5. Genre mixes from genre keywords and the manifest genre tags. */
  const genreBuckets = new Map<string, Array<{ song: any; score: number }>>();
  for (const song of library) {
    const text = textBySong.get(song) || '';
    const genreText = String(song?.genre || '');
    for (const rule of GENRES) {
      const hit = rule.words.test(text) || rule.words.test(genreText);
      if (!hit) continue;
      const bucket = genreBuckets.get(rule.key) || [];
      bucket.push({ song, score: rule.words.test(genreText) ? 2 : 1 });
      genreBuckets.set(rule.key, bucket);
    }
  }
  for (const rule of GENRES) {
    const bucket = genreBuckets.get(rule.key);
    if (!bucket || !bucket.length) continue;
    const ordered = [...bucket]
      .sort((a, b) => (b.score - a.score) || byHitThenYear(a.song, b.song))
      .map((entry) => entry.song);
    playlists.push({
      id: `smart:genre-${rule.key}`, title: rule.title, subtitle: rule.subtitle,
      description: rule.description, badge: 'Genre mix',
      cover: coverFor(`smart:genre-${rule.key}`, ordered), covers: coversOf(ordered), songs: ordered,
    });
  }

  /* Genre tags saved in the manifest that no keyword rule covers yet. */
  const knownGenreKeys = new Set([...GENRES.map((rule) => rule.key), ...MOODS.map((rule) => rule.key), 'rap', 'hiphop', 'dance', 'party', 'melody']);
  const tagBuckets = new Map<string, { label: string; songs: any[] }>();
  for (const song of library) {
    const tags = String(song?.genre || '').split(/[,;/|]+/).map((tag) => tag.trim()).filter(Boolean);
    for (const tag of tags) {
      const key = genreSlug(tag);
      if (!key || knownGenreKeys.has(key) || key.length < 2) continue;
      const entry = tagBuckets.get(key) || { label: tag, songs: [] };
      entry.songs.push(song);
      tagBuckets.set(key, entry);
    }
  }
  for (const [key, entry] of [...tagBuckets.entries()].sort((a, b) => b[1].songs.length - a[1].songs.length || a[0].localeCompare(b[0]))) {
    if (entry.songs.length < 2) continue;
    const ordered = [...entry.songs].sort(byHitThenYear);
    playlists.push({
      id: `smart:tag-${key}`, title: `${entry.label} Mix`, subtitle: `Genre · ${entry.label}`,
      description: `${entry.label} songs from your library, led by your most played tracks.`, badge: 'Genre mix',
      cover: coverFor(`smart:tag-${key}`, ordered), covers: coversOf(ordered), songs: ordered,
    });
  }

  /* 6. Decade mixes from release years. */
  const dated = library.filter((song: any) => yearOf(song) > 0);
  for (const decade of DECADES) {
    const songs = dated
      .filter((song: any) => { const year = yearOf(song); return year >= decade.from && year <= decade.to; })
      .sort((a: any, b: any) => (yearOf(b) - yearOf(a)) || byHit(a, b));
    if (songs.length < 3) continue;
    playlists.push({
      id: `smart:decade-${decade.key}`, title: decade.title, subtitle: `Decade · ${decade.from} to ${decade.to}`,
      description: `${decade.title.replace(/ Hits$/, '')} songs from your library, newest first.`, badge: 'Decade',
      cover: coverFor(`smart:decade-${decade.key}`, songs), covers: coversOf(songs), songs,
    });
  }
  const classics = dated.filter((song: any) => yearOf(song) < 1990).sort((a: any, b: any) => (yearOf(b) - yearOf(a)) || byHit(a, b));
  if (classics.length >= 3) {
    playlists.push({
      id: 'smart:decade-classics', title: 'Classic Hits', subtitle: 'Decade · Before 1990',
      description: 'Older classics from before 1990, newest first.', badge: 'Decade',
      cover: coverFor('smart:decade-classics', classics), covers: coversOf(classics), songs: classics,
    });
  }

  /* 7. New Releases: the newest songs in the library. */
  const newestYear = dated.reduce((max: number, song: any) => Math.max(max, yearOf(song)), 0);
  if (newestYear >= 2000) {
    const fresh = dated.filter((song: any) => yearOf(song) >= newestYear - 1)
      .sort((a: any, b: any) => (yearOf(b) - yearOf(a)) || byHit(a, b));
    if (fresh.length >= 2) {
      playlists.push({
        id: 'smart:new-releases', title: 'New Releases', subtitle: 'Fresh · Newest songs',
        description: 'The newest songs in your library, led by your most played tracks.', badge: 'Fresh',
        cover: coverFor('smart:new-releases', fresh), covers: coversOf(fresh), songs: fresh.slice(0, MAX_TOP_HITS),
      });
    }
  }

  /* 8. Movie Songs: tracks credited to a film or soundtrack. */
  const movieSongs = library.filter(isSoundtrack).sort(byHitThenYear);
  if (movieSongs.length >= 2) {
    playlists.push({
      id: 'smart:movie-songs', title: 'Movie Songs', subtitle: 'Soundtrack · Film hits',
      description: 'Film and soundtrack songs from your library, led by your most played tracks.', badge: 'Soundtrack',
      cover: coverFor('smart:movie-songs', movieSongs), covers: coversOf(movieSongs), songs: movieSongs,
    });
  }

  return playlists;
}

export function findSmartPlaylist(id: string): SmartPlaylist | null {
  if (!id || !id.startsWith('smart:')) return null;
  return getSmartPlaylists().find((playlist) => playlist.id === id) || null;
}
