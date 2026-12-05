// Tests for site/rx-reality/rx.js (no DOM needed: the helpers under test are pure).
// Run: node --test site/tests/rx.test.js
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const RX = require('../rx-reality/rx.js');

const FIXTURE = JSON.parse(fs.readFileSync(path.join(__dirname, '..', '..', 'tests', 'fixtures', 'drugs.sample.json'), 'utf8'));
const D = FIXTURE.drugs;
const byName = (n) => D.find((d) => d.n === n);
const plain = (n) => ({ n: n, u: 'EA', p: 1, t: 'G', otc: false, gp: null, ndc: '00000000000' });

test('the sample fixture passes the same validator as the real file (AGENTS.md rule 12)', () => {
  assert.doesNotThrow(() => RX.validateDrugs(FIXTURE));
  assert.match(FIXTURE.source, /SAMPLE/);
});

test('calcPrices: wholesale x quantity, fair cash = wholesale x 1.15 + $6 (rule 1)', () => {
  const r = RX.calcPrices(0.04, 30);
  assert.ok(Math.abs(r.wholesale - 1.2) < 1e-9);
  assert.equal(RX.money(r.fairCash), '$7.38'); // 1.20 * 1.15 + 6.00
  assert.equal(RX.money(RX.calcPrices(0.528, 15).fairCash), '$15.11');
});

test('calcPrices edge case: zero quantity keeps only the dispensing fee, no NaN', () => {
  assert.equal(RX.calcPrices(0.04, 0).wholesale, 0);
  assert.equal(RX.money(RX.calcPrices(0.04, 0).fairCash), '$6.00');
});

test('cleanQty: whole number 1..MAX_QTY, else the unit default (empty, zero, negative, text, fraction, over the cap)', () => {
  assert.equal(RX.cleanQty('', 'EA'), 30);
  assert.equal(RX.cleanQty(0, 'GM'), 15);
  assert.equal(RX.cleanQty(-5, 'ML'), 30);
  assert.equal(RX.cleanQty('abc', 'EA'), 30);
  assert.equal(RX.cleanQty(2.9, 'EA'), 2);
  assert.equal(RX.cleanQty(1, 'EA'), 1);
  assert.equal(RX.cleanQty(RX.MAX_QTY, 'EA'), RX.MAX_QTY);
  assert.equal(RX.cleanQty(RX.MAX_QTY + 1, 'EA'), RX.MAX_QTY);
  assert.equal(RX.cleanQty(5, 'XX'), 5);
});

test('unit presets match the PRD (FR-2.2)', () => {
  assert.deepEqual(RX.UNIT_PRESETS.EA.presets, [30, 60, 90]);
  assert.deepEqual(RX.UNIT_PRESETS.GM.presets, [5, 15, 30]);
  assert.deepEqual(RX.UNIT_PRESETS.ML.presets, [10, 30, 100]);
});

test('genericSavings: percent saved, null without a lower generic price', () => {
  assert.equal(RX.genericSavings(byName('ELIQUIS 5 MG TABLET')), 96);
  assert.equal(RX.genericSavings(byName('ATORVASTATIN CALCIUM 20 MG TABLET')), null);
  assert.equal(RX.genericSavings({ p: 1, gp: 2 }), null);
  assert.equal(RX.genericSavings({ p: 1, gp: 1 }), null);
});

test('rankSearch: every token must match, shorter names first, no match gives nothing (FR-1.2)', () => {
  assert.deepEqual(RX.rankSearch(D, 'acyclovir oint').map((d) => d.n), ['ACYCLOVIR 5% OINTMENT']);
  assert.equal(RX.rankSearch(D, 'acyclovir')[0].n, 'ACYCLOVIR 5% CREAM'); // shortest name first
  assert.equal(RX.rankSearch(D, 'zzz').length, 0);
});

test('rankSearch: a name that starts with the first token beats one that only contains it', () => {
  const list = [plain('X ZOLE ACID'), plain('ZOLE PLUS LONGER NAME HERE')];
  assert.equal(RX.rankSearch(list, 'zole')[0].n, 'ZOLE PLUS LONGER NAME HERE');
});

test('rankSearch: empty and blank queries return nothing; case and extra spaces do not matter', () => {
  assert.deepEqual(RX.rankSearch(D, ''), []);
  assert.deepEqual(RX.rankSearch(D, '   '), []);
  assert.deepEqual(RX.rankSearch(D, null), []);
  assert.equal(RX.rankSearch(D, '  LISINOPRIL   10 ').length, 1);
});

test('rankSearch: the result is capped (under, exactly at, and over the limit)', () => {
  const many = Array.from({ length: 40 }, (_, i) => plain('DRUG ' + String(i).padStart(2, '0')));
  assert.equal(RX.rankSearch(many, 'drug').length, 25);
  assert.equal(RX.rankSearch(many.slice(0, 25), 'drug').length, 25);
  assert.equal(RX.rankSearch(many.slice(0, 24), 'drug').length, 24);
  assert.equal(RX.rankSearch(many, 'drug', 3).length, 3);
});

test('siblings: other forms of the same first word, never the drug itself, capped at 8', () => {
  const oint = byName('ACYCLOVIR 5% OINTMENT');
  assert.deepEqual(RX.siblings(D, oint).map((d) => d.n).sort(), ['ACYCLOVIR 5% CREAM', 'ACYCLOVIR 800 MG TABLET']);
  const word = Array.from({ length: 12 }, (_, i) => plain('AMOX ' + i));
  assert.equal(RX.siblings(word, word[0]).length, 8);
  assert.equal(RX.siblings(D, byName('LISINOPRIL 10 MG TABLET')).length, 0);
});

