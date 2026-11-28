/**
 * Playback latency probe for Hugging Face catalogue tracks.
 *
 * Seeds a signed-in session with synthetic HF tracks that carry all three
 * renditions (original, bass, bass-reverb), intercepts every audio request, and
 * reports what one play tap actually costs on a throttled connection.
 *
 * This exists because the real failure mode is invisible on a fast local
 * browser: the app can fetch the same file several times per play and still
 * feel instant on localhost.
 *
 * Run: node scripts/play-probe.mjs [url]
 */
import { chromium, devices } from 'playwright';

const TARGET = process.argv[2] || 'http://127.0.0.1:5199/';
const KBPS = Number(process.env.PROBE_KBPS || 400);
const FILE_BYTES = Number(process.env.PROBE_FILE_BYTES || 900_000); // ~0.9 MB per rendition

const browser = await chromium.launch();
const context = await browser.newContext({ ...devices['iPhone 13'] });
const page = await context.newPage();
const cdp = await context.newCDPSession(page);
await cdp.send('Emulation.setCPUThrottlingRate', { rate: 4 });
await cdp.send('Network.enable');
await cdp.send('Network.emulateNetworkConditions', {
  offline: false,
  latency: 150,
  downloadThroughput: (KBPS * 1024) / 8,
  uploadThroughput: (100 * 1024) / 8,
});

// A tiny valid WAV so decodeAudioData succeeds.
function wav(seconds = 2) {
  const rate = 8000, samples = seconds * rate;
  const buf = Buffer.alloc(44 + samples * 2);
  buf.write('RIFF', 0); buf.writeUInt32LE(buf.length - 8, 4); buf.write('WAVEfmt ', 8);
  buf.writeUInt32LE(16, 16); buf.writeUInt16LE(1, 20); buf.writeUInt16LE(1, 22);
  buf.writeUInt32LE(rate, 24); buf.writeUInt32LE(rate * 2, 28);
  buf.writeUInt16LE(2, 32); buf.writeUInt16LE(16, 34);
  buf.write('data', 36); buf.writeUInt32LE(buf.length - 44, 40);
  return buf;
}
const AUDIO = wav(120);

const requests = [];
page.on('request', (r) => {
  const u = r.url();
  if (u.includes('/api/audio') || u.includes('huggingface.co/buckets')) {
    requests.push({ url: u, proxy: u.includes('/api/audio'), at: Date.now() });
  }
});

await context.route('**/*', async (route) => {
  const url = new URL(route.request().url());
  const req = route.request();

  if (url.pathname === '/__probe__/seed') {
    return route.fulfill({ contentType: 'text/html', body: '<!doctype html><html><body>probe</body></html>' });
  }
  // Audio: honour Range so the element can stream, and pad to FILE_BYTES so the
  // transfer cost is realistic.
  if (url.pathname.startsWith('/api/audio') || (url.hostname === 'huggingface.co' && url.pathname.includes('/resolve/'))) {
    const range = /bytes=(\d+)-(\d*)/.exec(req.headers().range || '');
    const pad = Buffer.alloc(Math.max(0, FILE_BYTES - AUDIO.length));
    const body = Buffer.concat([AUDIO, pad]);
    if (range) {
      const start = Number(range[1]);
      const end = range[2] ? Math.min(Number(range[2]), body.length - 1) : body.length - 1;
      return route.fulfill({
        status: 206,
        contentType: 'audio/wav',
        headers: { 'content-range': `bytes ${start}-${end}/${body.length}`, 'accept-ranges': 'bytes' },
        body: body.subarray(start, end + 1),
      });
    }
    return route.fulfill({ contentType: 'audio/wav', headers: { 'accept-ranges': 'bytes' }, body });
  }
  if (url.hostname === 'huggingface.co') {
    if (url.pathname.includes('manifest.json')) {
      return route.fulfill({ contentType: 'application/json', body: JSON.stringify({ tracks: {}, artists: {} }) });
    }
    return route.fulfill({ contentType: 'application/json', body: '[]' });
  }
  if (/betterlyrics|binilyrics|musixmatch|lrclib|subtitles-for-youtube/.test(url.hostname)) {
    return route.fulfill({ status: 404, contentType: 'application/json', headers: { 'access-control-allow-origin': '*' }, body: '{}' });
  }
  if (url.pathname.startsWith('/api/')) {
    return route.fulfill({ status: 503, contentType: 'application/json', body: '{"error":"probe"}' });
  }
  if (url.hostname !== '127.0.0.1' && url.hostname !== 'localhost') return route.fulfill({ status: 404, body: '' });
  return route.continue();
});

await page.goto(TARGET + '__probe__/seed');

