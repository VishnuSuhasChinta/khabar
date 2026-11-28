// Khabar server. No dependencies: `node server.js` and open http://localhost:8080
// With no keys it runs in demo mode (browser speech recognition + keyword rules).
import http from 'node:http';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';

const ROOT = path.dirname(fileURLToPath(import.meta.url));

// Load .env if present (optional, never required).
try {
  for (const line of fs.readFileSync(path.join(ROOT, '.env'), 'utf8').split(/\r?\n/)) {
    const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*?)\s*$/);
    if (m && !line.trim().startsWith('#') && !(m[1] in process.env)) process.env[m[1]] = m[2].replace(/^["']|["']$/g, '');
  }
} catch {}

const store = await import('./lib/store.js');
const { config, transcribe, writeNoteWithAI, parseStayWithAI } = await import('./lib/ai.js');
const { extractWithRules, parseStayWithRules } = await import('./lib/rules.js');
const { guardItems } = await import('./lib/safety.js');
const { answerQuestion } = await import('./lib/ask.js');

const PORT = Number(process.env.PORT || 8080);
const PUBLIC = path.join(ROOT, 'public');
const MAX_AUDIO = 25 * 1024 * 1024;

await store.init();

const MIME = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8',
  '.json': 'application/json', '.svg': 'image/svg+xml', '.png': 'image/png', '.webmanifest': 'application/manifest+json',
  '.webm': 'audio/webm', '.ogg': 'audio/ogg', '.m4a': 'audio/mp4', '.wav': 'audio/wav',
};

function send(res, status, data) {
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
  res.end(JSON.stringify(data));
}

async function readBody(req, limit) {
  const chunks = [];
  let size = 0;
  for await (const c of req) {
    size += c.length;
    if (size > limit) throw Object.assign(new Error('too large'), { status: 413 });
    chunks.push(c);
  }
  return Buffer.concat(chunks);
}

async function readJSON(req) {
  const buf = await readBody(req, 1024 * 1024);
  try { return JSON.parse(buf.toString('utf8') || '{}'); } catch { throw Object.assign(new Error('bad json'), { status: 400 }); }
}

async function serveFile(res, filePath, req) {
  try {
    const stat = await fsp.stat(filePath);
    if (!stat.isFile()) throw new Error('not file');
    const type = MIME[path.extname(filePath)] || 'application/octet-stream';
    const range = req.headers.range?.match(/bytes=(\d*)-(\d*)/);
    if (range && type.startsWith('audio/')) {
      const start = range[1] ? Number(range[1]) : 0;
      const end = range[2] ? Math.min(Number(range[2]), stat.size - 1) : stat.size - 1;
      res.writeHead(206, { 'Content-Type': type, 'Content-Range': `bytes ${start}-${end}/${stat.size}`, 'Accept-Ranges': 'bytes', 'Content-Length': end - start + 1 });
      fs.createReadStream(filePath, { start, end }).pipe(res);
      return;
    }
    res.writeHead(200, { 'Content-Type': type, 'Content-Length': stat.size, 'Accept-Ranges': 'bytes', 'Cache-Control': type.startsWith('audio/') ? 'private, max-age=31536000' : 'no-cache' });
    fs.createReadStream(filePath).pipe(res);
  } catch {
    send(res, 404, { error: 'not found' });
  }
}

// Turn uploaded audio + any browser transcript into segments with ids.
async function buildSegments(entryId, { audio = [], clientSegments = [] }) {
  const segments = [];
  const warnings = [];
  let language = null;
  let via = 'browser';
  if (config.live && audio.length) {
    via = 'sarvam';
    for (const a of audio) {
      try {
        const buf = await fsp.readFile(path.join(store.AUDIO, a.id));
        const out = await transcribe(buf, a.mime);
        language = language || out.language;
        for (const s of out.segments) segments.push({ ...s, audioId: a.id });
      } catch (err) {
        console.warn('[stt]', err.message);
        warnings.push('Some audio could not be turned into text. The recording is saved; please listen to it.');
      }
    }
    if (!segments.length && clientSegments.length) via = 'browser';
  }
  if (!segments.length) {
    for (const s of clientSegments) {
      const text = String(s.text || '').trim();
      if (!text) continue;
      const audioId = s.audioId && store.AUDIO_ID_RE.test(s.audioId) ? s.audioId : audio[0]?.id || null;
      segments.push({ text: text.slice(0, 2000), start: Number.isFinite(s.start) ? s.start : null, end: Number.isFinite(s.end) ? s.end : null, audioId });
    }
  }
  return { segments: segments.map((s, i) => ({ id: `S${i + 1}`, ...s })), warnings, language, via };
}

