/* Artist photos dropped into public/artist-photos/. A file matches an artist
   when its name contains the artist name, ignoring spaces and dashes, so the
   same photo can be saved as "a r rahman.jpg" or "ar-rahman.jpg". Only
   photos that ship with the app are used; artists without one keep their
   current image (their newest song artwork). No network probe is made, so
   the artist list and artist page open at once. */
const PHOTO_DIR = '/artist-photos';

function nameKey(value: string): string {
  return String(value || '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '');
}

/* Spellings that differ between a catalogue credit and the saved file. */
const PHOTO_ALIASES: Record<string, string[]> = {
  'sai-abhyankkar': ['sai-abhyankar'],
  'a-r-rahman': ['ar-rahman', 'a-r-rahman'],
  'vidyasagar': ['vidya-sagar'],
};

export function artistPhotoKeys(name: string): string[] {
  const key = nameKey(name);
  if (!key) return [];
  const forms = new Set<string>([key, key.replace(/-/g, '')]);
  for (const alias of PHOTO_ALIASES[key] || []) forms.add(alias);
  return [...forms];
}

/* Photos that ship with the app. Surfaces render these immediately. */
const KNOWN_PHOTOS: Record<string, string> = {
  'a-ha': `${PHOTO_DIR}/a-ha.jpg`,
  'a-r-rahman': `${PHOTO_DIR}/a-r-rahman.jpg`,
  'arijit-singh': `${PHOTO_DIR}/arijit-singh.jpg`,
  'anirudh-ravichander': `${PHOTO_DIR}/anirudh-ravichander.jpg`,
  'ed-sheeran': `${PHOTO_DIR}/ed-sheeran.jpg`,
  'harris-jayaraj': `${PHOTO_DIR}/harris-jayaraj.jpg`,
  'ilaiyaraaja': `${PHOTO_DIR}/ilaiyaraaja.jpg`,
  'jakes-bejoy': `${PHOTO_DIR}/jakes-bejoy.jpg`,
  'm-g-sreekumar': `${PHOTO_DIR}/m-g-sreekumar.jpg`,
  'sai-abhyankkar': `${PHOTO_DIR}/sai-abhyankar.jpg`,
  'sai-abhyankar': `${PHOTO_DIR}/sai-abhyankar.jpg`,
  'shaan-rahman': `${PHOTO_DIR}/shaan-rahman.jpg`,
  'shreya-ghoshal': `${PHOTO_DIR}/shreya-ghoshal.jpg`,
  'sushin-shyam': `${PHOTO_DIR}/sushin-shyam.jpg`,
  'vidyasagar': `${PHOTO_DIR}/vidyasagar.jpg`,
  'vineeth-sreenivasan': `${PHOTO_DIR}/vineeth-sreenivasan.jpg`,
  'yuvan-shankar-raja': `${PHOTO_DIR}/yuvan-shankar-raja.jpg`,
};

export function knownArtistPhoto(name: string): string {
  for (const form of artistPhotoKeys(name)) {
    if (KNOWN_PHOTOS[form]) return KNOWN_PHOTOS[form];
  }
  return '';
}

/* Resolves at once from the shipped photo map. The async shape stays so
   callers that await a photo do not need to change. */
export async function artistPhotoFor(name: string, current?: string): Promise<string> {
  return knownArtistPhoto(name) || current || '';
}
