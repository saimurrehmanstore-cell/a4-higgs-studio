// A4 Higgs Studio v1.6 — zero-dependency Node server (built-in modules only)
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
// FREE VIDEO (v1.4): Hugging Face Spaces (ZeroGPU) — real text-to-video via
// public Gradio Spaces, authenticated with the user's OWN free HF token
// (env HF_TOKEN) so generations draw on HIS daily ZeroGPU quota instead of
// the anonymous shared-IP quota (exhausted/overdrawn on this VM — see
// ~/workspace/free-video-test/NOTES.md). Gradio 5 queue flow: POST
// /gradio_api/queue/join {data:[...], fn_index, session_hash} -> GET
// /gradio_api/queue/data (SSE) until process_completed / process_failed
// (real error text). These models are usually SILENT — audio is detected
// per file via ffprobe, never assumed. Without HF_TOKEN the mode returns
// a clear 501.
// LENGTH FIX (v1.5, Dec 3, 2026 — from the Spaces' own app.py sources):
// the live v1.4 outputs were ALL 57 frames / 30fps / 1.900s / 512x704 no
// matter what was requested. Root causes: (1) multimodalart/wan2-1-fast is
// IMAGE-to-video ONLY — its generate_video() raises "Please upload an
// input image." when input_image is null, so every v1.4 text-to-video
// call failed over to the fallback; (2) the LTX fallback was sent a FIXED
// duration_ui=2, and LTX derives frames = round(duration_ui x 30) snapped
// to 8n+1 -> exactly 57 frames = 1.9s every time. Fixes: LTX runs FIRST
// for text-to-video with duration_ui scaled to the request (its ceiling
// is 8.5s / 257 frames), and ANY provider clip (HF or Agnes) that comes
// back shorter than ~85% of the requested duration is extended in-app to
// the requested length with a seamless ping-pong (forward+reverse) FFmpeg
// loop — labelled on the job as extended:"pingpong-loop" with the real
// provider duration kept in providerDurationSec. Nothing is faked: the
// gallery/status UI shows "AI clip Xs → extended to Ys (loop)".
// SAVER VIDEO (v1.6, Dec 3, 2026): the LTX Space is quota-hungry — its
// app.py requests @spaces.GPU(duration=get_duration -> 60s, or 75s when
// duration_ui > 7, size="xlarge"), and ZeroGPU bills xlarge time at
// ~2 GPU-seconds per second, so one 10s LTX request was live-observed
// costing 150 of the user's ~300 daily free GPU-seconds ("150s requested
// vs 62s left"). A cheaper text-to-video Space was researched from the
// candidates' own app.py sources (Dec 3, 2026): zai-org/CogVideoX-2B asks
// duration=240 (WORSE), CogVideoX-5B asks 300, TIGER-Lab/T2V-Turbo-V2 asks
// 120, Wan-AI/Wan2.1 is a broken DashScope-API demo (RUNTIME_ERROR, not
// ZeroGPU). The winner: ByteDance/AnimateDiff-Lightning — its generate is
// decorated @spaces.GPU(enable_queue=True) with NO duration and NO size,
// i.e. the spaces-library default allocation (60s at the default size) —
// the cheapest quota class found — and it is genuine text-to-video
// (prompt only, no image input). Its native clip is small (AnimateDiff:
// 16 frames exported at 10fps = ~1.6s, 512x512, SD1.5-era quality —
// lighter than LTX), so the v1.5 ping-pong extension delivers the length
// the user picked. It runs Gradio 4.36 (queue API at the ROOT path, not
// /gradio_api — probed live: /queue/join 405 vs /gradio_api/queue/join
// 404), so its space config carries apiPrefix:"".
// FREE VIDEO (v1.2, protocol fixed v1.3): Agnes AI — video models
// agnes-video-2.5-flash / agnes-video-2.5 are listed at $0/second
// (limited-time promo) on a FREE Agnes account (no card). Wired for real
// behind env AGNES_API_KEY using the documented Agnes Video 2.5 protocol:
// async POST /v1/videos {model, prompt, mode, seconds:"4".."12", size:"720P",
// aspect_ratio, n:1} -> poll GET /agnesapi?video_id=&model_name= -> top-level
// `url` on status "completed". Output includes automatic AAC audio.
// agnes-video-v2.0 was "temporarily unavailable" upstream on Dec 3, 2026, so
// Flash is the default. Without the key the mode returns a clear 501 — never
// a fake render.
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
const VERSION = '1.8.1';

const FONT_CANDIDATES = [
  '/usr/share/fonts/truetype/dejavu/DejaVuSans-Bold.ttf',
  '/usr/share/fonts/truetype/liberation/LiberationSans-Bold.ttf',
  '/System/Library/Fonts/Supplemental/Arial Bold.ttf',
  'C:/Windows/Fonts/arialbd.ttf',
];
const FONT = FONT_CANDIDATES.find(f => { try { return fs.existsSync(f); } catch { return false; } }) || null;
let FFMPEG_OK = false;
execFile('ffmpeg', ['-version'], e => { FFMPEG_OK = !e; });

const PROVIDER = !!(process.env.RUNWARE_API_KEY || process.env.GEMINI_API_KEY || process.env.AGNES_API_KEY);
const PROVIDER_NAME = process.env.RUNWARE_API_KEY ? 'Runware' : (process.env.GEMINI_API_KEY ? 'Gemini' : (process.env.AGNES_API_KEY ? 'Agnes' : null));

