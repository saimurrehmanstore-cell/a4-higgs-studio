// A4 Higgs Studio v1.1 — zero-dependency Node server (built-in modules only)
// Higgsfield-style AI creative studio. LOCAL ENGINE: real videos/images are
// rendered on this server with FFmpeg lavfi procedural scenes (gradients /
// mandelbrot / noise) + DOP-style camera moves (zoompan) + VFX filters.
// No paid API and no API key is needed for the local engine.
// FREE AI (v1.1): Pollinations.ai Classic API is wired for real — anonymous,
// no key, no signup — for text-to-image (Flux). Its free tier is rate-limited
// (per current APIDOCS: free image requests at least ~45s apart per IP, max
// ~768x768 px area, JPEG with a small Pollinations logo). Pollinations video
// models on gen.pollinations.ai are listed paid_only (Pollen credits), so the
// app attempts the cheapest one (wan-fast) anonymously and, when that fails,
// honestly falls back to the local engine and records the upstream error.
// KEY PROVIDERS (env-gated, never faked): GEMINI_API_KEY / RUNWARE_API_KEY /
// MUAPI_API_KEY flip their catalog entries to "available" in /api/health and
// /api/models. Paid/key models are NEVER labelled FREE.
// This app does NOT claim to run Sora/Veo/Kling locally.
const http = require('http');
const https = require('https');
const fs = require('fs');
const path = require('path');
const { spawn, execFile } = require('child_process');
const crypto = require('crypto');

const ROOT = __dirname;
const UPLOADS = path.join(ROOT, 'uploads');
const OUTPUTS = path.join(ROOT, 'outputs');
const TMP = path.join(ROOT, 'data', 'tmp');
for (const d of [UPLOADS, OUTPUTS, TMP]) fs.mkdirSync(d, { recursive: true });
const PORT = process.env.PORT || 3000;
const MAX_UPLOAD = 500 * 1024 * 1024;
const VERSION = '1.1';

const FONT_CANDIDATES = [
  '/usr/share/fonts/truetype/dejavu/DejaVuSans-Bold.ttf',
  '/usr/share/fonts/truetype/liberation/LiberationSans-Bold.ttf',
  '/System/Library/Fonts/Supplemental/Arial Bold.ttf',
  'C:/Windows/Fonts/arialbd.ttf',
];
const FONT = FONT_CANDIDATES.find(f => { try { return fs.existsSync(f); } catch { return false; } }) || null;
let FFMPEG_OK = false;
execFile('ffmpeg', ['-version'], e => { FFMPEG_OK = !e; });

const PROVIDER = !!(process.env.RUNWARE_API_KEY || process.env.GEMINI_API_KEY);
const PROVIDER_NAME = process.env.RUNWARE_API_KEY ? 'Runware' : (process.env.GEMINI_API_KEY ? 'Gemini' : null);

// ---------------- Provider keys (env-gated) ----------------
const KEYS = {
  gemini: !!process.env.GEMINI_API_KEY,
  runware: !!process.env.RUNWARE_API_KEY,
  muapi: !!process.env.MUAPI_API_KEY,
};
// Result of the last live Pollinations test run against this code (written by
// the v1.1 live-test session; surfaced verbatim in /api/health).
let POLLINATIONS_TESTED = 'not tested yet';
try {
  const tf = path.join(ROOT, 'data', 'pollinations-test.json');
  if (fs.existsSync(tf)) POLLINATIONS_TESTED = JSON.parse(fs.readFileSync(tf, 'utf8'));
} catch {}

// ---------------- Model catalog (Open-Higgsfield-style) ----------------
// free:true ONLY where generation is genuinely free without any key/account:
// that is Pollinations Classic (anonymous). "Free tier with a free key"
// (Gemini) and "paid_only on Pollinations gen API" are marked free:false.
const MODEL_CATALOG = [
  { id: 'pollinations-flux',       name: 'Pollinations Flux (Classic)',   type: 'image', provider: 'pollinations', free: true,  model: 'flux',    note: 'FREE, anonymous, no key — Classic API. JPEG, max ~768x768px area, small Pollinations logo, free requests ~45s apart per IP.' },
  { id: 'pollinations-turbo',      name: 'Pollinations Turbo (Classic)',  type: 'image', provider: 'pollinations', free: true,  model: 'turbo',   note: 'FREE, anonymous, no key — legacy turbo param on the Classic API (current APIDOCS lists one classic model; param is passed through). Same free limits as Flux.' },
  { id: 'pollinations-zimage',     name: 'Z-Image Turbo (Pollinations)',  type: 'image', provider: 'pollinations', free: false, model: 'zimage',  note: 'On gen.pollinations.ai (paid_only:false) but access needs a Pollinations enter key / Pollen — not anonymous-free.' },
  { id: 'pollinations-wan-fast',   name: 'Wan 2.2 Fast (Pollinations)',   type: 'video', provider: 'pollinations', free: false, model: 'wan-fast', note: 'gen.pollinations.ai lists this model paid_only:true (0.01 Pollen/sec) — needs Pollinations key/credits. App attempts an anonymous call and falls back to the local engine on failure.', attempt: true },
  { id: 'gemini-nano-banana',      name: 'Gemini Nano Banana',            type: 'image', provider: 'gemini',       free: false, key: 'GEMINI_API_KEY', note: 'Free tier available WITH a free Google AI Studio key (GEMINI_API_KEY). Key required.' },
  { id: 'veo-3.1',                 name: 'Veo 3.1',                       type: 'video', provider: 'gemini',       free: false, key: 'GEMINI_API_KEY', note: 'Paid via Gemini API — Veo video is NOT in the free tier. Key required.' },
  { id: 'veo-3.1-fast',            name: 'Veo 3.1 Fast',                  type: 'video', provider: 'gemini',       free: false, key: 'GEMINI_API_KEY', note: 'Paid via Gemini API. Key required.' },
  { id: 'flux-pro',                name: 'Flux Pro',                      type: 'image', provider: 'runware',      free: false, key: 'RUNWARE_API_KEY', note: 'Paid via Runware. Key required.' },
  { id: 'gpt-image',               name: 'GPT Image',                     type: 'image', provider: 'runware',      free: false, key: 'RUNWARE_API_KEY', note: 'Paid via Runware. Key required.' },
  { id: 'recraft',                 name: 'Recraft',                       type: 'image', provider: 'muapi',        free: false, key: 'MUAPI_API_KEY', note: 'Paid via Muapi. Key required.' },
  { id: 'seedream',                name: 'Seedream',                      type: 'image', provider: 'muapi',        free: false, key: 'MUAPI_API_KEY', note: 'Paid via Muapi. Key required.' },
  { id: 'kling-3',                 name: 'Kling 3',                       type: 'video', provider: 'runware',      free: false, key: 'RUNWARE_API_KEY', note: 'Paid via Runware. Key required.' },
  { id: 'wan-2.6',                 name: 'Wan 2.6',                       type: 'video', provider: 'runware',      free: false, key: 'RUNWARE_API_KEY', note: 'Paid via Runware. Key required.' },
  { id: 'seedance',                name: 'Seedance',                      type: 'video', provider: 'muapi',        free: false, key: 'MUAPI_API_KEY', note: 'Paid via Muapi. Key required.' },
  { id: 'pixverse',                name: 'PixVerse',                      type: 'video', provider: 'runware',      free: false, key: 'RUNWARE_API_KEY', note: 'Paid via Runware. Key required.' },
  { id: 'ltx',                     name: 'LTX Video',                     type: 'video', provider: 'runware',      free: false, key: 'RUNWARE_API_KEY', note: 'Paid via Runware. Key required.' },
  { id: 'minimax',                 name: 'MiniMax (Hailuo)',              type: 'video', provider: 'muapi',        free: false, key: 'MUAPI_API_KEY', note: 'Paid via Muapi. Key required.' },
];
const FREE_MODELS = MODEL_CATALOG.filter(m => m.free);
function modelAvailable(m) {
  if (m.free) return true;
  if (m.provider === 'gemini') return KEYS.gemini;
  if (m.provider === 'runware') return KEYS.runware;
  if (m.provider === 'muapi') return KEYS.muapi;
  return false; // pollinations gen-API models need a Pollinations key we do not collect
}
function publicCatalog() {
  return MODEL_CATALOG.map(m => ({ ...m, available: modelAvailable(m) }));
}

