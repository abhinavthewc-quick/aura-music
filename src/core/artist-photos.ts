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
  'ar-rahman': `${PHOTO_DIR}/a-r-rahman.jpg`,
  'arrahman': `${PHOTO_DIR}/a-r-rahman.jpg`,
  'ajaneesh-loknath': `${PHOTO_DIR}/ajaneesh-loknath.jpg`,
  'alan-walker': `${PHOTO_DIR}/alan-walker.jpg`,
  'alex-warren': `${PHOTO_DIR}/alex-warren.jpg`,
  'anirudh-ravichander': `${PHOTO_DIR}/anirudh-ravichander.jpg`,
  'anuv-jain': `${PHOTO_DIR}/anuv-jain.jpg`,
  'ap-dhillon': `${PHOTO_DIR}/ap-dhillon.jpg`,
  'apdhillon': `${PHOTO_DIR}/ap-dhillon.jpg`,
  'arijit-singh': `${PHOTO_DIR}/arijit-singh.jpg`,
  'arivu': `${PHOTO_DIR}/arivu.jpg`,
  'arctic-monkeys': `${PHOTO_DIR}/arctic-monkeys.jpg`,
  'official-arctic-monkeys': `${PHOTO_DIR}/arctic-monkeys.jpg`,
  'avicii': `${PHOTO_DIR}/avicii.jpg`,
  'avicii-official': `${PHOTO_DIR}/avicii.jpg`,
  'badshah': `${PHOTO_DIR}/badshah.jpg`,
  'benson-boone': `${PHOTO_DIR}/benson-boone.jpg`,
  'billie-eilish': `${PHOTO_DIR}/billie-eilish.jpg`,
  'billieeilishvevo': `${PHOTO_DIR}/billie-eilish.jpg`,
  'bruno-mars': `${PHOTO_DIR}/bruno-mars.jpg`,
  'chainsmokers': `${PHOTO_DIR}/the-chainsmokers.jpg`,
  'chainsmokersvevo': `${PHOTO_DIR}/the-chainsmokers.jpg`,
  'charlie-puth': `${PHOTO_DIR}/charlie-puth.jpg`,
  'chinmayi': `${PHOTO_DIR}/chinmayi.jpg`,
  'christina-perri': `${PHOTO_DIR}/christina-perri.jpg`,
  'coldplay': `${PHOTO_DIR}/coldplay.jpg`,
  'dabzee': `${PHOTO_DIR}/dabzee.jpg`,
  'd-imman': `${PHOTO_DIR}/d-imman.jpg`,
  'deepak-dev': `${PHOTO_DIR}/deepak-dev.jpg`,
  'devi-sri-prasad': `${PHOTO_DIR}/devi-sri-prasad.jpg`,
  'dhanush': `${PHOTO_DIR}/dhanush.jpg`,
  'dhibu-ninan-thomas': `${PHOTO_DIR}/dhibu-ninan-thomas.jpg`,
  'diljit-dosanjh': `${PHOTO_DIR}/diljit-dosanjh.jpg`,
  'dua-lipa': `${PHOTO_DIR}/dua-lipa.jpg`,
  'duncan-laurence': `${PHOTO_DIR}/duncan-laurence.jpg`,
  'ed-sheeran': `${PHOTO_DIR}/ed-sheeran.jpg`,
  'elton-john': `${PHOTO_DIR}/elton-john.jpg`,
  'eltonjohnvevo': `${PHOTO_DIR}/elton-john.jpg`,
  'eminem': `${PHOTO_DIR}/eminem.jpg`,
  'future': `${PHOTO_DIR}/future.jpg`,
  'g-v-prakash-kumar': `${PHOTO_DIR}/g-v-prakash-kumar.jpg`,
  'gv-prakash-kumar': `${PHOTO_DIR}/g-v-prakash-kumar.jpg`,
  'gigi-perez': `${PHOTO_DIR}/gigi-perez.jpg`,
  'glass-animals': `${PHOTO_DIR}/glass-animals.jpg`,
  'gopi-sundar': `${PHOTO_DIR}/gopi-sundar.jpg`,
  'hans-zimmer': `${PHOTO_DIR}/hans-zimmer.jpg`,
  'haricharan': `${PHOTO_DIR}/haricharan.jpg`,
  'harris-jayaraj': `${PHOTO_DIR}/harris-jayaraj.jpg`,
  'harry-styles': `${PHOTO_DIR}/harry-styles.jpg`,
  'hesham-abdul-wahab': `${PHOTO_DIR}/hesham-abdul-wahab.jpg`,
  'hiphop-tamizha': `${PHOTO_DIR}/hiphop-tamizha.jpg`,
  'hozier': `${PHOTO_DIR}/hozier.jpg`,
  'ilaiyaraaja': `${PHOTO_DIR}/ilaiyaraaja.jpg`,
  'ilaiyaraaja-official': `${PHOTO_DIR}/ilaiyaraaja.jpg`,
  'imagine-dragons': `${PHOTO_DIR}/imagine-dragons.jpg`,
  'imaginedragons': `${PHOTO_DIR}/imagine-dragons.jpg`,
  'imaginadragons': `${PHOTO_DIR}/imagine-dragons.jpg`,
  'imagine-dragons-vevo': `${PHOTO_DIR}/imagine-dragons.jpg`,
  'imaginedragonsvevo': `${PHOTO_DIR}/imagine-dragons.jpg`,
  'imaginadragonsvevo': `${PHOTO_DIR}/imagine-dragons.jpg`,
  'jakes-bejoy': `${PHOTO_DIR}/jakes-bejoy.jpg`,
  'james-arthur': `${PHOTO_DIR}/james-arthur.jpg`,
  'john-legend': `${PHOTO_DIR}/john-legend.jpg`,
  'justin-bieber': `${PHOTO_DIR}/justin-bieber.jpg`,
  'justinbiebervevo': `${PHOTO_DIR}/justin-bieber.jpg`,
  'k-j-yesudas': `${PHOTO_DIR}/k-j-yesudas.jpg`,
  'kj-yesudas': `${PHOTO_DIR}/k-j-yesudas.jpg`,
  'k-s-chithra': `${PHOTO_DIR}/k-s-chithra.jpg`,
  'k-s-harisankar': `${PHOTO_DIR}/ks-harisankar.jpg`,
  'karan-aujla': `${PHOTO_DIR}/karan-aujla.jpg`,
  'kendrick-lamar': `${PHOTO_DIR}/kendrick-lamar.jpg`,
  'kendricklamarvevo': `${PHOTO_DIR}/kendrick-lamar.jpg`,
  'ks-harisankar': `${PHOTO_DIR}/ks-harisankar.jpg`,
  'ksharisankar': `${PHOTO_DIR}/ks-harisankar.jpg`,
  'lady-gaga': `${PHOTO_DIR}/lady-gaga.jpg`,
  'ladygagavevo': `${PHOTO_DIR}/lady-gaga.jpg`,
  'lana-del-rey': `${PHOTO_DIR}/lana-del-rey.jpg`,
  'laufey': `${PHOTO_DIR}/laufey.jpg`,
  'lewis-capaldi': `${PHOTO_DIR}/lewis-capaldi.jpg`,
  'lewiscapaldivevo': `${PHOTO_DIR}/lewis-capaldi.jpg`,
  'linkin-park': `${PHOTO_DIR}/linkin-park.jpg`,
  'm-g-sreekumar': `${PHOTO_DIR}/m-g-sreekumar.jpg`,
  'm-jayachandran': `${PHOTO_DIR}/m-jayachandran.jpg`,
  'maroon-5': `${PHOTO_DIR}/maroon-5.jpg`,
  'maroon5vevo': `${PHOTO_DIR}/maroon-5.jpg`,
  'michael-jackson': `${PHOTO_DIR}/michael-jackson.jpg`,
  'miley-cyrus': `${PHOTO_DIR}/miley-cyrus.jpg`,
  'olivia-rodrigo': `${PHOTO_DIR}/olivia-rodrigo.jpg`,
  'one-republic': `${PHOTO_DIR}/one-republic.jpg`,
  'passenger': `${PHOTO_DIR}/passenger.jpg`,
  'post-malone': `${PHOTO_DIR}/post-malone.jpg`,
  'postmalonevevo': `${PHOTO_DIR}/post-malone.jpg`,
  'pradeep-kumar': `${PHOTO_DIR}/pradeep-kumar.jpg`,
  'pritam': `${PHOTO_DIR}/pritam.jpg`,
  'puneeth-rajkumar': `${PHOTO_DIR}/puneeth-rajkumar.jpg`,
  'queen': `${PHOTO_DIR}/queen.jpg`,
  'queen-official': `${PHOTO_DIR}/queen.jpg`,
  'radiohead': `${PHOTO_DIR}/radiohead.jpg`,
  'rahul-raj': `${PHOTO_DIR}/rahul-raj.jpg`,
  'ravyn-lenae': `${PHOTO_DIR}/ravyn-lenae.jpg`,
  'ravi-basrur': `${PHOTO_DIR}/ravi-basrur.jpg`,
  'ricky-montgomery': `${PHOTO_DIR}/ricky-montgomery.jpg`,
  's-p-balasubrahmanyam': `${PHOTO_DIR}/s-p-balasubrahmanyam.jpg`,
  's-thaman': `${PHOTO_DIR}/s-thaman.jpg`,
  'sabrina-carpenter': `${PHOTO_DIR}/sabrina-carpenter.jpg`,
  'sabrinacarpentervevo': `${PHOTO_DIR}/sabrina-carpenter.jpg`,
  'sai-abhyankkar': `${PHOTO_DIR}/sai-abhyankar.jpg`,
  'sai-abhyankar': `${PHOTO_DIR}/sai-abhyankar.jpg`,
  'sam-c-s': `${PHOTO_DIR}/sam-c-s.jpg`,
  'santhosh-narayanan': `${PHOTO_DIR}/santhosh-narayanan.jpg`,
  'shaan-rahman': `${PHOTO_DIR}/shaan-rahman.jpg`,
  'shakira': `${PHOTO_DIR}/shakira.jpg`,
  'shakthisree-gopalan': `${PHOTO_DIR}/shakthisree-gopalan.jpg`,
  'shashwat-sachdev': `${PHOTO_DIR}/shashwat-sachdev.jpg`,
  'shawn-mendes': `${PHOTO_DIR}/shawn-mendes.jpg`,
  'shawnmendesvevo': `${PHOTO_DIR}/shawn-mendes.jpg`,
  'shreya-ghoshal': `${PHOTO_DIR}/shreya-ghoshal.jpg`,
  'sid-sriram': `${PHOTO_DIR}/sid-sriram.jpg`,
  'sooraj-santhosh': `${PHOTO_DIR}/sooraj-santhosh.jpg`,
  'sushin-shyam': `${PHOTO_DIR}/sushin-shyam.jpg`,
  'sza': `${PHOTO_DIR}/sza.jpg`,
  'taylor-swift': `${PHOTO_DIR}/taylor-swift.jpg`,
  'the-chainsmokers': `${PHOTO_DIR}/the-chainsmokers.jpg`,
  'the-kid-laroi': `${PHOTO_DIR}/the-kid-laroi.jpg`,
  'thekidlaroivevo': `${PHOTO_DIR}/the-kid-laroi.jpg`,
  'the-killers': `${PHOTO_DIR}/the-killers.jpg`,
  'the-neighbourhood': `${PHOTO_DIR}/the-neighbourhood.jpg`,
  'theneighbourhoodvevo': `${PHOTO_DIR}/the-neighbourhood.jpg`,
  'the-weeknd': `${PHOTO_DIR}/the-weeknd.jpg`,
  'theweeknd': `${PHOTO_DIR}/the-weeknd.jpg`,
  'theweekndvevo': `${PHOTO_DIR}/the-weeknd.jpg`,
  'tones-and-i': `${PHOTO_DIR}/tones-and-i.jpg`,
  'travis-scott': `${PHOTO_DIR}/travis-scott.jpg`,
  'travisscottvevo': `${PHOTO_DIR}/travis-scott.jpg`,
  'vance-joy': `${PHOTO_DIR}/vance-joy.jpg`,
  'vidyasagar': `${PHOTO_DIR}/vidyasagar.jpg`,
  'vijay-prakash': `${PHOTO_DIR}/vijay-prakash.jpg`,
  'vineeth-sreenivasan': `${PHOTO_DIR}/vineeth-sreenivasan.jpg`,
  'vishnu-vijay': `${PHOTO_DIR}/vishnu-vijay.jpg`,
  'vivek-mervin': `${PHOTO_DIR}/vivek-mervin.jpg`,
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