// ---------------- Provider keys (env-gated) ----------------
const KEYS = {
  gemini: !!process.env.GEMINI_API_KEY,
  runware: !!process.env.RUNWARE_API_KEY,
  muapi: !!process.env.MUAPI_API_KEY,
  agnes: !!process.env.AGNES_API_KEY,
  hf: !!process.env.HF_TOKEN,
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
  { id: 'agnes-video-2.5-flash',   name: 'Agnes Video 2.5 Flash',         type: 'video', provider: 'agnes',        free: true,  key: 'AGNES_API_KEY', model: 'agnes-video-2.5-flash', note: 'FREE PROMO — listed $0/second promo (was $0.025/s) — needs free Agnes account key (AGNES_API_KEY; free signup at platform.agnes-ai.com, no card). DEFAULT Agnes model. Text-to-video + image-to-video (public image URL) WITH automatic audio (AAC). Clips 4–12 seconds, 720P only.' },
  { id: 'agnes-video-2.5',         name: 'Agnes Video 2.5',               type: 'video', provider: 'agnes',        free: true,  key: 'AGNES_API_KEY', model: 'agnes-video-2.5', note: 'FREE PROMO — needs free Agnes account key (AGNES_API_KEY; free signup, no card). Same 2.5 protocol as Flash; app sends size 720P. Text-to-video + image-to-video (public image URL) WITH automatic audio (AAC). Clips 4–12 seconds.' },
  { id: 'agnes-video-v2',          name: 'Agnes Video v2.0',              type: 'video', provider: 'agnes',        free: true,  key: 'AGNES_API_KEY', model: 'agnes-video-v2.0', note: 'FREE PROMO — needs free Agnes account key (AGNES_API_KEY). NOTE: temporarily unavailable on Agnes (tested Dec 3, 2026 — upstream returned "Model agnes-video-v2.0 is temporarily unavailable") — use Flash instead.' },
  { id: 'hf-wan2-1-fast',          name: 'Wan 2.1 Fast (Hugging Face)',   type: 'video', provider: 'huggingface',  free: true,  key: 'HF_TOKEN', model: 'multimodalart/wan2-1-fast', note: 'FREE — runs on your own Hugging Face account\'s daily ZeroGPU quota (HF_TOKEN; free HF account, no card). IMPORTANT (verified from this Space\'s own app.py, Dec 3, 2026): the Space is IMAGE-to-video ONLY — its generate_video raises "Please upload an input image." when no input image is given, so in this app\'s text-to-video mode it is only the second attempt after LTX and normally errors. Its duration_seconds is also hard-capped at 3.4s (frames = duration x 24fps, max 81 frames). Videos are usually silent (no audio).' },
  { id: 'hf-ltx-video',            name: 'LTX Video Distilled (Hugging Face)', type: 'video', provider: 'huggingface',  free: true,  key: 'HF_TOKEN', model: 'Lightricks/ltx-video-distilled', note: 'FREE — runs on your own Hugging Face account\'s daily ZeroGPU quota (HF_TOKEN; free HF account, no card). The working TEXT-to-video engine (runs first; the Wan Space needs an input image). Native clips up to ~8.5s: the app scales duration_ui with your requested length (30fps, frames snapped to 8n+1, max 257). If the AI clip is still shorter than the duration you picked, the app auto-extends it to that length with a seamless ping-pong (forward+reverse) loop and labels it honestly in the gallery ("AI clip Xs → extended to Ys (loop)"). (Lightricks/LTX-2-3 is wired separately in v1.7 via the Gradio 6 /call protocol — see model hf-ltx-2-3.) Videos are usually silent (no audio).' },
  { id: 'hf-animatediff-saver',    name: 'AnimateDiff Lightning Saver — kam quota (Hugging Face)', type: 'video', provider: 'huggingface',  free: true,  key: 'HF_TOKEN', model: 'ByteDance/AnimateDiff-Lightning', note: 'FREE — SAVER option: runs on your own Hugging Face account\'s daily ZeroGPU quota (HF_TOKEN; free HF account, no card) but costs MUCH less quota per video than LTX. Verified from this Space\'s own app.py (Dec 3, 2026): its generate function is @spaces.GPU(enable_queue=True) with NO duration and NO size requested — the cheapest ZeroGPU allocation class (spaces-library default 60s at default size), vs LTX\'s 60–75s at size "xlarge" (billed ~2x — one 10s LTX request was live-observed costing 150 GPU-seconds of the ~300/day free quota). Genuine text-to-video (prompt only, no image needed). Trade-off, honestly: quality is LIGHTER than LTX (SD1.5-era AnimateDiff, 512x512) and the native clip is only ~1.6s (16 frames at 10fps) — the app auto-extends it to the length you pick with the seamless ping-pong (forward+reverse) loop, labelled in the gallery ("AI clip 1.6s → extended to Ys (loop)"). Pick this when you want MORE videos per day; pick LTX when you want the best quality per video. Videos are usually silent (no audio).' },
  { id: 'hf-ltx-2-3',              name: 'LTX-2.3 — sab se best FREE (Hugging Face, AUDIO ke saath)', type: 'video', provider: 'huggingface', free: true, key: 'HF_TOKEN', model: 'Lightricks/LTX-2-3', note: 'FREE — runs on your own Hugging Face account\'s daily ZeroGPU quota (HF_TOKEN; free HF account, no card). The BEST free model wired (v1.7): native resolution up to 1536x1024 (9:16 mein 1024x1536 — free models mein sab se zyada), 1–10 second native clips at 24fps, aur ye model video ke SAATH AUDIO bhi generate karta hai (doosre HF models aam taur par khamosh hote hain). Quota cost: flat 75 GPU-seconds per video (purane LTX ke ~150 se aadha). Ye Space Gradio 6 par hai — is ka queue protocol pehle fail hua tha (404 session_not_found), is liye v1.7 mein ye naye /call protocol se wired hai; pehla asal generation test quota reset ke baad hoga. Agar AI clip tumhari chuni hui length se chhota ho to app usay ping-pong loop se exact length tak barha deta hai aur gallery mein saaf label karta hai.' },
  { id: 'hf-cogvideox-2b',         name: 'CogVideoX-2B (Hugging Face)',   type: 'video', provider: 'huggingface',  free: true,  key: 'HF_TOKEN', model: 'zai-org/CogVideoX-2B-Space', note: 'FREE — runs on your own Hugging Face account\'s daily ZeroGPU quota (HF_TOKEN; free HF account, no card). Fixed ~6 second clip, 720x480, 8fps, silent (no audio). HONEST WARNING: is ki quota cost boht zyada hai — flat 240 GPU-seconds, matlab din ki free quota (~300) ka zyada tar hissa EK video mein. Sirf tab chuno jab khaas taur par yehi model try karna ho; roz ke istemal ke liye LTX-2.3 ya Saver behtar hai. Ye model sirf tab chalta hai jab TUM isay chuno — auto-fallback mein kabhi nahi aata.' },
  { id: 'hf-cogvideox-5b',         name: 'CogVideoX-5B (Hugging Face)',   type: 'video', provider: 'huggingface',  free: true,  key: 'HF_TOKEN', model: 'zai-org/CogVideoX-5B-Space', note: 'FREE — runs on your own Hugging Face account\'s daily ZeroGPU quota (HF_TOKEN; free HF account, no card). Bigger CogVideoX: fixed ~6 second clip, 720x480, 8fps, silent (no audio). HONEST WARNING: quota cost flat 300 GPU-seconds — takreeban POORI din ki free quota ek hi video mein khatam. Sirf tab chuno jab khaas taur par yehi model try karna ho. Ye model sirf tab chalta hai jab TUM isay chuno — auto-fallback mein kabhi nahi aata.' },
  { id: 'unlimited-ai-cam',        name: 'AI Tasveer → Video — Lagbhag UNLIMITED FREE', type: 'video', provider: 'combo', free: true, model: 'flux', note: 'LAGBHAG UNLIMITED FREE — koi rozana quota nahi. Pehle tumhare prompt se aik FREE AI tasveer banti hai (Pollinations Flux, bina account, bina key), phir app usi tasveer par camera animation (zoom / pan / orbit — jo Camera preset tum chuno) laga kar video bana deta hai, 15 second tak, kisi bhi ratio mein. Sirf aik chhoti rukawat hai: Pollinations ki free tasveer wali service aik IP se takreeban 45 second mein aik tasveer deti hai — us ke ilawa jitni marzi videos. HONEST NOTE: ye asal generative video NAHI hai — tasveer ke andar cheezain khud harkat nahi kartin, camera harkat karta hai. Asal AI harkat ke liye Agnes ya Hugging Face models hain (un par quota hai). Ye model un logon ke liye hai jin ko baghair quota ki fikr ke boht si videos chahiyein.' },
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
  if (m.provider === 'agnes') return KEYS.agnes; // free promo, but the free account key must be configured
  if (m.provider === 'huggingface') return KEYS.hf; // free, but runs on the user's own HF account quota — token must be configured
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
  // Retry on the Classic API's pacing limits (429/503 "at its limit"):
  // from a busy shared server IP these are common, and the API itself
  // asks for a short wait (Retry-After). Up to 4 attempts with growing
  // waits — this is what makes the Lagbhag-Unlimited combo reliable.
  let r = null;
  for (let attempt = 1; attempt <= 4; attempt++) {
    r = await fetchBuffer(url, 150000);
    if (r.status === 200) break;
    if (![429, 503, 502].includes(r.status) || attempt === 4) break;
    const ra = parseInt((r.headers && (r.headers['retry-after'] || r.headers['Retry-After'])) || '', 10);
    const waitS = Math.min(60, Number.isFinite(ra) && ra > 0 ? ra + 2 : 12 * attempt);
    job.pollinationsRetries = attempt;
    await new Promise(res => setTimeout(res, waitS * 1000));
  }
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
// COMBO (v1.8) — "Lagbhag Unlimited": a FREE Pollinations AI image
// (anonymous, no key, no daily quota — only a ~45s-per-image pacing limit
// per IP) animated locally with the image-to-video camera pipeline.
// Honestly NOT generative video: the camera moves, the scene does not.
async function runAiImg2Video(job) {
  const imgPath = await runAiImage(job); // catalog entry model 'flux'
  job.comboImage = path.basename(imgPath);
  const out = await runImageToVideo(job, imgPath);
  job.engine = 'pollinations-image+local-camera';
  job.providerModel = 'Pollinations Flux (free AI image) → local camera animation';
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

// ---------------- Agnes AI (FREE PROMO video provider) ----------------
// Protocol confirmed Dec 3, 2026 against the official docs (agnes-ai.com /
// wiki.agnes-ai.com "Agnes Video 2.5" + "Agnes Video 2.5 Flash") after the
// v1.2 live test failed: v1.2 wrongly sent `duration`/`image` (HTTP 400
// "duration is not an allowed request field"). The documented 2.5-series
// shape is: create = async POST https://apihub.agnes-ai.com/v1/videos with
// { model, prompt, mode:"text"|"keyframe"|"reference", seconds:"4".."12"
// (STRING), size:"720P" (Flash is 720P-only), aspect_ratio, n:1, seed? };
// the create response carries `video_id` (distinct from id/task_id);
// poll = GET https://apihub.agnes-ai.com/agnesapi?video_id=<id>&model_name=
// <model> (recommended form, works for every mode) every 1–2s per docs — we
// use 5s — up to ~8 min; on status "completed" the video address is the
// TOP-LEVEL `url` field; on "failed" the upstream body is surfaced.
// Image-to-video = mode "keyframe" + first_frame = PUBLIC image URL (docs:
// all media URLs must be publicly reachable — base64 is NOT documented).
// Flash list price $0/second promo (was $0.025/s) on a free Agnes account.
const AGNES = {
  base: (process.env.AGNES_API_BASE || 'https://apihub.agnes-ai.com/v1').replace(/\/+$/, ''),
  createPath: process.env.AGNES_CREATE_PATH || '/videos',
  pollBase: (process.env.AGNES_POLL_BASE || 'https://apihub.agnes-ai.com').replace(/\/+$/, ''),
  pollPath: process.env.AGNES_POLL_PATH || '/agnesapi',
  pollParam: process.env.AGNES_POLL_PARAM || 'video_id',
  pollIntervalMs: 5000,
  pollTimeoutMs: 8 * 60 * 1000,
};
const AGNES_DEFAULT_MODEL_ID = 'agnes-video-2.5-flash';
const sleep = ms => new Promise(r => setTimeout(r, ms));
async function agnesFetchJson(urlStr, { method = 'GET', body = null, timeoutMs = 60000 } = {}) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  let resp, text;
  try {
    resp = await fetch(urlStr, {
      method,
      headers: { 'Authorization': 'Bearer ' + process.env.AGNES_API_KEY, 'Content-Type': 'application/json', 'Accept': 'application/json', 'User-Agent': 'A4HiggsStudio/' + VERSION },
      body: body ? JSON.stringify(body) : undefined,
      signal: ctrl.signal,
    });
    text = await resp.text();
  } catch (e) {
    throw new Error(`Agnes API request failed (${method} ${urlStr}): ${e.name === 'AbortError' ? 'timed out after ' + timeoutMs + 'ms' : e.message}`);
  } finally { clearTimeout(timer); }
  let parsed = null;
  try { parsed = JSON.parse(text); } catch {}
  if (!resp.ok) throw new Error(`Agnes API HTTP ${resp.status}: ${(parsed && (parsed.error && (parsed.error.message || parsed.error) || parsed.message || parsed.detail)) || text.slice(0, 400)}`);
  if (parsed === null) throw new Error(`Agnes API returned a non-JSON response (HTTP ${resp.status}): ${text.slice(0, 300)}`);
  return parsed;
}
function agnesExtractVideoUrl(obj) {
  if (!obj || typeof obj !== 'object') return null;
  const cands = [obj.url, obj.video_url, obj.videoUrl, obj.result_url, obj.output_url,
    obj.data && obj.data.url, obj.data && obj.data.video_url, obj.data && obj.data.videoUrl, obj.data && obj.data.result_url,
    obj.output && obj.output.url, obj.output && obj.output.video_url,
    obj.result && obj.result.url, obj.result && obj.result.video_url,
    Array.isArray(obj.data) && obj.data[0] && (obj.data[0].url || obj.data[0].video_url)];
  for (const c of cands) if (typeof c === 'string' && /^https?:\/\//.test(c)) return c;
  return null;
}
async function agnesDownload(urlStr, outPath, timeoutMs = 180000) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    const headers = { 'User-Agent': 'A4HiggsStudio/' + VERSION, 'Accept': 'video/*,*/*' };
    try { if (new URL(urlStr).hostname.includes('agnes-ai.com')) headers['Authorization'] = 'Bearer ' + process.env.AGNES_API_KEY; } catch {}
    const resp = await fetch(urlStr, { headers, signal: ctrl.signal });
    if (!resp.ok) throw new Error(`Agnes result download failed — HTTP ${resp.status}`);
    const buf = Buffer.from(await resp.arrayBuffer());
    const isMp4 = buf.length > 8 && buf.slice(4, 8).toString('ascii') === 'ftyp';
    if (buf.length < 10000 || !isMp4) throw new Error(`Agnes result download did not look like an mp4 video (${buf.length} bytes)`);
    fs.writeFileSync(outPath, buf);
  } catch (e) {
    if (e.name === 'AbortError') throw new Error('Agnes result download timed out after ' + timeoutMs + 'ms');
    throw e;
  } finally { clearTimeout(timer); }
}
// Builds the documented Agnes Video 2.5-series create body:
//   { model, prompt, mode, seconds:"<4..12>", size:"720P", aspect_ratio, n:1, seed? }
// - `seconds` is a STRING; the app's duration is clamped into 4–12.
// - `mode` is REQUIRED: "text" for text-to-video; "keyframe" for
//   image-to-video with first_frame = a PUBLIC image URL.
// Factored out so the exact body can be unit-checked without a key.
function buildAgnesCreateBody(job, payload = {}) {
  const entry = MODEL_CATALOG.find(m => m.id === job.modelId);
  const model = (entry && entry.provider === 'agnes' && entry.model) || 'agnes-video-2.5-flash';
  const secs = Math.min(12, Math.max(4, parseInt(job.duration, 10) || 5));
  const body = {
    model,
    prompt: job.prompt || 'a beautiful scene',
    mode: 'text',
    seconds: String(secs),
    size: '720P',
    aspect_ratio: job.ratio || '16:9',
    n: 1,
  };
  if (Number.isInteger(job.seed)) body.seed = job.seed;
  if (payload.imageUrl) {
    body.mode = 'keyframe';
    body.first_frame = String(payload.imageUrl);
  }
  return body;
}
// payload: { imageUrl } (public URL -> keyframe) or { inputPath } (local
// upload -> honest error: Agnes requires publicly reachable media URLs).
async function runAgnesVideo(job, payload = {}) {
  const key = process.env.AGNES_API_KEY;
  if (!key) throw new Error('provider key not configured: AGNES_API_KEY');
  const entry = MODEL_CATALOG.find(m => m.id === job.modelId);
  const model = (entry && entry.provider === 'agnes' && entry.model) || 'agnes-video-2.5-flash';
  job.providerModel = entry && entry.provider === 'agnes' ? entry.name : 'Agnes Video 2.5 Flash';
  job.agnesModel = model;
  const createUrl = AGNES.base + AGNES.createPath;
  job.providerUrl = createUrl;
  try {
    // Agnes docs: every media URL must be publicly reachable by the Agnes
    // service; base64 media is NOT documented. A server-local upload cannot
    // be fetched by Agnes, so fail honestly instead of sending data it will
    // reject (or silently ignore).
    if (payload.inputPath && !payload.imageUrl) {
      throw new Error('Agnes image-to-video needs a public image URL: the uploaded photo only exists on this server and Agnes cannot fetch it (Agnes docs require publicly reachable media URLs; base64 is not supported). Use the local Animate Photo mode for uploaded photos, or call the API with "imageUrl" set to a public image URL.');
    }
    const body = buildAgnesCreateBody(job, payload);
    job.agnesRequest = body;
    if (payload.imageUrl) job.imageInput = 'public URL (keyframe first_frame)';
    if (process.env.AGNES_DEBUG_BODY) console.log('[agnes] POST ' + createUrl + ' body: ' + JSON.stringify(body));
    const created = await agnesFetchJson(createUrl, { method: 'POST', body });
    let videoUrl = agnesExtractVideoUrl(created);
    // Docs: `video_id` (distinct from `id`/`task_id`) is the retrieval key —
    // prefer it for polling.
    const videoId = created.video_id || (created.data && created.data.video_id) ||
      created.id || created.task_id ||
      (created.data && (created.data.id || created.data.task_id)) || null;
    if (!videoUrl) {
      if (!videoId) throw new Error('Agnes create response had no video_id and no video URL: ' + JSON.stringify(created).slice(0, 400));
      job.agnesVideoId = String(videoId);
      // Recommended poll form (docs): GET /agnesapi?video_id=<id>&model_name=<model>
      const pollUrl = `${AGNES.pollBase}${AGNES.pollPath}?${AGNES.pollParam}=${encodeURIComponent(videoId)}&model_name=${encodeURIComponent(model)}`;
      job.agnesPollUrl = pollUrl;
      const deadline = Date.now() + AGNES.pollTimeoutMs;
      while (Date.now() < deadline) {
        await sleep(AGNES.pollIntervalMs);
        const st = await agnesFetchJson(pollUrl, {});
        const status = String((st.data && (st.data.status || st.data.state)) || st.status || st.state || '').toLowerCase();
        if (status) job.agnesStatus = status;
        if (['failed', 'error', 'cancelled', 'canceled', 'rejected', 'expired'].includes(status)) {
          throw new Error('Agnes generation failed (status "' + status + '"): ' + JSON.stringify(st).slice(0, 400));
        }
        if (status === 'completed') {
          // Docs: on completion the video address is the TOP-LEVEL `url` field.
          videoUrl = (typeof st.url === 'string' && st.url) || agnesExtractVideoUrl(st);
          if (!videoUrl) throw new Error('Agnes reported status "completed" but returned no video url: ' + JSON.stringify(st).slice(0, 400));
          break;
        }
        // Tolerate a result URL appearing before an explicit completed status.
        if (!status && agnesExtractVideoUrl(st)) { videoUrl = agnesExtractVideoUrl(st); break; }
      }
      if (!videoUrl) throw new Error(`Agnes generation timed out after ~${Math.round(AGNES.pollTimeoutMs / 60000)} minutes (video_id ${videoId}, last status: ${job.agnesStatus || 'unknown'})`);
    }
    const out = path.join(OUTPUTS, `higgs-${job.id}.mp4`);
    await agnesDownload(videoUrl, out);
    const meta = await probe(out);
    job.hasAudio = !!meta.hasAudio; // Agnes output is expected to carry automatic AAC audio — verified per file, not assumed
    job.engine = 'agnes';
    return out;
  } catch (e) {
    job.providerError = String(e.message || e).slice(0, 600);
    throw e;
  }
}

