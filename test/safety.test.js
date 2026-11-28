import { test } from 'node:test';
import assert from 'node:assert/strict';
import { guardItems, findConflicts } from '../lib/safety.js';
import { extractWithRules, parseStayWithRules, classify } from '../lib/rules.js';
import { answerWithRules } from '../lib/ask.js';
import { numbersIn, normalizeDigits } from '../lib/text.js';

const segs = [
  { id: 'S1', text: 'Insulin 8 units before dinner istham.' },
  { id: 'S2', text: 'Repu udayam 9 baje CT scan undi.' },
  { id: 'S3', text: 'Paracetamol rendu tablets raatri.' },
];

test('a line with no source segment is dropped, never invented', () => {
  const { items, dropped } = guardItems([{ type: 'instruction', text: 'Give plenty of rest', segment_ids: [] }], segs);
  assert.equal(items.length, 0);
  assert.equal(dropped.length, 1);
});

test('a number not in the audio marks the line unsure', () => {
  const { items } = guardItems([{ type: 'medicine', text: 'Insulin 10 units before dinner', segment_ids: ['S1'] }], segs);
  assert.equal(items[0].unsure, true);
  assert.match(items[0].warnings[0], /10/);
});

test('numbers that were heard pass, and get Check marks', () => {
  const { items } = guardItems([{ type: 'due', text: 'CT scan tomorrow', when: '9 am', segment_ids: ['S2'] }], segs);
  assert.equal(items[0].unsure, false);
  assert.deepEqual(items[0].checks, ['9 am']);
});

test('spoken number words count as heard ("rendu" = 2)', () => {
  const { items } = guardItems([{ type: 'medicine', text: 'Paracetamol 2 tablets at night', segment_ids: ['S3'] }], segs);
  assert.equal(items[0].unsure, false);
});

test('every medicine line says confirm with nurse', () => {
  const { items } = guardItems([{ type: 'instruction', text: 'Insulin 8 units before dinner', segment_ids: ['S1'] }], segs);
  assert.equal(items[0].type, 'medicine');
  assert.equal(items[0].confirmWithNurse, true);
});

test('Telugu and Devanagari digits are read as numbers', () => {
  assert.equal(normalizeDigits('౮ యూనిట్లు'), '8 యూనిట్లు');
  assert.ok(numbersIn('८ बजे').has('8'));
  assert.ok(numbersIn('రెండు మాత్రలు').has('2'));
});

test('conflicting doses across entries are flagged, not resolved', () => {
  const items = [
    { id: 'a', entryId: 'e1', type: 'medicine', text: 'Insulin 8 units before dinner', when: '' },
    { id: 'b', entryId: 'e2', type: 'medicine', text: 'Insulin 6 units before dinner', when: '' },
    { id: 'c', entryId: 'e3', type: 'medicine', text: 'Pantop 40 mg before breakfast', when: '' },
  ];
  const c = findConflicts(items);
  assert.equal(c.length, 1);
  assert.deepEqual([c[0].a, c[0].b], ['a', 'b']);
});

test('same instruction repeated is not a conflict', () => {
  const items = [
    { id: 'a', entryId: 'e1', type: 'medicine', text: 'Dolo 650 at night', when: '' },
    { id: 'b', entryId: 'e2', type: 'medicine', text: 'Dolo 650 after food at night', when: '' },
  ];
  assert.equal(findConflicts(items).length, 0);
});

test('rules sort mixed-language sentences into sections', () => {
  assert.equal(classify('Fever 101 kanna ekkuva aithe nurse ki cheppandi'), 'watch');
  assert.equal(classify('Dolo 650 tablet subah aur raat'), 'medicine');
  assert.equal(classify('Repu morning CT scan undi'), 'due');
  assert.equal(classify('అయితే జ్వరం వస్తే నర్స్‌కి చెప్పండి'), 'watch');
  assert.equal(classify('कल सुबह स्कैन है'), 'due');
  const { items } = extractWithRules([{ id: 'S1', text: 'Okay. Thank you. Corridor lo two times walking cheyinchandi.' }]);
  assert.equal(items.length, 1);
  assert.equal(items[0].type, 'instruction');
});

test('stay details are parsed from speech in demo mode', () => {
  const f = parseStayWithRules('Patient name Lakshmi Devi, Yashoda hospital, ward 4B, bed 12');
  assert.deepEqual(f, { patient: 'Lakshmi Devi', hospital: 'Yashoda hospital', ward: '4B', bed: '12' });
});

test('questions are answered only from notes', () => {
  const items = [
    { id: 'x1', type: 'due', text: 'Repu udayam 9 baje CT scan undi', when: '', entryAt: '2026-11-27T10:00:00Z' },
    { id: 'x2', type: 'instruction', text: 'Walk twice in the corridor', when: '', entryAt: '2026-11-27T10:00:00Z' },
  ];
  assert.deepEqual(answerWithRules('Scan eppudu?', items).itemIds, ['x1']);
  assert.equal(answerWithRules('స్కాన్ ఎప్పుడు?', items).itemIds[0], 'x1');
  assert.equal(answerWithRules('Did they say anything about physiotherapy?', items).found, false);
});