// ---------------- Sizes / durations ----------------
// 720-based sizes locally: reliable render speed, still HD-vertical quality.
const RATIOS = { '9:16': [720, 1280], '16:9': [1280, 720], '1:1': [960, 960] };
const DURATIONS = [3, 5, 10, 15, 30];
const I2V_MAX = 15;

// ---------------- Scene themes (procedural FFmpeg lavfi scenes) ----------------
// gradients source colors c0..c3 + an eq/hue grade + texture strength.
const THEMES = {
  'neon-city':  { label: 'Neon City',   colors: ['0x0B0033', '0xFF00CC', '0x00E5FF', '0x2B0066'], grade: 'eq=saturation=1.5:contrast=1.15', noise: 10 },
  'ocean':      { label: 'Ocean',       colors: ['0x001B3A', '0x0077B6', '0x00B4D8', '0x90E0EF'], grade: 'eq=saturation=1.3:contrast=1.08', noise: 6 },
  'space':      { label: 'Space',       colors: ['0x000010', '0x1B004D', '0x5A189A', '0x0B0033'], grade: 'eq=saturation=1.2:contrast=1.25:brightness=-0.03', noise: 4, mandelbrot: true },
  'fire':       { label: 'Fire',        colors: ['0x1A0000', '0x9D0208', '0xFAA307', '0xFFBA08'], grade: 'eq=saturation=1.45:contrast=1.15', noise: 12 },
  'forest':     { label: 'Forest',      colors: ['0x081C15', '0x1B4332', '0x40916C', '0x95D5B2'], grade: 'eq=saturation=1.3:contrast=1.1', noise: 8 },
  'abstract':   { label: 'Abstract',    colors: ['0xFF006E', '0xFFBE0B', '0x3A86FF', '0x8338EC'], grade: 'eq=saturation=1.5:contrast=1.12', noise: 8, mandelbrot: true },
  'desert':     { label: 'Desert',      colors: ['0x3D1D00', '0xBC6C25', '0xDDA15E', '0xFEFAE0'], grade: 'eq=saturation=1.25:contrast=1.1:brightness=0.02', noise: 9 },
  'underwater': { label: 'Underwater',  colors: ['0x001219', '0x005F73', '0x0A9396', '0x94D2BD'], grade: 'eq=saturation=1.3:contrast=1.12', noise: 7 },
};

// ---------------- Camera presets (Higgsfield DOP-style moves) ----------------
// zoompan expressions. T = total frames, pr = eased 0..1 progress.
function prExpr(T) { return `(0.5-0.5*cos(PI*on/${T}))`; }
const CAMERAS = {
  'crash-zoom-in': { label: 'Crash Zoom In', zp: T => ({ z: `1+1.3*(1-exp(-5*on/${T}))`, x: 'iw/2-(iw/zoom/2)', y: 'ih/2-(ih/zoom/2)' }) },
  'zoom-out':      { label: 'Zoom Out',      zp: T => ({ z: `2.1-1.1*${prExpr(T)}`, x: 'iw/2-(iw/zoom/2)', y: 'ih/2-(ih/zoom/2)' }) },
  'dolly-in':      { label: 'Dolly In',      zp: T => ({ z: `1+0.45*${prExpr(T)}`, x: 'iw/2-(iw/zoom/2)', y: 'ih/2-(ih/zoom/2)' }) },
  'pan-left':      { label: 'Pan Left',      zp: T => ({ z: '1.35', x: `(iw-iw/zoom)*(1-${prExpr(T)})`, y: 'ih/2-(ih/zoom/2)' }) },
  'pan-right':     { label: 'Pan Right',     zp: T => ({ z: '1.35', x: `(iw-iw/zoom)*${prExpr(T)}`, y: 'ih/2-(ih/zoom/2)' }) },
  'tilt-up':       { label: 'Tilt Up',       zp: T => ({ z: '1.35', x: 'iw/2-(iw/zoom/2)', y: `(ih-ih/zoom)*(1-${prExpr(T)})` }) },
  'tilt-down':     { label: 'Tilt Down',     zp: T => ({ z: '1.35', x: 'iw/2-(iw/zoom/2)', y: `(ih-ih/zoom)*${prExpr(T)}` }) },
  'orbit':         { label: 'Orbit / Rotate', zp: T => ({ z: '1.4', x: 'iw/2-(iw/zoom/2)', y: 'ih/2-(ih/zoom/2)' }), post: D => `rotate=a='0.14*sin(2*PI*t/${D})':ow=iw:oh=ih:c=black` },
  'handheld':      { label: 'Handheld Shake', zp: T => ({ z: '1.18', x: `iw/2-(iw/zoom/2)+9*sin(on*0.85)+5*sin(on*0.31)`, y: `ih/2-(ih/zoom/2)+7*cos(on*0.73)+4*sin(on*0.43)` }) },
  'bullet-time':   { label: 'Bullet Time',   zp: T => ({ z: `1+0.28*${prExpr(T)}`, x: 'iw/2-(iw/zoom/2)', y: 'ih/2-(ih/zoom/2)' }), post: D => `rotate=a='0.05*sin(2*PI*t/${D})':ow=iw:oh=ih:c=black` },
  'fpv-fly':       { label: 'FPV Fly-Through', zp: T => ({ z: `1+2.0*(1-exp(-3.2*on/${T}))`, x: 'iw/2-(iw/zoom/2)', y: 'ih/2-(ih/zoom/2)' }) },
  'crane-up':      { label: 'Crane Up',      zp: T => ({ z: `1.45-0.25*${prExpr(T)}`, x: 'iw/2-(iw/zoom/2)', y: `(ih-ih/zoom)*(1-${prExpr(T)})` }) },
  'static':        { label: 'Static',        zp: () => ({ z: '1', x: '0', y: '0' }) },
};
const CAMERA_IDS = Object.keys(CAMERAS);