// ---------------- Hugging Face Spaces (FREE video, user's own quota) ----
// Schemas verified Dec 3, 2026 from the live public info endpoints
// (GET https://<space-host>/gradio_api/info and /config) AND from both
// Spaces' own app.py sources (fetched from their HF repos, Dec 3, 2026):
// multimodalart/wan2-1-fast (Gradio 5.30.0), endpoint /generate_video
//   (fn_index 2 in /config), params IN ORDER: [input_image (Image), prompt,
//   height (slider 128–896 step 32, default 512), width (128–896 step 32,
//   default 896), negative_prompt, duration_seconds (slider 0.3–3.4 step
//   0.1, default 2), guidance_scale (0–20 step 0.5, default 1.0), steps
//   (1–30, default 4), seed (default 42), randomize_seed (default true)]
//   -> returns [Generated Video (FileData), Seed].
//   *** app.py TRUTH: this Space is Wan2.1 IMAGE-to-video (14B I2V). Its
//   generate_video() RAISES gr.Error("Please upload an input image.") when
//   input_image is None — text-to-video through it is IMPOSSIBLE. When an
//   image IS given: num_frames = clip(round(duration_seconds x 24fps), 8,
//   81) exported at 24fps (so max ~3.4s), and height/width are floored to
//   multiples of 32. v1.4 sent input_image=null, so EVERY "Wan" job
//   actually failed over to LTX — the identical 512x704 outputs were LTX's.
// Lightricks/ltx-video-distilled (Gradio 5.42.0), endpoint /text_to_video
//   (fn_index 4 in /config), params IN ORDER: [prompt, negative_prompt,
//   input_image_filepath (null), input_video_filepath (null), height_ui
//   (slider 256–1280 step 32, default 512), width_ui (256–1280 step 32,
//   default 704), mode (dropdown, must be "text-to-video"), duration_ui
//   (slider 0.3–8.5 step 0.1, default 2), ui_frames_to_use (slider 9–257
//   step 8, default 9), seed_ui (default 42), randomize_seed (true),
//   ui_guidance_scale (1–10, default 1), improve_texture_flag (true)]
//   -> returns [Generated Video (FileData), Seed].
//   *** app.py TRUTH: in text-to-video mode the frame count comes from
//   duration_ui ONLY: frames = round(duration_ui x FPS=30) snapped to
//   8n+1, clamped 9..257, exported at 30fps. ui_frames_to_use is IGNORED
//   in text-to-video (it only caps conditioning frames in video-to-video
//   mode). v1.4 sent a FIXED duration_ui=2 -> round(2x30)=60 -> snapped
//   57 frames -> 57/30 = EXACTLY 1.900s on every job. That was the whole
//   "sirf 1 second ki video" bug (plus the Wan I2V failover above).
//   v1.5: LTX runs FIRST for text-to-video, duration_ui scales with the
//   requested duration (capped at the Space's 8.5s), and the app extends
//   any still-short provider clip to the requested length (ping-pong
//   loop, see maybeExtendToRequestedDuration).
// (Lightricks/LTX-2-3 was rejected as fallback: it runs Gradio 6.8 and its
// queue/data stream answered the Gradio 5 queue protocol with
// "unexpected_error: 404 session_not_found" in the Dec 3, 2026 test.)
// ByteDance/AnimateDiff-Lightning (Gradio 4.36.0) — the v1.6 SAVER.
//   endpoint /generate_image (fn_index 0 in /config; the button-click twin
//   is /generate_image_1, fn_index 1), params IN ORDER (verified from the
//   live /info + /config, Dec 3, 2026): [prompt, base (dropdown "ToonYou" |
//   "epiCRealism", default "ToonYou"), motion (dropdown: "" = Default, or
//   a guoyww/animatediff-motion-lora-* repo id), step (dropdown 1|2|4|8,
//   default 4)] -> returns ONE Video (VideoData {video: FileData}).
//   *** app.py TRUTH: generate_image(prompt, base, motion, step) is pure
//   text-to-video (AnimateDiffPipeline, NO image input). It is decorated
//   @spaces.GPU(enable_queue=True) with NO duration and NO size — the
//   spaces-library default ZeroGPU allocation (60s, default size), the
//   cheapest quota class found in the Dec 3, 2026 candidate sweep
//   (CogVideoX-2B asks 240, CogVideoX-5B 300, T2V-Turbo-V2 120, LTX
//   60/75 at xlarge billed ~2x). The pipeline emits 16 frames which the
//   Space exports at fps=10 -> a ~1.6s, 512x512 clip; the app's ping-pong
//   extension delivers the user's chosen length. The app sends base
//   "epiCRealism" (photoreal SD1.5 checkpoint; the Space default ToonYou
//   is cartoon-styled), step 4 (the Space default), and maps the job's
//   camera preset to the matching motion LoRA where one exists.
//   *** Gradio 4 difference (probed live, Dec 3, 2026): the queue API
//   lives at the ROOT — GET /queue/join -> 405 (exists), /queue/data ->
//   422 (exists), while /gradio_api/queue/join -> 404. So this config
//   carries apiPrefix:"" and hfCallSpace builds join/data/file URLs from
//   cfg.apiPrefix (the Gradio 5 Spaces use "/gradio_api"). /config is at
//   the root on both generations, so fn_index resolution is unchanged.
//   The queue/data SSE message shapes (process_completed etc.) are the
//   same family the parser already handles.
// Call flow (Gradio 5 QUEUE flow — chosen over /gradio_api/call/<endpoint>
// because the call-flow result stream reports failures only as
// "event: error / data: null" with NO message, verified live Dec 3, 2026,
// while the queue flow carries the real upstream error text, e.g. the
// ZeroGPU quota messages in NOTES.md):
//   POST {host}/gradio_api/queue/join
//     JSON {data:[...], fn_index:<from /config dependencies>, session_hash:<random>}
//     -> 200 {event_id:"..."}
//   GET  {host}/gradio_api/queue/data?session_hash=<same hash>
//     -> SSE "data: {json}" lines with msg: estimation / process_starts /
//        process_generating / process_completed (data.data = outputs,
//        data.success) / process_failed (data.error = real message) /
//        heartbeat. fn_index is resolved dynamically from each Space's
//        /config by api_name (Wan generate_video = 2, LTX text_to_video =
//        2, Saver generate_image = 0 — all verified from their /config,
//        Dec 3, 2026) and falls back to 2 if /config is unreachable.
// The FileData carries `path` and usually a ready `url`; files download
// from {host}/gradio_api/file=<path>.
// Every request carries Authorization: Bearer <HF_TOKEN> so the run counts
// against the USER's daily ZeroGPU quota (anonymous calls from this VM's
// shared egress IP were rejected: "You have exceeded your ZeroGPU runs
// limit"). HF_SPACE / HF_ENDPOINT env vars override the WAN space
// host / endpoint without a code change.
const HF_DEFAULT_MODEL_ID = 'hf-ltx-video';
const HF_TIMEOUT_MS = 10 * 60 * 1000; // ZeroGPU queue can be slow
const HF_NEGATIVE_WAN = 'Bright tones, overexposed, static, blurred details, subtitles, style, works, paintings, images, static, overall gray, worst quality, low quality, JPEG compression residue, ugly, incomplete, extra fingers, poorly drawn hands, poorly drawn faces, deformed, disfigured, misshapen limbs, fused fingers, still picture, messy background, three legs, many people in the background, walking backwards, watermark, text, signature';
function hfHostFromEnv(v, fallbackHost) {
  if (!v) return fallbackHost;
  const s = String(v).trim().replace(/\/+$/, '');
  if (/^https?:\/\//i.test(s)) return s;
  // "owner/name" form -> https://owner-name.hf.space
  return 'https://' + s.replace('/', '-').toLowerCase() + '.hf.space';
}
const HF_SPACES = {
  'hf-wan2-1-fast': {
    space: 'multimodalart/wan2-1-fast',
    host: hfHostFromEnv(process.env.HF_SPACE, 'https://multimodalart-wan2-1-fast.hf.space'),
    endpoint: String(process.env.HF_ENDPOINT || 'generate_video').replace(/^\/+/, ''),
    apiPrefix: '/gradio_api', // Gradio 5
    // Schema order (config-exact): [input_image, prompt, height, width,
    // negative_prompt, duration_seconds, guidance_scale, steps, seed,
    // randomize_seed] — sliders are numbers; height/width are multiples of
    // 32 within 128–896; duration_seconds within 0.3–3.4.
    // NOTE: input_image stays null here (this app mode is text-to-video),
    // and the Space's app.py raises "Please upload an input image." for a
    // null image — so this entry is expected to error in T2V and exists as
    // the second attempt / for HF_SPACE overrides. LTX does the real T2V.
    buildData(job) {
      const secs = job.duration >= 5 ? 3 : 2; // duration_seconds range 0.3–3.4 (frames = secs x 24, max 81)
      let h = 512, w = 896;
      if (job.ratio === '9:16') { h = 896; w = 512; }
      else if (job.ratio === '1:1') { h = 640; w = 640; }
      const hasSeed = Number.isInteger(job.seed);
      return [null, job.prompt || 'a beautiful scene, cinematic motion', h, w, HF_NEGATIVE_WAN, secs, 1.0, 4, hasSeed ? job.seed : 42, !hasSeed];
    },
  },
  'hf-ltx-video': {
    space: 'Lightricks/ltx-video-distilled',
    host: 'https://lightricks-ltx-video-distilled.hf.space',
    endpoint: 'text_to_video',
    apiPrefix: '/gradio_api', // Gradio 5
    // Schema order (config-exact, from /gradio_api/info + /config,
    // Dec 3, 2026): [prompt, negative_prompt, input_image_filepath,
    // input_video_filepath, height_ui, width_ui, mode, duration_ui,
    // ui_frames_to_use, seed_ui, randomize_seed, ui_guidance_scale,
    // improve_texture_flag]
    // v1.5 LENGTH FIX: duration_ui now SCALES with the requested duration
    // (slider range 0.3–8.5). Per the Space's app.py, text-to-video frames
    // = round(duration_ui x 30fps) snapped to 8n+1, clamped 9–257 — v1.4's
    // fixed duration_ui=2 always produced 57 frames = 1.9s. ui_frames_to_use
    // is ignored by the Space in text-to-video mode, but we still send the
    // matching snapped frame count (slider 9–257 step 8) so the request is
    // internally consistent with the config.
    buildData(job) {
      let h = 512, w = 704;
      if (job.ratio === '9:16') { h = 704; w = 512; }
      else if (job.ratio === '1:1') { h = 640; w = 640; }
      const durUi = Math.min(8.5, Math.max(0.3, parseInt(job.duration, 10) || 5));
      const frames = Math.max(9, Math.min(257, Math.round((Math.round(durUi * 30) - 1) / 8) * 8 + 1));
      const hasSeed = Number.isInteger(job.seed);
      return [job.prompt || 'a beautiful scene, cinematic motion',
        'worst quality, inconsistent motion, blurry, jittery, distorted',
        null, null, h, w, 'text-to-video', durUi, frames, hasSeed ? job.seed : 42, !hasSeed, 1, true];
    },
  },
  'hf-ltx-2-3': {
    space: 'Lightricks/LTX-2-3',
    host: 'https://lightricks-ltx-2-3.hf.space',
    endpoint: 'generate_video',
    apiPrefix: '/gradio_api',
    protocol: 'call', // Gradio 6.8 — its queue/data stream rejected the Gradio 5 queue protocol (404 session_not_found, Dec 3, 2026), so this Space is called via the /call/<api_name> flow instead
    // Call signature verified from the live /config (Dec 3, 2026):
    // [input_image (null = true text-to-video), prompt, duration_seconds
    // (1–10), flag, seed, flag, height, width] — HEIGHT BEFORE WIDTH.
    // Native output up to 1536x1024 (9:16: 1024x1536), 24fps, and the
    // pipeline generates AUDIO with the video. @spaces.GPU(duration=75)
    // FLAT — half the observed cost of the older LTX distilled Space.
    buildData(job) {
      let h = 1024, w = 1536;
      if (job.ratio === '9:16') { h = 1536; w = 1024; }
      else if (job.ratio === '1:1') { h = 1024; w = 1024; }
      const dur = Math.min(10, Math.max(1, parseInt(job.duration, 10) || 5));
      const hasSeed = Number.isInteger(job.seed);
      return [null, job.prompt || 'a beautiful scene, cinematic motion', dur, false, hasSeed ? job.seed : 42, true, h, w];
    },
  },
  'hf-cogvideox-2b': {
    space: 'zai-org/CogVideoX-2B-Space',
    host: 'https://zai-org-cogvideox-2b-space.hf.space',
    endpoint: 'generate',
    apiPrefix: '/gradio_api', // Gradio 5.34 queue flow
    // Signature (live /config, Dec 3, 2026): [prompt, steps, duration] ->
    // fixed 49 frames at 8fps = ~6.1s, 720x480, silent. @spaces.GPU
    // (duration=240) FLAT — very quota-expensive; picked-only, never a
    // fallback (see runHfVideo canonical order).
    buildData(job) {
      return [job.prompt || 'a beautiful scene, cinematic motion', 50, 6.0];
    },
  },
  'hf-cogvideox-5b': {
    space: 'zai-org/CogVideoX-5B-Space',
    host: 'https://zai-org-cogvideox-5b-space.hf.space',
    endpoint: 'generate',
    apiPrefix: '/gradio_api', // Gradio 5.34 queue flow
    // Signature (live /config, Dec 3, 2026): [prompt, image(null),
    // negative(null), guidance 0.8?, seed -1, sr=false, rife=false] ->
    // 49 frames at 8fps = ~6.1s, 720x480, silent. @spaces.GPU
    // (duration=300) FLAT — a full day of free quota in one run;
    // picked-only, never a fallback.
    buildData(job) {
      return [job.prompt || 'a beautiful scene, cinematic motion', null, null, 0.8, -1, false, false];
    },
  },
  'hf-animatediff-saver': {
    space: 'ByteDance/AnimateDiff-Lightning',
    host: 'https://bytedance-animatediff-lightning.hf.space',
    endpoint: 'generate_image',
    apiPrefix: '', // Gradio 4.36: queue API lives at the ROOT (probed live Dec 3, 2026)
    // Schema order (verified from the live /info + /config, Dec 3, 2026):
    // [prompt, base, motion, step] -> one Video (VideoData {video:FileData},
    // which hfExtractFileData already unwraps). The Space has no size or
    // duration controls: it always emits 16 frames at 10fps (~1.6s,
    // 512x512) and the app extends the clip to the requested length.
    // base "epiCRealism" = the photoreal SD1.5 checkpoint (Space default
    // "ToonYou" is cartoon-styled); step 4 = the Space's own default.
    // The job's camera preset maps to the matching AnimateDiff motion
    // LoRA where the Space offers one; anything unmapped sends "" (the
    // Space's "Default" motion).
    buildData(job) {
      const MOTION = {
        'crash-zoom-in': 'guoyww/animatediff-motion-lora-zoom-in',
        'dolly-in': 'guoyww/animatediff-motion-lora-zoom-in',
        'fpv-fly': 'guoyww/animatediff-motion-lora-zoom-in',
        'zoom-out': 'guoyww/animatediff-motion-lora-zoom-out',
        'pan-left': 'guoyww/animatediff-motion-lora-pan-left',
        'pan-right': 'guoyww/animatediff-motion-lora-pan-right',
        'tilt-up': 'guoyww/animatediff-motion-lora-tilt-up',
        'tilt-down': 'guoyww/animatediff-motion-lora-tilt-down',
        'orbit': 'guoyww/animatediff-motion-lora-rolling-clockwise',
        'bullet-time': 'guoyww/animatediff-motion-lora-rolling-clockwise',
      };
      return [job.prompt || 'a beautiful scene, cinematic motion',
        'epiCRealism', MOTION[job.camera] || '', 4];
    },
  },
};
// Parses the queue/data SSE stream: lines of "data: {json}" whose `msg`
// field drives the state machine. Returns the completed outputs array, or
// the real upstream error text. Shapes verified live Dec 3, 2026 against
// multimodalart/wan2-1-fast with an invalid token:
//   success: {"msg":"process_completed","output":{"data":[<FileData>,<seed>]},"success":true}
//   failure: {"msg":"process_completed","output":{"error":"You have exceeded
//     your ZeroGPU runs limit. Authenticate with a Hugging Face token for
//     more quota - https://huggingface.co/settings/tokens","title":"ZeroGPU
//     quota exceeded"},"success":false}
//   warning: {"msg":"log","log":"Falling back to IP-based quotas
//     (InvalidAccessToken)","title":"ZeroGPU client warning"}
// (process_failed with a top-level `error` is handled too, for other Spaces.)
function hfParseQueueStream(text) {
  let outputs = null, errorMsg = null, lastMsg = null, lastLog = null;
  for (const line of String(text || '').split(/\r?\n/)) {
    if (!line.startsWith('data:')) continue;
    const raw = line.slice(5).trim();
    if (!raw || raw === 'null') continue;
    let m = null;
    try { m = JSON.parse(raw); } catch { continue; }
    if (!m || typeof m !== 'object' || !m.msg) continue;
    lastMsg = m.msg;
    if (m.msg === 'log' && m.log) lastLog = String(m.log).slice(0, 300);
    else if (m.msg === 'process_completed') {
      const out = (m.output && typeof m.output === 'object') ? m.output : null;
      if (m.success === false) {
        errorMsg = String((out && out.error) || m.error || (m.data && m.data.error) || 'Space reported process_completed with success=false').slice(0, 500);
      } else if (out && Array.isArray(out.data)) outputs = out.data;
      else if (m.data && Array.isArray(m.data.data)) outputs = m.data.data;
      else if (Array.isArray(m.data)) outputs = m.data;
    } else if (m.msg === 'process_failed') {
      errorMsg = String(m.error || (m.output && m.output.error) || (m.data && m.data.error) || 'process_failed (no message)').slice(0, 500);
    } else if (m.msg === 'unexpected_error') {
      errorMsg = String(m.message || 'unexpected_error').slice(0, 500);
    }
  }
  return { outputs, errorMsg, lastMsg, lastLog };
}
const hfFnIndexCache = new Map();
async function hfResolveFnIndex(cfg, token) {
  if (hfFnIndexCache.has(cfg.host)) return hfFnIndexCache.get(cfg.host);
  let idx = 2; // verified from both Spaces' /config on Dec 3, 2026
  try {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), 30000);
    try {
      const resp = await fetch(cfg.host + '/config', { headers: { 'Authorization': 'Bearer ' + token, 'Accept': 'application/json', 'User-Agent': 'A4HiggsStudio/' + VERSION }, signal: ctrl.signal });
      if (resp.ok) {
        const conf = await resp.json();
        const deps = Array.isArray(conf.dependencies) ? conf.dependencies : [];
        const found = deps.findIndex(d => d && d.api_name === cfg.endpoint);
        if (found >= 0) idx = found;
      }
    } finally { clearTimeout(timer); }
  } catch {}
  hfFnIndexCache.set(cfg.host, idx);
  return idx;
}
function hfExtractFileData(arr) {
  if (!Array.isArray(arr) || !arr.length) return null;
  let v = arr[0];
  if (v && typeof v === 'object' && !v.path && !v.url && v.video && typeof v.video === 'object') v = v.video;
  if (!v || typeof v !== 'object' || (!v.path && !v.url)) return null;
  return v;
}
// Shared result download (used by both the queue flow and the call flow).
async function hfDownloadFile(job, cfg, apiBase, file, token) {
  const dlUrl = (typeof file.url === 'string' && /^https?:\/\//.test(file.url))
    ? file.url
    : `${apiBase}/file=${encodeURI(String(file.path))}`;
  let buf;
  {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), 180000);
    try {
      const resp = await fetch(dlUrl, { headers: { 'Authorization': 'Bearer ' + token, 'Accept': 'video/*,*/*', 'User-Agent': 'A4HiggsStudio/' + VERSION }, signal: ctrl.signal });
      if (!resp.ok) throw new Error(`Hugging Face result download failed — HTTP ${resp.status}`);
      buf = Buffer.from(await resp.arrayBuffer());
    } catch (e) {
      if (e.name === 'AbortError') throw new Error('Hugging Face result download timed out after 180s');
      throw e;
    } finally { clearTimeout(timer); }
  }
  const isMp4 = buf.length > 8 && buf.slice(4, 8).toString('ascii') === 'ftyp';
  const isWebm = buf.length > 4 && buf[0] === 0x1A && buf[1] === 0x45 && buf[2] === 0xDF && buf[3] === 0xA3;
  if (buf.length < 10000 || (!isMp4 && !isWebm)) throw new Error(`Hugging Face result download did not look like a video (${buf.length} bytes)`);
  const out = path.join(OUTPUTS, `higgs-${job.id}.${isWebm ? 'webm' : 'mp4'}`);
  fs.writeFileSync(out, buf);
  return out;
}
// Gradio 6 CALL flow (for Lightricks/LTX-2-3, whose queue/data stream
// rejected the Gradio 5 queue protocol with 404 session_not_found):
//   POST {host}/gradio_api/call/<api_name> {data} -> {event_id}
//   GET  {host}/gradio_api/call/<api_name>/<event_id> -> SSE:
//        "event: complete" + "data: [<outputs>]" on success,
//        "event: error" (+ optional data) on failure.
async function hfCallSpaceViaCall(job, cfg, token) {
  const data = cfg.buildData(job);
  const apiBase = cfg.host + (cfg.apiPrefix != null ? cfg.apiPrefix : '/gradio_api');
  const callUrl = `${apiBase}/call/${cfg.endpoint}`;
  job.providerUrl = callUrl;
  job.hfRequest = { space: cfg.space, endpoint: cfg.endpoint, protocol: 'call', data: data.map(d => typeof d === 'string' && d.length > 120 ? d.slice(0, 120) + '…' : d) };
  let eventId = null;
  {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), 150000);
    try {
      const resp = await fetch(callUrl, {
        method: 'POST',
        headers: { 'Authorization': 'Bearer ' + token, 'Content-Type': 'application/json', 'Accept': 'application/json', 'User-Agent': 'A4HiggsStudio/' + VERSION },
        body: JSON.stringify({ data }),
        signal: ctrl.signal,
      });
      const text = await resp.text();
      if (!resp.ok) throw new Error(`Hugging Face Space ${cfg.space} call failed — HTTP ${resp.status}: ${text.slice(0, 400)}`);
      let j = null; try { j = JSON.parse(text); } catch {}
      eventId = j && j.event_id ? String(j.event_id) : null;
      if (!eventId) throw new Error(`Hugging Face Space ${cfg.space} call returned no event_id: ${text.slice(0, 300)}`);
    } catch (e) {
      if (e.name === 'AbortError') throw new Error(`Hugging Face Space ${cfg.space} call timed out after 150s (Space may be asleep — retry)`);
      throw e;
    } finally { clearTimeout(timer); }
  }
  job.hfEventId = eventId;
  let sseText = '';
  {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), HF_TIMEOUT_MS);
    try {
      const resp = await fetch(`${callUrl}/${encodeURIComponent(eventId)}`, {
        headers: { 'Authorization': 'Bearer ' + token, 'Accept': 'text/event-stream', 'User-Agent': 'A4HiggsStudio/' + VERSION },
        signal: ctrl.signal,
      });
      if (!resp.ok) throw new Error(`Hugging Face Space ${cfg.space} call stream failed — HTTP ${resp.status}: ${(await resp.text()).slice(0, 300)}`);
      sseText = await resp.text();
    } catch (e) {
      if (e.name === 'AbortError') throw new Error(`Hugging Face Space ${cfg.space} generation timed out after ~${Math.round(HF_TIMEOUT_MS / 60000)} minutes in the ZeroGPU queue`);
      throw e;
    } finally { clearTimeout(timer); }
  }
  // Parse the call-flow SSE: track the current event, read its data payload.
  let outputs = null, errorMsg = null, curEvent = null;
  for (const line of String(sseText || '').split(/\r?\n/)) {
    if (line.startsWith('event:')) { curEvent = line.slice(6).trim(); continue; }
    if (!line.startsWith('data:')) continue;
    const raw = line.slice(5).trim();
    if (curEvent === 'error') {
      errorMsg = (raw && raw !== 'null') ? raw.slice(0, 500) : 'Space returned an error without details (Gradio call protocol)';
      continue;
    }
    if (curEvent === 'complete' && raw && raw !== 'null') {
      try { const parsed = JSON.parse(raw); if (Array.isArray(parsed)) outputs = parsed; } catch {}
    }
  }
  if (!outputs && !errorMsg) {
    // Last resort: surface any ZeroGPU/quota wording in the raw stream so
    // the fail-fast quota handling in runHfVideo can catch it.
    const m = String(sseText).match(/.{0,80}zerogpu.{0,200}/i);
    if (m) errorMsg = m[0].replace(/\s+/g, ' ').slice(0, 400);
  }
  if (errorMsg) throw new Error(`Hugging Face Space ${cfg.space} error: ${errorMsg}`);
  const file = hfExtractFileData(outputs);
  if (!file) throw new Error(`Hugging Face Space ${cfg.space} finished without a video file (call flow; raw stream tail: ${String(sseText).slice(-300).replace(/\s+/g, ' ')})`);
  return hfDownloadFile(job, cfg, apiBase, file, token);
}
async function hfCallSpace(job, cfg, token) {
  const data = cfg.buildData(job);
  // Gradio 5 Spaces serve the queue API under /gradio_api; Gradio 4 Spaces
  // (the AnimateDiff Saver) serve it at the root. cfg.apiPrefix carries the
  // per-Space prefix ("/gradio_api" or "").
  const apiBase = cfg.host + (cfg.apiPrefix != null ? cfg.apiPrefix : '/gradio_api');
  const joinUrl = `${apiBase}/queue/join`;
  job.providerUrl = joinUrl;
  job.hfRequest = { space: cfg.space, endpoint: cfg.endpoint, data: data.map(d => typeof d === 'string' && d.length > 120 ? d.slice(0, 120) + '…' : d) };
  if (process.env.HF_DEBUG_BODY) console.log('[hf] POST ' + joinUrl + ' data: ' + JSON.stringify(data).slice(0, 600));
  // 1) Join the queue (Gradio 5 raw protocol: fn_index + client session_hash).
  const fnIndex = await hfResolveFnIndex(cfg, token);
  const sessionHash = crypto.randomBytes(8).toString('hex');
  job.hfSessionHash = sessionHash;
  let joinResp, joinText;
  {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), 150000); // a sleeping ZeroGPU Space can take a while to wake and accept the join
    try {
      joinResp = await fetch(joinUrl, {
        method: 'POST',
        headers: { 'Authorization': 'Bearer ' + token, 'Content-Type': 'application/json', 'Accept': 'application/json', 'User-Agent': 'A4HiggsStudio/' + VERSION },
        body: JSON.stringify({ data, event_data: null, fn_index: fnIndex, trigger_id: null, session_hash: sessionHash }),
        signal: ctrl.signal,
      });
      joinText = await joinResp.text();
    } catch (e) {
      throw new Error(`Hugging Face Space ${cfg.space} queue join request failed: ${e.name === 'AbortError' ? 'timed out after 150s (Space may be asleep/starting — retry)' : e.message}`);
    } finally { clearTimeout(timer); }
  }
  let joinJson = null;
  try { joinJson = JSON.parse(joinText); } catch {}
  if (!joinResp.ok) {
    const detail = (joinJson && (joinJson.error || joinJson.detail || joinJson.message)) || joinText.slice(0, 400);
    throw new Error(`Hugging Face Space ${cfg.space} queue join failed — HTTP ${joinResp.status}: ${typeof detail === 'string' ? detail : JSON.stringify(detail).slice(0, 400)}`);
  }
  if (joinJson && joinJson.event_id) job.hfEventId = String(joinJson.event_id);
  // 2) Stream queue/data (SSE) until process_completed / process_failed or
  // the deadline. The stream stays open while queued/running, so a single
  // long read with the overall timeout is the poll.
  let sseText = '';
  {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), HF_TIMEOUT_MS);
    try {
      const resp = await fetch(`${apiBase}/queue/data?session_hash=${encodeURIComponent(sessionHash)}`, {
        headers: { 'Authorization': 'Bearer ' + token, 'Accept': 'text/event-stream', 'User-Agent': 'A4HiggsStudio/' + VERSION },
        signal: ctrl.signal,
      });
      if (!resp.ok) throw new Error(`Hugging Face Space ${cfg.space} queue stream failed — HTTP ${resp.status}: ${(await resp.text()).slice(0, 300)}`);
      sseText = await resp.text();
    } catch (e) {
      if (e.name === 'AbortError') throw new Error(`Hugging Face Space ${cfg.space} generation timed out after ~${Math.round(HF_TIMEOUT_MS / 60000)} minutes in the ZeroGPU queue`);
      throw new Error(`Hugging Face Space ${cfg.space} queue stream failed: ${e.message}`);
    } finally { clearTimeout(timer); }
  }
  const { outputs, errorMsg, lastMsg, lastLog } = hfParseQueueStream(sseText);
  if (lastLog) job.hfLog = lastLog;
  if (errorMsg) throw new Error(`Hugging Face Space ${cfg.space} error: ${errorMsg}`);
  const file = hfExtractFileData(outputs);
  if (!file) {
    throw new Error(`Hugging Face Space ${cfg.space} finished without a video file (last queue msg: ${lastMsg || 'none'}; raw stream tail: ${sseText.slice(-300).replace(/\s+/g, ' ')})`);
  }
  // 3) Download the generated file (shared with the call flow).
  return hfDownloadFile(job, cfg, apiBase, file, token);
}
async function runHfVideo(job) {
  const token = process.env.HF_TOKEN;
  if (!token) throw new Error('provider key not configured: HF_TOKEN');
  const entry = MODEL_CATALOG.find(m => m.id === job.modelId);
  const pickedId = (entry && entry.provider === 'huggingface' && HF_SPACES[entry.id]) ? entry.id : HF_DEFAULT_MODEL_ID;
  job.hfRequestedModel = pickedId;
  // v1.6 order: the model the user PICKED runs first; the other wired
  // Spaces follow as fallbacks in canonical order — LTX (best quality),
  // AnimateDiff Saver (cheapest quota), Wan (image-to-video only — its
  // generate_video raises "Please upload an input image." for a null
  // image per its own app.py, so in T2V it is expected to error; kept
  // last). Every attempt's real error is recorded in job.hfErrors.
  // (History: v1.4 tried Wan first, so Wan always errored and every
  // output silently came from LTX at a fixed 2s = 1.9s; v1.5 made LTX
  // unconditionally first, ignoring the picked model.)
  // v1.7: LTX-2-3 leads the fallback order (best quality + audio, flat
  // 75 GPU-s). The CogVideoX Spaces are deliberately NOT in this list —
  // at 240/300 flat GPU-seconds they run ONLY when the user picks them,
  // never as an automatic fallback.
  const canonical = ['hf-ltx-2-3', 'hf-ltx-video', 'hf-animatediff-saver', 'hf-wan2-1-fast'];
  const order = [pickedId, ...canonical.filter(id => id !== pickedId)];
  let lastErr = null, attempts = 0, firstTriedSpace = null;
  for (const id of order) {
    const cfg = HF_SPACES[id];
    attempts++;
    if (!firstTriedSpace) firstTriedSpace = cfg.space;
    try {
      const out = cfg.protocol === 'call' ? await hfCallSpaceViaCall(job, cfg, token) : await hfCallSpace(job, cfg, token);
      const meta = await probe(out);
      job.hasAudio = !!meta.hasAudio; // HF video models are usually silent — verified per file, never assumed
      job.engine = 'huggingface';
      job.providerModel = (MODEL_CATALOG.find(m => m.id === id) || {}).name || cfg.space;
      job.hfSpace = cfg.space;
      if (attempts > 1) job.hfFallbackFrom = firstTriedSpace;
      return out;
    } catch (e) {
      lastErr = e;
      job.providerError = String(e.message || e).slice(0, 600);
      (job.hfErrors = job.hfErrors || []).push({ space: cfg.space, error: String(e.message || e).slice(0, 400) });
      // FAIL FAST on quota errors (v1.6.1): a ZeroGPU runs-limit / quota
      // error applies to the whole account, so trying the other Spaces
      // would only burn more of the user's limited daily runs. Stop here
      // and surface the quota message directly.
      if (/zerogpu (runs limit|quota)|exceeded your (free )?zerogpu/i.test(String(e.message || e))) {
        job.hfQuotaError = true;
        throw new Error('Hugging Face ki free quota (ZeroGPU limit) khatam ho gayi hai — aaj aur AI videos nahi ban sakengi, quota kal reset hogi. Upstream: ' + String(e.message || e).slice(0, 300));
      }
      // Fall through to the fallback Space; the real errors stay on the job.
    }
  }
  if (job.hfErrors && job.hfErrors.length > 1) {
    throw new Error('Hugging Face generation failed on all wired Spaces — ' + job.hfErrors.map(e => '(' + e.space + '): ' + e.error).join(' | '));
  }
  throw lastErr || new Error('Hugging Face generation failed on all wired Spaces');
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

// ---------------- Guaranteed length: ping-pong extension (v1.5) --------
// Free provider clips are SHORT and hard-capped by the Spaces themselves
// (LTX max ~8.5s native, Wan max ~3.4s, Agnes clamps to 4–12s) while the
// app lets the user pick 3/5/10/15/30s. So after a provider download, if
// the REAL probed duration is < ~85% of the requested duration, the clip
// is extended in-app to (approximately) the requested duration with a
// ping-pong (forward + reverse) loop — seamless for short AI clips —
// re-encoded at the job's ratio/resolution with the local engine's codec
// settings (libx264 veryfast crf 21, 30fps, yuv420p). Audio, when the
// provider file actually has a stream, is ping-pong-looped the same way
// (areverse + concat, then stream_loop); silent clips stay silent —
// hasAudio is re-probed from the final file, never assumed. The job is
// labelled honestly: extended:"pingpong-loop", providerDurationSec:<real
// provider seconds>, finalDurationSec:<probed final seconds>.
async function extendWithPingPong(job, srcPath, targetSecs) {
  const [W, H] = RATIOS[job.ratio] || RATIOS['9:16'];
  const meta = await probe(srcPath);
  const hasAudio = !!meta.hasAudio;
  const ppPath = path.join(TMP, `pp-${job.id}.mp4`);
  const vchain = `scale=${W}:${H}:force_original_aspect_ratio=increase,crop=${W}:${H},fps=30,setsar=1`;
  if (hasAudio) {
    await run('ffmpeg', ['-y', '-i', srcPath, '-filter_complex',
      `[0:v]${vchain},split[a][b];[b]reverse[br];[a][br]concat=n=2:v=1:a=0,format=yuv420p[v];[0:a]aresample=44100,asplit[x][y];[y]areverse[ry];[x][ry]concat=n=2:v=0:a=1[au]`,
      '-map', '[v]', '-map', '[au]', '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '21', '-c:a', 'aac', '-b:a', '128k', ppPath]);
  } else {
    await run('ffmpeg', ['-y', '-i', srcPath, '-filter_complex',
      `[0:v]${vchain},split[a][b];[b]reverse[br];[a][br]concat=n=2:v=1:a=0,format=yuv420p[v]`,
      '-map', '[v]', '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '21', ppPath]);
  }
  const outPath = path.join(OUTPUTS, `higgs-${job.id}.mp4`);
  const args = ['-y', '-stream_loop', '-1', '-i', ppPath, '-t', String(targetSecs),
    '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '21', '-movflags', '+faststart'];
  if (hasAudio) args.push('-c:a', 'aac', '-b:a', '128k');
  args.push(outPath);
  await run('ffmpeg', args);
  try { fs.unlinkSync(ppPath); } catch {}
  return outPath;
}
async function maybeExtendToRequestedDuration(job, srcPath) {
  const target = parseInt(job.duration, 10) || 0;
  if (!target) return srcPath;
  const meta = await probe(srcPath);
  const real = meta.duration || 0;
  if (!real) return srcPath;
  job.providerDurationSec = Math.round(real * 10) / 10;
  if (real >= target - 0.5) return srcPath; // provider delivered (nearly) the asked length — untouched
  const outPath = await extendWithPingPong(job, srcPath, target);
  const fin = await probe(outPath);
  job.extended = 'pingpong-loop';
  job.finalDurationSec = Math.round((fin.duration || 0) * 10) / 10;
  job.hasAudio = !!fin.hasAudio;
  if (outPath !== srcPath) { try { fs.unlinkSync(srcPath); } catch {} }
  return outPath;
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
    else if (job.mode === 'ai-video-free') out = await runAgnesVideo(job, payload);
    else if (job.mode === 'ai-video-hf') out = await runHfVideo(job);
    else if (job.mode === 'ai-img2video') out = await runAiImg2Video(job);
    else if (job.mode === 'merge') out = await runMerge(job, payload.inputPaths);
    else throw new Error('Unknown mode: ' + job.mode);
    // Guaranteed length (v1.5): provider clips (HF / Agnes) that come back
    // shorter than ~85% of the requested duration are extended to the
    // requested length with a ping-pong loop. A failure here must NOT kill
    // an otherwise-good generation — keep the original clip and record why.
    if (job.mode === 'ai-video-hf' || job.mode === 'ai-video-free') {
      try { out = await maybeExtendToRequestedDuration(job, out); }
      catch (e) { job.extendedError = String(e.message || e).slice(0, 300); }
    }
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
  const mode = ['text-to-video', 'image-to-video', 'text-to-image', 'merge', 'ai-image', 'ai-video', 'ai-video-free', 'ai-video-hf', 'ai-img2video'].includes(f.mode) ? f.mode : 'text-to-video';
  const ratio = RATIOS[f.ratio] ? f.ratio : (RATIOS[f.aspect] ? f.aspect : '9:16');
  let duration = parseInt(f.duration, 10);
  if (!DURATIONS.includes(duration)) duration = 5;
  if (mode === 'image-to-video' || mode === 'ai-img2video') duration = Math.min(duration, I2V_MAX);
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
    modelId: modelEntry ? modelEntry.id : (mode === 'ai-image' ? 'pollinations-flux' : (mode === 'ai-video' ? 'pollinations-wan-fast' : (mode === 'ai-video-free' ? AGNES_DEFAULT_MODEL_ID : (mode === 'ai-video-hf' ? HF_DEFAULT_MODEL_ID : null)))),
    seed: Number.isInteger(seedRaw) && seedRaw >= 0 ? seedRaw : null,
  };
}
// Shared job creation for /api/generate and /api/provider/generate.
// Returns {job} or {error, code} when a requested catalog model cannot run.
function createAiJob(fields) {
  const params = sanitizeParams(fields);
  // Agnes routing: picking an Agnes catalog model (any mode) means ai-video-free.
  const picked = MODEL_CATALOG.find(m => m.id === params.modelId);
  if (picked && picked.provider === 'agnes') params.mode = 'ai-video-free';
  if (params.mode === 'ai-video-free') {
    if (!KEYS.agnes) {
      return { error: 'provider key not configured: AGNES_API_KEY — Agnes AI video (free promo) needs the free Agnes account key set on the server (free signup at platform.agnes-ai.com, no card). Free options without a key: Pollinations images + the local FFmpeg engine.', code: 501 };
    }
    if (!picked || picked.provider !== 'agnes') params.modelId = AGNES_DEFAULT_MODEL_ID;
  }
  // Hugging Face routing: picking an HF catalog model (any mode) means ai-video-hf.
  if (picked && picked.provider === 'huggingface') params.mode = 'ai-video-hf';
  // Combo routing (v1.8): the Lagbhag-Unlimited model means ai-img2video.
  if (picked && picked.provider === 'combo') params.mode = 'ai-img2video';
  if (params.mode === 'ai-video-hf') {
    if (!KEYS.hf) {
      return { error: 'provider key not configured: HF_TOKEN — Hugging Face video (free, your own ZeroGPU quota) needs your free Hugging Face account token set on the server (free signup at huggingface.co, no card; token at huggingface.co/settings/tokens). Free options without a token: Pollinations images + the local FFmpeg engine.', code: 501 };
    }
    if (!picked || picked.provider !== 'huggingface') params.modelId = HF_DEFAULT_MODEL_ID;
  }
  if ((params.mode === 'ai-image' || params.mode === 'ai-video') && params.modelId) {
    const entry = MODEL_CATALOG.find(m => m.id === params.modelId);
    if (entry && entry.provider !== 'pollinations' && !modelAvailable(entry)) {
      return { error: `Model "${entry.name}" needs ${entry.key || 'a provider key'} — set it on the server to enable this model. Free option: Pollinations (no key).`, code: 501 };
    }
    if (entry && entry.provider !== 'pollinations' && entry.provider !== 'agnes' && modelAvailable(entry)) {
      return { error: `Provider key detected for "${entry.name}" but the live ${entry.provider} call is not wired in v1.6. Wired today: Pollinations free models, Agnes free-promo video (mode "ai-video-free"), Hugging Face free video on your own ZeroGPU quota (mode "ai-video-hf") + the local engine.`, code: 501 };
    }
    if (entry && entry.provider === 'pollinations' && !entry.free && !entry.attempt) {
      return { error: `Model "${entry.name}" is not anonymous-free: ${entry.note}`, code: 501 };
    }
  }
  const id = crypto.randomBytes(6).toString('hex');
  const engine = params.mode === 'ai-image' ? 'pollinations' : (params.mode === 'ai-video' ? 'pollinations-attempt' : (params.mode === 'ai-video-free' ? 'agnes' : (params.mode === 'ai-video-hf' ? 'huggingface' : (params.mode === 'ai-img2video' ? 'pollinations+camera' : 'local-ffmpeg'))));
  const job = { id, status: 'queued', createdAt: new Date().toISOString(), engine, ...params, output: null, error: null };
  jobs.set(id, job);
  return { job };
}

// ---------------- HTTP ----------------
function json(res, code, obj) { const b = JSON.stringify(obj); res.writeHead(code, { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(b) }); res.end(b); }
const MODES = ['text-to-video', 'image-to-video', 'text-to-image', 'merge', 'ai-image', 'ai-video', 'ai-video-free', 'ai-video-hf', 'ai-img2video'];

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
          gemini: KEYS.gemini, runware: KEYS.runware, muapi: KEYS.muapi, agnes: KEYS.agnes, huggingface: KEYS.hf,
        },
        freeVideoHF: { provider: 'huggingface', keyConfigured: KEYS.hf, models: ['Lightricks/LTX-2-3', 'Lightricks/ltx-video-distilled', 'ByteDance/AnimateDiff-Lightning', 'zai-org/CogVideoX-2B-Space', 'zai-org/CogVideoX-5B-Space', 'multimodalart/wan2-1-fast'], defaultModel: 'Lightricks/LTX-2-3',
          note: 'FREE — real AI text-to-video via Hugging Face ZeroGPU Spaces, authenticated with the user\'s own free HF account token (HF_TOKEN) so it uses HIS daily ZeroGPU quota (anonymous shared-IP quota was exhausted). The free daily quota is LIMITED (~300 GPU-seconds/day): LTX-2.3 (v1.7, modelId hf-ltx-2-3) is the best option — up to 1536x1024, 1-10s, WITH generated audio, flat 75 GPU-seconds via the Gradio 6 call protocol; CogVideoX-2B/5B are wired picked-only (flat 240/300 GPU-s, 720x480, ~6s, silent). LTX Video Distilled is the older quality option (duration scales with the request, native ceiling ~8.5s) but quota-hungry — its Space requests 60–75 GPU-seconds at size xlarge (billed ~2x; one 10s request was live-observed costing 150 GPU-seconds). The AnimateDiff Lightning SAVER (modelId "hf-animatediff-saver") requests no explicit GPU duration/size in its app.py — the cheapest allocation class — so it costs much less quota per video and allows MORE videos per day, at lighter SD1.5-era quality (512x512, ~1.6s native clip). The Wan 2.1 Space is image-to-video only (its generate_video requires an input image — verified from its app.py) so it is only a fallback attempt. The model the user picks runs first; the others are fallbacks with real errors recorded. Any provider clip shorter than the requested duration is auto-extended to that length in-app with a ping-pong (forward+reverse) loop and labelled extended:"pingpong-loop" with providerDurationSec kept honest. Generation can take minutes in the ZeroGPU queue; videos are usually silent (no audio). Mode: "ai-video-hf".' },
        freeVideo: { provider: 'agnes', keyConfigured: KEYS.agnes, models: ['agnes-video-2.5-flash', 'agnes-video-2.5', 'agnes-video-v2.0'], defaultModel: 'agnes-video-2.5-flash',
          note: 'FREE PROMO (limited-time, listed $0/second) — needs the free Agnes account key (AGNES_API_KEY) configured on the server. Default model agnes-video-2.5-flash; clips 4–12 seconds at 720P. Text-to-video + image-to-video (public image URL only) with automatic AAC audio. If the returned clip is shorter than the requested duration, the app auto-extends it to that length with a ping-pong (forward+reverse) loop (audio looped too) and labels it extended:"pingpong-loop". Mode: "ai-video-free". agnes-video-v2.0 was temporarily unavailable upstream on Dec 3, 2026 — use Flash.' },
        models: MODEL_CATALOG.length, freeModels: FREE_MODELS.length, freeModelIds: FREE_MODELS.map(m => m.id),
        modes: MODES, themes: Object.keys(THEMES), cameraPresets: CAMERA_IDS.length, cameras: CAMERA_IDS,
        vfx: VFX_IDS, durations: DURATIONS, ratios: Object.keys(RATIOS), font: FONT ? path.basename(FONT) : 'default' });
    }
    if (url.pathname === '/api/models' && req.method === 'GET') {
      return json(res, 200, { models: publicCatalog(), total: MODEL_CATALOG.length, freeModels: FREE_MODELS.length });
    }
    if (url.pathname === '/api/provider/generate' && req.method === 'POST') {
      const body = await readJsonBody(req).catch(() => ({}));
      // Wired provider paths: Pollinations ai-image / ai-video, Agnes ai-video-free, Hugging Face ai-video-hf.
      if (body.mode === 'ai-image' || body.mode === 'ai-video' || body.mode === 'ai-video-free' || body.mode === 'ai-video-hf' || body.modelId || body.model) {
        const r = createAiJob(body);
        if (r.error) return json(res, r.code || 501, { error: r.error });
        // Image input for Agnes image-to-video: public URL, or base64 saved locally.
        const payload = {};
        if (body.imageUrl || body.image_url) payload.imageUrl = String(body.imageUrl || body.image_url);
        if (body.imageBase64) {
          const id0 = crypto.randomBytes(6).toString('hex');
          const m = String(body.imageBase64).match(/^data:image\/(\w+);base64,(.+)$/s);
          const ext = m ? (m[1] === 'jpeg' ? 'jpg' : m[1]) : 'jpg';
          const p = path.join(UPLOADS, id0 + '.' + ext);
          fs.writeFileSync(p, Buffer.from(m ? m[2] : body.imageBase64, 'base64'));
          payload.inputPath = p;
        }
        executeJob(r.job, payload);
        return json(res, 202, { jobId: r.job.id, status: r.job.status, mode: r.job.mode, engine: r.job.engine });
      }
      if (!PROVIDER && !KEYS.hf) return json(res, 501, { error: 'provider key not configured', detail: 'For paid/key models set GEMINI_API_KEY, RUNWARE_API_KEY or MUAPI_API_KEY on the server; for FREE PROMO video set AGNES_API_KEY (free Agnes account); for FREE Hugging Face video on your own ZeroGPU quota set HF_TOKEN (free HF account). FREE generation with no key at all: use mode "ai-image" (Pollinations) here, or the local FFmpeg engine via /api/generate.' });
      return json(res, 501, { error: 'provider integration stub', detail: `Provider key detected (${PROVIDER_NAME || 'HF_TOKEN'}) but that provider's live call is not wired in v1.6. Wired today: Pollinations free models (mode "ai-image"/"ai-video"), Agnes free-promo video (mode "ai-video-free"), Hugging Face free video (mode "ai-video-hf") + the local engine via /api/generate.` });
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
      if (params.mode === 'ai-image' || params.mode === 'ai-video' || params.mode === 'ai-video-free' || params.mode === 'ai-video-hf') {
        const r = createAiJob(fields);
        if (r.error) return json(res, r.code || 501, { error: r.error });
        // Pass an uploaded/base64 image through for Agnes image-to-video.
        const payload = {};
        if (fields.imageUrl || fields.image_url) payload.imageUrl = String(fields.imageUrl || fields.image_url);
        const f0 = files.find(x => x.field === 'image') || files[0];
        if (f0) {
          let p = f0.savedPath;
          if (!p) { const ext = (path.extname(f0.filename) || '.jpg').toLowerCase(); p = path.join(UPLOADS, r.job.id + ext); fs.writeFileSync(p, f0.data); }
          payload.inputPath = p;
        }
        executeJob(r.job, payload);
        return json(res, 202, { jobId: r.job.id, status: r.job.status, mode: r.job.mode, engine: r.job.engine });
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
      const type = ext === '.mp4' ? 'video/mp4' : ext === '.webm' ? 'video/webm' : ext === '.png' ? 'image/png' : 'image/jpeg';
      res.writeHead(200, { 'Content-Type': type, 'Content-Disposition': `attachment; filename="${path.basename(fp)}"`, 'Content-Length': fs.statSync(fp).size });
      return fs.createReadStream(fp).pipe(res);
    }
    return json(res, 404, { error: 'Not found' });
  } catch (e) { return json(res, 500, { error: String(e.message || e) }); }
});
server.listen(PORT, () => console.log(`A4 Higgs Studio v${VERSION} listening on ${PORT} (ffmpeg=${FFMPEG_OK}, provider=${PROVIDER}, font=${FONT})`));
