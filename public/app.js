// Khabar client. Plain JS, no build step.
import { T, LANGS } from './i18n.js';
import * as queue from './queue.js';

const $ = (sel, el = document) => el.querySelector(sel);
const app = $('#app');
const sheetRoot = $('#sheet-root');
const mount = (...nodes) => app.replaceChildren(...nodes.flat().filter((n) => n != null && n !== false));

const S = {
  config: { live: false, llm: false, chunkSeconds: 25 },
  lang: localStorage.getItem('khabar.lang') || 'en',
  member: localStorage.getItem('khabar.member') || '',
  stay: null,
  pending: 0,
};
const t = (key, vars) => T(S.lang, key, vars);

// ---------- helpers ----------
function h(tag, attrs = {}, ...kids) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs || {})) {
    if (v == null || v === false) continue;
    if (k === 'class') el.className = v;
    else if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
    else if (k === 'html') el.innerHTML = v;
    else el.setAttribute(k, v === true ? '' : v);
  }
  for (const kid of kids.flat()) if (kid != null && kid !== false) el.append(kid.nodeType ? kid : String(kid));
  return el;
}

function toast(msg, ms = 3200) {
  const el = $('#toast');
  el.textContent = msg;
  el.hidden = false;
  clearTimeout(toast.t);
  toast.t = setTimeout(() => (el.hidden = true), ms);
}

async function api(path, opts = {}) {
  const res = await fetch(path, {
    ...opts,
    headers: opts.body && !(opts.body instanceof Blob) ? { 'Content-Type': 'application/json', ...(opts.headers || {}) } : opts.headers,
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw Object.assign(new Error(data.error || `HTTP ${res.status}`), { status: res.status });
  return data;
}

const fmtTime = (iso) => {
  const d = new Date(iso);
  const today = new Date();
  const yest = new Date(Date.now() - 864e5);
  const time = d.toLocaleTimeString(LANGS[S.lang].locale, { hour: 'numeric', minute: '2-digit' });
  if (d.toDateString() === today.toDateString()) return `${t('today')} ${time}`;
  if (d.toDateString() === yest.toDateString()) return `${t('yesterday')} ${time}`;
  return d.toLocaleDateString(LANGS[S.lang].locale, { weekday: 'short', day: 'numeric', month: 'short' }) + ' ' + time;
};

const recent = () => JSON.parse(localStorage.getItem('khabar.stays') || '[]');
function remember(stay) {
  const list = recent().filter((s) => s.code !== stay.code);
  list.unshift({ code: stay.code, patient: stay.patient, hospital: stay.hospital });
  localStorage.setItem('khabar.stays', JSON.stringify(list.slice(0, 6)));
}
const seenKey = (code) => `khabar.seen.${code}`;
const getSeen = (code) => localStorage.getItem(seenKey(code));
const setSeen = (code, iso = new Date().toISOString()) => localStorage.setItem(seenKey(code), iso);

function setLang(l) {
  S.lang = l;
  localStorage.setItem('khabar.lang', l);
  document.documentElement.lang = LANGS[l].html;
  route();
}

function topbar() {
  return h('div', { class: 'topbar' },
    h('a', { class: 'logo', href: '#/' }, h('img', { src: '/icon.svg', alt: '' }), 'Khabar'),
    h('div', { class: 'lang', role: 'group', 'aria-label': 'Language' },
      Object.entries(LANGS).map(([k, v]) => h('button', { 'aria-pressed': String(S.lang === k), onclick: () => setLang(k) }, v.label))));
}

function nameField() {
  return h('div', { class: 'field' },
    h('label', { for: 'member' }, t('yourName')),
    h('input', { id: 'member', value: S.member, placeholder: t('yourNamePh'), autocomplete: 'given-name', oninput: (e) => { S.member = e.target.value.trim(); localStorage.setItem('khabar.member', S.member); } }));
}

// ---------- speech capture ----------
// Records audio (always) and, if the browser can, shows live text using the browser's
// own speech recognition. In live mode the server re-transcribes with Sarvam.
const SR = window.SpeechRecognition || window.webkitSpeechRecognition;

function pickMime() {
  const types = ['audio/webm;codecs=opus', 'audio/webm', 'audio/mp4', 'audio/ogg;codecs=opus'];
  return types.find((m) => window.MediaRecorder?.isTypeSupported?.(m)) || '';
}

class Capture {
  constructor({ onText, chunkSeconds = 0, recognize = true } = {}) {
    this.onText = onText || (() => {});
    this.chunkSeconds = chunkSeconds;
    this.recognize = recognize && !!SR;
    this.chunks = []; // {blob, mime, offset}
    this.segments = []; // {text, start, end}
    this.interim = '';
    this.running = false;
  }
  async start() {
    this.stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true } });
    this.mime = pickMime();
    this.t0 = performance.now();
    this.running = true;
    this._startRecorder();
    if (this.chunkSeconds) this.timer = setInterval(() => this._rotate(), this.chunkSeconds * 1000);
    if (this.recognize) this._startRecognition();
  }
  elapsed() { return (performance.now() - this.t0) / 1000; }
  _startRecorder() {
    const rec = new MediaRecorder(this.stream, this.mime ? { mimeType: this.mime } : undefined);
    const offset = this.elapsed();
    const parts = [];
    rec.ondataavailable = (e) => e.data.size && parts.push(e.data);
    this._done = new Promise((resolve) => {
      rec.onstop = () => {
        if (parts.length) this.chunks.push({ blob: new Blob(parts, { type: rec.mimeType || this.mime || 'audio/webm' }), mime: rec.mimeType || this.mime || 'audio/webm', offset });
        resolve();
      };
    });
    rec.start();
    this.rec = rec;
  }
  async _rotate() {
    if (!this.running) return;
    const done = this._done;
    this.rec.stop();
    await done;
    if (this.running) this._startRecorder();
  }
  _startRecognition() {
    const r = new SR();
    r.lang = LANGS[S.lang].speech;
    r.continuous = true;
    r.interimResults = true;
    let lastEnd = this.elapsed();
    r.onresult = (e) => {
      let interim = '';
      for (let i = e.resultIndex; i < e.results.length; i++) {
        const res = e.results[i];
        if (res.isFinal) {
          const now = this.elapsed();
          const text = res[0].transcript.trim();
          if (text) this.segments.push({ text, start: Math.max(0, lastEnd - 0.4), end: now + 0.3 });
          lastEnd = now;
        } else interim += res[0].transcript;
      }
      this.interim = interim;
      this.onText(this.segments.map((s) => s.text).join(' '), interim);
    };
    r.onerror = (e) => { if (e.error === 'not-allowed' || e.error === 'service-not-allowed') this.recognize = false; };
    r.onend = () => { if (this.running && this.recognize) { try { r.start(); } catch {} } };
    try { r.start(); } catch {}
    this.sr = r;
  }
  async stop() {
    this.running = false;
    clearInterval(this.timer);
    try { this.sr?.stop(); } catch {}
    if (this.interim.trim()) this.segments.push({ text: this.interim.trim(), start: null, end: this.elapsed() });
    if (this.rec && this.rec.state !== 'inactive') { const d = this._done; this.rec.stop(); await d; }
    this.stream?.getTracks().forEach((tr) => tr.stop());
    // Assign each browser segment to the audio chunk it falls in.
    const segs = this.segments.map((s) => {
      let idx = 0;
      this.chunks.forEach((c, i) => { if (s.end != null && s.end > c.offset + 0.5) idx = i; });
      const off = this.chunks[idx]?.offset || 0;
      return { text: s.text, audioIndex: idx, start: s.start == null ? null : Math.max(0, s.start - off), end: s.end == null ? null : s.end - off };
    });
    return { chunks: this.chunks, segments: segs, duration: this.elapsed() };
  }
  cancel() {
    this.running = false;
    clearInterval(this.timer);
    try { this.sr?.abort(); } catch {}
    try { this.rec?.stop(); } catch {}
    this.stream?.getTracks().forEach((tr) => tr.stop());
  }
}