test('outbound links: slug is letters and digits of the first word; the URLs are https', () => {
  assert.equal(RX.goodRxSlug({ n: 'ATORVASTATIN CALCIUM 20 MG TABLET' }), 'atorvastatin');
  assert.equal(RX.goodRxSlug({ n: 'CO-TRIMOXAZOLE 800 MG' }), 'cotrimoxazole');
  assert.equal(RX.goodRxUrl({ n: 'ELIQUIS 5 MG TABLET' }), 'https://www.goodrx.com/eliquis');
  assert.ok(RX.safeUrl(RX.COST_PLUS_URL));
});

test('scripts name the shown drug and cover the four reasons (rule 9)', () => {
  const d = byName('ELIQUIS 5 MG TABLET');
  assert.deepEqual(Object.keys(RX.PLAYBOOKS), ['prior-auth', 'non-formulary', 'high-copay', 'daw-brand']);
  for (const reason of Object.keys(RX.PLAYBOOKS)) {
    assert.match(RX.doctorMessage(reason, d, 'Patel'), /ELIQUIS 5 MG TABLET/);
    assert.match(RX.doctorMessage(reason, d, 'Patel'), /Dr\. Patel/);
    assert.ok(!/\[DRUG\]/.test(RX.pharmacistScript(reason, d)));
  }
  assert.match(RX.doctorMessage('prior-auth', d, ''), /Dr\. \[Name\]/); // no name given: a visible placeholder
  assert.match(RX.doctorMessage('nonsense', d, 'x'), /prior authorization/); // unknown reason: the first playbook
});

test('scripts clean control and bidirectional characters out of a hostile drug name (rule 5)', () => {
  const msg = RX.doctorMessage('prior-auth', { n: 'EVIL‮ DRUG\u0007' }, 'a​b');
  assert.ok(!/[‮\u0007​]/.test(msg));
});

test('validateDrugs rejects every malformed shape with a plain message', () => {
  const ok = () => JSON.parse(JSON.stringify(FIXTURE));
  const bad = (mutate, re) => { const f = ok(); mutate(f); assert.throws(() => RX.validateDrugs(f), re); };
  assert.throws(() => RX.validateDrugs(null), /not an object/);
  assert.throws(() => RX.validateDrugs([]), /not an object/);
  bad((f) => { f.as_of = '11/30/2026'; }, /as_of/);
  bad((f) => { f.as_of = '2026-13-45'; }, /as_of/);
  bad((f) => { f.source = ''; }, /source/);
  bad((f) => { f.drugs = []; f.count = 0; }, /empty/);
  bad((f) => { f.count = 99; }, /count/);
  bad((f) => { f.drugs[0].n = '  '; }, /blank/);
  bad((f) => { f.drugs[0].u = 'TAB'; }, /unit/);
  bad((f) => { f.drugs[0].p = 0; }, /positive/);
  bad((f) => { f.drugs[0].p = '0.04'; }, /positive/);
  bad((f) => { f.drugs[0].p = null; }, /positive/);
  bad((f) => { f.drugs[0].t = 'X'; }, /type/);
  bad((f) => { f.drugs[0].otc = 'N'; }, /otc/);
  bad((f) => { f.drugs[0].gp = 0; }, /gp/);
  bad((f) => { f.drugs[0].ndc = '123'; }, /ndc/);
  bad((f) => { f.drugs[0] = null; }, /not an object/);
});

test('validateDrugs accepts the B-BIO class that the real CMS file contains', () => {
  const f = JSON.parse(JSON.stringify(FIXTURE));
  f.drugs[0].t = 'B-BIO';
  assert.doesNotThrow(() => RX.validateDrugs(f));
  assert.ok(RX.TYPE_LABELS['B-BIO']);
});

test('validateDrugs rejects inherited property names and impossible dates', () => {
  const bad = (mutate, re) => { const f = JSON.parse(JSON.stringify(FIXTURE)); mutate(f); assert.throws(() => RX.validateDrugs(f), re); };
  bad((f) => { f.drugs[0].t = 'toString'; }, /type/);
  bad((f) => { f.drugs[0].t = '__proto__'; }, /type/);
  bad((f) => { f.drugs[0].u = 'constructor'; }, /unit/);
  bad((f) => { f.drugs[0].u = ['EA']; }, /unit/);
  bad((f) => { f.drugs[0].t = ['G']; }, /type/);
  bad((f) => { f.as_of = '2026-02-30'; }, /as_of/);
  bad((f) => { f.as_of = '2026-04-31'; }, /as_of/);
  const leap = JSON.parse(JSON.stringify(FIXTURE)); leap.as_of = '2028-02-29';
  assert.doesNotThrow(() => RX.validateDrugs(leap));
});

test('safeUrl accepts only http(s); clean strips invisible characters', () => {
  assert.ok(RX.safeUrl('https://www.goodrx.com/eliquis'));
  assert.equal(RX.safeUrl('javascript:alert(1)'), null);
  assert.equal(RX.safeUrl('data:text/html,x'), null);
  assert.equal(RX.safeUrl(''), null);
  assert.equal(RX.safeUrl(null), null);
  assert.equal(RX.clean('  a‮b\n\tc  '), 'a b c');
  assert.equal(RX.clean(null), '');
});
