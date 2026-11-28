// Sarvam speech-to-text and the one AI step that writes the note.
// Everything here is optional: with no SARVAM_API_KEY the app runs in demo mode.

const SARVAM_BASE = process.env.SARVAM_BASE_URL || 'https://api.sarvam.ai';

export const config = {
  get sarvamKey() { return process.env.SARVAM_API_KEY || ''; },
  get sttModel() { return process.env.SARVAM_STT_MODEL || 'saaras:v3'; },
  get sttMode() { return process.env.SARVAM_STT_MODE || 'codemix'; },
  // The note step can use Sarvam's chat model or any OpenAI-compatible endpoint.
  get llmBase() { return process.env.LLM_BASE_URL || SARVAM_BASE + '/v1'; },
  get llmKey() { return process.env.LLM_API_KEY || process.env.SARVAM_API_KEY || ''; },
  get llmModel() { return process.env.LLM_MODEL || 'sarvam-105b'; },
  get live() { return Boolean(this.sarvamKey); },
  get llmLive() { return Boolean(this.llmKey); },
};

// ---------- Speech to text ----------

export async function transcribe(buf, mime = 'audio/webm') {
  if (!config.sarvamKey) throw new Error('No SARVAM_API_KEY');
  const fd = new FormData();
  const ext = mime.includes('ogg') ? 'ogg' : mime.includes('mp4') ? 'm4a' : mime.includes('wav') ? 'wav' : 'webm';
  fd.append('file', new Blob([buf], { type: mime.split(';')[0] }), `audio.${ext}`);
  fd.append('model', config.sttModel);
  fd.append('mode', config.sttMode);
  fd.append('language_code', 'unknown');
  fd.append('with_timestamps', 'true');
  const res = await fetch(`${SARVAM_BASE}/speech-to-text`, {
    method: 'POST',
    headers: { 'api-subscription-key': config.sarvamKey },
    body: fd,
    signal: AbortSignal.timeout(60_000),
  });
  const body = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(`Sarvam STT ${res.status}: ${body?.error?.message || JSON.stringify(body).slice(0, 200)}`);
  const ts = body.timestamps;
  const chunks = ts?.words || ts?.chunks;
  let segments;
  if (chunks?.length) {
    segments = chunks.map((text, i) => ({
      text: String(text).trim(),
      start: ts.start_time_seconds?.[i] ?? null,
      end: ts.end_time_seconds?.[i] ?? null,
    })).filter((s) => s.text);
  } else {
    segments = body.transcript ? [{ text: body.transcript.trim(), start: 0, end: null }] : [];
  }
  return { transcript: body.transcript || '', language: body.language_code || null, segments };
}

// ---------- Chat (JSON out) ----------

function parseJSONLoose(s) {
  if (!s) throw new Error('empty model reply');
  const cleaned = s.replace(/^```(?:json)?/m, '').replace(/```\s*$/m, '').trim();
  try { return JSON.parse(cleaned); } catch {}
  const start = cleaned.indexOf('{');
  const end = cleaned.lastIndexOf('}');
  if (start >= 0 && end > start) return JSON.parse(cleaned.slice(start, end + 1));
  throw new Error('model reply was not JSON');
}

export async function chatJSON(system, user) {
  if (!config.llmKey) throw new Error('No LLM key');
  const isSarvam = config.llmBase.includes('sarvam.ai');
  const payload = {
    model: config.llmModel,
    messages: [{ role: 'system', content: system }, { role: 'user', content: user }],
    temperature: 0.1,
    max_tokens: 4096,
    response_format: { type: 'json_object' },
  };
  if (isSarvam) payload.reasoning_effort = 'low';
  const headers = { 'Content-Type': 'application/json', Authorization: `Bearer ${config.llmKey}` };
  if (isSarvam) headers['api-subscription-key'] = config.llmKey;
  const res = await fetch(`${config.llmBase}/chat/completions`, {
    method: 'POST', headers, body: JSON.stringify(payload), signal: AbortSignal.timeout(90_000),
  });
  const body = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(`LLM ${res.status}: ${body?.error?.message || JSON.stringify(body).slice(0, 200)}`);
  return parseJSONLoose(body.choices?.[0]?.message?.content);
}

