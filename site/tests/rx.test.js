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
  assert.equal(RX.cleanQty(0, 'GM'), 1);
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
  assert.deepEqual(RX.UNIT_PRESETS.GM.presets, [1, 5, 15, 30]);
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

// ---- T3: search view, filters, price card, cancellation, load errors ----------------------------------------------

const many = (n, mk) => Array.from({ length: n }, (_, i) => Object.assign(plain('AMOX ' + String(i).padStart(3, '0')), mk ? mk(i) : {}));

test('searchView: an empty or blank query shows nothing (the page shows the quick tries instead)', () => {
  assert.equal(RX.searchView(D, '').shown.length, 0);
  assert.equal(RX.searchView(D, '   ').total, 0);
  assert.equal(RX.searchView(D, null).shown.length, 0);
});

test('searchView: exactly 25 results are all shown, 26 are capped at 25 with the true total', () => {
  assert.equal(RX.searchView(many(25), 'amox').shown.length, 25);
  const v = RX.searchView(many(26), 'amox');
  assert.equal(v.shown.length, 25);
  assert.equal(v.total, 26);
});

test('searchView: filters and live counts agree with each other', () => {
  const v = RX.searchView(D, 'acyclovir', {});
  assert.equal(v.total, 3);
  assert.deepEqual([v.counts.type.all, v.counts.type.G, v.counts.type.B], [3, 3, 0]);
  assert.deepEqual([v.counts.unit.EA, v.counts.unit.GM, v.counts.unit.ML], [1, 2, 0]);
  const gm = RX.searchView(D, 'acyclovir', { unit: 'GM' });
  assert.equal(gm.total, 2);
  assert.equal(gm.counts.type.G, 2, 'type counts respect the unit filter');
  assert.equal(gm.counts.unit.EA, 1, 'unit counts ignore the unit filter itself');
  assert.equal(RX.searchView(D, 'eliquis', { type: 'G' }).total, 0);
  assert.equal(RX.searchView(D, 'eliquis', { type: 'B' }).total, 1);
});

test('searchView: B-ANDA and B-BIO count as brand', () => {
  const rows = [Object.assign(plain('X ONE'), { t: 'B-ANDA' }), Object.assign(plain('X TWO'), { t: 'B-BIO' }), plain('X THREE')];
  const v = RX.searchView(rows, 'x', { type: 'B' });
  assert.equal(v.total, 2);
  assert.equal(v.counts.type.B, 2);
});

test('searchView: names with %, /, quotes and very long text do not break the search', () => {
  const rows = [plain('ACYCLOVIR 5% OINTMENT'), plain('A/B "QUOTED" \'X\' TABLET'), plain('LONG ' + 'W'.repeat(5000))];
  assert.equal(RX.searchView(rows, '5%').total, 1);
  assert.equal(RX.searchView(rows, 'a/b "quoted"').total, 1);
  assert.equal(RX.searchView(rows, 'long').shown[0].n.length, 5005);
  assert.equal(RX.searchView(rows, '[').total, 0);
  assert.equal(RX.searchView(rows, '.*').total, 0, 'the query is text, not a regular expression');
});

test('searchView: a result with a generic price but a normal price is still a result', () => {
  assert.equal(RX.searchView([Object.assign(plain('Z BRAND'), { t: 'B', gp: 0.5 })], 'z').total, 1);
});

test('generation: a newer start or cancel makes the older token stale (rule 8)', () => {
  const g = RX.generation();
  const a = g.next();
  assert.ok(g.current(a));
  const b = g.next();
  assert.ok(!g.current(a) && g.current(b));
  g.cancel();
  assert.ok(!g.current(b));
});

test('loadDrugs with a fake fetch: a late answer of an older load can be recognised and dropped (rule 8)', async () => {
  const gen = RX.generation();
  const pending = [];
  const fakeFetch = () => new Promise((resolve) => pending.push(resolve));
  const drawn = [];
  const start = (label) => {
    const t = gen.next();
    return RX.loadDrugs(undefined, fakeFetch).then((data) => { if (gen.current(t)) drawn.push(label + ':' + data.count); });
  };
  const first = start('old');
  const second = start('new');
  const answer = (count) => ({ ok: true, json: () => Promise.resolve(Object.assign({}, FIXTURE, { count: count, drugs: many(count) })) });
  pending[1](answer(2));      // the newer one answers first
  await second;
  pending[0](answer(3));      // the older one answers late
  await first;
  assert.deepEqual(drawn, ['new:2']);
});

test('loadDrugs rejects on HTTP errors and invalid files instead of resolving', async () => {
  await assert.rejects(RX.loadDrugs(undefined, () => Promise.resolve({ ok: false, status: 404 })), /HTTP 404/);
  await assert.rejects(RX.loadDrugs(undefined, () => Promise.resolve({ ok: true, json: () => Promise.resolve({ nope: 1 }) })), /drugs\.json/);
  await assert.rejects(RX.loadDrugs(undefined, () => Promise.resolve({ ok: true, json: () => Promise.reject(new SyntaxError('Unexpected token')) })), /Unexpected token/);
});

test('unitPrice shows the data precision, never fewer than two decimals', () => {
  assert.equal(RX.unitPrice(0.36675), '$0.36675');
  assert.equal(RX.unitPrice(0.04), '$0.04');
  assert.equal(RX.unitPrice(5), '$5.00');
  assert.equal(RX.unitPrice(310.75), '$310.75');
  assert.equal(RX.unitPrice(0.1), '$0.10');
});

test('cardModel: wholesale = p x qty and fair cash = RX.calcPrices (the same numbers the page draws)', () => {
  const m = RX.cardModel(byName('ACYCLOVIR 5% OINTMENT'), 15, '2026-12-02');
  assert.equal(m.wholesale, RX.money(0.528 * 15));
  assert.equal(m.fairCash, RX.money(RX.calcPrices(0.528, 15).fairCash));
  assert.equal(m.perUnit, '$0.528 / GM');
  assert.deepEqual(m.presets, [1, 5, 15, 30]);
  assert.match(m.asOfNote, /as of 2026-12-02/);
  assert.equal(m.saving, null);
});

test('cardModel: quantity edge cases come out through cleanQty (empty, 0, negative, text, fraction, over the limit)', () => {
  const d = byName('LISINOPRIL 10 MG TABLET');
  const q = (v) => RX.cardModel(d, v).qty;
  assert.equal(q(''), 30);
  assert.equal(q(0), 30);
  assert.equal(q(-5), 30);
  assert.equal(q('abc'), 30);
  assert.equal(q(2.9), 2);
  assert.equal(q(9999), 9999);
  assert.equal(q(10000), 9999);
  assert.equal(q(1), 1);
  assert.equal(q(NaN), 30);
  assert.equal(q(Infinity), 30);
});

test('cardModel: a very long or hostile name is cleaned, not trusted', () => {
  const m = RX.cardModel(plain('EVIL‮ DRUG\u0007' + 'x'.repeat(400)), 30);
  assert.ok(!/[‮\u0007]/.test(m.name));
});

test('qtyForUnit keeps the quantity within a unit and resets across units', () => {
  assert.equal(RX.qtyForUnit(60, 'EA', 'EA'), 60);
  assert.equal(RX.qtyForUnit(60, 'EA', 'GM'), 1);
  assert.equal(RX.qtyForUnit(60, 'GM', 'ML'), 30);
});

test('describeLoadError: offline, missing, invalid and other each get plain words', () => {
  assert.match(RX.describeLoadError(new Error('Failed to fetch'), false).title, /offline/);
  assert.match(RX.describeLoadError(new Error('HTTP 404'), true).title, /missing/);
  assert.match(RX.describeLoadError(new Error('drugs.json: count (2) does not match'), true).title, /not valid/);
  const other = RX.describeLoadError(new TypeError('x'), true);
  assert.match(other.title, /could not be loaded/);
  assert.ok(RX.describeLoadError(null, true).text.length > 10);
});

// ---- T4: other forms and brand-vs-generic --------------------------------------------------------------------------

test('formsView: acyclovir ointment lists the cream and the tablet, each with its own unit', () => {
  const v = RX.formsView(D, byName('ACYCLOVIR 5% OINTMENT'));
  assert.equal(v.total, 2);
  const cream = v.items.find((i) => i.name === 'ACYCLOVIR 5% CREAM');
  assert.equal(cream.perUnit, '$9.00 / GM');
  assert.equal(cream.otherUnit, false);
  const tablet = v.items.find((i) => i.name === 'ACYCLOVIR 800 MG TABLET');
  assert.equal(tablet.perUnit, '$0.20 / EA');
  assert.equal(tablet.otherUnit, true, 'EA and GM are never compared as if equal');
});

test('formsView: no siblings, exactly 8, and 9 (capped at 8 with the true total)', () => {
  assert.deepEqual(RX.formsView(D, byName('OZEMPIC 0.25-0.5 MG/DOSE PEN')), { total: 0, items: [] });
  const base = plain('FORMY 1 MG TABLET');
  const eight = [base].concat(Array.from({ length: 8 }, (_, i) => plain('FORMY F' + i)));
  const nine = eight.concat([plain('FORMY F8')]);
  assert.equal(RX.formsView(eight, base).items.length, 8);
  assert.equal(RX.formsView(eight, base).total, 8);
  assert.equal(RX.formsView(nine, base).items.length, 8);
  assert.equal(RX.formsView(nine, base).total, 9);
});

test('formsView never lists the drug itself and does not match a longer first word', () => {
  const a = plain('ACYCLOVIR 5% CREAM');
  const b = plain('ACYCLOVIRX 1 MG TABLET');
  const v = RX.formsView([a, b], a);
  assert.equal(v.total, 0);
});

test('savingLine: brand with a lower generic shows both totals for the same quantity and the percent', () => {
  const m = RX.cardModel(byName('ELIQUIS 5 MG TABLET'), 60);
  const line = RX.savingLine(m);
  assert.match(line, /96% lower/);
  assert.ok(line.includes(RX.money(0.35 * 60)) && line.includes(RX.money(8.85 * 60)));
  assert.ok(line.includes('60 EA'));
});

test('savingLine is null when there is no generic price, or it is equal to or higher than the brand price', () => {
  assert.equal(RX.savingLine(RX.cardModel(byName('ACYCLOVIR 5% OINTMENT'), 15)), null);
  assert.equal(RX.savingLine(RX.cardModel(Object.assign(plain('B1'), { t: 'B', gp: 1 }), 30)), null, 'equal');
  assert.equal(RX.savingLine(RX.cardModel(Object.assign(plain('B2'), { t: 'B', gp: 2 }), 30)), null, 'higher');
  assert.equal(RX.savingLine(RX.cardModel(Object.assign(plain('B3'), { t: 'B', gp: 0 }), 30)), null, 'zero');
});

// ---- T5: links, scripts, copy -------------------------------------------------------------------------------------

test('handoff: both links pass safeUrl and are https', () => {
  const h = RX.handoff(byName('ELIQUIS 5 MG TABLET'), 'prior-auth', '');
  assert.equal(h.goodRx.href, 'https://www.goodrx.com/eliquis');
  assert.equal(h.costPlus.href, RX.COST_PLUS_URL);
});

test('handoff: the scripts name the drug exactly as the card does (rule 9) and follow the reason', () => {
  const d = byName('ACYCLOVIR 5% OINTMENT');
  const card = RX.cardModel(d, 15);
  Object.keys(RX.PLAYBOOKS).forEach((r) => {
    const h = RX.handoff(d, r, 'Lee');
    assert.ok(h.pharm.length > 20 && h.reason === r);
    assert.ok(h.doc.includes(card.name), r);
    assert.ok(h.doc.includes('Dr. Lee'), r);
  });
  assert.notEqual(RX.handoff(d, 'prior-auth', '').doc, RX.handoff(d, 'high-copay', '').doc);
});

test('handoff: no doctor name falls back to [Name]; a very long or hostile name is cut and cleaned', () => {
  const d = byName('LISINOPRIL 10 MG TABLET');
  assert.ok(RX.handoff(d, 'prior-auth', '').doc.includes('Dr. [Name]'));
  assert.ok(RX.handoff(d, 'prior-auth', '   ').doc.includes('Dr. [Name]'));
  const long = RX.handoff(d, 'prior-auth', 'A'.repeat(500) + '‮').doc;
  assert.ok(long.includes('A'.repeat(RX.DOCTOR_NAME_MAX)) && !long.includes('A'.repeat(RX.DOCTOR_NAME_MAX + 1)) && !long.includes('‮'));
});

test('handoff: switching drug never shows the previous drug (no stale text)', () => {
  const a = RX.handoff(byName('ELIQUIS 5 MG TABLET'), 'daw-brand', 'Lee');
  const b = RX.handoff(byName('LISINOPRIL 10 MG TABLET'), 'daw-brand', 'Lee');
  assert.ok(a.doc.includes('ELIQUIS') && !b.doc.includes('ELIQUIS') && b.doc.includes('LISINOPRIL'));
});

test('handoff: an unknown reason falls back to prior authorization, including inherited names', () => {
  ['', null, undefined, 'nope', 'constructor', '__proto__', ['prior-auth']].forEach((r) => assert.equal(RX.reasonKey(r), 'prior-auth'));
  assert.equal(RX.reasonKey('daw-brand'), 'daw-brand');
});

test('handoff: a drug with unusual characters still gets a safe link', () => {
  const h = RX.handoff(plain('%/"<>& BAD NAME'), 'prior-auth', '');
  assert.ok(h.goodRx === null || /^https:\/\/www\.goodrx\.com\/[a-z0-9]*$/.test(h.goodRx.href));
});

test('copyText: copies exactly the text it is given; denied, missing and throwing clipboards give false, never an error', async () => {
  let got = null;
  assert.equal(await RX.copyText('hello', { writeText: (t) => { got = t; return Promise.resolve(); } }), true);
  assert.equal(got, 'hello');
  assert.equal(await RX.copyText('x', { writeText: () => Promise.reject(new Error('NotAllowedError')) }), false);
  assert.equal(await RX.copyText('x', { writeText: () => { throw new Error('sync'); } }), false);
  assert.equal(await RX.copyText('x', undefined), false);
  assert.equal(await RX.copyText('x', {}), false);
});

// ---- T6: on-device AI (rule 7: never a price, never required) ---------------------------------------------------------

test('aiPrompt carries only the drug, reason, quantity and the optional note: no price, no doctor name', () => {
  const d = byName('ELIQUIS 5 MG TABLET');
  const p = RX.aiPrompt('prior-auth', d, 60, 'I had a rash last time.');
  assert.ok(p.includes('ELIQUIS 5 MG TABLET') && p.includes('Prior authorization') && p.includes('60 tablets') && p.includes('I had a rash last time.'));
  assert.ok(!/\$|8\.85|0\.35|fair cash|wholesale/i.test(p.replace('Do not mention any price, cost figure, dollar amount or percentage.', '')));
  assert.ok(p.includes('[NAME]'), 'the doctor name is a slot the page fills in later');
});

test('aiPrompt: no note adds no note line; a hostile or very long note is cleaned and cut', () => {
  const d = byName('LISINOPRIL 10 MG TABLET');
  assert.ok(!/patient also wants/.test(RX.aiPrompt('high-copay', d, 30, '')));
  assert.ok(!/patient also wants/.test(RX.aiPrompt('high-copay', d, 30, undefined)));
  const p = RX.aiPrompt('high-copay', d, 30, 'x'.repeat(5000) + '‮');
  assert.ok(!p.includes('‮') && !p.includes('x'.repeat(RX.AI_NOTE_MAX + 1)));
});

test('aiReplyOk rejects empty, too short, price-stating and name-changing replies (the template stays)', () => {
  const d = byName('ELIQUIS 5 MG TABLET');
  [undefined, null, '', '   ', 'ok', '\u0007\u0007\u0007'].forEach((raw) => assert.equal(RX.aiReplyOk(raw, d).ok, false, String(raw)));
  assert.equal(RX.aiReplyOk('Hi Dr. [NAME], please approve ELIQUIS 5 MG TABLET, it costs $450 a month.', d).ok, false);
  assert.equal(RX.aiReplyOk('Hi Dr. [NAME], please approve ELIQUIS 5 MG TABLET, around 450 dollars a month.', d).ok, false);
  assert.equal(RX.aiReplyOk('Hi Dr. [NAME], please approve apixaban, thank you very much.', d).ok, false);
});

