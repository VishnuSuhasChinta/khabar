// Small text helpers shared by the rules extractor, the safety guard and Q&A.
// Handles Telugu, Hindi (Devanagari) and Latin script, plus romanised Telugu/Hindi.

const INDIC_DIGITS = [
  [0x0966, 0x096f], // Devanagari ०-९
  [0x0c66, 0x0c6f], // Telugu ౦-౯
];

export function normalizeDigits(s = '') {
  let out = '';
  for (const ch of String(s)) {
    const cp = ch.codePointAt(0);
    let mapped = null;
    for (const [lo, hi] of INDIC_DIGITS) {
      if (cp >= lo && cp <= hi) mapped = String(cp - lo);
    }
    out += mapped ?? ch;
  }
  return out;
}

// Spoken number words that a model may legitimately turn into digits.
// If the note says "2" and the audio said "rendu" / "do" / "two", that is not invented.
const NUMBER_WORDS = {
  // English
  zero: 0, one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10,
  eleven: 11, twelve: 12, fifteen: 15, twenty: 20, thirty: 30, forty: 40, fifty: 50, hundred: 100,
  thousand: 1000, once: 1, twice: 2, half: 0.5,
  // Hindi (romanised + Devanagari)
  ek: 1, do: 2, teen: 3, char: 4, chaar: 4, paanch: 5, panch: 5, chhe: 6, che: 6, saat: 7, aath: 8,
  nau: 9, das: 10, gyarah: 11, barah: 12, bees: 20, sau: 100, aadha: 0.5,
  'एक': 1, 'दो': 2, 'तीन': 3, 'चार': 4, 'पांच': 5, 'पाँच': 5, 'छह': 6, 'छः': 6, 'सात': 7, 'आठ': 8,
  'नौ': 9, 'दस': 10, 'ग्यारह': 11, 'बारह': 12, 'बीस': 20, 'सौ': 100, 'आधा': 0.5,
  // Telugu (romanised + Telugu script)
  okati: 1, okka: 1, rendu: 2, moodu: 3, mudu: 3, naalugu: 4, nalugu: 4, aidu: 5, idu: 5, aaru: 6,
  edu: 7, enimidi: 8, tommidi: 9, padi: 10, iravai: 20, vanda: 100, sagam: 0.5,
  'ఒకటి': 1, 'ఒక': 1, 'రెండు': 2, 'మూడు': 3, 'నాలుగు': 4, 'ఐదు': 5, 'అయిదు': 5, 'ఆరు': 6, 'ఏడు': 7,
  'ఎనిమిది': 8, 'తొమ్మిది': 9, 'పది': 10, 'ఇరవై': 20, 'వంద': 100, 'సగం': 0.5,
};

export function tokenize(s = '') {
  return normalizeDigits(s)
    .toLowerCase()
    .split(/[^\p{L}\p{M}\p{N}]+/u)
    .filter(Boolean);
}

// Every number that appears in a piece of text: digits ("8", "8:30" -> 8, 30, "2.5")
// and spoken number words.
export function numbersIn(s = '', { includeWords = true } = {}) {
  const text = normalizeDigits(s);
  const nums = new Set();
  for (const m of text.matchAll(/\d+(?:\.\d+)?/g)) nums.add(String(Number(m[0])));
  if (includeWords) {
    for (const t of tokenize(text)) {
      if (t in NUMBER_WORDS) nums.add(String(NUMBER_WORDS[t]));
    }
  }
  return nums;
}

// Numbers written as digits only — what we check in a generated note line.
export function digitNumbersIn(s = '') {
  return numbersIn(s, { includeWords: false });
}

export function splitSentences(s = '') {
  return String(s)
    .split(/(?<=[.?!।|])\s+|\n+/u)
    .map((x) => x.trim())
    .filter(Boolean);
}

export function hasAny(text, words) {
  const lower = ' ' + normalizeDigits(text).toLowerCase().replace(/[^\p{L}\p{M}\p{N}]+/gu, ' ') + ' ';
  return words.some((w) => {
    const ww = w.toLowerCase();
    // Latin words: match on word boundaries. Indic script: substring (agglutinative suffixes).
    // Short words must match whole; longer ones may take a suffix ("vomit" -> "vomiting").
    if (/^[a-z0-9 .\-]+$/.test(ww)) {
      return ww.length <= 3 ? lower.includes(' ' + ww + ' ') : lower.includes(' ' + ww);
    }
    return lower.includes(ww);
  });
}
