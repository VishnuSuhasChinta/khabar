// Tiny file-backed store: one JSON file per hospital stay, audio files beside it.
import fs from 'node:fs/promises';
import path from 'node:path';
import crypto from 'node:crypto';
import { findConflicts } from './safety.js';

export const DATA_DIR = path.resolve(process.env.DATA_DIR || './data');
const STAYS = path.join(DATA_DIR, 'stays');
export const AUDIO = path.join(DATA_DIR, 'audio');

export async function init() {
  await fs.mkdir(STAYS, { recursive: true });
  await fs.mkdir(AUDIO, { recursive: true });
}

const CODE_RE = /^\d{6}$/;
const locks = new Map();

function withLock(code, fn) {
  const prev = locks.get(code) || Promise.resolve();
  const next = prev.then(fn, fn);
  locks.set(code, next.catch(() => {}));
  return next;
}

const file = (code) => path.join(STAYS, `${code}.json`);

export async function readStay(code) {
  if (!CODE_RE.test(code)) return null;
  try {
    return JSON.parse(await fs.readFile(file(code), 'utf8'));
  } catch (e) {
    if (e.code === 'ENOENT') return null;
    throw e;
  }
}

async function writeStay(stay) {
  const tmp = file(stay.code) + '.' + crypto.randomUUID() + '.tmp';
  await fs.writeFile(tmp, JSON.stringify(stay, null, 1));
  await fs.rename(tmp, file(stay.code));
}

export async function createStay({ patient, hospital, ward, bed, member, sample = false }) {
  for (let i = 0; i < 50; i++) {
    const code = String(crypto.randomInt(0, 1_000_000)).padStart(6, '0');
    if (await readStay(code)) continue;
    const stay = {
      code,
      patient: String(patient || '').slice(0, 80),
      hospital: String(hospital || '').slice(0, 120),
      ward: String(ward || '').slice(0, 40),
      bed: String(bed || '').slice(0, 20),
      createdAt: new Date().toISOString(),
      createdBy: String(member || '').slice(0, 40),
      sample: sample === true || undefined,
      entries: [],
    };
    await writeStay(stay);
    return stay;
  }
  throw new Error('could not allocate a code');
}

export function addEntry(code, entry) {
  return withLock(code, async () => {
    const stay = await readStay(code);
    if (!stay) throw Object.assign(new Error('stay not found'), { status: 404 });
    // Idempotent: offline uploads may be retried.
    if (entry.clientId && stay.entries.some((e) => e.clientId === entry.clientId)) return stay;
    stay.entries.push(entry);
    stay.entries.sort((a, b) => a.createdAt.localeCompare(b.createdAt));
    await writeStay(stay);
    return stay;
  });
}

export function allItems(stay) {
  return stay.entries.flatMap((e) => e.items.map((i) => ({ ...i, entryId: e.id, entryAt: e.createdAt, member: e.member, kind: e.kind })));
}

// What the client receives: the stay plus conflicts worked out fresh every time.
export function view(stay) {
  const items = allItems(stay);
  return { ...stay, conflicts: findConflicts(items) };
}

export function newAudioId(mime = '') {
  const ext = mime.includes('ogg') ? 'ogg' : mime.includes('mp4') ? 'm4a' : mime.includes('wav') ? 'wav' : 'webm';
  return `${crypto.randomUUID()}.${ext}`;
}

export const AUDIO_ID_RE = /^[0-9a-f-]{36}\.(webm|ogg|m4a|wav)$/;