test('fillDoctorName puts the name in after the model answered, and falls back to [Name]', () => {
  assert.equal(RX.fillDoctorName('Hi Dr. [NAME], and again [NAME]', 'Lee'), 'Hi Dr. Lee, and again Lee');
  assert.equal(RX.fillDoctorName('Hi Dr. [NAME],', ''), 'Hi Dr. [Name],');
  assert.ok(!RX.fillDoctorName('Hi Dr. [NAME],', 'A'.repeat(500)).includes('A'.repeat(RX.DOCTOR_NAME_MAX + 1)));
});

test('cleanBlock keeps paragraphs, drops control and bidi characters and collapses blank runs', () => {
  assert.equal(RX.cleanBlock('a  b\n\n\n\nc‮\u0007 d'), 'a b\n\nc d');
  assert.equal(RX.cleanBlock(null), '');
});

// ---- Review round 1 of the page: tests that failed before the fixes -------------------------------------------------

test('replacement patterns in a name ($&, $1, $`) are plain text in every script and prompt', () => {
  const d = byName('LISINOPRIL 10 MG TABLET');
  const doc = RX.handoff(d, 'prior-auth', "O$&Neil $1 $` $'").doc;
  assert.ok(doc.includes("Dr. O$&Neil $1 $` $'"), doc);
  const weird = plain('A$&B $1 TABLET');
  assert.ok(RX.handoff(weird, 'prior-auth', 'Lee').doc.includes('A$&B $1 TABLET'));
  assert.ok(RX.handoff(weird, 'high-copay', 'Lee').pharm.length > 0);
  assert.ok(RX.aiPrompt('prior-auth', weird, 30, '').includes('A$&B $1 TABLET'));
  assert.ok(RX.aiPrompt('prior-auth', weird, 30, '').includes('Hi Dr. [NAME]'));
});

test('describeLoadError shows no raw browser text: bad JSON, HTTP codes and unknown errors get plain words', () => {
  const html = new SyntaxError('Unexpected token \'<\', "<!DOCTYPE "... is not valid JSON');
  const a = RX.describeLoadError(html, true);
  assert.ok(!/DOCTYPE|Unexpected|token/.test(a.title + a.text));
  assert.match(a.title, /damaged|not valid|could not be read/);
  const e403 = RX.describeLoadError(new Error('HTTP 403'), true);
  assert.ok(!/HTTP 403/.test(e403.text) && e403.title.length > 5);
  const e500 = RX.describeLoadError(new Error('HTTP 503'), true);
  assert.match(e500.text, /server|later/);
  assert.ok(!/check your connection/i.test(e500.text), 'a server fault is not a connection problem');
  const other = RX.describeLoadError(new TypeError('Failed to fetch'), true);
  assert.ok(!/Failed to fetch/.test(other.text));
});

test('describeAiError never shows the browser message', () => {
  assert.ok(!/secret detail/.test(RX.describeAiError(new Error('secret detail'))));
  assert.match(RX.describeAiError({ name: 'NotAllowedError', message: 'x' }), /did not allow/);
  assert.match(RX.describeAiError({ name: 'QuotaExceededError' }), /too long/);
  assert.ok(RX.describeAiError(null).length > 10);
});

test('the genericWholesale in the saving line comes from calcPrices, like every other price', () => {
  const d = byName('ELIQUIS 5 MG TABLET');
  assert.equal(RX.cardModel(d, 45).saving.genericWholesale, RX.money(RX.calcPrices(d.gp, 45).wholesale));
});

test('quick-try chips (rule 12): each finds something in the sample, and the brand-vs-generic chip shows a saving', () => {
  const html = fs.readFileSync(path.join(__dirname, '..', 'rx-reality', 'index.html'), 'utf8');
  const chips = [...html.matchAll(/data-rx-q="([^"]+)"/g)].map((m) => m[1]);
  assert.equal(chips.length, 6);
  chips.forEach((q) => assert.ok(RX.searchView(D, q).total > 0, 'sample: ' + q));
  const brand = RX.searchView(D, brandChipQuery(html)).shown[0];
  assert.ok(RX.savingLine(RX.cardModel(brand, 30)), 'the Brand vs generic chip must show a saving');
});

function brandChipQuery(html) { return /data-rx-q="([^"]+)">Brand vs generic/.exec(html)[1]; }

test('quick-try chips (rule 12) also find something in the real file when it is present', (t) => {
  const real = path.join(__dirname, '..', '..', 'data', 'drugs.json');
  if (!fs.existsSync(real)) return t.skip('data/drugs.json is not built');
  const data = RX.validateDrugs(JSON.parse(fs.readFileSync(real, 'utf8')));
  const html = fs.readFileSync(path.join(__dirname, '..', 'rx-reality', 'index.html'), 'utf8');
  [...html.matchAll(/data-rx-q="([^"]+)"/g)].forEach((m) => assert.ok(RX.searchView(data.drugs, m[1]).total > 0, 'real: ' + m[1]));
  const brand = RX.searchView(data.drugs, brandChipQuery(html)).shown[0];
  assert.ok(RX.savingLine(RX.cardModel(brand, 30)), 'real: the Brand vs generic chip must show a saving');
});

test('genericSavings: below 1% is no saving; the callout and the card badge stay hidden', () => {
  assert.equal(RX.genericSavings({ p: 10, gp: 9.97 }), null);
  assert.equal(RX.genericSavings({ p: 10, gp: 9.9 }), 1);
  assert.equal(RX.cardModel(Object.assign(plain('B9'), { t: 'B', p: 10, gp: 9.97 }), 30).saving, null);
});

test('fill is one pass: a [NAME] inside a drug name stays text in the drug name', () => {
  const doc = RX.handoff(plain('EVIL [NAME] TABLET'), 'prior-auth', 'Lee').doc;
  assert.ok(doc.includes('EVIL [NAME] TABLET') && doc.includes('Dr. Lee'));
});

test('aiPrompt: a blank, whitespace-only or invisible-character note adds no note line', () => {
  const d = byName('LISINOPRIL 10 MG TABLET');
  ['  ', '\u200b', '\u202e\u0007', '\n\t'].forEach((n) => assert.ok(!/patient also wants/.test(RX.aiPrompt('prior-auth', d, 30, n)), JSON.stringify(n)));
});

test('unitPrice never shows a real positive price as $0.00', () => {
  assert.equal(RX.unitPrice(0.000004), '<$0.00001');
  assert.equal(RX.unitPrice(0.00001), '$0.00001');
  assert.equal(RX.unitPrice(0.000005), '$0.00001');
});

test('handoff: a drug whose first word has no letters or digits gets no GoodRx link (not the home page)', () => {
  assert.equal(RX.handoff(plain('(()) 5% BAG'), 'prior-auth', '').goodRx, null);
  assert.equal(RX.handoff(plain('+ ODD'), 'prior-auth', '').goodRx, null);
  assert.ok(RX.handoff(plain('DEXTROSE 5% BAG'), 'prior-auth', '').goodRx);
});

test('parseQty: whole numbers from 1 are used (clamped to 9999); empty, 0, negative, text and non-finite mean keep the priced quantity', () => {
  assert.equal(RX.parseQty('45'), 45);
  assert.equal(RX.parseQty(' 7 '), 7);
  assert.equal(RX.parseQty('2.9'), 2);
  assert.equal(RX.parseQty('1'), 1);
  assert.equal(RX.parseQty('9999'), 9999);
  assert.equal(RX.parseQty('10000'), 9999);
  assert.equal(RX.parseQty('99999999999999999999'), 9999);
  ['', '   ', '0', '0.5', '-5', 'abc', 'NaN', 'Infinity', null, undefined].forEach((v) => assert.equal(RX.parseQty(v), null, String(v)));
});

test('aiReplyOk: a unit word that only starts like a listed one (daysworth, mgmt) is not a quantity', () => {
  const d = byName('LISINOPRIL 10 MG TABLET');
  assert.equal(RX.aiReplyOk('Hi Dr. [NAME], LISINOPRIL 10 MG TABLET would cost 15 mgmt fee, please help.', d).ok, false);
  assert.equal(RX.aiReplyOk('Hi Dr. [NAME], LISINOPRIL 10 MG TABLET would cost 25 daysworth, please help.', d).ok, false);
});

test('parseQty and cleanQty reject exponent, hex and binary spellings (one parser for both)', () => {
  ['1e3', '0x10', '0b11', '1e400', '+5', '5e0', '٣'].forEach((v) => {
    assert.equal(RX.parseQty(v), null, v);
    assert.equal(RX.cleanQty(v, 'EA'), 30, v);
  });
  assert.equal(RX.cleanQty('12', 'EA'), 12);
  assert.equal(RX.cleanQty(12.7, 'GM'), 12);
  assert.equal(RX.cleanQty(Infinity, 'GM'), 1);
  assert.equal(RX.cleanQty(' 0 ', 'ML'), 30);
});

// ---- Cost Plus search text, patches, insurance messages in plain English, prescription scan --------------------------------

test('costPlusTerm: the plain words to search Cost Plus for, cleaned and cut', () => {
  assert.equal(RX.costPlusTerm(byName('ACYCLOVIR 5% OINTMENT')), 'acyclovir 5% ointment');
  assert.ok(!/[‮\u0007]/.test(RX.costPlusTerm(plain('EVIL‮ DRUG\u0007'))));
  assert.equal(RX.costPlusTerm(plain('X'.repeat(500))).length, 80);
});

test('patch quick tries find the contraceptive and the menopause patch in the sample', () => {
  assert.ok(RX.searchView(D, 'xulane').total > 0);
  assert.ok(RX.searchView(D, 'estradiol patch').total > 0);
  assert.equal(RX.searchView(D, 'estradiol patch').shown[0].u, 'EA');
});

test('explainDenial: every common message and every example is recognised (rule 12)', () => {
  RX.DENIAL_EXAMPLES.forEach((ex) => assert.ok(RX.explainDenial(ex.text).matches.length > 0, ex.label));
  assert.equal(RX.DENIAL_EXAMPLES.length, 6);
  const ids = (t) => RX.explainDenial(t).matches.map((m) => m.id);
  assert.deepEqual(ids('75'), ['prior-auth']);
  assert.deepEqual(ids('Reject 75'), ['prior-auth']);
  assert.deepEqual(ids('reject code 70'), ['not-covered']);
  assert.deepEqual(ids('79'), ['refill-too-soon']);
  assert.deepEqual(ids('76'), ['quantity']);
  assert.deepEqual(ids('608'), ['step-therapy']);
  assert.deepEqual(ids('88'), ['safety-check']);
  assert.deepEqual(ids('PA required'), ['prior-auth']);
  assert.deepEqual(ids('Refill Too Soon, 12 days remaining'), ['refill-too-soon']);
  assert.deepEqual(ids('Deductible not met'), ['copay']);
  assert.deepEqual(ids('Dispense as written, brand medically necessary'), ['brand-only']);
  assert.deepEqual(ids('patient not covered'), ['coverage'], 'a patient problem is not a drug problem');
  assert.deepEqual(ids('No refills remaining'), ['no-refills']);
});

test('explainDenial: several codes give several explanations, once each', () => {
  const r = RX.explainDenial('Reject 75, 76 and 75');
  assert.deepEqual(r.matches.map((m) => m.id), ['prior-auth', 'quantity']);
  assert.deepEqual(r.codes, ['75', '76']);
});

test('explainDenial: empty, blank, unknown and look-alike text never invents a meaning', () => {
  assert.deepEqual(RX.explainDenial('').matches, []);
  assert.equal(RX.explainDenial('   ').empty, true);
  assert.equal(RX.explainDenial(null).empty, true);
  assert.equal(RX.explainDenial('hello there').matches.length, 0);
  assert.equal(RX.explainDenial('hello there').empty, false);
  assert.equal(RX.explainDenial('I take 75 mg once a day').matches.length, 0, 'a dose is not a reject code');
  assert.equal(RX.explainDenial('30 tablets').matches.length, 0);
  assert.equal(RX.explainDenial('12345').matches.length, 0);
});

test('explainDenial: a huge or hostile message is cut and never echoed', () => {
  const r = RX.explainDenial('<img src=x onerror=alert(1)> ' + 'a'.repeat(100000) + ' prior authorization');
  assert.equal(r.matches.length, 0, 'the match words past the 2,000-character cut are not read');
  assert.ok(!JSON.stringify(r).includes('onerror'));
  assert.equal(RX.explainDenial('‮75\u0007').matches[0].id, 'prior-auth');
});

test('every denial entry is complete: title, plain words, something to ask, and a script that exists or none', () => {
  RX.DENIALS.forEach((d) => {
    assert.ok(d.title && d.plain.length > 40 && d.ask.length >= 1, d.id);
    assert.ok(d.reason === null || RX.PLAYBOOKS[d.reason], d.id);
    assert.ok(d.codes.length + d.words.length > 0, d.id);
  });
  assert.equal(new Set(RX.DENIALS.map((d) => d.id)).size, RX.DENIALS.length);
});

test('matchScan: "20mg tablets" finds the 20 MG TABLET; a missing strength falls back to the name', () => {
  const rows = [plain('ATORVASTATIN CALCIUM 20 MG TABLET'), plain('ATORVASTATIN CALCIUM 40 MG TABLET'), plain('LISINOPRIL 10 MG TABLET')];
  const a = RX.matchScan(rows, { drug: 'Atorvastatin', strength: '20mg', form: 'tablets' });
  assert.equal(a.exact, true);
  assert.deepEqual(a.matches.map((d) => d.n), ['ATORVASTATIN CALCIUM 20 MG TABLET']);
  const b = RX.matchScan(rows, { drug: 'Atorvastatin', strength: '80 mg', form: 'tablet' });
  assert.equal(b.exact, false);
  assert.equal(b.matches.length, 2, 'same name, other strengths: the person picks');
  const c = RX.matchScan(rows, { drug: 'Lipitor', strength: '', form: '' });
  assert.deepEqual(c.matches, [], 'a brand name that is not in the file finds nothing, and says so');
});

test('matchScan: no more than 5 candidates, and odd characters do not break it', () => {
  const rows = Array.from({ length: 12 }, (_, i) => plain('AMOX ' + i + ' MG'));
  assert.equal(RX.matchScan(rows, { drug: 'amox', strength: '', form: '' }).matches.length, 5);
  assert.deepEqual(RX.matchScan(rows, { drug: '(((', strength: '', form: '' }).matches, []);
  assert.deepEqual(RX.matchScan(rows, { drug: '.*', strength: '', form: '' }).matches, []);
});

test('scanWords normalises strengths and plurals and nothing else', () => {
  assert.equal(RX.scanWords('Atorvastatin 20mg Tablets'), 'atorvastatin 20 mg tablet');
  assert.equal(RX.scanWords('Glass cream'), 'glass cream', 'a word ending in ss keeps it');
  assert.equal(RX.scanWords('0.5%  gel'), '0.5% gel');
});

test('the sample path is one variable (S3)', () => {
  assert.equal(RX.paths.sample, './sample-prescription.svg');
});

// ---- review of the scan / insurance-message commit -----------------------------------------------------------------------

test('matchScan: a strength is a whole number: warfarin 5 mg does not match 2.5, 7.5, 15 or 50', () => {
  const rows = ['WARFARIN 2.5 MG TABLET', 'WARFARIN 5 MG TABLET', 'WARFARIN 7.5 MG TABLET', 'WARFARIN 15 MG TABLET', 'WARFARIN 50 MG TABLET'].map(plain);
  const m = RX.matchScan(rows, { drug: 'Warfarin', strength: '5 mg', form: 'tablet' });
  assert.deepEqual(m.matches.map((d) => d.n), ['WARFARIN 5 MG TABLET']);
  assert.equal(m.exact, true);
  const half = RX.matchScan(rows, { drug: 'Warfarin', strength: '2.5mg.', form: 'tablets.' });
  assert.deepEqual(half.matches.map((d) => d.n), ['WARFARIN 2.5 MG TABLET'], 'a trailing full stop from the model is dropped');
});

