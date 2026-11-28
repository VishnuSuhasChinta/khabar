// The safety guard. Runs on every note line, whether it came from the AI step or the
// keyword rules. It is plain code, so it behaves the same every time.
//
//  1. A line with no source audio/transcript is dropped. Khabar never adds anything.
//  2. Every number in a line must appear in what was heard. If not, the line is marked
//     "unsure" and shows the original words instead.
//  3. Every number, time and dose is listed as a "Check" item.
//  4. Every medicine line says "Confirm with nurse".
//  5. Lines that mention the same medicine or test with different numbers are marked as a
//     conflict on both sides. Khabar never picks one.
import { digitNumbersIn, numbersIn, hasAny, normalizeDigits, tokenize } from './text.js';
import { KEYWORDS } from './rules.js';

const TYPES = new Set(['instruction', 'due', 'watch', 'medicine', 'handover']);

const CHECK_PATTERNS = [
  /\d+(?:\.\d+)?\s*(?:mg|mcg|ml|units?|iu|g|drops?|puffs?)\b/giu,
  /\d{1,2}(?::\d{2})?\s*(?:am|pm|baje|బజే|గంటలకు|గంటకు|बजे|o'?clock|hrs?|hours?)/giu,
  /\d+(?:\.\d+)?/gu,
];

function checksFor(text) {
  const t = normalizeDigits(text);
  const found = [];
  const taken = [];
  for (const re of CHECK_PATTERNS) {
    for (const m of t.matchAll(re)) {
      const start = m.index;
      const end = start + m[0].length;
      if (taken.some(([a, b]) => start < b && end > a)) continue;
      taken.push([start, end]);
      found.push(m[0].trim());
    }
  }
  return found;
}

export function guardItems(rawItems, segments, { idPrefix = 'i' } = {}) {
  const segById = new Map(segments.map((s) => [s.id, s]));
  const out = [];
  const dropped = [];
  let n = 0;
  for (const raw of rawItems || []) {
    const text = String(raw.text || '').trim();
    const segmentIds = (raw.segmentIds || raw.segment_ids || []).filter((id) => segById.has(id));
    if (!text) continue;
    if (segmentIds.length === 0) {
      dropped.push({ text, reason: 'no source in the recording' });
      continue;
    }
    const original = segmentIds.map((id) => segById.get(id).text).join(' ');
    const heard = numbersIn(original);
    const missing = [...digitNumbersIn(text + ' ' + (raw.when || ''))].filter((x) => !heard.has(x));
    let type = TYPES.has(raw.type) ? raw.type : 'instruction';
    const mentionsMedicine = hasAny(text, KEYWORDS.medicine);
    if (mentionsMedicine && type === 'instruction') type = 'medicine';
    const item = {
      id: `${idPrefix}${++n}`,
      type,
      text,
      when: String(raw.when || '').trim(),
      original,
      segmentIds,
      checks: checksFor(text + ' ' + (raw.when || '')),
      confirmWithNurse: type === 'medicine' || mentionsMedicine,
      unsure: Boolean(raw.unsure),
      warnings: [],
    };
    if (missing.length) {
      item.unsure = true;
      item.warnings.push(`Number ${missing.join(', ')} was not clearly heard. Listen to the clip.`);
    }
    out.push(item);
  }
  return { items: out, dropped };
}

// --- Conflicts across the whole stay ---------------------------------------------------

const TOPIC_STOP = new Set(['the', 'and', 'for', 'with', 'give', 'take', 'tablet', 'tablets', 'tab', 'mg',
  'ml', 'times', 'day', 'daily', 'morning', 'night', 'evening', 'after', 'before', 'food', 'once', 'twice',
  'dose', 'medicine', 'should', 'will', 'one', 'two', 'three', 'hours', 'his', 'her', 'him', 'patient',
  // time and filler words in Telugu / Hindi (romanised and script)
  'baje', 'ganta', 'gantala', 'gantalaki', 'gantalaku', 'repu', 'raatri', 'ratri', 'udayam', 'sayantram',
  'subah', 'shaam', 'raat', 'kal', 'tak', 'hai', 'aur', 'ke', 'ki', 'ko', 'undi', 'tarvata', 'mundu', 'ivvali',
  'breakfast', 'lunch', 'dinner', 'before', 'after', 'doctor', 'said', 'told', 'garu', 'khane', 'baad', 'pehle',
  'normal', 'today', 'tomorrow', 'night', 'cheppandi', 'ivvandi', 'dena', 'lena', 'karna', 'from', 'until',
  'బజే', 'గంటలకు', 'రేపు', 'రాత్రి', 'ఉదయం', 'సాయంత్రం', 'बजे', 'सुबह', 'शाम', 'रात', 'कल', 'तक', 'है', 'और']);

function topics(item) {
  const toks = tokenize(item.text).filter((t) => t.length >= 3 && !/^\d/.test(t) && !TOPIC_STOP.has(t));
  return new Set(toks);
}

// Two lines conflict when they are both medicine (or both due), they share a specific
// word (a drug or test name), both carry numbers, and the numbers differ.
export function findConflicts(items) {
  const conflicts = [];
  const candidates = items.filter((i) => (i.type === 'medicine' || i.type === 'due') && digitNumbersIn(i.text + ' ' + i.when).size);
  for (let a = 0; a < candidates.length; a++) {
    for (let b = a + 1; b < candidates.length; b++) {
      const x = candidates[a];
      const y = candidates[b];
      if (x.type !== y.type || x.entryId === y.entryId) continue;
      const tx = topics(x);
      const shared = [...topics(y)].filter((t) => tx.has(t));
      if (!shared.length) continue;
      const nx = [...digitNumbersIn(x.text + ' ' + x.when)].sort().join(',');
      const ny = [...digitNumbersIn(y.text + ' ' + y.when)].sort().join(',');
      if (nx !== ny) conflicts.push({ a: x.id, b: y.id, about: shared[0] });
    }
  }
  return conflicts;
}