// ---------- upload (with offline queue) ----------
async function uploadEntry(job) {
  const audio = [];
  for (const c of job.chunks) {
    const res = await fetch('/api/audio', { method: 'POST', headers: { 'Content-Type': c.mime.split(';')[0] }, body: c.blob });
    if (!res.ok) throw new Error('audio upload failed');
    audio.push(await res.json());
  }
  const segments = job.segments.map((s) => ({ text: s.text, start: s.start, end: s.end, audioId: audio[s.audioIndex]?.id || audio[0]?.id || null }));
  return api(`/api/stays/${job.code}/entries`, {
    method: 'POST',
    body: JSON.stringify({ clientId: job.clientId, kind: job.kind, member: job.member, lang: job.lang, consent: job.consent, recordedAt: job.recordedAt, audio, segments }),
  });
}

async function submitEntry(job) {
  job.clientId = job.clientId || crypto.randomUUID();
  job.recordedAt = job.recordedAt || new Date().toISOString();
  if (!navigator.onLine) {
    await queue.put(job);
    await refreshPending();
    return { queued: true };
  }
  try {
    return await uploadEntry(job);
  } catch (err) {
    if (err.status && err.status < 500) throw err;
    await queue.put(job);
    await refreshPending();
    return { queued: true };
  }
}

async function flushQueue() {
  if (!navigator.onLine || flushQueue.busy) return;
  flushQueue.busy = true;
  try {
    for (const job of await queue.all()) {
      try {
        await uploadEntry(job);
        await queue.remove(job.clientId);
        toast(t('uploadedLater'));
      } catch (err) {
        if (err.status === 404) await queue.remove(job.clientId);
        break;
      }
    }
  } finally {
    flushQueue.busy = false;
    await refreshPending();
    if (S.stay) loadStay(S.stay.code, { quiet: true });
  }
}
async function refreshPending() {
  S.pending = (await queue.all()).length;
  const b = $('#offline-banner');
  if (b) { b.hidden = !S.pending; b.textContent = t('pendingUploads', { n: S.pending }); }
}
window.addEventListener('online', flushQueue);
setInterval(flushQueue, 30_000);

