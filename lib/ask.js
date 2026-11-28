// Answer questions like "Scan eppudu?" only from the saved notes.
import { tokenize, digitNumbersIn } from './text.js';
import { config, answerWithAI } from './ai.js';

const CONCEPTS = {
  scan: ['scan', 'ct', 'mri', 'xray', 'x', 'ray', 'ultrasound', 'echo', 'స్కాన్', 'स्कैन', 'ఎక్స్‌రే', 'एक्सरे'],
  test: ['test', 'tests', 'blood', 'sample', 'report', 'reports', 'టెస్ట్', 'రిపోర్ట్', 'टेस्ट', 'रिपोर्ट', 'जांच'],
  when: ['when', 'time', 'eppudu', 'kab', 'kitne', 'baje', 'ఎప్పుడు', 'टाइम', 'कब', 'ఎన్ని', 'గంటలకు'],
  medicine: ['medicine', 'medicines', 'tablet', 'tablets', 'injection', 'drip', 'dose', 'mandu', 'mandulu', 'goli', 'dawai', 'dawa',
    'మందు', 'మందులు', 'మాత్ర', 'దవా', 'दवा', 'दवाई', 'गोली', 'इंजेक्शन', 'insulin', 'saline'],
  food: ['food', 'eat', 'eating', 'diet', 'drink', 'water', 'liquid', 'liquids', 'khana', 'paani', 'annam', 'tinavachha', 'tinochha',
    'neellu', 'అన్నం', 'తినవచ్చా', 'తినొచ్చా', 'తిన', 'నీళ్ళు', 'నీళ్లు', 'खाना', 'पानी', 'खा'],
  watch: ['watch', 'danger', 'worry', 'fever', 'pain', 'vomit', 'vomiting', 'breath', 'breathing', 'jwaram', 'noppi', 'bukhar', 'dard',
    'జ్వరం', 'నొప్పి', 'బుఖార్', 'बुखार', 'दर्द', 'उल्टी', 'సాంస్', 'सांस'],
  discharge: ['discharge', 'home', 'ghar', 'intiki', 'ఇంటికి', 'డిశ్చార్జ్', 'घर', 'छुट्टी'],
  walk: ['walk', 'walking', 'move', 'sit', 'chalna', 'nadavachha', 'నడవ', 'నడవచ్చా', 'चलना', 'चल'],
  doctor: ['doctor', 'said', 'told', 'round', 'చెప్పారు', 'डॉक्टर', 'కహా', 'कहा', 'బోలా', 'బోలే'],
};

function conceptsIn(tokens) {
  const set = new Set();
  for (const [c, words] of Object.entries(CONCEPTS)) {
    if (tokens.some((t) => words.some((w) => t === w || (w.length > 3 && t.startsWith(w))))) set.add(c);
  }
  return set;
}

const QUESTION_STOP = new Set(['what', 'is', 'the', 'a', 'did', 'does', 'do', 'any', 'can', 'he', 'she', 'we', 'ki', 'ka', 'kya', 'hai']);

export function answerWithRules(question, items) {
  const qTokens = tokenize(question).filter((t) => !QUESTION_STOP.has(t));
  const qConcepts = conceptsIn(qTokens);
  const scored = items.map((item) => {
    const tokens = tokenize(item.text + ' ' + item.when);
    const concepts = conceptsIn(tokens);
    let score = 0;
    for (const c of qConcepts) if (concepts.has(c) && c !== 'when') score += 3;
    if (qConcepts.has('when') && (item.when || digitNumbersIn(item.text).size)) score += score ? 2 : 0;
    if (qConcepts.has('medicine') && item.type === 'medicine') score += 2;
    if (qConcepts.has('watch') && item.type === 'watch') score += 2;
    for (const t of qTokens) if (t.length > 2 && tokens.includes(t)) score += 1;
    return { item, score };
  }).filter((x) => x.score >= 2);
  scored.sort((a, b) => b.score - a.score || b.item.entryAt.localeCompare(a.item.entryAt));
  const hits = scored.slice(0, 3).map((x) => x.item);
  return { found: hits.length > 0, answer: '', itemIds: hits.map((i) => i.id) };
}

export async function answerQuestion(question, items) {
  if (config.llmLive) {
    try {
      const out = await answerWithAI(question, items);
      const known = new Map(items.map((i) => [i.id, i]));
      const itemIds = (out.item_ids || []).filter((id) => known.has(id));
      if (!out.found || itemIds.length === 0) return { found: false, answer: '', itemIds: [], via: 'ai' };
      // Guard: any number in the answer must be in the cited lines. Otherwise show only the lines.
      const cited = itemIds.map((id) => known.get(id)).map((i) => i.text + ' ' + i.when + ' ' + i.original).join(' ');
      const citedNums = digitNumbersIn(cited);
      const bad = [...digitNumbersIn(out.answer || '')].some((n) => !citedNums.has(n));
      return { found: true, answer: bad ? '' : String(out.answer || ''), itemIds, via: 'ai' };
    } catch (err) {
      console.warn('[ask] AI failed, using keyword search:', err.message);
    }
  }
  return { ...answerWithRules(question, items), via: 'rules' };
}