// ---------------- VFX presets ----------------
const VFX = {
  'none':    { label: 'None', filters: () => [] },
  'grain':   { label: 'Film Grain', filters: () => ['noise=alls=14:allf=t'] },
  'vignette':{ label: 'Vignette', filters: () => ['vignette=PI/5'] },
  'glitch':  { label: 'Glitch RGB', filters: () => [`rgbashift=rh=14:gh=7:bh=-14:edge=smear:enable='lt(mod(t\\,2.5)\\,0.12)'`] },
  'flash':   { label: 'Flash', filters: () => [`drawbox=x=0:y=0:w=iw:h=ih:color=white@0.7:t=fill:enable='lt(mod(t\\,2)\\,0.07)'`] },
  'bars':    { label: 'Cinematic Bars', filters: (W, H) => [`drawbox=x=0:y=0:w=iw:h=${Math.round(H * 0.11)}:color=black:t=fill`, `drawbox=x=0:y=${Math.round(H * 0.89)}:w=iw:h=${Math.round(H * 0.12)}:color=black:t=fill`] },
  'neon-glow': { label: 'Neon Glow', filters: () => ['eq=saturation=1.55:contrast=1.12', 'unsharp=5:5:1.1:5:5:0.0'] },
};
const VFX_IDS = Object.keys(VFX);