// ---------- audio playback ----------
const player = new Audio();
let playingBtn = null;
let stopAt = null;
player.addEventListener('timeupdate', () => { if (stopAt != null && player.currentTime >= stopAt) stopPlayback(); });
player.addEventListener('ended', stopPlayback);
function stopPlayback() {
  player.pause();
  stopAt = null;
  if (playingBtn) { playingBtn.classList.remove('playing'); playingBtn.lastChild.textContent = t('play'); }
  playingBtn = null;
}
function clipFor(item) {
  const entry = S.stay.entries.find((e) => e.id === item.entryId);
  const segs = (entry?.segments || []).filter((s) => item.segmentIds.includes(s.id) && s.audioId);
  if (!segs.length) return null;
  const audioId = segs[0].audioId;
  const same = segs.filter((s) => s.audioId === audioId);
  const starts = same.map((s) => s.start).filter((x) => x != null);
  const ends = same.map((s) => s.end).filter((x) => x != null);
  return { src: `/audio/${audioId}`, start: starts.length ? Math.max(0, Math.min(...starts) - 0.3) : 0, end: ends.length ? Math.max(...ends) + 0.4 : null };
}
async function play(clip, btn) {
  if (playingBtn === btn) return stopPlayback();
  stopPlayback();
  playingBtn = btn;
  btn.classList.add('playing');
  btn.lastChild.textContent = t('stop');
  if (!player.src.endsWith(clip.src)) {
    player.src = clip.src;
    await new Promise((r) => { player.addEventListener('loadedmetadata', r, { once: true }); player.addEventListener('error', r, { once: true }); player.load(); });
  }
  try { player.currentTime = clip.start || 0; } catch {}
  stopAt = clip.end;
  player.play().catch(() => { stopPlayback(); toast(t('cantPlay')); });
}
function playButton(item) {
  const clip = clipFor(item);
  const btn = h('button', { class: 'iconbtn', disabled: !clip, title: clip ? t('playTitle') : t('noAudio'), 'aria-label': t('playTitle') }, '▶', h('span', {}, clip ? t('play') : t('noAudio')));
  if (clip) btn.addEventListener('click', () => play(clip, btn));
  return btn;
}

function speak(text) {
  if (!('speechSynthesis' in window)) return toast(t('noTTS'));
  speechSynthesis.cancel();
  const u = new SpeechSynthesisUtterance(text);
  u.lang = LANGS[S.lang].speech;
  speechSynthesis.speak(u);
}

// ---------- screens ----------
function viewHome() {
  const list = recent();
  mount(
    topbar(),
    h('div', { class: 'hero' },
      h('h1', {}, t('heroTitle')),
      h('p', {}, t('heroSub'))),
    h('div', { class: 'card stack' },
      nameField(),
      h('div', { class: 'choice' },
        h('a', { class: 'btn big block', href: '#/start' }, '🏥 ', t('startStay')),
        h('a', { class: 'btn ghost big block', href: '#/join' }, '🔢 ', t('joinStay')),
        h('button', { class: 'btn soft block', onclick: trySample }, '▶ ', t('trySample')))),
    list.length ? h('div', { class: 'card recent', style: 'margin-top:16px' },
      h('h2', {}, t('yourStays')),
      list.map((s) => h('a', { href: `#/s/${s.code}` }, h('span', {}, s.patient, h('br'), h('span', { class: 'muted small' }, s.hospital)), h('span', { class: 'muted' }, s.code, ' ›')))) : null,
    h('p', { class: 'muted small', style: 'margin-top:20px;text-align:center' }, t('safetyLine')),
    modeBanner(),
  );
}

function modeBanner() {
  return h('div', { class: 'banner demo' }, S.config.live
    ? t('liveMode', { model: S.config.sttModel || 'saaras' })
    : t('demoMode'));
}

async function trySample() {
  try {
    const { code, seenAt } = await api('/api/sample', { method: 'POST', body: JSON.stringify({ member: S.member || 'You' }) });
    setSeen(code, seenAt);
    location.hash = `#/s/${code}`;
  } catch (e) { toast(e.message); }
}

function viewJoin() {
  const input = h('input', { id: 'code', class: 'code-input', inputmode: 'numeric', maxlength: 6, autocomplete: 'one-time-code', placeholder: '••••••' });
  const go = async () => {
    const code = input.value.replace(/\D/g, '');
    if (code.length !== 6) return toast(t('code6'));
    try { await api(`/api/stays/${code}`); location.hash = `#/s/${code}`; } catch (e) { toast(e.status === 404 ? t('noStay') : e.message); }
  };
  input.addEventListener('keydown', (e) => e.key === 'Enter' && go());
  mount(topbar(),
    h('div', { class: 'hero' }, h('h1', {}, t('joinTitle')), h('p', {}, t('joinSub'))),
    h('div', { class: 'card stack' }, nameField(), h('div', { class: 'field' }, h('label', { for: 'code' }, t('codeLabel')), input), h('button', { class: 'btn big block', onclick: go }, t('open'))));
  input.focus();
}