test('matchScan: without a strength nothing is called exact', () => {
  const rows = [plain('WARFARIN 5 MG TABLET'), plain('WARFARIN 10 MG TABLET')];
  const m = RX.matchScan(rows, { drug: 'Warfarin', strength: '', form: '' });
  assert.equal(m.exact, false);
  assert.equal(m.matches.length, 2);
});

test('explainDenial: "patient is not covered" is the coverage card only; a state abbreviation is not prior authorization', () => {
  const ids = (t) => RX.explainDenial(t).matches.map((m) => m.id);
  assert.deepEqual(ids('Reject 65: Patient is not covered'), ['coverage']);
  assert.deepEqual(ids('Member was not covered on this date'), ['coverage']);
  assert.deepEqual(ids('Drug not covered by plan'), ['not-covered']);
  assert.deepEqual(ids('Pharmacy in Pittsburgh, PA: refill too soon'), ['refill-too-soon']);
  assert.deepEqual(ids('PA required'), ['prior-auth']);
  assert.deepEqual(ids('PA is needed'), ['prior-auth']);
  assert.deepEqual(ids('Prescription invalid, missing refills'), []);
  assert.deepEqual(ids('missing prescriber ID'), ['paperwork']);
  assert.deepEqual(ids('M/I Prescriber ID'), ['paperwork']);
});

test('scanWords: a thousands separator in a strength does not split it', () => {
  assert.equal(RX.scanWords('Metformin 1,000 mg'), 'metformin 1000 mg');
  const rows = [plain('METFORMIN 1000 MG TABLET'), plain('METFORMIN 500 MG TABLET')];
  assert.deepEqual(RX.matchScan(rows, { drug: 'Metformin', strength: '1,000 mg', form: 'tablet' }).matches.map((d) => d.n), ['METFORMIN 1000 MG TABLET']);
});

// ---- Tabs, demo mode, My list, plain-English terms, scans of several medicines and of rejection notices -----------------------

const SRC = (name) => fs.readFileSync(path.join(__dirname, '..', 'rx-reality', name), 'utf8');

test('parseMode: demo comes from ?demo or #demo, the tab from the hash; anything else is the normal Price tab', () => {
  assert.deepEqual(RX.parseMode('', ''), { demo: false, tab: 'price' });
  assert.deepEqual(RX.parseMode('?demo', ''), { demo: true, tab: 'price' });
  assert.deepEqual(RX.parseMode('?demo=1', ''), { demo: true, tab: 'price' });
  assert.deepEqual(RX.parseMode('?a=1&demo=true', ''), { demo: true, tab: 'price' });
  assert.deepEqual(RX.parseMode('', '#demo'), { demo: true, tab: 'price' });
  assert.deepEqual(RX.parseMode('', '#scan'), { demo: false, tab: 'scan' });
  assert.deepEqual(RX.parseMode('', '#insurance&demo'), { demo: true, tab: 'insurance' });
  assert.deepEqual(RX.parseMode('', '#demo,list'), { demo: true, tab: 'list' });
  assert.deepEqual(RX.parseMode('?x=1', '#DEMO'), { demo: true, tab: 'price' });
});

test('parseMode: off values, unknown words, bad percent-encoding and hostile text do not turn demo on or throw', () => {
  ['?demo=0', '?demo=false', '?demo=no', '?demo=off', '?demos', '?notdemo=1', '?demo%'].forEach((q) => assert.equal(RX.parseMode(q, '').demo, false, q));
  assert.deepEqual(RX.parseMode('?%E0%A4%A', '#nonsense'), { demo: false, tab: 'price' });
  assert.deepEqual(RX.parseMode(null, undefined), { demo: false, tab: 'price' });
  assert.equal(RX.parseMode('', '#__proto__').tab, 'price');
  assert.equal(RX.parseMode('', '#scan#list').tab, 'price', 'one # only');
});

test('buildHash is the inverse of parseMode for every tab and demo combination', () => {
  RX.TAB_IDS.forEach((tab) => [true, false].forEach((demo) => {
    const mode = RX.parseMode('', RX.buildHash(tab, demo));
    assert.deepEqual(mode, { demo: demo, tab: tab }, tab + ' ' + demo);
  }));
  assert.equal(RX.buildHash('price', false), '');
  assert.equal(RX.buildHash('nope', false), '');
  assert.equal(RX.buildHash('scan', true), '#scan&demo');
});

test('the page hides every demo-only item by default and marks them all', () => {
  const html = SRC('index.html');
  const demoTags = [...html.matchAll(/<[^>]*data-rx-demo[^>]*>/g)].map((m) => m[0]);
  assert.ok(demoTags.length >= 5, 'banner, quick tries, two sample buttons, example chips');
  demoTags.forEach((t) => assert.match(t, /\bhidden\b/, t));
  assert.ok(/data-rx-demo[^>]*>\s*<span class="rw-rx-chips-label">Quick tries/.test(html) || /aria-label="Quick tries" data-rx-demo/.test(html));
  ['rx-scan-sample', 'rx-deny-sample', 'rx-deny-chips', 'rx-demo-banner'].forEach((id) => assert.match(html, new RegExp('id="' + id + '"[^>]*data-rx-demo|data-rx-demo[^>]*id="' + id + '"'), id));
});

test('the glossary: every entry is complete and in plain words', () => {
  const keys = Object.keys(RX.GLOSSARY);
  assert.ok(keys.length >= 25);
  keys.forEach((k) => {
    const t = RX.GLOSSARY[k];
    assert.ok(t.label && t.label.length <= 40, k);
    assert.ok(t.plain.length >= 40 && t.plain.length <= 330, k + ' length ' + t.plain.length);
    assert.ok(/[.!?]$/.test(t.plain), k + ' ends like a sentence');
    assert.ok(!/\bCMS\b.*\bCMS\b/.test(t.plain), k);
  });
  assert.equal(RX.termHelp('nope'), null);
  assert.equal(RX.termHelp('constructor'), null);
  assert.equal(RX.termHelp('__proto__'), null);
});

test('the glossary covers every term key used in the page and in the app, and every term the fixed tables use', () => {
  const used = new Set();
  [...SRC('index.html').matchAll(/data-rx-term="([^"]+)"/g)].forEach((m) => used.add(m[1]));
  [...SRC('rx-app.js').matchAll(/termButton\('([^']+)'/g)].forEach((m) => used.add(m[1]));
  Object.values({ G: 'generic', B: 'brand', 'B-ANDA': 'brand-generic', 'B-BIO': 'biologic', EA: 'unit-ea', GM: 'unit-gm', ML: 'unit-ml', otc: 'otc', rx: 'rx' }).forEach((k) => used.add(k));
  RX.DENIALS.forEach((d) => { if (d.term) used.add(d.term); });
  assert.ok(used.size >= 15);
  used.forEach((k) => assert.ok(RX.termHelp(k), 'missing glossary entry: ' + k));
  ['disp', 'sig', 'days-supply', 'reject-code', 'prior-auth', 'nadac', 'fair-cash'].forEach((k) => assert.ok(used.has(k), k + ' is explained on the page'));
});

test('list: add, update the same medicine, remove, set quantity; the list is never changed in place', () => {
  const a = byName('LISINOPRIL 10 MG TABLET'), b = byName('ELIQUIS 5 MG TABLET');
  const empty = [];
  const r1 = RX.listAdd(empty, a, 90);
  assert.deepEqual(empty, []);
  assert.equal(r1.result, 'added');
  const r2 = RX.listAdd(r1.list, b, 60);
  const r3 = RX.listAdd(r2.list, a, 30);
  assert.equal(r3.result, 'updated');
  assert.equal(r3.list.length, 2);
  assert.equal(r3.list[0].qty, 30);
  assert.equal(r2.list[0].qty, 90, 'the older list is untouched');
  assert.equal(RX.listRemove(r3.list, a).length, 1);
  assert.equal(RX.listSetQty(r3.list, b, 7)[1].qty, 7);
  assert.equal(RX.listSetQty(r3.list, b, 'abc')[1].qty, 30, 'a bad quantity falls back to the unit default');
});

test('list: exactly LIST_MAX medicines fit, one more is refused and the list stays as it was', () => {
  let list = [];
  for (let i = 0; i < RX.LIST_MAX; i++) list = RX.listAdd(list, plain('DRUG ' + i), 30).list;
  assert.equal(list.length, RX.LIST_MAX);
  assert.equal(RX.listView(list).full, true);
  const over = RX.listAdd(list, plain('ONE MORE'), 30);
  assert.equal(over.result, 'full');
  assert.equal(over.list, list);
  assert.equal(RX.listAdd(list, list[0].drug, 5).result, 'updated', 'changing a medicine already on a full list is fine');
});

test('listView: each row uses the one formula and the totals are the sum of the rounded rows', () => {
  const a = byName('LISINOPRIL 10 MG TABLET'), b = byName('ACYCLOVIR 5% OINTMENT');
  const list = RX.listAdd(RX.listAdd([], a, 90).list, b, 15).list;
  const v = RX.listView(list);
  assert.equal(v.count, 2);
  assert.equal(v.rows[0].wholesale, RX.money(RX.calcPrices(a.p, 90).wholesale));
  assert.equal(v.rows[1].fairCash, RX.money(RX.calcPrices(b.p, 15).fairCash));
  const cents = (s) => Math.round(Number(s.slice(1)) * 100);
  assert.equal(cents(v.wholesale), v.rows.reduce((t, r) => t + cents(r.wholesale), 0), 'the totals add up to the cent');
  assert.equal(cents(v.fairCash), v.rows.reduce((t, r) => t + cents(r.fairCash), 0));
  assert.equal(RX.listView([]).count, 0);
  assert.equal(RX.listView([]).wholesale, '$0.00');
});

test('listView: many rows with awkward cents still add up exactly', () => {
  const rows = Array.from({ length: 20 }, (_, i) => Object.assign(plain('R' + i), { p: 0.01234 + i * 0.00777 }));
  const list = rows.reduce((l, d) => RX.listAdd(l, d, 7 + 3).list, []);
  const v = RX.listView(list);
  const cents = (s) => Math.round(Number(s.slice(1)) * 100);
  assert.equal(cents(v.wholesale), v.rows.reduce((t, r) => t + cents(r.wholesale), 0));
  assert.equal(cents(v.fairCash), v.rows.reduce((t, r) => t + cents(r.fairCash), 0));
});

test('listText is built from the same view that is drawn (rule 9) and carries the date and the disclaimer', () => {
  const a = byName('LISINOPRIL 10 MG TABLET');
  const v = RX.listView(RX.listAdd([], a, 90).list);
  const t = RX.listText(v, '2026-12-02');
  assert.ok(t.includes('as of 2026-12-02') && t.includes(v.rows[0].name) && t.includes(v.rows[0].wholesale) && t.includes(v.wholesale) && t.includes(v.fairCash));
  assert.match(t, /not a retail price/);
});

test('parseScan: a prescription with several medicines keeps them in order, with a unit for each quantity', () => {
  const r = RX.parseScan(JSON.stringify(RX.SAMPLE_SCAN));
  assert.equal(r.ok, true);
  assert.equal(r.items.length, 3);
  assert.deepEqual(r.items.map((i) => i.quantity), [90, 30, 30]);
  assert.deepEqual(r.items.map((i) => i.quantityUnit), ['tablets', 'tablets', 'g']);
  assert.equal(r.skipped, 0);
});

test('parseScan: only the known fields are kept; a patient name never gets through', () => {
  const r = RX.parseScan({ medicines: [{ drug_name: 'Atorvastatin', strength: '20mg', form: 'tablets', quantity: 90, quantity_unit: 'tablets', days_supply: 90, directions: 'daily', patient_name: 'Jane Roe', doctor: 'Dr X' }] });
  assert.equal(r.ok, true);
  assert.deepEqual(Object.keys(r.items[0]).sort(), ['days', 'directions', 'drug', 'form', 'quantity', 'quantityUnit', 'strength']);
  assert.ok(!JSON.stringify(r).includes('Jane') && !JSON.stringify(r).includes('Dr X'));
});

test('parseScan: more than the limit are cut, items without a name are skipped and counted, a single object still works', () => {
  const many = { medicines: Array.from({ length: 25 }, (_, i) => ({ drug_name: 'Drug ' + i, quantity: 30 })) };
  const r = RX.parseScan(many);
  assert.equal(r.items.length, RX.SCAN_ITEMS_MAX);
  const mixed = RX.parseScan({ medicines: [{ drug_name: 'Good' }, { drug_name: '' }, null, 'text', { drug_name: 5 }, { drug_name: 'Also good' }] });
  assert.deepEqual(mixed.items.map((i) => i.drug), ['Good', 'Also good']);
  assert.equal(mixed.skipped, 4);
  assert.equal(RX.parseScan({ drug_name: 'Alone', quantity: 5 }).items.length, 1);
  assert.equal(RX.parseScan({ medicines: [] }).ok, false);
});

test('parseScan: bad JSON, wrong shapes, hostile text and out-of-range numbers', () => {
  ['', 'not json', '[]', 'null', '42', '{"medicines": 5}', '{"medicines": [{"drug_name": ""}]}', undefined, null].forEach((raw) => assert.equal(RX.parseScan(raw).ok, false, String(raw)));
  const r = RX.parseScan({ medicines: [{ drug_name: 'A‮B\u0007 ' + 'x'.repeat(500), strength: 's'.repeat(99), form: '', quantity: 0, quantity_unit: 'u'.repeat(99), days_supply: 99999, directions: 'd'.repeat(500) }] });
  const i = r.items[0];
  assert.ok(i.drug.length <= 80 && !/[‮\u0007]/.test(i.drug));
  assert.ok(i.strength.length <= 30 && i.directions.length <= 120 && i.quantityUnit.length <= 20);
  assert.equal(i.quantity, null);
  assert.equal(i.days, null);
  const q = (v) => RX.parseScan({ medicines: [{ drug_name: 'X', quantity: v }] }).items[0].quantity;
  assert.equal(q(9999), 9999);
  assert.equal(q(10000), null);
  assert.equal(q('60'), 60);
  assert.equal(q('1e3'), null);
  assert.equal(q(1.5), null);
});

test('the scan prompt asks for a list, a unit and no names; the schema is a list of seven-field items', () => {
  const p = RX.scanPrompt();
  assert.match(p, /Never include a patient name, a doctor name/);
  assert.match(p, /one item per medicine/);
  assert.match(p, /quantity_unit/);
  const item = RX.SCAN_SCHEMA.properties.medicines.items;
  assert.deepEqual(Object.keys(item.properties).sort(), ['days_supply', 'directions', 'drug_name', 'form', 'quantity', 'quantity_unit', 'strength']);
  assert.deepEqual(item.required.slice().sort(), Object.keys(item.properties).sort());
});

test('the built-in sample prescription (rule 12): its answer matches the text printed on the image and finds drugs in the sample and the real file', () => {
  const svg = SRC('sample-prescription.svg');
  assert.ok(/SAMPLE PRESCRIPTION/.test(svg), 'the image says it is a sample');
  RX.SAMPLE_SCAN.medicines.forEach((m) => {
    assert.ok(svg.includes(m.drug_name) && svg.includes(m.strength) && svg.includes(m.form), m.drug_name);
    assert.ok(svg.includes(m.directions.replace('Take', 'Sig: Take').replace('Apply', 'Sig: Apply')), m.drug_name + ' directions');
    const disp = m.quantity_unit === 'g' ? 'Disp: ' + m.quantity + ' g' : 'Disp: #' + m.quantity;
    assert.ok(svg.includes(disp), disp);
  });
  const parsed = RX.parseScan(RX.SAMPLE_SCAN);
  assert.equal(parsed.items.length, 3);
  parsed.items.forEach((item) => assert.ok(RX.matchScan(D, item).matches.length > 0, 'sample file: ' + item.drug));
  const real = path.join(__dirname, '..', '..', 'data', 'drugs.json');
  if (fs.existsSync(real)) {
    const data = RX.validateDrugs(JSON.parse(fs.readFileSync(real, 'utf8')));
    parsed.items.forEach((item) => {
      const m = RX.matchScan(data.drugs, item);
      assert.ok(m.matches.length > 0, 'real file: ' + item.drug);
      const q = RX.scanQuantity(m.matches[0], item);
      assert.equal(q.qty, item.quantity, item.drug + ' quantity is trusted');
    });
  }
});

test('parseDenialScan: rejected medicines and their messages, cleaned, cut and never more than the limit', () => {
  const r = RX.parseDenialScan(JSON.stringify(RX.SAMPLE_REJECTIONS));
  assert.equal(r.ok, true);
  assert.equal(r.items.length, 3);
  assert.equal(r.items[0].medicine, 'Eliquis 5 mg tablet');
  const hostile = RX.parseDenialScan({ rejections: [{ medicine: 'M‮'.repeat(100), message: 'Reject 75\u0007 ' + 'z'.repeat(1000), member_id: 'ABC123' }] });
  assert.equal(hostile.ok, true);
  assert.ok(hostile.items[0].message.length <= 300 && hostile.items[0].medicine.length <= 80);
  assert.ok(!JSON.stringify(hostile).includes('ABC123'));
  assert.equal(RX.parseDenialScan({ rejections: Array.from({ length: 30 }, () => ({ medicine: 'X', message: 'Reject 79' })) }).items.length, RX.SCAN_ITEMS_MAX);
  assert.deepEqual(RX.parseDenialScan({ message: 'Reject 70' }).items.map((i) => i.message), ['Reject 70'], 'a single message works');
  ['', 'nope', '[]', 'null', '{"rejections": []}', '{"rejections": [{"medicine": "X", "message": ""}]}', undefined].forEach((raw) => assert.equal(RX.parseDenialScan(raw).ok, false, String(raw)));
});

test('the built-in sample rejection notice (rule 12): the answer matches the image, and every line is explained by the fixed table', () => {
  const svg = SRC('sample-rejection.svg');
  assert.ok(/SAMPLE CLAIM REJECTION/.test(svg));
  RX.SAMPLE_REJECTIONS.rejections.forEach((r) => {
    assert.ok(svg.includes(r.medicine), r.medicine);
    assert.ok(svg.includes(r.message), r.message);
    assert.ok(RX.explainDenial(r.message).matches.length > 0, 'explained: ' + r.message);
  });
  assert.deepEqual(RX.explainDenial(RX.SAMPLE_REJECTIONS.rejections[2].message).matches.map((m) => m.id).sort(), ['not-covered', 'step-therapy']);
  assert.match(RX.denialScanPrompt(), /Never include a patient name, a member ID, a claim number/);
});

test('the sample paths are one variable each (S3)', () => {
  assert.equal(RX.paths.sample, './sample-prescription.svg');
  assert.equal(RX.paths.sampleRejection, './sample-rejection.svg');
});

test('matchScan: "0.05 mg/day" finds the 0.05 MG patches (not the cream), but mg/mL stays a concentration', () => {
  assert.equal(RX.scanWords('Estradiol 0.05 mg/day patch'), 'estradiol 0.05 mg patch');
  assert.equal(RX.scanWords('5 mg/mL'), '5 mg/ml');
  const rows = ['ESTRADIOL 0.01% CREAM', 'ESTRADIOL 0.05 MG PATCH (1/WK)', 'ESTRADIOL 0.05 MG PATCH (2/WK)', 'ESTRADIOL 0.1 MG PATCH (1/WK)'].map(plain);
  const m = RX.matchScan(rows, { drug: 'Estradiol', strength: '0.05 mg/day', form: 'patch' });
  assert.deepEqual(m.matches.map((d) => d.n), ['ESTRADIOL 0.05 MG PATCH (1/WK)', 'ESTRADIOL 0.05 MG PATCH (2/WK)']);
  assert.equal(m.exact, true);
  assert.deepEqual(RX.matchScan([plain('XULANE 150-35 MCG/DAY PATCH')], { drug: 'Xulane', strength: '150-35 mcg/day', form: 'patch' }).matches.length, 1);
});

test('isModeHash: only an empty hash, a tab name or demo is about the page; skip links and anchors are not', () => {
  ['', '#', '#demo', '#scan', '#list&demo', '#insurance,demo'].forEach((h) => assert.equal(RX.isModeHash(h), true, h));
  ['#content', '#rw-footer', '#main', '#scanner', '#section-1', '#demos', null].forEach((h) => assert.equal(RX.isModeHash(h), h === null, String(h)));
});

// ---- Tools for the visitor's own agent (WebMCP) ---------------------------------------------------------------------------------

function agentHost(over) {
  const state = { list: [], tabs: [], shown: [] };
  const host = Object.assign({
    whenReady: () => Promise.resolve(FIXTURE),
    getList: () => state.list, setList: (l) => { state.list = l; },
    showTab: (t) => state.tabs.push(t), showMedicine: (d, q) => state.shown.push([d.n, q])
  }, over || {});
  const tools = Object.fromEntries(RX.agentTools(() => host).map((t) => [t.name, t]));
  return { tools, state, call: (name, args) => Promise.resolve(tools[name].execute(args)) };
}

test('agent tools: ten tools, each with a name, a description for the agent and a closed JSON schema', () => {
  const t = RX.agentTools(() => null);
  assert.equal(t.length, 10);
  assert.deepEqual(t.map((x) => x.name), RX.AGENT_TOOL_NAMES);
  assert.equal(new Set(t.map((x) => x.name)).size, 10);
  t.forEach((x) => {
    assert.match(x.name, /^rx_[a-z_]+$/);
    assert.ok(x.description.length > 60, x.name);
    assert.equal(x.inputSchema.type, 'object');
    assert.equal(x.inputSchema.additionalProperties, false, x.name + ' is a closed schema');
    assert.equal(typeof x.execute, 'function');
    Object.keys(x.inputSchema.properties || {}).forEach((k) => assert.ok(x.inputSchema.properties[k].type, x.name + '.' + k));
    (x.inputSchema.required || []).forEach((k) => assert.ok(x.inputSchema.properties[k], x.name + ' requires ' + k));
  });
});

test('agent tools: the committed manifest file is the one built from rx.js (no stale copy)', () => {
  const file = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'rx-reality', 'webmcp-tools.json'), 'utf8'));
  assert.deepEqual(file.tools, JSON.parse(JSON.stringify(RX.agentManifest())));
});