async function handleEntry(req, res, code) {
  const stay = await store.readStay(code);
  if (!stay) return send(res, 404, { error: 'No stay with this code' });
  const body = await readJSON(req);
  const { stay: updated, entryId } = await processEntry(code, body);
  send(res, 200, { stay: store.view(updated), entryId });
}

async function processEntry(code, body) {
  const kind = ['doctor', 'retell', 'handover'].includes(body.kind) ? body.kind : 'retell';
  const lang = ['en', 'te', 'hi'].includes(body.lang) ? body.lang : 'en';
  const audio = (body.audio || []).filter((a) => store.AUDIO_ID_RE.test(a.id)).map((a) => ({ id: a.id, mime: String(a.mime || 'audio/webm') }));
  const entryId = 'e' + crypto.randomBytes(4).toString('hex');
  const { segments, warnings, language, via } = await buildSegments(entryId, { audio, clientSegments: body.segments || [] });

  let raw;
  let noteVia = 'rules';
  if (segments.length && config.llmLive) {
    try {
      raw = await writeNoteWithAI(segments, { lang, kind });
      noteVia = 'ai';
    } catch (err) {
      console.warn('[note] AI failed, using rules:', err.message);
      warnings.push('The AI note step failed, so these lines are the exact words, sorted by keyword.');
    }
  }
  if (!raw) raw = extractWithRules(segments, { kind });
  const { items, dropped } = guardItems(raw.items, segments, { idPrefix: `${entryId}-i` });
  const unclear = (raw.unclear || []).filter((u) => u.text).map((u) => ({ text: u.text, segmentIds: (u.segmentIds || []).filter((id) => segments.some((s) => s.id === id)) }));
  if (!segments.length) warnings.push('Nothing was heard. The recording is saved if there was one.');

  const entry = {
    id: entryId,
    clientId: String(body.clientId || '').slice(0, 64) || undefined,
    kind,
    member: String(body.member || 'Family').slice(0, 40),
    createdAt: body.recordedAt && !Number.isNaN(Date.parse(body.recordedAt)) ? new Date(body.recordedAt).toISOString() : new Date().toISOString(),
    consent: kind === 'doctor' ? Boolean(body.consent) : undefined,
    language,
    via: { speech: via, note: noteVia },
    audio,
    segments,
    items,
    unclear,
    dropped,
    warnings,
  };
  const updated = await store.addEntry(code, entry);
  return { stay: updated, entryId: updated.entries.find((e) => e.clientId && e.clientId === entry.clientId)?.id || entryId };
}