function viewStart() {
  const fields = { patient: '', hospital: '', ward: '', bed: '' };
  const inputs = {};
  const form = h('div', { class: 'stack' }, Object.keys(fields).map((k) => {
    inputs[k] = h('input', { id: `f-${k}`, placeholder: t(`${k}Ph`) });
    return h('div', { class: 'field' }, h('label', { for: `f-${k}` }, t(k)), inputs[k]);
  }));
  const live = h('div', { class: 'live', hidden: true });
  const status = h('p', { class: 'hint' }, t('startHint'));
  const mic = h('button', { class: 'mic', 'aria-label': t('holdToTalk') }, '🎙');
  holdToTalk(mic, {
    onStart: () => { live.hidden = false; live.textContent = ''; status.textContent = t('listening'); },
    onText: (txt, interim) => { live.replaceChildren(txt + ' ', h('span', { class: 'interim' }, interim)); },
    onDone: async (transcript) => {
      status.textContent = t('startHint');
      if (!transcript) return toast(t('heardNothing'));
      live.textContent = transcript;
      const out = await api('/api/parse-stay', { method: 'POST', body: JSON.stringify({ transcript }) }).catch(() => ({}));
      for (const k of Object.keys(fields)) if (out[k]) inputs[k].value = out[k];
      toast(t('checkFields'));
    },
  });
  const create = async () => {
    const body = Object.fromEntries(Object.entries(inputs).map(([k, el]) => [k, el.value.trim()]));
    if (!body.patient) return toast(t('needPatient'));
    try {
      const stay = await api('/api/stays', { method: 'POST', body: JSON.stringify({ ...body, member: S.member }) });
      remember(stay);
      setSeen(stay.code);
      viewCreated(stay);
    } catch (e) { toast(e.message); }
  };
  mount(topbar(),
    h('div', { class: 'hero' }, h('h1', {}, t('startTitle')), h('p', {}, t('startSub'))),
    h('div', { class: 'card' }, mic, status, live),
    h('div', { class: 'card stack', style: 'margin-top:14px' }, nameField(), form, h('button', { class: 'btn big block', onclick: create }, t('createStay'))));
}

function shareText(stay) {
  return t('shareMsg', { patient: stay.patient, code: stay.code, url: `${location.origin}/#/s/${stay.code}` });
}
function shareWhatsApp(stay) {
  window.open(`https://wa.me/?text=${encodeURIComponent(shareText(stay))}`, '_blank', 'noopener');
}

function viewCreated(stay) {
  mount(topbar(),
    h('div', { class: 'hero' }, h('h1', {}, t('createdTitle')), h('p', {}, t('createdSub', { patient: stay.patient }))),
    h('div', { class: 'card stack' },
      h('div', { class: 'code-big', 'aria-label': `Code ${stay.code.split('').join(' ')}` }, stay.code),
      h('button', { class: 'btn wa big block', onclick: () => shareWhatsApp(stay) }, '💬 ', t('shareWA')),
      h('button', { class: 'btn ghost block', onclick: async () => { await navigator.clipboard?.writeText(shareText(stay)); toast(t('copied')); } }, t('copy')),
      h('a', { class: 'btn soft big block', href: `#/s/${stay.code}` }, t('openNote'), ' →')));
}

// ---------- stay screen ----------
const SECTIONS = [
  ['due', 'secDue', 'var(--due)'],
  ['watch', 'secWatch', 'var(--watch)'],
  ['medicine', 'secMed', 'var(--med)'],
  ['instruction', 'secInst', 'var(--inst)'],
  ['handover', 'secHand', 'var(--hand)'],
];

function itemsOf(stay) {
  return stay.entries.flatMap((e) => e.items.map((i) => ({ ...i, entryId: e.id, entryAt: e.createdAt, member: e.member, kind: e.kind })));
}