test('rx_price: the same numbers as the page, with the date, the formula and a plain sentence', async () => {
  const h = agentHost();
  const r = await h.call('rx_price', { medicine: 'LISINOPRIL 10 MG TABLET', quantity: 90 });
  const m = RX.cardModel(byName('LISINOPRIL 10 MG TABLET'), 90, FIXTURE.as_of);
  assert.equal(r.wholesale_total, m.wholesale);
  assert.equal(r.fair_cash_total, m.fairCash);
  assert.equal(r.wholesale_number, Number((0.03 * 90).toFixed(2)));
  assert.equal(r.as_of, FIXTURE.as_of);
  assert.match(r.formula, /1\.15.*6\.00/);
  assert.match(r.message, /CMS NADAC as of 2026-11-30/);
  assert.equal(r.quantity_was_defaulted, false);
});

test('rx_price: no quantity means the unit default and says so; bad quantities are errors, never silently changed', async () => {
  const h = agentHost();
  const d = await h.call('rx_price', { medicine: 'LISINOPRIL 10 MG TABLET' });
  assert.equal(d.quantity, 30);
  assert.equal(d.quantity_was_defaulted, true);
  assert.match(d.message, /default of 30/);
  for (const bad of [0, -5, 1.5, 'abc', '1e3', 10000, NaN]) {
    const r = await h.call('rx_price', { medicine: 'LISINOPRIL 10 MG TABLET', quantity: bad });
    assert.match(r.error || '', /whole number from 1 to 9999/, String(bad));
  }
  assert.equal((await h.call('rx_price', { medicine: 'LISINOPRIL 10 MG TABLET', quantity: 9999 })).quantity, 9999);
  assert.equal((await h.call('rx_price', { medicine: 'LISINOPRIL 10 MG TABLET', quantity: '60' })).quantity, 60);
});

test('rx_price: a name that fits several medicines returns the candidates and asks; an unknown name says so', async () => {
  const h = agentHost();
  const many = await h.call('rx_price', { medicine: 'acyclovir' });
  assert.equal(many.ambiguous, true);
  assert.ok(many.candidates.length >= 2 && many.total_matches === many.candidates.length);
  assert.match(many.message, /Which one did you mean/);
  assert.equal(many.wholesale_total, undefined, 'no price is guessed');
  const none = await h.call('rx_price', { medicine: 'zzzz nothing' });
  assert.match(none.error, /No medicine/);
  assert.match((await h.call('rx_price', { medicine: '' })).error, /No medicine/);
  assert.match((await h.call('rx_price', {})).error, /No medicine/);
  assert.match((await h.call('rx_price', undefined)).error, /No medicine/);
});

test('rx_price: a brand with a lower generic includes the generic alternative; a plain generic does not', async () => {
  const h = agentHost();
  const brand = await h.call('rx_price', { medicine: 'ELIQUIS 5 MG TABLET', quantity: 60 });
  assert.equal(brand.generic_alternative.pct, 96);
  assert.match(brand.message, /generic is about 96% lower/);
  assert.equal((await h.call('rx_price', { medicine: 'LISINOPRIL 10 MG TABLET' })).generic_alternative, undefined);
});

test('rx_search_medicines: limits, filters and the page\'s own ranking', async () => {
  const h = agentHost();
  const r = await h.call('rx_search_medicines', { query: 'acyclovir' });
  assert.equal(r.total_matches, 3);
  assert.equal(r.results.length, 3);
  assert.equal((await h.call('rx_search_medicines', { query: 'acyclovir', limit: 1 })).results.length, 1);
  assert.equal((await h.call('rx_search_medicines', { query: 'acyclovir', unit: 'GM' })).results.length, 2);
  assert.equal((await h.call('rx_search_medicines', { query: 'acyclovir', brand_or_generic: 'brand' })).results.length, 0);
  assert.equal((await h.call('rx_search_medicines', { query: 'eliquis', brand_or_generic: 'brand' })).results.length, 1);
  assert.equal((await h.call('rx_search_medicines', { query: '' })).results.length, 0);
  assert.equal((await h.call('rx_search_medicines', { query: 'a', limit: 99999 })).returned <= 25, true);
  assert.deepEqual(r.results.map((x) => x.name), RX.rankSearch(D, 'acyclovir', 25).map((d) => d.n));
});

test('rx_other_forms: each form in its own unit, flagged when it differs', async () => {
  const h = agentHost();
  const r = await h.call('rx_other_forms', { medicine: 'ACYCLOVIR 5% OINTMENT' });
  assert.equal(r.total_forms, 2);
  assert.equal(r.forms.find((f) => f.name === 'ACYCLOVIR 800 MG TABLET').different_unit_from_selected, true);
  assert.match((await h.call('rx_other_forms', { medicine: 'acyclovir' })).error, /matches 3 medicines/);
});

test('rx_explain_insurance_message: codes and phrases, an unknown message, and an empty one', async () => {
  const h = agentHost();
  const r = await h.call('rx_explain_insurance_message', { message: 'Reject 75, refill too soon' });
  assert.deepEqual(r.explanations.map((e) => e.id), ['prior-auth', 'refill-too-soon']);
  assert.equal(r.recognised, true);
  assert.equal(r.explanations[0].script_reason, 'prior-auth');
  const unknown = await h.call('rx_explain_insurance_message', { message: 'banana' });
  assert.equal(unknown.recognised, false);
  assert.match(unknown.message, /not in the table/);
  assert.match((await h.call('rx_explain_insurance_message', {})).error, /No message/);
  assert.match((await h.call('rx_explain_insurance_message', { message: '   ' })).error, /No message/);
});

test('rx_get_scripts: pharmacist and doctor text for the right drug, the links, and the Cost Plus words', async () => {
  const h = agentHost();
  const r = await h.call('rx_get_scripts', { medicine: 'ELIQUIS 5 MG TABLET', reason: 'daw-brand', doctor_name: 'Lee' });
  assert.equal(r.reason, 'daw-brand');
  assert.ok(r.message_to_doctor.includes('Dr. Lee') && r.message_to_doctor.includes('ELIQUIS 5 MG TABLET'));
  assert.equal(r.goodrx_url, 'https://www.goodrx.com/eliquis');
  assert.equal(r.cost_plus_search_for, 'eliquis 5 mg tablet');
  assert.equal((await h.call('rx_get_scripts', { medicine: 'ELIQUIS 5 MG TABLET', reason: 'constructor' })).reason, 'prior-auth', 'an unknown reason falls back, inherited names too');
  assert.equal((await h.call('rx_get_scripts', { medicine: 'ELIQUIS 5 MG TABLET' })).reason, 'prior-auth');
});

test('rx_explain_term: by key, by label, partial, unknown and listing', async () => {
  const h = agentHost();
  assert.match((await h.call('rx_explain_term', { term: 'prior-auth' })).plain_english, /approval/);
  assert.equal((await h.call('rx_explain_term', { term: 'Prior authorization' })).key, 'prior-auth');
  assert.equal((await h.call('rx_explain_term', { term: 'formul' })).key, 'formulary');
  const list = await h.call('rx_explain_term', {});
  assert.equal(list.found, false);
  assert.equal(list.terms.length, Object.keys(RX.GLOSSARY).length);
  assert.equal((await h.call('rx_explain_term', { term: 'constructor' })).found, false);
  assert.equal((await h.call('rx_explain_term', undefined)).found, false);
});

test('rx_price_prescription: priced, needs_quantity, choose and not_found lines; totals cover only the priced ones', async () => {
  const h = agentHost();
  const r = await h.call('rx_price_prescription', { medicines: [
    { drug_name: 'Lisinopril', strength: '10 mg', form: 'tablet', quantity: 90, quantity_unit: 'tablets' },
    { drug_name: 'Acyclovir', strength: '5%', form: 'ointment', quantity: 1, quantity_unit: 'tube' },
    { drug_name: 'Acyclovir', strength: '5%', form: 'ointment', quantity: 30, quantity_unit: 'g' },
    { drug_name: 'Acyclovir' },
    { drug_name: 'Nonexistium', quantity: 5 }
  ] });
  assert.deepEqual(r.lines.map((l) => l.status), ['priced', 'needs_quantity', 'priced', 'choose', 'not_found']);
  assert.match(r.lines[1].note, /1 tube.*per gram/);
  assert.equal(r.lines[3].candidates.length, 3);
  assert.equal(r.counts.priced, 2);
  assert.equal(r.totals_for_priced_lines.count, 2);
  const a = RX.listView([{ drug: byName('LISINOPRIL 10 MG TABLET'), qty: 90 }, { drug: byName('ACYCLOVIR 5% OINTMENT'), qty: 30 }]);
  assert.equal(r.totals_for_priced_lines.wholesale, a.wholesale);
  assert.equal(r.totals_for_priced_lines.fair_cash, a.fairCash);
});

test('rx_price_prescription: nothing, junk, more than ten lines, and hostile text are all handled', async () => {
  const h = agentHost();
  assert.match((await h.call('rx_price_prescription', { medicines: [] })).error, /at least one line/);
  assert.match((await h.call('rx_price_prescription', {})).error, /at least one line/);
  assert.match((await h.call('rx_price_prescription', { medicines: [null, 5, {}] })).error, /at least one line/);
  const twelve = Array.from({ length: 12 }, () => ({ drug_name: 'Lisinopril', strength: '10 mg', quantity: 30 }));
  assert.equal((await h.call('rx_price_prescription', { medicines: twelve })).lines.length, 10);
  const q = await h.call('rx_price_prescription', { medicines: [{ drug_name: 'Lisinopril', strength: '10 mg', quantity: '1e3' }] });
  assert.equal(q.lines[0].status, 'needs_quantity', 'an unreadable quantity is asked for, never priced');
});