// ---------------- Helpers ----------------
function escapeDrawtext(s) {
  return s.replace(/\\/g, '\\\\').replace(/:/g, '\\:').replace(/'/g, "\\'").replace(/%/g, '\\%')
          .replace(/\[/g, '\\[').replace(/\]/g, '\\]').replace(/;/g, '\\;').replace(/,/g, '\\,');
}
function wrapText(text, perLine = 20, maxLines = 3) {
  const words = String(text || '').replace(/\s+/g, ' ').trim().split(' ').filter(Boolean);
  const lines = [];
  let cur = '';
  for (const w of words) {
    if ((cur + ' ' + w).trim().length > perLine && cur) { lines.push(cur); cur = w; if (lines.length >= maxLines) return lines; }
    else cur = (cur + ' ' + w).trim();
  }
  if (cur && lines.length < maxLines) lines.push(cur);
  return lines;
}
function titleFilters(text, W, H, seconds) {
  if (!text) return [];
  const fontOpt = FONT ? `fontfile='${FONT}':` : '';
  const size = Math.round(W * 0.062);
  const lines = wrapText(text.toUpperCase().slice(0, 90), W > H ? 34 : 20, 3);
  const totalH = lines.length * size * 1.25;
  return lines.map((ln, i) => {
    const yBase = (H - totalH) / 2 + i * size * 1.25;
    const t = escapeDrawtext(ln);
    return `drawtext=${fontOpt}text='${t}':fontsize=${size}:fontcolor=white:borderw=3:bordercolor=black:shadowcolor=black@0.65:shadowx=3:shadowy=3:box=1:boxcolor=black@0.32:boxborderw=16:x=(w-text_w)/2:y=${Math.round(yBase)}+24*(1-min(t/0.45\\,1)):enable='between(t\\,0\\,${seconds})'`;
  });
}
function probe(file) {
  return new Promise(resolve => {
    execFile('ffprobe', ['-v', 'error', '-show_streams', '-show_format', '-of', 'json', file], (e, out) => {
      if (e) return resolve({});
      try { const j = JSON.parse(out); const v = (j.streams || []).find(s => s.codec_type === 'video'); const a = (j.streams || []).find(s => s.codec_type === 'audio');
        resolve({ hasAudio: !!a, duration: parseFloat(j.format && j.format.duration) || 0, width: v && v.width, height: v && v.height }); }
      catch { resolve({}); }
    });
  });
}
function run(cmd, args) {
  return new Promise((resolve, reject) => {
    const p = spawn(cmd, args); let err = '';
    p.stderr.on('data', d => { err = (err + d.toString()).slice(-4000); });
    p.on('error', reject);
    p.on('close', code => code === 0 ? resolve() : reject(new Error(cmd + ' failed: ' + err.slice(-1200))));
  });
}
// HTTPS GET -> buffer, following redirects. Used for Pollinations calls.
function fetchBuffer(urlStr, timeoutMs = 120000, redirects = 3) {
  return new Promise((resolve, reject) => {
    let req;
    try {
      req = https.get(urlStr, { headers: { 'User-Agent': 'A4HiggsStudio/1.1', 'Accept': '*/*' } }, resp => {
        const { statusCode, headers } = resp;
        if ([301, 302, 303, 307, 308].includes(statusCode) && headers.location && redirects > 0) {
          resp.resume();
          return resolve(fetchBuffer(new URL(headers.location, urlStr).toString(), timeoutMs, redirects - 1));
        }
        const chunks = [];
        resp.on('data', c => chunks.push(c));
        resp.on('end', () => resolve({ status: statusCode, headers, body: Buffer.concat(chunks) }));
        resp.on('error', reject);
      });
    } catch (e) { return reject(e); }
    req.setTimeout(timeoutMs, () => { req.destroy(new Error('Upstream request timed out after ' + timeoutMs + 'ms')); });
    req.on('error', reject);
  });
}
function upstreamErrorText(r) {
  let txt = '';
  try { txt = r.body.toString('utf8').slice(0, 400).replace(/\s+/g, ' ').trim(); } catch {}
  const ra = r.headers && r.headers['retry-after'] ? ` (Retry-After: ${r.headers['retry-after']})` : '';
  return `HTTP ${r.status}${ra}${txt ? ': ' + txt : ''}`;
}

// ---------------- Pollinations (FREE provider) ----------------
// Classic API image: GET https://image.pollinations.ai/prompt/{prompt}
//   ?width&height&seed&model — anonymous, JPEG, area capped at ~768x768.
function classicSize(ratio) {
  const [W, H] = RATIOS[ratio] || RATIOS['9:16'];
  const maxArea = 768 * 768;
  const s = Math.min(1, Math.sqrt(maxArea / (W * H)));
  return [Math.max(64, Math.round(W * s / 2) * 2), Math.max(64, Math.round(H * s / 2) * 2)];
}
async function runAiImage(job) {
  const entry = MODEL_CATALOG.find(m => m.id === job.modelId) || MODEL_CATALOG[0];
  const model = entry.model || 'flux';
  const [w, h] = classicSize(job.ratio);
  const seed = Number.isInteger(job.seed) ? job.seed : Math.floor(Math.random() * 999999);
  job.seed = seed;
  const url = `https://image.pollinations.ai/prompt/${encodeURIComponent(job.prompt || 'a beautiful scene')}?width=${w}&height=${h}&seed=${seed}&model=${encodeURIComponent(model)}`;
  job.providerUrl = 'image.pollinations.ai/prompt/…';
  const r = await fetchBuffer(url, 150000);
  const ct = String(r.headers['content-type'] || '');
  const isJpeg = r.body.length > 2 && r.body[0] === 0xFF && r.body[1] === 0xD8;
  const isPng = r.body.length > 4 && r.body[0] === 0x89 && r.body[1] === 0x50;
  if (r.status !== 200 || !(ct.includes('image') || isJpeg || isPng) || r.body.length < 2000) {
    throw new Error('Pollinations image failed — ' + upstreamErrorText(r));
  }
  const ext = isPng ? 'png' : 'jpg';
  const out = path.join(OUTPUTS, `higgs-${job.id}.${ext}`);
  fs.writeFileSync(out, r.body);
  job.engine = 'pollinations';
  job.providerModel = entry.name;
  return out;
}
// gen.pollinations.ai video: models are paid_only (Pollen). Attempt the
// cheapest (wan-fast) anonymously; on ANY failure, record the real upstream
// error on the job and render with the local engine instead.
async function runAiVideo(job) {
  const prompt = job.prompt || 'a beautiful scene';
  const url = `https://gen.pollinations.ai/video/${encodeURIComponent(prompt)}?model=wan-fast`;
  job.providerUrl = 'gen.pollinations.ai/video/…?model=wan-fast';
  try {
    const r = await fetchBuffer(url, 150000);
    const ct = String(r.headers['content-type'] || '');
    const isMp4 = r.body.length > 8 && r.body.slice(4, 8).toString('ascii') === 'ftyp';
    if (r.status === 200 && (ct.includes('video') || isMp4) && r.body.length > 10000) {
      const out = path.join(OUTPUTS, `higgs-${job.id}.mp4`);
      fs.writeFileSync(out, r.body);
      job.engine = 'pollinations';
      job.providerModel = 'Wan 2.2 Fast (Pollinations)';
      return out;
    }
    throw new Error('Pollinations video (wan-fast) — ' + upstreamErrorText(r));
  } catch (e) {
    job.providerError = String(e.message || e).slice(0, 600);
    job.providerStatus = 'free video model unavailable right now — local engine used';
    job.engine = 'local-fallback';
    return runTextToVideo(job);
  }
}

// Multipart parser (built-in only) — collects ALL files (merge needs several).
function parseMultipart(req) {
  return new Promise((resolve, reject) => {
    const ct = req.headers['content-type'] || '';
    const bm = ct.match(/boundary=(?:"([^"]+)"|([^;]+))/);
    if (!bm) return reject(new Error('Not multipart'));
    const boundary = Buffer.from('--' + (bm[1] || bm[2]));
    const chunks = []; let size = 0;
    req.on('data', c => { size += c.length; if (size > MAX_UPLOAD) { reject(new Error('File too large')); req.destroy(); } else chunks.push(c); });
    req.on('end', () => {
      try {
        const body = Buffer.concat(chunks); const fields = {}; const files = [];
        let idx = body.indexOf(boundary);
        while (idx !== -1) {
          let start = idx + boundary.length;
          if (body[start] === 13 && body[start + 1] === 10) start += 2;
          if (body[start] === 45 && body[start + 1] === 45) break;
          const headEnd = body.indexOf('\r\n\r\n', start); if (headEnd === -1) break;
          const head = body.slice(start, headEnd).toString('utf8');
          const next = body.indexOf(boundary, headEnd + 4); if (next === -1) break;
          let data = body.slice(headEnd + 4, next);
          if (data.length >= 2 && data[data.length - 2] === 13 && data[data.length - 1] === 10) data = data.slice(0, data.length - 2);
          const nameM = head.match(/name="([^"]+)"/); const fileM = head.match(/filename="([^"]*)"/);
          if (nameM && fileM && fileM[1]) files.push({ field: nameM[1], filename: fileM[1], data });
          else if (nameM) fields[nameM[1]] = data.toString('utf8');
          idx = next;
        }
        resolve({ fields, files });
      } catch (e) { reject(e); }
    });
    req.on('error', reject);
  });
}
function readJsonBody(req) {
  return new Promise((resolve, reject) => {
    let b = ''; req.on('data', c => { b += c; if (b.length > 60 * 1024 * 1024) { reject(new Error('Body too large')); req.destroy(); } });
    req.on('end', () => { try { resolve(JSON.parse(b || '{}')); } catch { reject(new Error('Bad JSON')); } });
    req.on('error', reject);
  });
}

// Camera chain: oversize render -> zoompan move -> optional post (rotate) -> VFX -> title -> fades
function cameraChain(cameraId, duration, W, H) {
  const cam = CAMERAS[cameraId] || CAMERAS['dolly-in'];
  const T = Math.max(30, Math.round(duration * 30));
  const zp = cam.zp(T);
  const parts = [`zoompan=z='${zp.z}':x='${zp.x}':y='${zp.y}':d=1:s=${W}x${H}:fps=30`];
  if (cam.post) parts.push(cam.post(duration));
  return parts;
}
function finishChain(job, W, H, duration, withTitle) {
  const parts = [];
  parts.push(...(VFX[job.vfx] ? VFX[job.vfx].filters(W, H) : []));
  if (withTitle) parts.push(...titleFilters(job.prompt, W, H, Math.min(duration, Math.max(2, duration))));
  parts.push('fade=t=in:st=0:d=0.4', `fade=t=out:st=${Math.max(0, duration - 0.5).toFixed(2)}:d=0.5`, 'format=yuv420p');
  return parts;
}

// ---------------- Jobs ----------------
const jobs = new Map();
function sceneSource(themeId, W, H, duration) {
  const th = THEMES[themeId] || THEMES['abstract'];
  const [c0, c1, c2, c3] = th.colors;
  // Oversized canvas (1.5x) so zoompan camera moves have room.
  const bw = Math.round(W * 1.5 / 2) * 2, bh = Math.round(H * 1.5 / 2) * 2;
  if (th.mandelbrot) {
    return { src: `mandelbrot=s=${bw}x${bh}:r=30:maxiter=220`, pre: [`gradients=s=${bw}x${bh}:r=30:c0=${c0}:c1=${c1}:c2=${c2}:c3=${c3}:speed=0.012`, null] };
  }
  return { src: `gradients=s=${bw}x${bh}:r=30:c0=${c0}:c1=${c1}:c2=${c2}:c3=${c3}:speed=0.02`, pre: null };
}

async function runTextToVideo(job) {
  const [W, H] = RATIOS[job.ratio];
  const th = THEMES[job.theme] || THEMES['abstract'];
  const bw = Math.round(W * 1.5 / 2) * 2, bh = Math.round(H * 1.5 / 2) * 2;
  const grad = `gradients=s=${bw}x${bh}:r=30:c0=${th.colors[0]}:c1=${th.colors[1]}:c2=${th.colors[2]}:c3=${th.colors[3]}:speed=0.02`;
  const chain = [];
  if (th.mandelbrot) {
    // Blend animated gradients over a mandelbrot fractal layer for depth.
    const fc = `[0:v]${th.grade},noise=alls=${th.noise}:allf=t[base];[1:v]hue=h='8*sin(t*0.25)',eq=saturation=1.3[frac];[base][frac]blend=all_mode=overlay:shortest=1,camera_placeholder[vv]`;
    const camParts = [...cameraChain(job.camera, job.duration, W, H), ...finishChain(job, W, H, job.duration, true)];
    const full = fc.replace('camera_placeholder', camParts.join(','));
    const out = path.join(OUTPUTS, `higgs-${job.id}.mp4`);
    await run('ffmpeg', ['-y', '-f', 'lavfi', '-i', grad, '-f', 'lavfi', '-i', `mandelbrot=s=${bw}x${bh}:r=30:maxiter=200`,
      '-filter_complex', full, '-map', '[vv]', '-t', String(job.duration), '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '21', '-movflags', '+faststart', out]);
    return out;
  }
  chain.push(th.grade, `noise=alls=${th.noise}:allf=t`);
  chain.push(...cameraChain(job.camera, job.duration, W, H));
  chain.push(...finishChain(job, W, H, job.duration, true));
  const out = path.join(OUTPUTS, `higgs-${job.id}.mp4`);
  await run('ffmpeg', ['-y', '-f', 'lavfi', '-i', grad, '-filter_complex', `[0:v]${chain.join(',')}[vout]`,
    '-map', '[vout]', '-t', String(job.duration), '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '21', '-movflags', '+faststart', out]);
  return out;
}

async function runImageToVideo(job, inputPath) {
  const [W, H] = RATIOS[job.ratio];
  const bw = Math.round(W * 1.5 / 2) * 2, bh = Math.round(H * 1.5 / 2) * 2;
  const T = Math.max(30, Math.round(job.duration * 30));
  const chain = [`scale=${bw}:${bh}:force_original_aspect_ratio=increase`, `crop=${bw}:${bh}`];
  // zoompan over a still image: d=T generates the whole move from frame 1.
  const cam = CAMERAS[job.camera] || CAMERAS['dolly-in'];
  const zp = cam.zp(T);
  chain.push(`zoompan=z='${zp.z}':x='${zp.x}':y='${zp.y}':d=${T}:s=${W}x${H}:fps=30`);
  if (cam.post) chain.push(cam.post(job.duration));
  chain.push(...finishChain(job, W, H, job.duration, false));
  const out = path.join(OUTPUTS, `higgs-${job.id}.mp4`);
  await run('ffmpeg', ['-y', '-loop', '1', '-i', inputPath, '-filter_complex', `[0:v]${chain.join(',')}[vout]`,
    '-map', '[vout]', '-t', String(job.duration), '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '20', '-movflags', '+faststart', out]);
  return out;
}

async function runTextToImage(job) {
  const [W, H] = RATIOS[job.ratio];
  const th = THEMES[job.theme] || THEMES['abstract'];
  const grad = `gradients=s=${W}x${H}:r=30:c0=${th.colors[0]}:c1=${th.colors[1]}:c2=${th.colors[2]}:c3=${th.colors[3]}:speed=0.02`;
  const chain = [th.grade, `noise=alls=${th.noise}:allf=t+u`];
  chain.push(...(VFX[job.vfx] ? VFX[job.vfx].filters(W, H) : []));
  chain.push(...titleFilters(job.prompt, W, H, 999));
  // titleFilters uses enable between(t,0,999) — fine for a still; strip the time-enable for stills:
  const fixed = chain.map(f => f.replace(/:enable='between\(t\\,0\\,999\)'/, ''));
  const ext = job.imageFormat === 'png' ? 'png' : 'jpg';
  const out = path.join(OUTPUTS, `higgs-${job.id}.${ext}`);
  const inputs = ['-y', '-f', 'lavfi', '-i', grad];
  let fc;
  if (th.mandelbrot) {
    inputs.push('-f', 'lavfi', '-i', `mandelbrot=s=${W}x${H}:r=30:maxiter=200`);
    const rest = fixed.filter(f => f !== th.grade && !f.startsWith('noise'));
    fc = `[0:v]${th.grade},noise=alls=${th.noise}:allf=t+u[base];[1:v]hue=h=20,eq=saturation=1.3[frac];[base][frac]blend=all_mode=overlay:shortest=1${rest.length ? ',' + rest.join(',') : ''}[vout]`;
  } else {
    fc = `[0:v]${fixed.join(',')}[vout]`;
  }
  await run('ffmpeg', [...inputs, '-filter_complex', fc, '-map', '[vout]', '-frames:v', '1', ...(ext === 'jpg' ? ['-q:v', '3'] : []), out]);
  return out;
}

// Merge: normalize each clip (scale/crop/fps + silent audio), then concat or xfade chain.
async function runMerge(job, inputPaths) {
  const [W, H] = RATIOS[job.ratio];
  const metas = [];
  for (const p of inputPaths) metas.push(await probe(p));
  const durs = metas.map(m => Math.max(0.5, m.duration || 0));
  const parts = [];
  inputPaths.forEach((p, i) => {
    parts.push(`[${i}:v]scale=${W}:${H}:force_original_aspect_ratio=increase,crop=${W}:${H},fps=30,setsar=1,setpts=PTS-STARTPTS[v${i}]`);
    parts.push(`[${i}:a]aresample=44100,aformat=sample_fmts=fltp:channel_layouts=stereo[a${i}]`);
  });
  const args = ['-y'];
  for (const p of inputPaths) args.push('-i', p);
  // Add silent audio for inputs that have none: use anullsrc inputs appended after real ones.
  // Simpler robust route: per-input, if no audio, we still reference [i:a] — guard by
  // generating intermediates instead when any input lacks audio.
  const anyNoAudio = metas.some(m => !m.hasAudio);
  let out = path.join(OUTPUTS, `higgs-merge-${job.id}.mp4`);
  if (anyNoAudio) {
    // Normalize each clip to an intermediate WITH a silent stereo track, then concat demuxer-style via filter.
    const inters = [];
    for (let i = 0; i < inputPaths.length; i++) {
      const inter = path.join(TMP, `merge-${job.id}-${i}.mp4`);
      const inArgs = ['-i', inputPaths[i]];
      const aArgs = ['-map', '0:v', '-map', '0:a'];
      if (!metas[i].hasAudio) { inArgs.push('-f', 'lavfi', '-i', 'anullsrc=channel_layout=stereo:sample_rate=44100'); aArgs[3] = '1:a'; aArgs.push('-shortest'); }
      await run('ffmpeg', ['-y', ...inArgs, '-vf', `scale=${W}:${H}:force_original_aspect_ratio=increase,crop=${W}:${H},fps=30,setsar=1,format=yuv420p`,
        ...aArgs, '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '20', '-c:a', 'aac', '-b:a', '128k', inter]);
      inters.push(inter);
    }
    // Re-probe intermediates for exact durations (xfade offsets).
    const iDurs = [];
    for (const p of inters) iDurs.push((await probe(p)).duration || 0);
    const fcParts = [];
    inters.forEach((p, i) => { fcParts.push(`[${i}:v]setpts=PTS-STARTPTS[v${i}]`); fcParts.push(`[${i}:a]asetpts=PTS-STARTPTS[a${i}]`); });
    if (job.transitions && inters.length > 1) {
      const TD = 0.6;
      let vLabel = '[v0]', aLabel = '[a0]', acc = iDurs[0];
      for (let i = 1; i < inters.length; i++) {
        const off = Math.max(0, acc - TD);
        fcParts.push(`${vLabel}[v${i}]xfade=transition=fade:duration=${TD}:offset=${off.toFixed(3)}[vx${i}]`);
        fcParts.push(`${aLabel}[a${i}]acrossfade=d=${TD}[ax${i}]`);
        vLabel = `[vx${i}]`; aLabel = `[ax${i}]`; acc = acc + iDurs[i] - TD;
      }
      fcParts.push(`${vLabel}format=yuv420p[vout]`);
      const aIn = [];
      inters.forEach(p => aIn.push('-i', p));
      await run('ffmpeg', ['-y', ...aIn, '-filter_complex', fcParts.join(';'), '-map', '[vout]', '-map', aLabel,
        '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '20', '-c:a', 'aac', '-b:a', '128k', '-movflags', '+faststart', out]);
      job.totalDuration = acc;
    } else {
      const labels = inters.map((_, i) => `[v${i}][a${i}]`).join('');
      fcParts.push(`${labels}concat=n=${inters.length}:v=1:a=1[vout][aout]`);
      const aIn = [];
      inters.forEach(p => aIn.push('-i', p));
      await run('ffmpeg', ['-y', ...aIn, '-filter_complex', fcParts.join(';'), '-map', '[vout]', '-map', '[aout]',
        '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '20', '-c:a', 'aac', '-b:a', '128k', '-movflags', '+faststart', out]);
      job.totalDuration = iDurs.reduce((a, b) => a + b, 0);
    }
    return out;
  }
  // All inputs have audio: single-pass filter graph.
  if (job.transitions && inputPaths.length > 1) {
    const TD = 0.6;
    let vLabel = '[v0]', aLabel = '[a0]', acc = durs[0];
    for (let i = 1; i < inputPaths.length; i++) {
      const off = Math.max(0, acc - TD);
      parts.push(`${vLabel}[v${i}]xfade=transition=fade:duration=${TD}:offset=${off.toFixed(3)}[vx${i}]`);
      parts.push(`${aLabel}[a${i}]acrossfade=d=${TD}[ax${i}]`);
      vLabel = `[vx${i}]`; aLabel = `[ax${i}]`; acc = acc + durs[i] - TD;
    }
    parts.push(`${vLabel}format=yuv420p[vout]`);
    args.push('-filter_complex', parts.join(';'), '-map', '[vout]', '-map', aLabel,
      '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '20', '-c:a', 'aac', '-b:a', '128k', '-movflags', '+faststart', out);
    job.totalDuration = acc;
  } else {
    const labels = inputPaths.map((_, i) => `[v${i}][a${i}]`).join('');
    parts.push(`${labels}concat=n=${inputPaths.length}:v=1:a=1[vout][aout]`);
    args.push('-filter_complex', parts.join(';'), '-map', '[vout]', '-map', '[aout]',
      '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '20', '-c:a', 'aac', '-b:a', '128k', '-movflags', '+faststart', out);
    job.totalDuration = durs.reduce((a, b) => a + b, 0);
  }
  await run('ffmpeg', args);
  return out;
}

async function executeJob(job, payload) {
  job.status = 'processing';
  try {
    let out;
    if (job.mode === 'text-to-video') out = await runTextToVideo(job);
    else if (job.mode === 'image-to-video') out = await runImageToVideo(job, payload.inputPath);
    else if (job.mode === 'text-to-image') out = await runTextToImage(job);
    else if (job.mode === 'ai-image') out = await runAiImage(job);
    else if (job.mode === 'ai-video') out = await runAiVideo(job);
    else if (job.mode === 'merge') out = await runMerge(job, payload.inputPaths);
    else throw new Error('Unknown mode: ' + job.mode);
    const st = fs.statSync(out);
    job.status = 'done';
    job.output = '/outputs/' + path.basename(out);
    job.outputName = path.basename(out);
    job.outputSize = st.size;
    job.outputMeta = await probe(out);
    // Thumbnail for gallery (videos: frame at 0.5s; images: itself)
    if (job.mode !== 'text-to-image' && job.mode !== 'ai-image') {
      const thumb = path.join(OUTPUTS, `thumb-${job.id}.jpg`);
      try { await run('ffmpeg', ['-y', '-ss', '0.5', '-i', out, '-frames:v', '1', '-q:v', '5', thumb]); job.thumb = '/outputs/' + path.basename(thumb); } catch {}
    } else job.thumb = job.output;
  } catch (e) {
    job.status = 'error'; job.error = String(e.message || e).slice(0, 1500);
  }
}

function publicJob(job) {
  const { ...j } = job;
  return j;
}
function sanitizeParams(f) {
  const mode = ['text-to-video', 'image-to-video', 'text-to-image', 'merge', 'ai-image', 'ai-video'].includes(f.mode) ? f.mode : 'text-to-video';
  const ratio = RATIOS[f.ratio] ? f.ratio : (RATIOS[f.aspect] ? f.aspect : '9:16');
  let duration = parseInt(f.duration, 10);
  if (!DURATIONS.includes(duration)) duration = 5;
  if (mode === 'image-to-video') duration = Math.min(duration, I2V_MAX);
  const modelEntry = MODEL_CATALOG.find(m => m.id === f.modelId || m.id === f.model);
  const seedRaw = parseInt(f.seed, 10);
  return {
    mode, ratio, duration,
    theme: THEMES[f.theme] ? f.theme : 'neon-city',
    camera: CAMERAS[f.camera] ? f.camera : 'dolly-in',
    vfx: VFX[f.vfx] ? f.vfx : 'none',
    prompt: String(f.prompt || '').slice(0, 300),
    imageFormat: f.imageFormat === 'png' ? 'png' : 'jpg',
    transitions: f.transitions === 'true' || f.transitions === true || f.transitions === '1',
    modelId: modelEntry ? modelEntry.id : (mode === 'ai-image' ? 'pollinations-flux' : (mode === 'ai-video' ? 'pollinations-wan-fast' : null)),
    seed: Number.isInteger(seedRaw) && seedRaw >= 0 ? seedRaw : null,
  };
}
// Shared job creation for /api/generate and /api/provider/generate.
// Returns {job} or {error, code} when a requested catalog model cannot run.
function createAiJob(fields) {
  const params = sanitizeParams(fields);
  if ((params.mode === 'ai-image' || params.mode === 'ai-video') && params.modelId) {
    const entry = MODEL_CATALOG.find(m => m.id === params.modelId);
    if (entry && entry.provider !== 'pollinations' && !modelAvailable(entry)) {
      return { error: `Model "${entry.name}" needs ${entry.key || 'a provider key'} — set it on the server to enable this model. Free option: Pollinations (no key).`, code: 501 };
    }
    if (entry && entry.provider !== 'pollinations' && modelAvailable(entry)) {
      return { error: `Provider key detected for "${entry.name}" but the live ${entry.provider} call is not wired in v1.1. Wired today: Pollinations free models + the local engine.`, code: 501 };
    }
    if (entry && entry.provider === 'pollinations' && !entry.free && !entry.attempt) {
      return { error: `Model "${entry.name}" is not anonymous-free: ${entry.note}`, code: 501 };
    }
  }
  const id = crypto.randomBytes(6).toString('hex');
  const engine = params.mode === 'ai-image' ? 'pollinations' : (params.mode === 'ai-video' ? 'pollinations-attempt' : 'local-ffmpeg');
  const job = { id, status: 'queued', createdAt: new Date().toISOString(), engine, ...params, output: null, error: null };
  jobs.set(id, job);
  return { job };
}

// ---------------- HTTP ----------------
function json(res, code, obj) { const b = JSON.stringify(obj); res.writeHead(code, { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(b) }); res.end(b); }
const MODES = ['text-to-video', 'image-to-video', 'text-to-image', 'merge', 'ai-image', 'ai-video'];

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, 'http://localhost');
  try {
    if (url.pathname === '/' || url.pathname === '/index.html') {
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' }); return res.end(fs.readFileSync(path.join(ROOT, 'index.html')));
    }
    if (url.pathname === '/api/health') {
      return json(res, 200, { ok: true, app: 'A4 Higgs Studio', version: VERSION, ffmpeg: FFMPEG_OK,
        provider: PROVIDER, providerName: PROVIDER_NAME, engine: PROVIDER ? 'provider+local' : 'local-ffmpeg',
        providers: {
          pollinations: { free: true, tested: POLLINATIONS_TESTED, imageApi: 'image.pollinations.ai (Classic, anonymous)', videoModel: 'wan-fast via gen.pollinations.ai (paid_only — attempted anonymously, local fallback)' },
          gemini: KEYS.gemini, runware: KEYS.runware, muapi: KEYS.muapi,
        },
        models: MODEL_CATALOG.length, freeModels: FREE_MODELS.length, freeModelIds: FREE_MODELS.map(m => m.id),
        modes: MODES, themes: Object.keys(THEMES), cameraPresets: CAMERA_IDS.length, cameras: CAMERA_IDS,
        vfx: VFX_IDS, durations: DURATIONS, ratios: Object.keys(RATIOS), font: FONT ? path.basename(FONT) : 'default' });
    }
    if (url.pathname === '/api/models' && req.method === 'GET') {
      return json(res, 200, { models: publicCatalog(), total: MODEL_CATALOG.length, freeModels: FREE_MODELS.length });
    }
    if (url.pathname === '/api/provider/generate' && req.method === 'POST') {
      const body = await readJsonBody(req).catch(() => ({}));
      // Wired free provider path: Pollinations ai-image / ai-video.
      if (body.mode === 'ai-image' || body.mode === 'ai-video' || body.modelId || body.model) {
        const r = createAiJob(body);
        if (r.error) return json(res, r.code || 501, { error: r.error });
        executeJob(r.job, {});
        return json(res, 202, { jobId: r.job.id, status: r.job.status, mode: r.job.mode, engine: r.job.engine });
      }
      if (!PROVIDER) return json(res, 501, { error: 'provider key not configured', detail: 'For paid/key models set GEMINI_API_KEY, RUNWARE_API_KEY or MUAPI_API_KEY on the server. FREE generation needs no key: use mode "ai-image" (Pollinations) here, or the local FFmpeg engine via /api/generate.' });
      return json(res, 501, { error: 'provider integration stub', detail: `Provider key detected (${PROVIDER_NAME}) but that provider's live call is not wired in v1.1. Wired today: Pollinations free models (mode "ai-image"/"ai-video") + the local engine via /api/generate.` });
    }
    if (url.pathname === '/api/generate' && req.method === 'POST') {
      const ct = req.headers['content-type'] || '';
      let fields = {}, files = [];
      if (ct.includes('application/json')) {
        fields = await readJsonBody(req);
        // base64 image upload for image-to-video
        if (fields.imageBase64) {
          const id0 = crypto.randomBytes(6).toString('hex');
          const m = String(fields.imageBase64).match(/^data:image\/(\w+);base64,(.+)$/s);
          const ext = m ? (m[1] === 'jpeg' ? 'jpg' : m[1]) : 'jpg';
          const buf = Buffer.from(m ? m[2] : fields.imageBase64, 'base64');
          const p = path.join(UPLOADS, id0 + '.' + ext);
          fs.writeFileSync(p, buf);
          files = [{ field: 'image', filename: 'image.' + ext, data: buf, savedPath: p }];
        }
      } else {
        const mp = await parseMultipart(req); fields = mp.fields; files = mp.files;
      }
      const params = sanitizeParams(fields);
      if (params.mode === 'ai-image' || params.mode === 'ai-video') {
        const r = createAiJob(fields);
        if (r.error) return json(res, r.code || 501, { error: r.error });
        executeJob(r.job, {});
        return json(res, 202, { jobId: r.job.id, status: r.job.status, mode: params.mode, engine: r.job.engine });
      }
      const id = crypto.randomBytes(6).toString('hex');
      const job = { id, status: 'queued', createdAt: new Date().toISOString(), engine: 'local-ffmpeg', ...params, output: null, error: null };
      let payload = {};
      if (params.mode === 'image-to-video') {
        const f = files.find(x => x.field === 'image') || files[0];
        if (!f) return json(res, 400, { error: 'image-to-video needs an image: multipart field "image" or JSON "imageBase64"' });
        let p = f.savedPath;
        if (!p) { const ext = (path.extname(f.filename) || '.jpg').toLowerCase(); p = path.join(UPLOADS, id + ext); fs.writeFileSync(p, f.data); }
        payload.inputPath = p;
      }
      jobs.set(id, job);
      executeJob(job, payload);
      return json(res, 202, { jobId: id, status: job.status, mode: params.mode });
    }
    if (url.pathname === '/api/merge' && req.method === 'POST') {
      const ct = req.headers['content-type'] || '';
      let fields = {}, files = [], inputPaths = [];
      const id = crypto.randomBytes(6).toString('hex');
      if (ct.includes('application/json')) {
        fields = await readJsonBody(req);
        const ids = Array.isArray(fields.jobIds) ? fields.jobIds : [];
        if (ids.length < 2 || ids.length > 4) return json(res, 400, { error: 'merge needs 2-4 jobIds (or upload 2-4 video files)' });
        for (const jid of ids) {
          const j = jobs.get(String(jid));
          if (!j || j.status !== 'done' || !j.outputName) return json(res, 400, { error: 'Unknown or unfinished jobId: ' + jid });
          if (!/\.(mp4)$/i.test(j.outputName)) return json(res, 400, { error: 'Job ' + jid + ' is not a video' });
          inputPaths.push(path.join(OUTPUTS, j.outputName));
        }
      } else {
        const mp = await parseMultipart(req); fields = mp.fields; files = mp.files;
        if (files.length < 2 || files.length > 4) return json(res, 400, { error: 'merge needs 2-4 video files (got ' + files.length + ')' });
        files.forEach((f, i) => {
          const ext = (path.extname(f.filename) || '.mp4').toLowerCase();
          if (!['.mp4', '.mov', '.mkv', '.webm'].includes(ext)) throw new Error('Only mp4/mov/mkv/webm videos allowed');
          const p = path.join(UPLOADS, `${id}-${i}${ext}`); fs.writeFileSync(p, f.data); inputPaths.push(p);
        });
      }
      const params = sanitizeParams({ ...fields, mode: 'merge' });
      const job = { id, status: 'queued', createdAt: new Date().toISOString(), engine: 'local-ffmpeg', ...params, prompt: '', clipCount: inputPaths.length, output: null, error: null };
      jobs.set(id, job);
      executeJob(job, { inputPaths });
      return json(res, 202, { jobId: id, status: job.status, mode: 'merge', clips: inputPaths.length });
    }
    if (url.pathname === '/api/jobs' && req.method === 'GET') {
      const list = [...jobs.values()].sort((a, b) => (a.createdAt < b.createdAt ? 1 : -1)).map(publicJob);
      return json(res, 200, { jobs: list });
    }
    const jm = url.pathname.match(/^\/api\/jobs\/([a-f0-9]+)$/);
    if (jm) { const job = jobs.get(jm[1]); if (!job) return json(res, 404, { error: 'Job not found' }); return json(res, 200, publicJob(job)); }
    if (url.pathname.startsWith('/outputs/')) {
      const fp = path.join(OUTPUTS, path.basename(url.pathname));
      if (!fs.existsSync(fp)) return json(res, 404, { error: 'Not found' });
      const ext = path.extname(fp).toLowerCase();
      const type = ext === '.mp4' ? 'video/mp4' : ext === '.png' ? 'image/png' : 'image/jpeg';
      res.writeHead(200, { 'Content-Type': type, 'Content-Disposition': `attachment; filename="${path.basename(fp)}"`, 'Content-Length': fs.statSync(fp).size });
      return fs.createReadStream(fp).pipe(res);
    }
    return json(res, 404, { error: 'Not found' });
  } catch (e) { return json(res, 500, { error: String(e.message || e) }); }
});
server.listen(PORT, () => console.log(`A4 Higgs Studio v${VERSION} listening on ${PORT} (ffmpeg=${FFMPEG_OK}, provider=${PROVIDER}, font=${FONT})`));