function itemCard(item, { seen, conflictIds }) {
  const isNew = seen && item.entryAt > seen;
  const conflicted = conflictIds.has(item.id);
  return h('div', { class: `item ${item.type}${isNew ? ' new' : ''}${conflicted ? ' conflicted' : ''}`, id: `it-${item.id}` },
    h('div', { class: 'text' }, item.when ? h('span', { class: 'when' }, item.when, ' · ') : null, item.text),
    item.warnings?.length ? h('div', { class: 'warn' }, '⚠ ', item.warnings.join(' ')) : null,
    h('div', { class: 'actions' },
      playButton(item),
      item.checks.map((c) => h('span', { class: 'chip check', title: t('checkTitle') }, '⚑ ', t('check'), ': ', c)),
      item.confirmWithNurse ? h('span', { class: 'chip nurse' }, '👩‍⚕️ ', t('confirmNurse')) : null,
      item.unsure ? h('span', { class: 'chip unsure' }, t('unsure')) : null,
      conflicted ? h('span', { class: 'chip conf' }, t('conflictChip')) : null,
      isNew ? h('span', { class: 'chip newtag' }, t('newTag')) : null),
    h('div', { class: 'meta' }, h('span', {}, t(`kind_${item.kind}`)), h('span', {}, fmtTime(item.entryAt)), h('span', {}, t('by', { name: item.member }))),
    item.original && item.original !== item.text ? h('details', {}, h('summary', {}, t('exactWords')), h('div', { class: 'orig' }, '“', item.original, '”')) : null);
}

async function loadStay(code, { quiet } = {}) {
  try {
    const stay = await api(`/api/stays/${code}`);
    S.stay = stay;
    remember(stay);
    if (location.hash === `#/s/${code}`) renderStay();
  } catch (e) {
    if (quiet) return;
    if (e.status === 404) { mount(topbar(), h('div', { class: 'hero' }, h('h1', {}, t('noStay')), h('a', { class: 'btn', href: '#/join' }, t('joinStay')))); }
    else { mount(topbar(), h('div', { class: 'hero' }, h('h1', {}, t('offlineTitle')), h('p', {}, e.message))); }
  }
}

function renderStay() {
  const stay = S.stay;
  const seen = getSeen(stay.code);
  const items = itemsOf(stay);
  const conflictIds = new Set(stay.conflicts.flatMap((c) => [c.a, c.b]));
  const byId = new Map(items.map((i) => [i.id, i]));
  const newEntries = seen ? stay.entries.filter((e) => e.createdAt > seen) : stay.entries;

  const since = newEntries.length ? h('div', { class: 'banner since' },
    h('h2', {}, seen ? t('sinceTitle') : t('welcomeTitle')),
    h('ul', {}, newEntries.slice(-6).map((e) => h('li', {}, h('b', {}, t(`kind_${e.kind}`)), ' · ', fmtTime(e.createdAt), ' · ', t('by', { name: e.member }), ' — ', t('nItems', { n: e.items.length })))),
    h('button', { class: 'btn ghost', style: 'min-height:44px;padding:8px 14px', onclick: () => { setSeen(stay.code); renderStay(); } }, '✓ ', t('gotIt'))) : null;

  const conflicts = stay.conflicts.length ? h('div', { class: 'banner conflict' },
    h('h2', {}, '⚠ ', t('conflictTitle')),
    stay.conflicts.map((c) => h('div', { style: 'margin-top:8px' },
      h('div', {}, '• ', byId.get(c.a)?.text, h('span', { class: 'small' }, ' (', fmtTime(byId.get(c.a)?.entryAt), ')')),
      h('div', {}, '• ', byId.get(c.b)?.text, h('span', { class: 'small' }, ' (', fmtTime(byId.get(c.b)?.entryAt), ')')))),
    h('p', { style: 'margin-top:8px;font-weight:650' }, t('conflictAsk'))) : null;

  const unclear = stay.entries.flatMap((e) => (e.unclear || []).map((u) => ({ ...u, e })));
  const warnings = stay.entries.flatMap((e) => (e.warnings || []).map((w) => ({ w, e }))).slice(-2);

  const sections = SECTIONS.map(([type, key, color]) => {
    const list = items.filter((i) => i.type === type).reverse();
    if (type === 'handover' && !list.length) return null;
    return h('section', { class: 'section' },
      h('div', { class: 'section-h' }, h('span', { class: 'dot', style: `background:${color}` }), h('h2', {}, t(key)), h('span', { class: 'count' }, list.length ? `(${list.length})` : '')),
      list.length ? list.map((i) => itemCard(i, { seen, conflictIds })) : h('div', { class: 'empty' }, t('nothingYet')));
  });

  const timeline = h('details', { class: 'section card timeline' },
    h('summary', {}, h('b', {}, t('allUpdates')), ' ', h('span', { class: 'muted' }, `(${stay.entries.length})`)),
    stay.entries.slice().reverse().map((e) => h('div', { class: 'entry' },
      h('div', { class: 't' }, h('b', {}, t(`kind_${e.kind}`)), ' · ', fmtTime(e.createdAt), ' · ', t('by', { name: e.member }), e.kind === 'doctor' && e.consent ? h('span', { class: 'muted small' }, ' · ', t('consentGiven')) : null),
      h('div', { class: 'tx' }, '“', e.segments.map((s) => s.text).join(' '), '”'),
      e.audio?.length ? h('div', { class: 'row', style: 'margin-top:6px;flex-wrap:wrap' }, e.audio.map((a, i) => h('audio', { controls: true, preload: 'none', src: `/audio/${a.id}`, style: 'height:36px;max-width:100%' }))) : null,
      h('div', { class: 'muted small' }, t('via', { speech: e.via?.speech, note: e.via?.note })))));

  mount(
    topbar(),
    h('div', { class: 'stayhead' },
      h('h1', {}, stay.patient),
      h('div', { class: 'where' }, [stay.hospital, stay.ward, stay.bed && `${t('bed')} ${stay.bed}`].filter(Boolean).join(' · ')),
      h('div', { class: 'row', style: 'margin-top:10px;flex-wrap:wrap' },
        h('span', { class: 'codechip' }, t('code'), ' ', stay.code, h('button', { class: 'iconbtn', style: 'min-height:32px', onclick: () => shareWhatsApp(stay), 'aria-label': t('shareWA') }, '💬 ', t('share'))))),
    stay.sample ? h('div', { class: 'banner demo' }, t('sampleBanner')) : null,
    h('div', { id: 'offline-banner', class: 'banner offline', hidden: !S.pending }, t('pendingUploads', { n: S.pending })),
    since,
    conflicts,
    unclear.length ? h('div', { class: 'banner offline' }, h('b', {}, t('unclearTitle')), unclear.slice(-3).map((u) => h('div', {}, '• ', u.text))) : null,
    warnings.length ? h('div', { class: 'banner offline small' }, warnings.map(({ w }) => h('div', {}, '⚠ ', w))) : null,
    ...sections,
    timeline,
    h('p', { class: 'muted small', style: 'margin-top:18px;text-align:center' }, t('safetyLine')),
    actionBar(),
  );
}