test('rx_my_list: add, update, get, remove, clear, ambiguity, full list and bad quantity; the page is told each time', async () => {
  let notified = 0;
  const h = agentHost({ setList: (l) => { h.state.list = l; notified += 1; } });
  const add = await h.call('rx_my_list', { action: 'add', medicine: 'LISINOPRIL 10 MG TABLET', quantity: 90 });
  assert.equal(add.count, 1);
  assert.match(add.message, /Added LISINOPRIL/);
  assert.equal((await h.call('rx_my_list', { action: 'add', medicine: 'LISINOPRIL 10 MG TABLET', quantity: 30 })).items[0].quantity, 30);
  assert.equal((await h.call('rx_my_list', { action: 'add', medicine: 'ELIQUIS 5 MG TABLET', quantity: 60 })).count, 2);
  const got = await h.call('rx_my_list', { action: 'get' });
  assert.equal(got.count, 2);
  assert.equal(got.totals.wholesale, RX.listView(h.state.list).wholesale);
  assert.match((await h.call('rx_my_list', { action: 'add', medicine: 'acyclovir' })).error, /matches 3/);
  assert.match((await h.call('rx_my_list', { action: 'add', medicine: 'LISINOPRIL 10 MG TABLET', quantity: 0 })).error, /whole number/);
  assert.match((await h.call('rx_my_list', { action: 'fly' })).error, /action must be/);
  assert.equal((await h.call('rx_my_list', { action: 'remove', medicine: 'ELIQUIS 5 MG TABLET' })).count, 1);
  assert.match((await h.call('rx_my_list', { action: 'remove', medicine: 'ELIQUIS 5 MG TABLET' })).message, /was not on the list/);
  assert.equal((await h.call('rx_my_list', { action: 'clear' })).count, 0);
  assert.ok(notified >= 4, 'the page redraws after every change');
  h.state.list = Array.from({ length: RX.LIST_MAX }, (_, i) => ({ drug: plain('D' + i), qty: 1 }));
  assert.match((await h.call('rx_my_list', { action: 'add', medicine: 'LISINOPRIL 10 MG TABLET', quantity: 5 })).error, /list is full/);
});

test('rx_show: switches tab or opens a price card; ambiguity and bad input are errors', async () => {
  const h = agentHost();
  assert.equal((await h.call('rx_show', { tab: 'scan' })).shown, 'scan');
  assert.deepEqual(h.state.tabs, ['scan']);
  const r = await h.call('rx_show', { medicine: 'ELIQUIS 5 MG TABLET', quantity: 60 });
  assert.equal(r.shown, 'price card');
  assert.deepEqual(h.state.shown, [['ELIQUIS 5 MG TABLET', 60]]);
  assert.match((await h.call('rx_show', { tab: 'nowhere' })).error, /tab must be/);
  assert.match((await h.call('rx_show', {})).error, /Give a tab/);
  assert.match((await h.call('rx_show', { medicine: 'acyclovir' })).error, /matches 3/);
  assert.match((await h.call('rx_show', { medicine: 'ELIQUIS 5 MG TABLET', quantity: -1 })).error, /whole number/);
  assert.equal(h.state.shown.length, 1, 'a rejected call changes nothing on screen');
});

test('rx_page_info: the date, the count, the formula and every tool name', async () => {
  const r = await agentHost().call('rx_page_info', {});
  assert.equal(r.as_of, FIXTURE.as_of);
  assert.equal(r.medicines_in_file, FIXTURE.count);
  assert.deepEqual(r.tools, RX.AGENT_TOOL_NAMES);
  assert.match(r.formula, /1\.15/);
  assert.equal(r.quantity_limit, 9999);
});

test('resolveMedicine: one exact row, one search hit, several, none, blank', () => {
  assert.equal(RX.resolveMedicine(D, 'eliquis 5 mg tablet').status, 'one');
  assert.equal(RX.resolveMedicine(D, 'eliquis').status, 'one');
  assert.equal(RX.resolveMedicine(D, 'acyclovir').status, 'many');
  assert.equal(RX.resolveMedicine(D, 'acyclovir').total, 3);
  assert.equal(RX.resolveMedicine(D, 'qqqq').status, 'none');
  assert.equal(RX.resolveMedicine(D, '   ').status, 'none');
  assert.equal(RX.resolveMedicine(D, null).status, 'none');
});

test('the tools never reach the network and never store anything: their source has no fetch, storage or timers', () => {
  const src = fs.readFileSync(path.join(__dirname, '..', 'rx-reality', 'rx.js'), 'utf8');
  const start = src.indexOf('// --- Tools for the visitor\'s own agent');
  const end = src.indexOf('// A designed message for a file that did not load');
  const block = src.slice(start, end);
  assert.ok(block.length > 3000);
  ['fetch(', 'XMLHttpRequest', 'localStorage', 'sessionStorage', 'indexedDB', 'document.cookie', 'setTimeout', 'setInterval', 'sendBeacon', 'WebSocket'].forEach((w) => assert.ok(!block.includes(w), w));
});

// ---- Review round (CodeRabbit CLI, 25 findings): tests for each fix. See docs/review-findings.md -------------------------------

test('F5 matchScan: dropping the form the prescription gave is not an exact match; a unique match that keeps it is', () => {
  const tablet = [plain('WARFARIN 5 MG TABLET')];
  const dropped = RX.matchScan(tablet, { drug: 'Warfarin', strength: '5 mg', form: 'capsule' });
  assert.equal(dropped.matches.length, 1, 'the tablet is kept as a candidate');
  assert.equal(dropped.exact, false, 'but it is not called exact');
  const kept = RX.matchScan(tablet, { drug: 'Warfarin', strength: '5 mg', form: 'tablet' });
  assert.equal(kept.exact, true);
  assert.equal(RX.matchScan([plain('AMLODIPINE BESYLATE 5 MG TAB')], { drug: 'Amlodipine besylate', strength: '5 mg', form: 'tablet' }).exact, true, 'TAB is a tablet');
  assert.equal(RX.matchScan([plain('FLUOXETINE 20 MG CAP')], { drug: 'Fluoxetine', strength: '20 mg', form: 'capsules' }).exact, true, 'CAP is a capsule');
  assert.equal(RX.matchScan(tablet, { drug: 'Warfarin', strength: '5 mg', form: '' }).exact, true, 'no form given: the strength decides');
});

test('F5 rx_price_prescription: a form the file does not have comes back as choose, never priced', async () => {
  const h = agentHost();
  const r = await h.call('rx_price_prescription', { medicines: [{ drug_name: 'Lisinopril', strength: '10 mg', form: 'capsule', quantity: 30, quantity_unit: 'tablets' }] });
  assert.equal(r.lines[0].status, 'choose');
  assert.equal(r.lines[0].candidates.length, 1);
  assert.equal(r.lines[0].wholesale_total, undefined);
});

test('F6 one rounding: the card, each line and the sum of lines agree for a half-cent price', () => {
  const half = Object.assign(plain('HALF CENT'), { p: 2.675 });
  assert.equal(RX.money(2.675), '$2.68');
  const card = RX.cardModel(half, 1);
  const v = RX.listView([{ drug: half, qty: 1 }]);
  assert.equal(card.wholesale, v.rows[0].wholesale);
  assert.equal(v.wholesale, card.wholesale);
});

test('F6 rx_price_prescription: line price and subtotal use the same cents', async () => {
  const h = agentHost({ whenReady: () => Promise.resolve(Object.assign({}, FIXTURE, { drugs: FIXTURE.drugs.concat([Object.assign(plain('HALFCENT 1 MG TABLET'), { p: 2.675 })]), count: FIXTURE.count + 1 })) });
  const r = await h.call('rx_price_prescription', { medicines: [{ drug_name: 'HALFCENT 1 MG TABLET', strength: '1 mg', form: 'tablet', quantity: 1, quantity_unit: 'tablets' }] });
  assert.equal(r.lines[0].wholesale_total, '$2.68');
  assert.equal(r.totals_for_priced_lines.wholesale, '$2.68');
  assert.equal(r.lines[0].wholesale_number, 2.68);
});

test('F11 resolveMedicine: a partial name that finds one row of ANOTHER strength is not that medicine', () => {
  const rows = [plain('WARFARIN 15 MG TABLET')];
  assert.equal(RX.resolveMedicine(rows, 'warfarin 5').status, 'none');
  assert.equal(RX.resolveMedicine(rows, 'warfarin 15').status, 'one');
  assert.equal(RX.resolveMedicine(rows, 'warfarin').status, 'one', 'no number in the question: any single row fits');
  assert.equal(RX.resolveMedicine([plain('XYZ 2.5 MG'), plain('XYZ 25 MG')], 'xyz 2.5').status, 'one');
});

test('F11 rx_price: warfarin 5 is not priced as the only 15 mg row', async () => {
  const h = agentHost({ whenReady: () => Promise.resolve(Object.assign({}, FIXTURE, { drugs: FIXTURE.drugs.concat([plain('WARFARIN 15 MG TABLET')]), count: FIXTURE.count + 1 })) });
  const r = await h.call('rx_price', { medicine: 'warfarin 5', quantity: 30 });
  assert.match(r.error, /No medicine/);
  assert.equal(r.wholesale_total, undefined);
});

test('F4 rx_search_medicines: total_matches is the number of rows it can return, with the filters applied', async () => {
  const h = agentHost();
  const r = await h.call('rx_search_medicines', { query: 'acyclovir', unit: 'GM' });
  assert.equal(r.total_matches, 2);
  assert.equal(r.results.length, 2);
  const lim = await h.call('rx_search_medicines', { query: 'acyclovir', limit: 1 });
  assert.equal(lim.total_matches, 3);
  assert.equal(lim.returned, 1);
});

test('F13 rx_price_prescription: every input line is accounted for; a blank line is reported and the total is marked partial', async () => {
  const h = agentHost();
  const r = await h.call('rx_price_prescription', { medicines: [
    { drug_name: 'Lisinopril', strength: '10 mg', form: 'tablet', quantity: 30, quantity_unit: 'tablets' },
    { drug_name: '   ', quantity: 5 },
    null
  ] });
  assert.deepEqual(r.lines.map((l) => l.status), ['priced', 'unreadable', 'unreadable']);
  assert.equal(r.lines_given, 3);
  assert.equal(r.totals_for_priced_lines.partial, true);
  assert.match(r.lines[1].note, /Line 2/);
  assert.match(r.message, /1 of 3 lines.*PARTIAL/);
  const all = await h.call('rx_price_prescription', { medicines: [{ drug_name: 'Lisinopril', strength: '10 mg', form: 'tablet', quantity: 30, quantity_unit: 'tablets' }] });
  assert.equal(all.totals_for_priced_lines.partial, false);
  const over = await h.call('rx_price_prescription', { medicines: Array.from({ length: 12 }, () => ({ drug_name: 'Lisinopril', strength: '10 mg', form: 'tablet', quantity: 30, quantity_unit: 'tablets' })) });
  assert.equal(over.lines.length, 10);
  assert.equal(over.lines_ignored_over_limit, 2);
  assert.equal(over.totals_for_priced_lines.partial, true);
  assert.match((await h.call('rx_price_prescription', { medicines: [{ drug_name: ' ' }] })).error, /No line has a usable drug_name/);
});

test('F14 explainDenial: reject 65 and 70 keep both explanations; the same words alone keep only the coverage one', () => {
  const ids = (t) => RX.explainDenial(t).matches.map((m) => m.id).sort();
  assert.deepEqual(ids('Reject 65 and 70'), ['coverage', 'not-covered']);
  assert.deepEqual(ids('Reject 65, 70: patient not covered'), ['coverage', 'not-covered']);
  assert.deepEqual(ids('Patient is not covered'), ['coverage']);
  assert.deepEqual(ids('70'), ['not-covered']);
});

test('F12 parseDenialScan reports how many lines were left out', () => {
  const r = RX.parseDenialScan({ rejections: [{ medicine: 'A', message: 'Reject 75' }, { medicine: 'B', message: '' }, null] });
  assert.equal(r.ok, true);
  assert.equal(r.items.length, 1);
  assert.equal(r.skipped, 2);
  assert.equal(RX.parseDenialScan({ rejections: [{ message: 'Reject 79' }] }).skipped, 0);
  assert.equal(RX.parseScan({ medicines: [{ drug_name: 'A' }, { drug_name: '' }, { drug_name: 'C' }] }).skipped, 1);
});

test('F10 every tool answers with an object even when its input is hostile: nothing throws, nothing rejects', async () => {
  const h = agentHost();
  const evil = { toString() { throw new Error('boom'); } };
  const hostile = [undefined, null, 5, 'text', [], evil, { term: evil, message: evil, medicine: evil, query: evil, medicines: evil, action: evil, tab: evil, reason: evil }];
  for (const name of RX.AGENT_TOOL_NAMES) {
    for (const args of hostile) {
      const r = await h.call(name, args);
      assert.equal(typeof r, 'object', name);
      assert.ok(r !== null, name);
    }
  }
  assert.match((await h.call('rx_explain_term', { term: evil })).error || '', /failed/);
});

test('F23 agent answers about SAMPLE data say so in the message and in a field', async () => {
  const h = agentHost();            // the fixture is a SAMPLE file
  const r = await h.call('rx_price', { medicine: 'LISINOPRIL 10 MG TABLET', quantity: 30 });
  assert.equal(r.sample_data, true);
  assert.match(r.message, /^SAMPLE DATA: these are illustrative numbers, not real prices\./);
  const real = agentHost({ whenReady: () => Promise.resolve(Object.assign({}, FIXTURE, { source: 'CMS NADAC' })) });
  const q = await real.call('rx_price', { medicine: 'LISINOPRIL 10 MG TABLET', quantity: 30 });
  assert.equal(q.sample_data, undefined);
  assert.ok(!/SAMPLE/.test(q.message));
  for (const [name, args] of [['rx_search_medicines', { query: 'lisinopril' }], ['rx_my_list', { action: 'get' }], ['rx_page_info', {}], ['rx_price_prescription', { medicines: [{ drug_name: 'Lisinopril', strength: '10 mg', quantity: 30, quantity_unit: 'tablets' }] }]]) {
    assert.match((await h.call(name, args)).message, /^SAMPLE DATA/, name);
  }
});

