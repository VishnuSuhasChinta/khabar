// Keyword rules used when no AI key is configured (demo mode), and as a fallback
// whenever the AI step fails. They never rewrite: each note line is the speaker's
// own sentence, sorted into a section.
import { hasAny, splitSentences, tokenize } from './text.js';

export const KEYWORDS = {
  watch: [
    'if', 'unless', 'watch', 'fever', 'temperature', 'pain', 'vomit', 'breath', 'bleeding', 'dizzy',
    'swelling', 'unconscious', 'emergency', 'call the nurse', 'call nurse', 'tell the nurse',
    'agar', 'bukhar', 'dard', 'ulti', 'aithe', 'ayithe', 'jwaram', 'noppi', 'vanti', 'aayasam',
    'అయితే', 'ఐతే', 'జ్వరం', 'నొప్పి', 'వాంతి', 'ఆయాసం', 'రక్తం',
    'अगर', 'बुखार', 'दर्द', 'उल्टी', 'सांस', 'खून', 'चक्कर',
  ],
  medicine: [
    'tablet', 'tab', 'tabs', 'capsule', 'syrup', 'injection', 'inj', 'mg', 'ml', 'dose', 'drip', 'iv',
    'insulin', 'antibiotic', 'paracetamol', 'dolo', 'crocin', 'pantop', 'pantoprazole', 'metformin',
    'medicine', 'goli', 'dawai', 'dawa', 'davai', 'mandu', 'mandulu', 'maatra', 'saline',
    'మందు', 'మాత్ర', 'ఇంజెక్షన్', 'టాబ్లెట్', 'సిరప్', 'సెలైన్',
    'दवा', 'दवाई', 'गोली', 'इंजेक्शन', 'टैबलेट', 'सिरप',
  ],
  due: [
    'scan', 'ct', 'mri', 'x-ray', 'xray', 'ultrasound', 'echo', 'ecg', 'test', 'blood test', 'report',
    'sample', 'dialysis', 'surgery', 'operation', 'discharge', 'physio', 'physiotherapy', 'today', 'pm', 'am', 'tomorrow', 'tonight', 'morning',
    'evening', 'hours', 'baje', 'kal', 'subah', 'shaam', 'raat', 'repu', 'ellundi', 'udayam',
    'sayantram', 'ratri', 'ganta', 'gantala',
    'స్కాన్', 'రేపు', 'ఎల్లుండి', 'ఉదయం', 'సాయంత్రం', 'రాత్రి', 'గంట', 'టెస్ట్', 'రిపోర్ట్', 'ఆపరేషన్', 'డిశ్చార్జ్',
    'स्कैन', 'कल', 'सुबह', 'शाम', 'रात', 'बजे', 'टेस्ट', 'रिपोर्ट', 'जांच', 'ऑपरेशन', 'छुट्टी',
  ],
};

const FILLER = ['ok', 'okay', 'thank you', 'thanks', 'hello', 'namaste', 'sare', 'achha', 'haan', 'ha', 'hmm', 'sir', 'doctor garu'];

export function classify(sentence) {
  if (hasAny(sentence, KEYWORDS.watch) && /\b(if|agar|unless|aithe|ayithe)\b|అయితే|ఐతే|अगर/iu.test(sentence)) return 'watch';
  if (hasAny(sentence, KEYWORDS.medicine)) return 'medicine';
  if (hasAny(sentence, KEYWORDS.due)) return 'due';
  if (hasAny(sentence, KEYWORDS.watch)) return 'watch';
  return 'instruction';
}

function isFiller(sentence) {
  const toks = tokenize(sentence);
  if (toks.length === 0) return true;
  const joined = toks.join(' ');
  if (FILLER.includes(joined)) return true;
  return toks.length < 3 && classify(sentence) === 'instruction';
}

// segments: [{id, text, ...}] -> items: [{type, text, segmentIds}]
export function extractWithRules(segments, { kind } = {}) {
  const items = [];
  for (const seg of segments) {
    for (const sentence of splitSentences(seg.text)) {
      if (isFiller(sentence)) continue;
      items.push({
        type: kind === 'handover' ? 'handover' : classify(sentence),
        text: sentence,
        when: '',
        segmentIds: [seg.id],
      });
    }
  }
  return { items, unclear: [] };
}

// Best-effort parse of "Patient Lakshmi, Yashoda hospital, ward 4, bed 12" in demo mode.
export function parseStayWithRules(transcript = '') {
  const t = transcript.replace(/\s+/g, ' ').trim();
  const grab = (re) => (t.match(re)?.[1] || '').trim().replace(/[.,]$/, '');
  return {
    patient: grab(/(?:patient(?: name)?(?: is)?|name(?: is)?|पेशेंट|पेशेंट का नाम|పేషెంట్(?: పేరు)?|పేరు)\s*[:\-]?\s*([\p{L}\p{M} ]+?)(?=,|\.|\s(?:hospital|ward|bed|in|at)\b|$)/iu),
    hospital: grab(/([\p{L}\p{M} ]+?\s(?:hospital|hospitals|clinic))/iu) || grab(/(?:hospital|ఆసుపత్రి|అస్పత్రి|हॉस्पिटल|अस्पताल)\s*[:\-]?\s*([\p{L}\p{M} ]+?)(?=,|\.|\s(?:ward|bed)\b|$)/iu),
    ward: grab(/(?:ward|వార్డ్|वार्ड)\s*(?:number|no\.?|నంబర్|नंबर)?\s*[:\-]?\s*([\p{L}\p{N}\-]+(?: ?[\p{L}\p{N}]+)?)/iu),
    bed: grab(/(?:bed|బెడ్|बेड)\s*(?:number|no\.?|నంబర్|नंबर)?\s*[:\-]?\s*([\p{N}A-Za-z\-]+)/iu),
  };
}