function actionBar() {
  return h('nav', { class: 'actionbar', 'aria-label': 'Actions' }, h('div', { class: 'inner' },
    h('button', { class: 'primary', onclick: sheetDoctor }, h('span', { class: 'ic' }, '🩺'), t('actDoctor')),
    h('button', { onclick: () => sheetTell('retell') }, h('span', { class: 'ic' }, '🎙'), t('actTell')),
    h('button', { onclick: sheetAsk }, h('span', { class: 'ic' }, '❓'), t('actAsk')),
    h('button', { onclick: () => sheetTell('handover') }, h('span', { class: 'ic' }, '👋'), t('actLeave'))));
}

// ---------- sheets ----------
function openSheet(...content) {
  const close = () => { scrim.remove(); closeSheet.onclose?.(); closeSheet.onclose = null; };
  const scrim = h('div', { class: 'scrim', onclick: (e) => e.target === scrim && close() },
    h('div', { class: 'sheet', role: 'dialog', 'aria-modal': 'true' }, h('div', { class: 'grab' }), ...content.flat().filter((n) => n != null && n !== false)));
  sheetRoot.replaceChildren(scrim);
  closeSheet.fn = close;
  return close;
}
function closeSheet() { closeSheet.fn?.(); }
function setSheet(...content) {
  const sheet = $('.sheet', sheetRoot);
  if (sheet) sheet.replaceChildren(h('div', { class: 'grab' }), ...content.flat().filter((n) => n != null && n !== false));
}

const fmtDur = (s) => `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, '0')}`;

function micError(err) {
  console.warn(err);
  toast(err?.name === 'NotAllowedError' ? t('micDenied') : t('micFail'));
}

// Hold to talk; a quick tap instead locks recording on until tapped again.
function holdToTalk(btn, { onStart, onText, onDone, chunk = false }) {
  let cap = null;
  let downAt = 0;
  let locked = false;
  let busy = false;
  const begin = async () => {
    if (cap || busy) return;
    busy = true;
    cap = new Capture({ onText, chunkSeconds: chunk && S.config.live ? S.config.chunkSeconds : 0 });
    try { await cap.start(); } catch (e) { cap = null; busy = false; return micError(e); }
    busy = false;
    btn.classList.add('rec');
    btn.textContent = '■';
    onStart?.();
  };
  const finish = async () => {
    if (!cap) return;
    const c = cap; cap = null; locked = false;
    btn.classList.remove('rec');
    btn.textContent = '🎙';
    const out = await c.stop();
    let transcript = out.segments.map((s) => s.text).join(' ').trim();
    if (!transcript && S.config.live && out.chunks.length && !chunk) {
      try {
        const r = await fetch('/api/transcribe', { method: 'POST', headers: { 'Content-Type': out.chunks[0].mime.split(';')[0] }, body: out.chunks[0].blob });
        transcript = (await r.json()).transcript || '';
      } catch {}
    }
    onDone?.(transcript, out);
  };
  btn.addEventListener('pointerdown', async (e) => {
    e.preventDefault();
    if (cap && locked) return finish();
    downAt = Date.now();
    await begin();
  });
  const up = () => {
    if (!cap || locked) return;
    if (Date.now() - downAt < 600) { locked = true; toast(t('tapToStop')); return; }
    finish();
  };
  btn.addEventListener('pointerup', up);
  btn.addEventListener('pointerleave', (e) => { if (e.pointerType !== 'mouse') up(); });
  btn.addEventListener('contextmenu', (e) => e.preventDefault());
  btn.addEventListener('keydown', (e) => { if (e.key === ' ' || e.key === 'Enter') { e.preventDefault(); cap ? finish() : (locked = true, begin()); } });
  return { cancel: () => { cap?.cancel(); cap = null; } };
}