test('F24 the term of every class and unit comes from one table that the page and this test both read', () => {
  Object.keys(RX.TYPE_LABELS).forEach((t) => assert.ok(RX.termHelp(RX.KIND_TERM[t]), 'class ' + t));
  Object.keys(RX.UNIT_PRESETS).forEach((u) => assert.ok(RX.termHelp(RX.UNIT_TERM[u]), 'unit ' + u));
  assert.equal(RX.KIND_TERM['B-BIO'], 'biologic');
  assert.ok(!/KIND_TERM = \{/.test(SRC('rx-app.js')), 'the page does not keep its own copy');
});

// ---- Review R2 (CodeRabbit CLI): tests for each page fix. See docs/review-findings.md -------------------------------------------

const ELIQUIS = () => byName('ELIQUIS 5 MG TABLET');
const reword = (before, after, reason) => 'Hi Dr. [NAME], ' + before + ' ' + RX.fixedRequest(reason || 'prior-auth', ELIQUIS()) + ' ' + after;

test('R2-06 aiReplyOk: the request to the doctor is the template\'s own sentence; a friendly line before and after is allowed', () => {
  const d = ELIQUIS();
  const ctx = { reason: 'prior-auth', qty: 60, note: 'I take 2 other pills' };
  assert.equal(RX.aiReplyOk(reword('Thank you for your time.', 'I appreciate your help.'), d, ctx).ok, true);
  assert.equal(RX.aiReplyOk(reword('', ''), d, ctx).ok, true, 'the template itself is a valid reply');
  assert.equal(RX.aiReplyOk(reword('I need 60 tablets.', 'Thanks.'), d, ctx).ok, true, 'the quantity asked about may be repeated');
  assert.equal(RX.aiReplyOk(reword('I also take 2 other pills.', 'Thanks.'), d, ctx).ok, true, 'a number from the person\'s own note');
  assert.equal(RX.aiReplyOk(reword('please', 'ok').toUpperCase().replace('[NAME]', '[NAME]'), d, ctx).ok, true, 'case does not matter');
  assert.equal(RX.aiReplyOk(reword('Thank you.', '').replace(/ /g, '  '), d, ctx).ok, true, 'extra spaces do not matter');
});

test('R2-06 aiReplyOk: a reply that swaps the request for a clinical instruction is dropped', () => {
  const d = ELIQUIS();
  const ctx = { reason: 'prior-auth' };
  [
    'Hi Dr. [NAME], please cancel the prescription for ELIQUIS 5 MG TABLET instead of submitting a prior authorization.',
    'Hi Dr. [NAME], could you switch me to another medicine than ELIQUIS 5 MG TABLET? Thank you very much.',
    'Hi Dr. [NAME], the pharmacy put ELIQUIS 5 MG TABLET on hold. Please stop it and call me back, thank you.'
  ].forEach((t) => assert.equal(RX.aiReplyOk(t, d, ctx).ok, false, t));
  assert.equal(RX.aiReplyOk(reword('Please also cancel my other prescription.', ''), d, ctx).ok, false, 'a second request around the fixed one');
  assert.equal(RX.aiReplyOk(reword('', 'Do not change the dose.'), d, ctx).ok, false, 'clinical words in the extra text');
  assert.equal(RX.aiReplyOk(reword('Thanks. ' + 'word '.repeat(60), ''), d, ctx).ok, false, 'too much added');
  assert.match(RX.aiReplyOk('Hi Dr. [NAME], ELIQUIS 5 MG TABLET please, thank you.', d, ctx).why, /changed the request/);
});

test('R2-06 aiReplyOk: the fixed request follows the reason, and an unknown reason falls back to prior authorization', () => {
  const d = ELIQUIS();
  assert.equal(RX.aiReplyOk(reword('Thanks.', '', 'daw-brand'), d, { reason: 'daw-brand' }).ok, true);
  assert.equal(RX.aiReplyOk(reword('Thanks.', '', 'daw-brand'), d, { reason: 'prior-auth' }).ok, false, 'the wrong reason\'s request');
  assert.equal(RX.aiReplyOk(reword('Thanks.', '', 'prior-auth'), d, { reason: 'constructor' }).ok, true, 'inherited names fall back to prior-auth');
  assert.equal(RX.aiReplyOk(reword('Thanks.', '', 'prior-auth'), d).ok, true, 'no context: prior-auth');
  Object.keys(RX.PLAYBOOKS).forEach((k) => {
    assert.ok(RX.fixedRequest(k, d).includes('ELIQUIS 5 MG TABLET') && !RX.fixedRequest(k, d).includes('[NAME]') && !RX.fixedRequest(k, d).includes('[DRUG]'), k);
  });
});

test('R2-06 aiPrompt asks for the fixed request word for word and forbids any other request', () => {
  const p = RX.aiPrompt('prior-auth', ELIQUIS(), 60, '');
  assert.ok(p.includes(RX.fixedRequest('prior-auth', ELIQUIS())));
  assert.match(p, /EXACTLY as written/);
  assert.match(p, /Do not ask for anything else/);
  assert.match(p, /ONE friendly sentence before .* and ONE after/);
});

test('F22 aiReplyOk (kept): no number the page did not give, in digits or words; markup stays plain text', () => {
  const d = ELIQUIS();
  const ctx = { reason: 'prior-auth', qty: 60 };
  [reword('The pharmacy wants 450 for it.', ''), reword('', 'It costs fifty a month.'), reword('I need 90 tablets.', ''), reword('', 'For two weeks please.'),
    reword('It is $450.', ''), reword('', 'Ten percent cheaper there.')].forEach((t) => assert.equal(RX.aiReplyOk(t, d, ctx).ok, false, t));
  assert.equal(RX.aiReplyOk('<img src=x onerror=alert> ' + reword('', ''), d, ctx).ok, false, 'markup around the request is not friendly wording: the template stays');
  assert.equal(RX.aiReplyOk(reword('Thanks.', ''), d, { reason: 'prior-auth', qty: 1000 }).ok, true);
});

test('R2-05 explainDenial: "patient not covered" and "drug not covered" in one message keep both explanations', () => {
  const ids = (t) => RX.explainDenial(t).matches.map((m) => m.id).sort();
  assert.deepEqual(ids('Patient not covered on this date. Drug not covered by plan.'), ['coverage', 'not-covered']);
  assert.deepEqual(ids('Member is not covered, and the product is not covered.'), ['coverage', 'not-covered']);
  assert.deepEqual(ids('Patient is not covered'), ['coverage']);
  assert.deepEqual(ids('Cardholder was not covered on this date'), ['coverage']);
  assert.deepEqual(ids('Reject 65: patient is not covered'), ['coverage']);
  assert.deepEqual(ids('Reject 65 and 70'), ['coverage', 'not-covered']);
});

test('R2-08 explainDenial: "3 refills remaining" is not "no refills"; zero, none and exhausted still are', () => {
  const ids = (t) => RX.explainDenial(t).matches.map((m) => m.id);
  assert.deepEqual(ids('3 refills remaining'), []);
  assert.deepEqual(ids('Refills remaining: 2'), []);
  ['No refills remaining', 'no refills left', '0 refills remaining', 'Zero refills left', 'Refills exhausted', 'refills exceeded', 'You are out of refills', 'prescription has expired', 'No more refills'].forEach((t) => assert.deepEqual(ids(t), ['no-refills'], t));
});

test('R2-11 prior authorization: the plan decides; the doctor\'s office sends the request (card, glossary and FAQ say so)', () => {
  const card = RX.DENIALS.find((d) => d.id === 'prior-auth');
  assert.match(card.plain, /decides whether to approve/);
  assert.ok(!/will pay only after your doctor gets its approval/.test(card.plain));
  assert.match(RX.GLOSSARY['prior-auth'].plain, /insurance decides/);
  assert.match(SRC('index.html'), /the plan decides whether to approve it/);
  assert.ok(!/wants your doctor's approval before it will pay/.test(SRC('index.html')));
});

test('R2-09 matchScan: a combination row is a candidate, never an exact match for a single ingredient', () => {
  const combo = [plain('LOSARTAN-HYDROCHLOROTHIAZIDE 50-12.5 MG TABLET')];
  const m = RX.matchScan(combo, { drug: 'Losartan', strength: '50 mg', form: 'tablet' });
  assert.equal(m.matches.length, 1, 'kept as a candidate the person may pick');
  assert.equal(m.exact, false);
  const both = [plain('LOSARTAN POTASSIUM 50 MG TABLET'), plain('LOSARTAN-HYDROCHLOROTHIAZIDE 50-12.5 MG TABLET')];
  const b = RX.matchScan(both, { drug: 'Losartan potassium', strength: '50 mg', form: 'tablet' });
  assert.equal(b.matches.length, 1, 'the combination does not share the "50 mg" pair');
  assert.equal(b.exact, true);
  assert.equal(RX.matchScan([plain('LOSARTAN POTASSIUM 50 MG TABLET')], { drug: 'Losartan', strength: '50 mg', form: 'tablet' }).exact, true);
  assert.equal(RX.matchScan([plain('ATORVASTATIN 20 MG TABLET')], { drug: 'Atorvastatin Calcium', strength: '20 mg', form: 'tablet' }).exact, true, 'the salt word is not required');
});

test('R2-09 rx_price_prescription: the combination is asked about, never priced as the single medicine', async () => {
  const rows = FIXTURE.drugs.concat([plain('LOSARTAN-HYDROCHLOROTHIAZIDE 50-12.5 MG TABLET')]);
  const h = agentHost({ whenReady: () => Promise.resolve(Object.assign({}, FIXTURE, { drugs: rows, count: rows.length })) });
  const r = await h.call('rx_price_prescription', { medicines: [{ drug_name: 'Losartan', strength: '50 mg', form: 'tablet', quantity: 30, quantity_unit: 'tablets' }] });
  assert.equal(r.lines[0].status, 'choose');
  assert.equal(r.lines[0].wholesale_total, undefined);
});

test('R2-24 matchScan uses the same pair check: a MCG row does not satisfy a mg strength', () => {
  const rows = [plain('DRUG 5 MCG/10 MG TABLET'), plain('DRUG 5 MG TABLET')];
  const m = RX.matchScan(rows, { drug: 'Drug', strength: '5 mg', form: 'tablet' });
  assert.deepEqual(m.matches.map((d) => d.n), ['DRUG 5 MG TABLET']);
});

test('R2-30 half-cent amounts round half up from the decimal, not the binary product', () => {
  assert.equal(RX.money(1.005), '$1.01');
  assert.equal(RX.money(2.675), '$2.68');
  assert.equal(RX.money(0.285), '$0.29');
  assert.equal(RX.money(1.004999), '$1.00', 'a value genuinely below the half stays down');
  assert.equal(RX.money(0), '$0.00');
  assert.equal(RX.money(10), '$10.00');
  assert.equal(RX.money(0.1 + 0.2), '$0.30');
  const half = Object.assign(plain('HALF'), { p: 1.005 });
  assert.equal(RX.cardModel(half, 1).wholesale, '$1.01');
  assert.equal(RX.listView([{ drug: half, qty: 1 }]).wholesale, '$1.01');
});

test('R2-03 a copied list from the sample file says so; a real one does not', () => {
  const v = RX.listView([{ drug: byName('LISINOPRIL 10 MG TABLET'), qty: 30 }]);
  const sample = RX.listText(v, '2026-11-30', 'SAMPLE (illustrative numbers, not CMS data)');
  assert.match(sample, /^SAMPLE DATA: these are illustrative numbers, not real prices\./);
  assert.match(sample, /sample file as of 2026-11-30/);
  assert.ok(!/CMS NADAC as of/.test(sample));
  const real = RX.listText(v, '2026-12-02', 'CMS NADAC');
  assert.ok(!/SAMPLE/.test(real) && /CMS NADAC as of 2026-12-02/.test(real));
  assert.ok(!/SAMPLE/.test(RX.listText(v, '2026-12-02')));
});

test('R2-03 rx_my_list copies carry the sample warning through the agent too', async () => {
  const h = agentHost();
  const r = await h.call('rx_my_list', { action: 'add', medicine: 'LISINOPRIL 10 MG TABLET', quantity: 30 });
  assert.ok(r.message.split('\n').filter((l) => /SAMPLE DATA/.test(l)).length >= 1);
});

test('R2-14 parseScan and parseDenialScan report unreadable lines and lines over the limit separately', () => {
  const lines = (n, ok) => Array.from({ length: n }, (_, i) => (ok(i) ? { drug_name: 'D' + i, quantity: 1 } : { drug_name: '' }));
  const r = RX.parseScan({ medicines: lines(13, (i) => i !== 2) });
  assert.equal(r.items.length, 9);
  assert.equal(r.skipped, 1, 'one of the ten considered lines had no name');
  assert.equal(r.overLimit, 3);
  const d = RX.parseDenialScan({ rejections: Array.from({ length: 11 }, () => ({ medicine: 'X', message: 'Reject 79' })) });
  assert.equal(d.items.length, RX.SCAN_ITEMS_MAX);
  assert.equal(d.skipped, 0);
  assert.equal(d.overLimit, 1);
  assert.equal(RX.parseScan({ medicines: lines(10, () => true) }).overLimit, 0);
  assert.equal(RX.parseDenialScan({ rejections: [{ message: 'Reject 75' }, { message: '' }] }).skipped, 1);
});

test('R2-19 a device count fits only a product that names the same device', () => {
  const tablet = byName('LISINOPRIL 10 MG TABLET');
  const vial = Object.assign(plain('INSULIN GLARGINE 100 UNIT/ML VIAL'), { u: 'EA' });
  const pen = Object.assign(plain('SEMAGLUTIDE PEN'), { u: 'EA' });
  assert.equal(RX.scanQuantity(tablet, { quantity: 1, quantityUnit: 'vial' }).qty, null, '1 vial is not 1 tablet');
  assert.equal(RX.scanQuantity(tablet, { quantity: 1, quantityUnit: 'pen' }).qty, null);
  assert.equal(RX.scanQuantity(tablet, { quantity: 1, quantityUnit: 'inhaler' }).qty, null);
  assert.equal(RX.scanQuantity(vial, { quantity: 2, quantityUnit: 'vials' }).qty, 2);
  assert.equal(RX.scanQuantity(vial, { quantity: 2, quantityUnit: 'pen' }).qty, null, 'a pen is not a vial');
  assert.equal(RX.scanQuantity(pen, { quantity: 3, quantityUnit: 'Pens' }).qty, 3);
  assert.equal(RX.scanQuantity(tablet, { quantity: 90, quantityUnit: 'tablets' }).qty, 90);
  assert.match(RX.scanQuantity(tablet, { quantity: 1, quantityUnit: 'vial' }).note, /1 vial.*priced per piece/);
});

test('R2-23 the formula in words comes from the constants, and every static mention on the page matches them', () => {
  assert.equal(RX.MARGIN_PERCENT, Math.round((RX.MARGIN_MULTIPLIER - 1) * 100));
  assert.equal(RX.FORMULA_SHORT, '+' + RX.MARGIN_PERCENT + '% + $' + RX.DISPENSING_FEE.toFixed(0));
  assert.ok(RX.GLOSSARY['fair-cash'].plain.includes('plus ' + RX.MARGIN_PERCENT + '%, plus $' + RX.DISPENSING_FEE.toFixed(0)));
  const html = SRC('index.html');
  const fee = RX.DISPENSING_FEE.toFixed(0);
  assert.ok(html.includes('wholesale plus ' + RX.MARGIN_PERCENT + '% plus a $' + fee + ' dispensing fee'), 'FAQ and structured data');
  assert.equal([...html.matchAll(/wholesale plus (\d+)% plus a \$(\d+) dispensing fee/g)].length, 2);
  [...html.matchAll(/data-rx-formula="short"[^>]*>([^<]*)</g)].forEach((m) => assert.equal(m[1], RX.FORMULA_SHORT));
  [...html.matchAll(/data-rx-formula="note"[^>]*>([^<]*)</g)].forEach((m) => assert.equal(m[1], 'Wholesale ' + RX.FORMULA_SHORT + ' dispensing margin'));
  assert.ok([...html.matchAll(/data-rx-formula=/g)].length >= 2);
  assert.match(RX.FORMULA_TEXT, new RegExp(RX.MARGIN_MULTIPLIER + '.*' + RX.DISPENSING_FEE.toFixed(2).replace('.', '\\.')));
});

test('R2-04 the page quotes no fixed Cost Plus shipping or fee', () => {
  const html = SRC('index.html');
  assert.ok(!/5\.25/.test(html) && !/\$5 fee/.test(html));
  assert.match(html, /shipping varies by location/);
  assert.match(html, /final total/);
});


// ---- A prescription number with no unit gets a default, and the default is flagged as made up ----------------------------------

test('assumed unit: a bare number for a tablet medicine is assumed to count tablets, flagged, with words that say it is a guess', () => {
  const ea = byName('LISINOPRIL 10 MG TABLET');
  const q = RX.scanQuantity(ea, { quantity: 90, quantityUnit: '' });
  assert.equal(q.qty, 90);
  assert.equal(q.assumed, true);
  assert.match(q.note, /^ASSUMED: no unit is printed next to 90/);
  assert.match(q.note, /our guess, not something on your prescription/);
  assert.equal(RX.scanQuantity(ea, { quantity: 90 }).assumed, true, 'a missing unit field is the same as an empty one');
  assert.equal(RX.scanQuantity(ea, { quantity: 90, quantityUnit: '   ' }).assumed, true);
  assert.equal(RX.scanQuantity(ea, { quantity: 1, quantityUnit: '' }).qty, 1, 'a bare 1 for a tablet is one tablet');
});

test('assumed unit: a printed unit is never flagged, and nothing printed is changed', () => {
  const ea = byName('LISINOPRIL 10 MG TABLET'), gm = byName('ACYCLOVIR 5% OINTMENT');
  ['tablets', 'count', 'patches', '#'].forEach((u) => assert.equal(RX.scanQuantity(ea, { quantity: 30, quantityUnit: u }).assumed, undefined, u));
  assert.equal(RX.scanQuantity(gm, { quantity: 30, quantityUnit: 'g' }).assumed, undefined);
  assert.equal(RX.scanQuantity(gm, { quantity: 30, quantityUnit: 'g' }).qty, 30);
  assert.equal(RX.scanQuantity(ea, { quantity: 1, quantityUnit: 'vial' }).qty, null, 'a package or a mismatch still asks: it is not "no unit"');
  assert.equal(RX.scanQuantity(gm, { quantity: 1, quantityUnit: 'tube' }).qty, null);
  assert.equal(RX.scanQuantity(ea, { quantity: null, quantityUnit: '' }).qty, null, 'no number at all: nothing to assume');
});

test('assumed unit: a cream, liquid or pen with a SMALL bare number is not guessed (it is a tube or a pen), a bigger one is assumed in grams or mL', () => {
  const gm = byName('ACYCLOVIR 5% OINTMENT'), ml = byName('OZEMPIC 0.25-0.5 MG/DOSE PEN');
  [1, 2, 3, 4].forEach((n) => {
    assert.equal(RX.scanQuantity(gm, { quantity: n, quantityUnit: '' }).qty, null, String(n));
    assert.equal(RX.scanQuantity(ml, { quantity: n, quantityUnit: '' }).qty, null, String(n));
  });
  assert.match(RX.scanQuantity(gm, { quantity: 1, quantityUnit: '' }).note, /usually a tube or a pen, so we did not guess/);
  const at = RX.scanQuantity(gm, { quantity: RX.ASSUME_BULK_MIN, quantityUnit: '' });
  assert.equal(at.qty, 5);
  assert.equal(at.assumed, true);
  assert.match(at.note, /assumed 5 grams/);
  assert.equal(RX.scanQuantity(gm, { quantity: RX.ASSUME_BULK_MIN - 1, quantityUnit: '' }).qty, null, 'exactly one under the limit asks');
  assert.equal(RX.scanQuantity(ml, { quantity: 30, quantityUnit: '' }).assumed, true);
  assert.match(RX.scanQuantity(ml, { quantity: 30, quantityUnit: '' }).note, /assumed 30 mL/);
});

test('assumed unit: My list keeps the flag until a person changes the amount; the copied text and the totals say so', () => {
  const a = byName('LISINOPRIL 10 MG TABLET'), b = byName('ELIQUIS 5 MG TABLET');
  let list = RX.listAdd([], a, 90, { assumed: true }).list;
  list = RX.listAdd(list, b, 60).list;
  assert.equal(list[0].assumed, true);
  assert.equal(list[1].assumed, false);
  const v = RX.listView(list);
  assert.deepEqual(v.rows.map((r) => r.assumed), [true, false]);
  assert.equal(v.assumedCount, 1);
  const text = RX.listText(v, '2026-12-02', 'CMS NADAC');
  assert.match(text, /LISINOPRIL 10 MG TABLET, 90 EA \(ASSUMED amount: not printed on the prescription\)/);
  assert.ok(!/ELIQUIS 5 MG TABLET, 60 EA \(ASSUMED/.test(text));
  assert.match(text, /1 amount is marked ASSUMED/);
  assert.ok(!/ASSUMED/.test(RX.listText(RX.listView(RX.listAdd([], b, 60).list), '2026-12-02', 'CMS NADAC')), 'a list with nothing assumed says nothing');
  assert.equal(RX.listSetQty(list, a, 45)[0].assumed, false, 'a typed amount is no longer assumed');
  assert.equal(RX.listSetQty(list, a, 45)[1].assumed, false);
  assert.equal(RX.listAdd(list, a, 30).list[0].assumed, false, 'adding it again with a typed number clears the flag');
  assert.equal(RX.listAdd(list, a, 30, { assumed: true }).list[0].assumed, true);
  assert.equal(RX.listRemove(list, a).length, 1);
  assert.equal(RX.listView([]).assumedCount, 0);
});

test('assumed unit: the agent prices it, says it was assumed on the line, in the message and in the totals, and rx_my_list reports the flag', async () => {
  const h = agentHost();
  const r = await h.call('rx_price_prescription', { medicines: [
    { drug_name: 'Lisinopril', strength: '10 mg', form: 'tablet', quantity: 30 },
    { drug_name: 'Lisinopril', strength: '10 mg', form: 'tablet', quantity: 30, quantity_unit: 'tablets' },
    { drug_name: 'Acyclovir', strength: '5%', form: 'ointment', quantity: 1 }
  ] });
  assert.deepEqual(r.lines.map((l) => l.status), ['priced', 'priced', 'needs_quantity']);
  assert.equal(r.lines[0].quantity_assumed, true);
  assert.match(r.lines[0].assumption_note, /^ASSUMED/);
  assert.equal(r.lines[1].quantity_assumed, undefined, 'a printed unit is not flagged');
  assert.equal(r.totals_for_priced_lines.includes_assumed_quantities, true);
  assert.match(r.message, /\[ASSUMED: no unit was given/);
  assert.match(r.message, /includes 1 ASSUMED amount/);
  assert.match(r.lines[2].note, /usually a tube or a pen/);
  const clean2 = await h.call('rx_price_prescription', { medicines: [{ drug_name: 'Lisinopril', strength: '10 mg', form: 'tablet', quantity: 30, quantity_unit: 'tablets' }] });
  assert.equal(clean2.totals_for_priced_lines.includes_assumed_quantities, false);
  const items = (await h.call('rx_my_list', { action: 'add', medicine: 'LISINOPRIL 10 MG TABLET', quantity: 30 })).items;
  assert.equal(items[0].quantity_assumed, false, 'an agent-typed amount is not assumed');
});

test('assumed unit: the glossary explains the word, and the model is still asked to write "count" so that real counts are not guessed', () => {
  assert.match(RX.GLOSSARY.assumed.plain, /That guess is ours/);
  assert.ok(RX.termHelp('assumed'));
  assert.match(RX.scanPrompt(), /write "count"/);
});


// ---- WebMCP finds medicines from a QUESTION, falls back to the page's open medicine and to the data file ---------------------------

test('WM1 cleanQuery: question words and punctuation go, numbers, strengths and names stay', () => {
  assert.equal(RX.cleanQuery('What does acyclovir cost?'), 'acyclovir');
  assert.equal(RX.cleanQuery('How much is atorvastatin 20 mg for 90 tablets?'), 'atorvastatin 20 mg 90 tablets');
  assert.equal(RX.cleanQuery("What's the price of ACYCLOVIR 5% ointment, please."), 'acyclovir 5% ointment');
  assert.equal(RX.cleanQuery('Estradiol 0.05 mg patch'), 'estradiol 0.05 mg patch', 'a decimal point inside a number stays');
  assert.equal(RX.cleanQuery('what does it cost'), 'what does it cost', 'nothing left: the question is kept rather than an empty search');
  assert.equal(RX.cleanQuery('   '), '');
  assert.equal(RX.cleanQuery(null), '');
});

test('WM1 the reported bug: "What does acyclovir cost?" finds the acyclovir medicines, like "acyclovir" does', async () => {
  const h = agentHost();
  const plainQ = await h.call('rx_search_medicines', { query: 'acyclovir' });
  const question = await h.call('rx_search_medicines', { query: 'What does acyclovir cost?' });
  assert.ok(plainQ.results.length === 3 && question.results.length === 3);
  assert.deepEqual(question.results.map((r) => r.name), plainQ.results.map((r) => r.name));
  assert.equal(question.searched_for, 'acyclovir');
  assert.match(question.message, /Searched for "acyclovir"/);
  const price = await h.call('rx_price', { medicine: 'What does acyclovir cost?' });
  assert.equal(price.ambiguous, true, 'it asks which one: it does not say "no matches"');
  assert.equal(price.candidates.length, 3);
  assert.ok(!/No medicine/.test(price.message));
});

test('WM1 a medicine named inside a sentence is priced when it is clear', async () => {
  const h = agentHost();
  const r = await h.call('rx_price', { medicine: 'price of eliquis 5 mg tablet', quantity: 60 });
  assert.equal(r.medicine, 'ELIQUIS 5 MG TABLET');
  assert.equal(r.quantity, 60);
  assert.equal(r.wholesale_total, RX.cardModel(byName('ELIQUIS 5 MG TABLET'), 60).wholesale);
});

test('WM2 amounts inside the question: the medicine is found, the amount is flagged for the agent, never silently used', async () => {
  const h = agentHost();
  const r = await h.call('rx_price', { medicine: 'How much is lisinopril 10 mg for 90 tablets?' });
  assert.equal(r.medicine, 'LISINOPRIL 10 MG TABLET');
  assert.deepEqual(r.ignored_words, ['90', 'tablets']);
  assert.equal(r.quantity_was_defaulted, true, 'the 90 in the sentence is not taken as the quantity');
  assert.match(r.message, /"90 tablets" is not part of any medicine name; if it is the amount, call again with `quantity`/);
  const given = await h.call('rx_price', { medicine: 'How much is lisinopril 10 mg for 90 tablets?', quantity: 90 });
  assert.equal(given.quantity, 90);
  assert.equal(given.quantity_was_defaulted, false);
});

test('WM3 a word no medicine has does not block the search: the medicines that match the other words are offered, never picked', async () => {
  const h = agentHost();
  const s = await h.call('rx_search_medicines', { query: 'Tell me about zzzz acyclovir please' });
  assert.equal(s.relaxed, true);
  assert.deepEqual(s.words_not_found, ['zzzz']);
  assert.equal(s.results.length, 3);
  assert.match(s.message, /not found in any name: zzzz/);
  const p = await h.call('rx_price', { medicine: 'zzzz acyclovir' });
  assert.equal(p.ambiguous, true);
  assert.equal(p.relaxed, true);
  assert.equal(p.wholesale_total, undefined, 'a relaxed match is never priced');
});

test('WM3 junk is junk: a lone number or short letters do not find rows, and the message stays short', async () => {
  const h = agentHost();
  for (const q of ['1', 'x', '5 mg', 'qq 1 zz', '<img src=x onerror=alert(1)> ' + 'x'.repeat(5000)]) {
    const r = await h.call('rx_search_medicines', { query: q });
    assert.equal(r.results.length, 0, q.slice(0, 20));
    assert.ok(r.message.length < 400, 'long input is cut in the message');
  }
  const evil = await h.call('rx_price', { medicine: '<img src=x onerror=alert(1)> ' + 'x'.repeat(5000) });
  assert.ok(evil.error && evil.error.length < 400);
  assert.match(evil.error, /No medicine/);
});

test('WM3 a strength that no row has is still not offered as that medicine', () => {
  const rows = [plain('ZOLPRA 5 MCG/10 MG TABLET')];
  assert.equal(RX.resolveMedicine(rows, 'zolpra 5 mg').status, 'none');
  assert.equal(RX.resolveMedicine(rows, 'zolpra 5 mcg').status, 'one');
  assert.equal(RX.resolveMedicine(rows, 'zolpra 10 mg').status, 'one');
  assert.equal(RX.resolveMedicine(rows, 'zolpra').status, 'one');
  assert.equal(RX.resolveMedicine([plain('XYZ 5 MG TABLET')], 'xyz 5mg').status, 'one');
  assert.equal(RX.resolveMedicine([plain('ACYCLOVIR 200 MG/5 ML SUSP')], 'acyclovir 200 mg').status, 'one');
  assert.equal(RX.resolveMedicine([plain('ACYCLOVIR 5% OINTMENT')], 'acyclovir 5%').status, 'one');
  const offered = RX.resolveMedicine([plain('ACYCLOVIR 5% OINTMENT')], 'acyclovir 5 mg');
  assert.equal(offered.status, 'many', 'no row has "mg": the ointment is offered to be picked, not priced');
  assert.equal(offered.relaxed, true);
  assert.equal(RX.resolveMedicine([plain('LISINOPRIL-HYDROCHLOROTHIAZIDE 10-12.5 MG TAB')], 'lisinopril 10 mg').status, 'none');
  assert.equal(RX.resolveMedicine([plain('VALACYCLOVIR HCL 1 GRAM TABLET')], 'valacyclovir 1 g').status, 'one');
});

test('WM4 with no medicine named, the tools use the one open on the page, and its quantity', async () => {
  const eliquis = byName('ELIQUIS 5 MG TABLET');
  const h = agentHost({ getSelected: () => ({ drug: eliquis, qty: 60 }), getSearchText: () => 'eliquis', getState: () => ({ tab: 'price', selected: 'ELIQUIS 5 MG TABLET', quantity: 60 }) });
  const r = await h.call('rx_price', {});
  assert.equal(r.medicine, 'ELIQUIS 5 MG TABLET');
  assert.equal(r.quantity, 60);
  assert.equal(r.used_page_selection, true);
  assert.equal(r.quantity_was_defaulted, false);
  assert.match(r.message, /the one open on the page was used/);
  assert.equal((await h.call('rx_price', { quantity: 30 })).quantity, 30, 'a quantity the agent gives wins over the page\'s');
  assert.equal((await h.call('rx_get_scripts', {})).medicine, 'ELIQUIS 5 MG TABLET');
  assert.equal((await h.call('rx_other_forms', {})).medicine, 'ELIQUIS 5 MG TABLET');
  assert.equal((await h.call('rx_my_list', { action: 'add' })).count, 1, 'add with no name adds the open medicine');
  assert.deepEqual((await h.call('rx_page_info', {})).page, { tab: 'price', selected: 'ELIQUIS 5 MG TABLET', quantity: 60 });
  const named = await h.call('rx_price', { medicine: 'LISINOPRIL 10 MG TABLET' });
  assert.equal(named.medicine, 'LISINOPRIL 10 MG TABLET', 'a named medicine wins over the open one');
  assert.equal(named.used_page_selection, undefined);
});

test('WM4 nothing named and nothing open is a clear question, and an empty search uses the page\'s own search text', async () => {
  const h = agentHost({ getSelected: () => null, getSearchText: () => 'acyclovir' });
  assert.match((await h.call('rx_price', {})).error, /none is open on the page/);
  assert.match((await h.call('rx_get_scripts', { medicine: '   ' })).error, /none is open on the page/);
  const s = await h.call('rx_search_medicines', {});
  assert.equal(s.results.length, 3);
  assert.equal(s.query, 'acyclovir');
  const none = agentHost({ getSearchText: () => '' });
  assert.equal((await none.call('rx_search_medicines', {})).results.length, 0);
});

test('WM5 without the page, the tools read the same data file directly; the tools that need the page say so', async () => {
  const noPage = Object.fromEntries(RX.agentTools(() => null, () => Promise.resolve(FIXTURE)).map((t) => [t.name, t]));
  const price = await noPage.rx_price.execute({ medicine: 'LISINOPRIL 10 MG TABLET', quantity: 30 });
  assert.equal(price.wholesale_total, RX.cardModel(byName('LISINOPRIL 10 MG TABLET'), 30).wholesale);
  assert.equal((await noPage.rx_search_medicines.execute({ query: 'What does acyclovir cost?' })).results.length, 3);
  assert.equal((await noPage.rx_price_prescription.execute({ medicines: [{ drug_name: 'Lisinopril', strength: '10 mg', form: 'tablet', quantity: 30, quantity_unit: 'tablets' }] })).lines[0].status, 'priced');
  assert.equal((await noPage.rx_page_info.execute({})).page, null);
  assert.match((await noPage.rx_my_list.execute({ action: 'get' })).error, /open RxReality page/);
  assert.match((await noPage.rx_show.execute({ tab: 'list' })).error, /open RxReality page/);
  assert.match((await noPage.rx_price.execute({})).error, /none is open/);
});

test('WM5 if the data file cannot be read either, the tool says so, and a later call tries again', async () => {
  let calls = 0;
  const flaky = Object.fromEntries(RX.agentTools(() => null, () => { calls += 1; return calls === 1 ? Promise.reject(new Error('offline')) : Promise.resolve(FIXTURE); }).map((t) => [t.name, t]));
  assert.match((await flaky.rx_price.execute({ medicine: 'LISINOPRIL 10 MG TABLET' })).error, /could not be loaded/);
  assert.equal((await flaky.rx_price.execute({ medicine: 'LISINOPRIL 10 MG TABLET' })).medicine, 'LISINOPRIL 10 MG TABLET');
  assert.equal(calls, 2);
  const failing = Object.fromEntries(RX.agentTools(() => null).map((t) => [t.name, t]));
  assert.match((await failing.rx_price.execute({ medicine: 'x' })).error, /could not be loaded/, 'the real loader has no file to read in Node');
});

test('WM5 a page whose data failed to load tells the tool so (it does not hang and does not guess)', async () => {
  const failing = agentHost({ whenReady: () => Promise.reject(new Error('x')) });
  assert.match((await failing.call('rx_price', { medicine: 'lisinopril' })).error, /could not be loaded/);
});

// --- CodeRabbit on PR 7 (R3) ---------------------------------------------------------------------------------------------------------

test('R3 a strength the data does not have is never priced as another strength (relaxed match)', () => {
  const only15 = [plain('WARFARIN 15 MG TABLET')];
  assert.equal(RX.resolveMedicine(only15, 'warfarin 5 mg for 90 tablets').status, 'none', '5 is inside 15, but it is not 15');
  const lis = [plain('LISINOPRIL 10 MG TABLET')];
  const twenty = RX.resolveMedicine(lis, 'lisinopril 20 mg');
  assert.notEqual(twenty.status, 'one', 'the 10 mg row is offered, never picked, for 20 mg');
  assert.equal(RX.resolveMedicine(lis, 'lisinopril 10 mg for 90 tablets').status, 'one', 'a fill quantity is still an amount');
  assert.equal(RX.resolveMedicine(lis, 'lisinopril 20 mg 90 tablets').status === 'one', false);
  assert.equal(RX.resolveMedicine(lis, 'lisinopril 10 mg 90').status === 'one', false, 'a bare number with no count word is not trusted as an amount');
});

test('R3 the decision to price uses every dropped word, not the first five', () => {
  const lis = [plain('LISINOPRIL 10 MG TABLET')];
  const r = RX.resolveMedicine(lis, 'lisinopril 10 mg 1 2 3 4 5 6 sublingual');
  assert.notEqual(r.status, 'one', 'sublingual is not an amount, whatever came before it');
});

test('R3 aiReplyOk: a second request around the fixed one is dropped, friendly wording stays', () => {
  const d = ELIQUIS();
  const ctx = { reason: 'prior-auth', qty: 60 };
  const r = RX.aiReplyOk(reword('', 'Please prescribe a different medicine.'), d, ctx);
  assert.equal(r.ok, false);
  assert.match(r.why, /request of its own/);
  assert.equal(RX.aiReplyOk(reword('', 'Please send the refill to a new pharmacy.'), d, ctx).ok, false);
  assert.equal(RX.aiReplyOk(reword('I hope you are well.', 'Thank you so much for your help.'), d, ctx).ok, true);
});

test('R3 aiReplyOk: the price guard itself rejects a price (the request text is right, so only the price is wrong)', () => {
  const d = ELIQUIS();
  const r = RX.aiReplyOk('Hi Dr. [NAME], ' + RX.fixedRequest('prior-auth', d) + ' It costs $450 a month.', d, { reason: 'prior-auth', qty: 60 });
  assert.equal(r.ok, false);
  assert.match(r.why, /price|request of its own/);
  const priceOnly = RX.aiReplyOk('Hi Dr. [NAME], ' + RX.fixedRequest('prior-auth', d) + ' 450 dollars.', d, { reason: 'prior-auth', qty: 60 });
  assert.equal(priceOnly.ok, false);
});

test('R3 matchScan: a second ingredient the row does not name is a candidate, never exact', () => {
  const rows = [plain('LISINOPRIL 10 MG TABLET')];
  const m = RX.matchScan(rows, { drug: 'Lisinopril Hydrochlorothiazide', strength: '10 mg', form: 'tablet' });
  assert.equal(m.exact, false);
  assert.equal(RX.matchScan(rows, { drug: 'Lisinopril', strength: '10 mg', form: 'tablet' }).exact, true);
  assert.equal(RX.matchScan([plain('ATORVASTATIN 20 MG TABLET')], { drug: 'Atorvastatin Calcium', strength: '20 mg', form: 'tablet' }).exact, true, 'a salt word is not a second ingredient');
  assert.equal(RX.matchScan([plain('LOSARTAN POTASSIUM 50 MG TABLET')], { drug: 'Losartan', strength: '50 mg', form: 'tablet' }).exact, true);
});

test('R3 a device word must be a whole word: 2 pens are not priced as 2 penicillin tablets', () => {
  const peni = plain('PENICILLIN V POTASSIUM 500 MG TABLET');
  assert.equal(RX.scanQuantity(peni, { quantity: 2, quantityUnit: 'pens' }).qty, null);
  const pen = plain('SEMAGLUTIDE PEN');
  assert.equal(RX.scanQuantity(pen, { quantity: 2, quantityUnit: 'pens' }).qty, 2);
});

test('R3 a dose count is not a count of inhalers or tablets: it asks', () => {
  const inhaler = plain('ALBUTEROL HFA INHALER');
  const r = RX.scanQuantity(inhaler, { quantity: 200, quantityUnit: 'doses' });
  assert.equal(r.qty, null);
  assert.equal(RX.unitKind('doses'), 'package');
});

test('R3 messages that show prices carry the NADAC date: ambiguous candidates, other forms, prescription lines', async () => {
  const h = agentHost();
  const amb = await h.call('rx_price', { medicine: 'acyclovir' });
  assert.equal(amb.ambiguous, true);
  assert.equal(amb.as_of, FIXTURE.as_of);
  assert.ok(amb.message.includes('CMS NADAC as of ' + FIXTURE.as_of));
  const forms = await h.call('rx_other_forms', { medicine: 'LISINOPRIL 10 MG TABLET' });
  if (forms.total_forms) assert.ok(forms.message.includes('CMS NADAC as of ' + FIXTURE.as_of));
  const rx = await h.call('rx_price_prescription', { medicines: [{ drug_name: 'Lisinopril', strength: '10 mg', form: 'tablet', quantity: 30, quantity_unit: 'tablets' }] });
  assert.ok(rx.message.includes('CMS NADAC as of ' + FIXTURE.as_of));
});

test('R3 rx_price with no quantity uses the open card\'s amount AND its ASSUMED warning; an amount the agent gives has none', async () => {
  const d = byName('LISINOPRIL 10 MG TABLET');
  const h = agentHost({ getSelected: () => ({ drug: d, qty: 90, assumed: true, note: 'We guessed this counts tablets.' }) });
  const a = await h.call('rx_price', {});
  assert.equal(a.quantity, 90);
  assert.equal(a.quantity_assumed, true);
  assert.match(a.message, /ASSUMED amount: We guessed this counts tablets/);
  const own = await h.call('rx_price', { quantity: 30 });
  assert.equal(own.quantity, 30);
  assert.equal(own.quantity_assumed, undefined);
  assert.doesNotMatch(own.message, /ASSUMED/);
  const real = agentHost({ getSelected: () => ({ drug: d, qty: 90, assumed: false, note: '' }) });
  assert.equal((await real.call('rx_price', {})).quantity_assumed, undefined);
});

test('R3 no page: the tools request exactly the data file, and a failed request is tried again on the next call', async () => {
  const urls = [];
  const realFetch = global.fetch;
  let n = 0;
  global.fetch = (url) => { urls.push(url); n += 1; return n === 1 ? Promise.resolve({ ok: false, status: 503 }) : Promise.resolve({ ok: true, json: () => Promise.resolve(FIXTURE) }); };
  try {
    const t = Object.fromEntries(RX.agentTools(() => null).map((x) => [x.name, x]));
    assert.match((await t.rx_price.execute({ medicine: 'LISINOPRIL 10 MG TABLET' })).error, /could not be loaded/);
    assert.equal((await t.rx_price.execute({ medicine: 'LISINOPRIL 10 MG TABLET' })).medicine, 'LISINOPRIL 10 MG TABLET');
    assert.deepEqual(urls, [RX.paths.data + 'drugs.json', RX.paths.data + 'drugs.json']);
  } finally { global.fetch = realFetch; }
});

test('R3 the tool text says the missing unit is assumed and flagged, in the schema, the description and the manifest', () => {
  const t = RX.agentTools(() => null).find((x) => x.name === 'rx_price_prescription');
  assert.match(t.description, /quantity_assumed/);
  assert.doesNotMatch(t.description, /Nothing is guessed/);
  assert.match(JSON.stringify(t.inputSchema), /ASSUMED/);
});

// --- CodeRabbit on PR 7, second pass (R4) ----------------------------------------------------------------------------------------------

test('R4 a count after a strength does not hide the medicine ("warfarin 15 mg 5 tablets"), and a wrong strength still does', () => {
  const rows = [plain('WARFARIN 15 MG TABLET')];
  const r = RX.resolveMedicine(rows, 'warfarin 15 mg 5 tablets');
  assert.equal(r.status, 'one');
  assert.ok(r.ignored.includes('5'));
  assert.equal(RX.resolveMedicine(rows, 'warfarin 5 mg for 90 tablets').status, 'none');
});

test('R4 a combination named with a hyphen on the row and spaces on the prescription is the same combination', () => {
  const rows = [plain('HYDROCODONE BITARTRATE-ACETAMINOPHEN 5-325 MG TABLET')];
  assert.equal(RX.matchScan(rows, { drug: 'Hydrocodone Bitartrate Acetaminophen', strength: '5-325 mg', form: 'tablet' }).exact, true);
  assert.equal(RX.matchScan([plain('LISINOPRIL 10 MG TABLET')], { drug: 'Lisinopril Hydrochlorothiazide', strength: '10 mg', form: 'tablet' }).exact, false);
});

test('R4 rx_price keeps the ASSUMED warning only when the quantity was inherited, even if the agent repeats the same number', async () => {
  const d = byName('LISINOPRIL 10 MG TABLET');
  const h = agentHost({ getSelected: () => ({ drug: d, qty: 90, assumed: true, note: 'guessed' }) });
  assert.equal((await h.call('rx_price', {})).quantity_assumed, true);
  const same = await h.call('rx_price', { quantity: 90 });
  assert.equal(same.quantity, 90);
  assert.equal(same.quantity_assumed, undefined, 'the agent chose 90 itself');
});

// --- CodeRabbit on PR 7, third pass (R5) -----------------------------------------------------------------------------------------------

test('R5 "warfarin 5 tablets" with a 10 and a 15 mg row stays ambiguous: the count does not pick a strength', () => {
  const rows = [plain('WARFARIN 10 MG TABLET'), plain('WARFARIN 15 MG TABLET')];
  const r = RX.resolveMedicine(rows, 'warfarin 5 tablets');
  assert.equal(r.status, 'many');
  assert.equal(r.candidates.length, 2);
  assert.equal(RX.resolveMedicine(rows, 'warfarin 15 mg 5 tablets').status, 'one');
});

test('R5 a repeated number keeps its own position: "warfarin 5 tablets 5 mg" is not the 15 mg row', () => {
  const rows = [plain('WARFARIN 15 MG TABLET')];
  assert.notEqual(RX.resolveMedicine(rows, 'warfarin 5 tablets 5 mg').status, 'one');
  assert.equal(RX.resolveMedicine(rows, 'warfarin 15 mg 5 tablets').status, 'one');
});

test('R5 a scan of one half of a combination is a candidate, a scan of the whole combination is exact', () => {
  const rows = [plain('HYDROCODONE BITARTRATE-ACETAMINOPHEN 5-325 MG TABLET')];
  assert.equal(RX.matchScan(rows, { drug: 'Hydrocodone Bitartrate', strength: '5-325 mg', form: 'tablet' }).exact, false);
  assert.equal(RX.matchScan(rows, { drug: 'Hydrocodone', strength: '5-325 mg', form: 'tablet' }).exact, false);
  assert.equal(RX.matchScan(rows, { drug: 'Hydrocodone Bitartrate Acetaminophen', strength: '5-325 mg', form: 'tablet' }).exact, true);
  assert.equal(RX.matchScan(rows, { drug: 'Hydrocodone-Acetaminophen', strength: '5-325 mg', form: 'tablet' }).exact, true);
  assert.equal(RX.matchScan([plain('LOSARTAN-HYDROCHLOROTHIAZIDE 50-12.5 MG TABLET')], { drug: 'Losartan', strength: '50 mg', form: 'tablet' }).exact, false);
});

// --- CodeRabbit on PR 7, fourth pass (R6) ----------------------------------------------------------------------------------------------

test('R6 a release qualifier must agree both ways: "extended release" is not the plain tablet, and a plain scan is not the ER row', () => {
  const plainRow = [plain('METOPROLOL TARTRATE 50 MG TABLET')];
  assert.equal(RX.matchScan(plainRow, { drug: 'Metoprolol extended release', strength: '50 mg', form: 'tablet' }).exact, false);
  assert.equal(RX.matchScan(plainRow, { drug: 'Metoprolol Tartrate', strength: '50 mg', form: 'tablet' }).exact, true);
  const er = [plain('METOPROLOL SUCCINATE ER 50 MG TABLET')];
  assert.equal(RX.matchScan(er, { drug: 'Metoprolol Succinate', strength: '50 mg', form: 'tablet' }).exact, false);
  assert.equal(RX.matchScan(er, { drug: 'Metoprolol Succinate ER', strength: '50 mg', form: 'tablet' }).exact, true);
  assert.equal(RX.matchScan(er, { drug: 'Metoprolol XL', strength: '50 mg', form: 'tablet' }).exact, true, 'XL and ER are the same kind');
});

test('R6 "unit" is a strength unit as often as a count: "humulin 50 unit" never becomes the 500-unit vial', () => {
  const rows = [plain('HUMULIN R 500 UNIT/ML VIAL')];
  assert.notEqual(RX.resolveMedicine(rows, 'humulin 50 unit').status, 'one');
  assert.equal(RX.resolveMedicine(rows, 'humulin 500 unit').status, 'one');
});

test('R6 a notice for amlodipine does not claim an amlodipine combination row', () => {
  assert.equal(RX.ingredientVerified('Amlodipine', 'AMLODIPINE BESYLATE 5 MG TABLET'), true);
  assert.equal(RX.ingredientVerified('Amlodipine', 'AMLODIPINE-BENAZEPRIL 5-10 MG CAPSULE'), false);
  assert.equal(RX.ingredientVerified('Amlodipine', 'AMLODIPINE-VALSARTAN 5-160 MG TABLET'), false);
});

test('a cream or ointment starts at 1 gram (the page and an agent that gives no quantity), a tablet at 30', async () => {
  assert.equal(RX.UNIT_PRESETS.GM.defaultQty, 1);
  assert.equal(RX.cardModel(byName('ACYCLOVIR 5% OINTMENT')).qty, 1);
  assert.equal(RX.cardModel(byName('LISINOPRIL 10 MG TABLET')).qty, 30);
  const r = await agentHost().call('rx_price', { medicine: 'ACYCLOVIR 5% OINTMENT' });
  assert.equal(r.quantity, 1);
  assert.equal(r.quantity_was_defaulted, true);
});

test('R7 the rx_price description quotes the unit defaults from the constants (30 / 1 / 30), not a second copy', () => {
  const t = RX.agentTools(() => null).find((x) => x.name === 'rx_price');
  const want = [RX.UNIT_PRESETS.EA, RX.UNIT_PRESETS.GM, RX.UNIT_PRESETS.ML].map((u) => u.defaultQty).join(' / ');
  assert.equal(want, '30 / 1 / 30');
  assert.ok(t.description.includes('default for the unit (' + want + ')'));
});