// Seed a session plus HF tracks that carry all three renditions.
await page.evaluate(() => {
  localStorage.clear();
  localStorage.setItem('auraSession_v2', JSON.stringify({
    email: 'probe@example.com', name: 'Probe', picture: '',
    exp: Math.floor(Date.now() / 1000) + 86400, token: 'local:probe',
  }));
  localStorage.setItem('auraUserName', 'Probe');
  localStorage.setItem('auraTheme', 'dark');
  const mk = (n) => {
    const base = `originals/Probe Artist - Song ${n} [probe${n}00000].opus`;
    return {
      id: `hf:${base}`,
      title: `Song ${n}`, artist: 'Probe Artist', album: 'Probe', duration: 120,
      videoId: `probe${n}00000`,
      url: `/api/audio?path=${encodeURIComponent(base)}&cache=2`,
      hfUrl: `https://huggingface.co/buckets/Angelrider/sonora/resolve/${base.split('/').map(encodeURIComponent).join('/')}`,
      hfPath: base, img: '/aura-logo.png', favorite: false, isHf: true, size: 900000,
      audioVersions: {
        bass: { path: `versions/bass/probe${n}00000.mp3` },
        'bass-reverb': { path: `versions/bass-reverb/probe${n}00000.mp3` },
      },
    };
  };
  const songs = [1, 2, 3, 4, 5].map(mk);
  localStorage.setItem('addedTracks', JSON.stringify(songs));
  localStorage.setItem('auraHfCatalog_v1', JSON.stringify({ tracks: songs, at: Date.now() }));
  localStorage.setItem('auraPlaylists', JSON.stringify({ version: 2, playlists: [] }));
});

await page.goto(TARGET);
await page.waitForFunction(() => !!(globalThis).state?.songs?.length, { timeout: 30_000 });
await page.evaluate(() => document.getElementById('auraLoader')?.click());
await page.waitForFunction(() => !document.getElementById('auraLoader'), { timeout: 30_000 });
await page.waitForTimeout(1500);

requests.length = 0;
const t0 = Date.now();

const tapped = await page.evaluate(() => {
  const btn = document.querySelector('#songList .song-info') || document.querySelector('[data-play-song-id]');
  if (!btn) return false;
  btn.click();
  return true;
});
if (!tapped) {
  console.error('no play target found');
  await browser.close();
  process.exit(1);
}

let timeToSound = null;
try {
  timeToSound = await page.waitForFunction(() => {
    const a = document.getElementById('audioPlayer');
    return !!a && !a.paused && a.currentTime > 0 && a.readyState >= 2;
  }, { timeout: 30_000 }).then(() => Date.now() - t0);
} catch { timeToSound = null; }

// Measure a version switch: how long from tapping "Bass" to that version
// actually being the active one.
let switchMs = null;
const switchable = await page.evaluate(() => {
  const btn = document.querySelector('[data-audio-version="bass"]');
  if (!btn || btn.disabled) return false;
  btn.click();
  return true;
});
if (switchable) {
  // Polled inside the page: Playwright's own polling runs on rAF, which a
  // headless page can throttle, and it used to report a 48 s switch that the
  // deck had finished in under one.
  try {
    switchMs = await page.evaluate(async () => {
      const t0 = performance.now();
      for (let i = 0; i < 120; i++) {
        if (globalThis.state?.activeAudioVersion === 'bass') return Math.round(performance.now() - t0);
        await new Promise((resolve) => setTimeout(resolve, 250));
      }
      return null;
    });
  } catch { switchMs = null; }
}

// Let background rendition downloads finish so they show up in the count.
await page.waitForTimeout(10_000);

const byPath = new Map();
for (const r of requests) {
  let key = r.url;
  try {
    const u = new URL(r.url);
    key = decodeURIComponent(u.searchParams.get('path') || u.pathname.split('/resolve/')[1] || u.pathname);
  } catch { /* keep full url */ }
  byPath.set(key, (byPath.get(key) || 0) + 1);
}

const totalBytes = requests.length * FILE_BYTES;
const distinct = byPath.size;
const duplicates = [...byPath.values()].filter((n) => n > 1).length;

console.log(`=== Playback probe (iPhone 13, CPU 4x, ${KBPS} KB/s, ${(FILE_BYTES / 1024).toFixed(0)} KB/file) ===`);
console.log(`time to first sound   ${timeToSound === null ? 'NEVER (>30s)' : timeToSound + ' ms'}`);
console.log(`audio requests        ${requests.length}`);
console.log(`distinct files        ${distinct}`);
console.log(`files fetched >1x     ${duplicates}`);
console.log(`approx bytes pulled   ${(totalBytes / 1048576).toFixed(2)} MB`);
console.log(`version switch        ${switchMs === null ? 'n/a' : switchMs + ' ms'}`);
console.log('');
console.log('per file:');
for (const [path, count] of [...byPath.entries()].sort((a, b) => b[1] - a[1])) {
  console.log(`  ${count}x  ${path.slice(0, 76)}${count > 1 ? '   <-- DUPLICATE' : ''}`);
}

await browser.close();