function typedFallback(onSubmit, placeholder) {
  const ta = h('textarea', { rows: 3, placeholder: placeholder || t('typeInstead') });
  return h('details', { style: 'margin-top:12px' }, h('summary', { class: 'muted small' }, t('typeInsteadSummary')),
    h('div', { class: 'field', style: 'margin-top:8px' }, ta),
    h('button', { class: 'btn ghost block', style: 'margin-top:8px', onclick: () => ta.value.trim() && onSubmit(ta.value.trim()) }, t('save')));
}

async function finishEntry({ kind, consent, out, typed }) {
  setSheet(h('h2', {}, t('writing')), h('div', { class: 'spinner' }), h('p', { class: 'hint' }, S.config.live ? t('writingLive') : t('writingDemo')));
  const job = {
    code: S.stay.code, kind, consent, member: S.member || t('family'), lang: S.lang,
    chunks: out ? out.chunks : [],
    segments: typed ? [{ text: typed, audioIndex: 0, start: null, end: null }] : out.segments,
  };
  try {
    const res = await submitEntry(job);
    if (res.queued) {
      setSheet(h('h2', {}, '📥 ', t('savedOffline')), h('p', {}, t('savedOfflineSub')), h('button', { class: 'btn block', onclick: closeSheet }, t('ok')));
      return;
    }
    S.stay = res.stay;
    if (kind === 'handover') setSeen(S.stay.code);
    renderStay();
    const entry = res.stay.entries.find((e) => e.id === res.entryId);
    const n = entry?.items.length || 0;
    setSheet(
      h('h2', {}, '✅ ', t('added', { n })),
      entry?.items.length ? h('div', {}, entry.items.map((i) => itemCard({ ...i, entryId: entry.id, entryAt: entry.createdAt, member: entry.member, kind: entry.kind }, { seen: null, conflictIds: new Set(res.stay.conflicts.flatMap((c) => [c.a, c.b])) }))) : h('p', {}, t('nothingFound')),
      entry?.warnings?.length ? h('div', { class: 'banner offline small' }, entry.warnings.map((w) => h('div', {}, '⚠ ', w))) : null,
      h('p', { class: 'muted small' }, t('checkReminder')),
      h('button', { class: 'btn block', style: 'margin-top:8px', onclick: closeSheet }, t('done')));
  } catch (e) {
    setSheet(h('h2', {}, t('failed')), h('p', {}, e.message), h('button', { class: 'btn block', onclick: closeSheet }, t('ok')));
  }
}

function sheetDoctor() {
  openSheet(
    h('h2', {}, '🩺 ', t('doctorTitle')),
    h('p', {}, t('doctorAsk')),
    h('div', { class: 'say' }, '“', t('consentLine'), '”'),
    h('button', { class: 'btn big block', onclick: recordDoctor }, '✅ ', t('doctorYes')),
    h('button', { class: 'btn ghost big block', style: 'margin-top:10px', onclick: () => sheetTell('retell') }, '✋ ', t('doctorNo')));
}

function recordDoctor() {
  const live = h('div', { class: 'live' }, h('span', { class: 'interim' }, SR ? t('liveTextHint') : t('noLiveText')));
  const timer = h('div', { class: 'timer' }, '0:00');
  const cap = new Capture({
    chunkSeconds: S.config.live ? S.config.chunkSeconds : 0,
    onText: (txt, interim) => live.replaceChildren(txt + ' ', h('span', { class: 'interim' }, interim)),
  });
  let tick;
  const stop = async () => {
    clearInterval(tick);
    const out = await cap.stop();
    finishEntry({ kind: 'doctor', consent: true, out });
  };
  setSheet(
    h('h2', {}, '🔴 ', t('recording')),
    h('p', { class: 'muted' }, t('recordingSub')),
    h('button', { class: 'mic rec', onclick: stop, 'aria-label': t('stopSave') }, '■'),
    timer,
    h('p', { class: 'hint' }, t('tapWhenDone')),
    live);
  closeSheet.onclose = () => { clearInterval(tick); cap.cancel(); };
  cap.start().then(() => { tick = setInterval(() => (timer.textContent = fmtDur(cap.elapsed())), 500); })
    .catch((e) => { closeSheet(); micError(e); });
}