const LANG_NAME = { en: 'simple English', te: 'simple Telugu (Telugu script)', hi: 'simple Hindi (Devanagari script)' };

export const NOTE_PROMPT = (lang, kind) => `You are the note-writer inside Khabar, an app that keeps one shared note for a family looking after a relative in hospital.
You receive a transcript split into numbered segments (S1, S2, ...). ${kind === 'doctor'
  ? 'It is a recording of the doctor talking to the family at the bedside. Several people may speak.'
  : kind === 'handover'
    ? 'It is a relative leaving a message for the next relative who comes to the bed.'
    : 'It is a relative retelling, from memory, what the doctor told them.'}
Speech may mix Telugu, Hindi and English in one sentence.

STRICT RULES
1. Write down only what was said. Never add medical advice, explanations, diagnoses or reassurance.
2. Copy every number, dose, time, frequency and medicine name exactly as said, written as digits. Never calculate, convert, round or fill in a missing number.
3. If two statements disagree, write both as separate items. Never choose between them.
4. If a part is unclear or you are not sure what was said, put it in "unclear". Do not guess.
5. Every item must list the segment ids it came from in "segment_ids". No segment, no item.
6. Skip greetings, small talk and anything not useful to the next relative.
7. Write "text" in ${LANG_NAME[lang] || LANG_NAME.en}, one short line per item. Keep medicine and test names in English letters.

Item types:
- "instruction": what the family should do or not do (food, walking, positioning, etc.)
- "due": a test, scan, report, procedure, visit or discharge, with when it is due
- "watch": a warning sign to look out for and what to do if it happens
- "medicine": any medicine, drip or injection that was mentioned
${kind === 'handover' ? '- "handover": anything else the next relative should know\n' : ''}
Reply with JSON only:
{"items":[{"type":"due","text":"...","when":"time as said, or empty","segment_ids":["S2"]}],"unclear":[{"text":"what was unclear","segment_ids":["S3"]}]}`;

export async function writeNoteWithAI(segments, { lang = 'en', kind = 'doctor' } = {}) {
  const transcript = segments.map((s) => `${s.id}: ${s.text}`).join('\n');
  const out = await chatJSON(NOTE_PROMPT(lang, kind), transcript);
  const items = (out.items || []).map((i) => ({ ...i, segmentIds: i.segment_ids || i.segmentIds || [] }));
  const unclear = (out.unclear || []).map((u) => ({ text: String(u.text || ''), segmentIds: u.segment_ids || [] }));
  return { items, unclear };
}

export const ASK_PROMPT = `You answer a family member's question about their relative in hospital, using ONLY the family's saved notes below.
Rules:
- If the notes do not answer the question, set "found" to false. Do not guess.
- Never give medical advice or opinions. Never add anything not in the notes.
- Copy numbers and times exactly as in the notes.
- If notes disagree, say so and list both; never pick one.
- Answer in the same language and script the question was asked in, in one or two short sentences.
Reply with JSON only: {"found":true,"answer":"...","item_ids":["e3-i1"]}`;

export async function answerWithAI(question, items) {
  const notes = items.map((i) => `${i.id} [${i.type}] (${i.entryAt}, said by ${i.member || 'family'}): ${i.text}${i.when ? ` | when: ${i.when}` : ''}`).join('\n');
  return chatJSON(ASK_PROMPT, `NOTES:\n${notes || '(no notes yet)'}\n\nQUESTION: ${question}`);
}

export const STAY_PROMPT = `Extract hospital stay details from what a relative said (may mix Telugu, Hindi, English).
Reply with JSON only: {"patient":"","hospital":"","ward":"","bed":""}. Use empty strings for anything not said. Do not guess. Write names in English letters.`;

export async function parseStayWithAI(transcript) {
  return chatJSON(STAY_PROMPT, transcript);
}