// A ready-made stay so anyone can try Khabar without a microphone.
async function createSample(member = 'You') {
  const stay = await store.createStay({ patient: 'Lakshmi Devi (Nanna-amma)', hospital: 'City General Hospital, Hyderabad', ward: 'Ward 4B', bed: '12', member, sample: true });
  const h = (hoursAgo) => new Date(Date.now() - hoursAgo * 3600_000).toISOString();
  const seg = (texts) => texts.map((text) => ({ text }));
  const entries = [
    { kind: 'doctor', member: 'Ravi', recordedAt: h(26), consent: true, segments: seg([
      'Sugar levels konchem ekkuva unnayi, so insulin 8 units before breakfast and dinner istham.',
      'Repu morning 9 baje CT scan undi, raatri 10 tarvata emi tinakudadu, neellu kuda vaddu.',
      'Fever 101 kanna ekkuva aithe ventane nurse ki cheppandi.',
      'Konchem walking cheyinchandi, corridor lo two times.',
    ]) },
    { kind: 'retell', member: 'Amma', recordedAt: h(20), segments: seg([
      'Doctor garu insulin 6 units dinner mundu ani cheppinattu gurtu.',
      'Saline 6 gantala varaku untundi.',
    ]) },
    { kind: 'handover', member: 'Ravi', recordedAt: h(14), segments: seg([
      'Nanna-amma ki dinner 8 gantalaki ayyindi. CT kosam 10 tarvata emi ivvaledu.',
      'Morning nurse ki BP chart chupinchandi.',
    ]) },
    { kind: 'doctor', member: 'Priya', recordedAt: h(3), consent: true, segments: seg([
      'CT scan normal hai. Report ki copy shaam 5 baje tak counter pe milegi.',
      'Dolo 650 tablet subah aur raat, khane ke baad.',
      'Agar saans phoolne lage to turant nurse ko bulana.',
      'Kal subah discharge ke baare mein decide karenge.',
    ]) },
  ];
  for (const e of entries) await processEntry(stay.code, { ...e, lang: 'en', clientId: crypto.randomUUID() });
  return { code: stay.code, seenAt: h(17) };
}

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, 'http://localhost');
  const p = url.pathname;
  try {
    if (p === '/api/config' && req.method === 'GET') {
      return send(res, 200, { live: config.live, llm: config.llmLive, sttModel: config.live ? config.sttModel : null, chunkSeconds: 25 });
    }
    if (p === '/healthz') return send(res, 200, { ok: true });

    if (p === '/api/audio' && req.method === 'POST') {
      const mime = String(req.headers['content-type'] || 'audio/webm');
      if (!mime.startsWith('audio/') && !mime.startsWith('video/webm')) return send(res, 415, { error: 'audio only' });
      const buf = await readBody(req, MAX_AUDIO);
      if (!buf.length) return send(res, 400, { error: 'empty audio' });
      const id = store.newAudioId(mime);
      await fsp.writeFile(path.join(store.AUDIO, id), buf);
      return send(res, 200, { id, mime });
    }

    if (p === '/api/transcribe' && req.method === 'POST') {
      // Short clips: a question, or the stay details. Live mode only.
      if (!config.live) return send(res, 409, { error: 'demo mode: use browser speech' });
      const mime = String(req.headers['content-type'] || 'audio/webm');
      const buf = await readBody(req, MAX_AUDIO);
      const out = await transcribe(buf, mime);
      return send(res, 200, { transcript: out.transcript, language: out.language });
    }

    if (p === '/api/parse-stay' && req.method === 'POST') {
      const { transcript = '' } = await readJSON(req);
      let fields = parseStayWithRules(transcript);
      if (config.llmLive && transcript.trim()) {
        try {
          const ai = await parseStayWithAI(transcript);
          fields = Object.fromEntries(Object.keys(fields).map((k) => [k, String(ai[k] || fields[k] || '')]));
        } catch (err) { console.warn('[parse-stay]', err.message); }
      }
      return send(res, 200, fields);
    }

    if (p === '/api/sample' && req.method === 'POST') {
      const { member } = await readJSON(req);
      return send(res, 200, await createSample(member));
    }

    if (p === '/api/stays' && req.method === 'POST') {
      const body = await readJSON(req);
      if (!String(body.patient || '').trim()) return send(res, 400, { error: 'Patient name is needed' });
      const stay = await store.createStay(body);
      return send(res, 200, store.view(stay));
    }

    let m = p.match(/^\/api\/stays\/(\d{6})$/);
    if (m && req.method === 'GET') {
      const stay = await store.readStay(m[1]);
      return stay ? send(res, 200, store.view(stay)) : send(res, 404, { error: 'No stay with this code' });
    }
    m = p.match(/^\/api\/stays\/(\d{6})\/entries$/);
    if (m && req.method === 'POST') return await handleEntry(req, res, m[1]);

    m = p.match(/^\/api\/stays\/(\d{6})\/ask$/);
    if (m && req.method === 'POST') {
      const stay = await store.readStay(m[1]);
      if (!stay) return send(res, 404, { error: 'No stay with this code' });
      const { question = '' } = await readJSON(req);
      if (!question.trim()) return send(res, 400, { error: 'empty question' });
      const out = await answerQuestion(String(question).slice(0, 500), store.allItems(stay));
      return send(res, 200, out);
    }

    m = p.match(/^\/audio\/([^/]+)$/);
    if (m && req.method === 'GET') {
      if (!store.AUDIO_ID_RE.test(m[1])) return send(res, 404, { error: 'not found' });
      return serveFile(res, path.join(store.AUDIO, m[1]), req);
    }

    if (req.method === 'GET') {
      const rel = p === '/' || p.startsWith('/s/') || p === '/join' || p === '/start' ? '/index.html' : p;
      const fp = path.normalize(path.join(PUBLIC, decodeURIComponent(rel)));
      if (!fp.startsWith(PUBLIC + path.sep)) return send(res, 404, { error: 'not found' });
      return serveFile(res, fp, req);
    }
    send(res, 405, { error: 'method not allowed' });
  } catch (err) {
    console.error(err);
    send(res, err.status || 500, { error: err.status ? err.message : 'Something went wrong' });
  }
});

server.listen(PORT, () => {
  console.log(`Khabar on http://localhost:${PORT}  (${config.live ? `live: Sarvam ${config.sttModel}` : 'demo mode: no keys set'}${config.llmLive ? `, note step: ${config.llmModel}` : ', note step: keyword rules'})`);
});