function sheetTell(kind) {
  const isHand = kind === 'handover';
  const live = h('div', { class: 'live', hidden: true });
  const mic = h('button', { class: 'mic', 'aria-label': t('holdToTalk') }, '🎙');
  const ctl = holdToTalk(mic, {
    chunk: true,
    onStart: () => { live.hidden = false; live.replaceChildren(h('span', { class: 'interim' }, SR ? '…' : t('noLiveText'))); },
    onText: (txt, interim) => live.replaceChildren(txt + ' ', h('span', { class: 'interim' }, interim)),
    onDone: (_txt, out) => {
      if (!out.chunks.length && !out.segments.length) return toast(t('heardNothing'));
      if (!S.config.live && !out.segments.length) {
        toast(t('noTextDemo'));
      }
      finishEntry({ kind, out });
    },
  });
  openSheet(
    h('h2', {}, isHand ? '👋 ' : '🎙 ', isHand ? t('leaveTitle') : t('tellTitle')),
    h('p', { class: 'muted' }, isHand ? t('leaveSub') : t('tellSub')),
    mic,
    h('p', { class: 'hint' }, t('holdHint')),
    live,
    typedFallback((typed) => finishEntry({ kind, typed })));
  closeSheet.onclose = () => ctl.cancel();
}

function sheetAsk() {
  const live = h('div', { class: 'live', hidden: true });
  const result = h('div');
  const mic = h('button', { class: 'mic', 'aria-label': t('holdToTalk') }, '🎙');
  const ask = async (question) => {
    if (!question) return toast(t('heardNothing'));
    live.hidden = false;
    live.textContent = '“' + question + '”';
    result.replaceChildren(h('div', { class: 'spinner' }));
    try {
      const out = await api(`/api/stays/${S.stay.code}/ask`, { method: 'POST', body: JSON.stringify({ question }) });
      const items = itemsOf(S.stay);
      const byId = new Map(items.map((i) => [i.id, i]));
      const conflictIds = new Set(S.stay.conflicts.flatMap((c) => [c.a, c.b]));
      if (!out.found) {
        result.replaceChildren(h('div', { class: 'answer none' }, h('b', {}, t('notInNotes')), h('p', {}, t('askNurse'))),
          h('button', { class: 'iconbtn', style: 'margin-top:8px', onclick: () => speak(t('notInNotes') + ' ' + t('askNurse')) }, '🔊 ', t('readAloud')));
        return;
      }
      const cited = out.itemIds.map((id) => byId.get(id)).filter(Boolean);
      const spoken = out.answer || cited.map((i) => (i.when ? i.when + ', ' : '') + i.text).join('. ');
      result.replaceChildren(
        h('div', { class: 'answer' },
          h('div', { class: 'muted small' }, t('fromNotes')),
          out.answer ? h('p', { style: 'font-size:1.08rem;font-weight:600' }, out.answer) : null,
          h('button', { class: 'iconbtn', onclick: () => speak(spoken) }, '🔊 ', t('readAloud'))),
        h('div', { style: 'margin-top:10px' }, cited.map((i) => itemCard(i, { seen: null, conflictIds }))));
    } catch (e) { result.replaceChildren(h('p', {}, e.message)); }
  };
  const ctl = holdToTalk(mic, {
    onStart: () => { live.hidden = false; live.textContent = '…'; result.replaceChildren(); },
    onText: (txt, interim) => live.replaceChildren(txt + ' ', h('span', { class: 'interim' }, interim)),
    onDone: (txt) => ask(txt),
  });
  const examples = t('askExamples').split('|');
  openSheet(
    h('h2', {}, '❓ ', t('askTitle')),
    h('p', { class: 'muted' }, t('askSub')),
    mic,
    h('p', { class: 'hint' }, t('holdHint')),
    h('div', { class: 'row', style: 'flex-wrap:wrap;justify-content:center;margin-top:6px' }, examples.map((q) => h('button', { class: 'iconbtn', onclick: () => ask(q) }, q))),
    live,
    result,
    typedFallback(ask, t('askType')));
  closeSheet.onclose = () => ctl.cancel();
}

// ---------- router ----------
function route() {
  closeSheet();
  stopPlayback();
  const hash = location.hash || '#/';
  const m = hash.match(/^#\/s\/(\d{6})/);
  if (m) {
    if (S.stay?.code === m[1]) renderStay();
    else mount(topbar(), h('div', { class: 'spinner' }));
    return loadStay(m[1]);
  }
  S.stay = null;
  if (hash.startsWith('#/join')) return viewJoin();
  if (hash.startsWith('#/start')) return viewStart();
  viewHome();
}

window.addEventListener('hashchange', route);
document.addEventListener('visibilitychange', () => { if (!document.hidden && S.stay) loadStay(S.stay.code, { quiet: true }); });

(async function main() {
  document.documentElement.lang = LANGS[S.lang].html;
  // Support plain /s/123456 links too.
  const pm = location.pathname.match(/^\/s\/(\d{6})/);
  if (pm) history.replaceState(null, '', `/#/s/${pm[1]}`);
  try { S.config = await api('/api/config'); } catch {}
  route();
  refreshPending();
  flushQueue();
  if ('serviceWorker' in navigator) navigator.serviceWorker.register('/sw.js').catch(() => {});
})();
