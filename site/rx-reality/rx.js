/* RxReality shared code. Plain script, no build. Exposes window.RX (and module.exports for the Node tests).
   Everything that comes from drugs.json or from a person is untrusted text: it is only ever written
   with textContent / createTextNode, never innerHTML (AGENTS.md rule 5). Prices are arithmetic on the NADAC
   per-unit price and the constants below, nothing else (rule 1). */
(function (root) {
  'use strict';

  // WHERE FILES LIVE. The only place the page learns the location of its data.
  // Dev and live are the same layout (the folder is copied as a whole), so the value does not change.
  var PATHS = { data: './data/', sample: './sample-prescription.svg', sampleRejection: './sample-rejection.svg' };

  // The one formula (AGENTS.md rules 1 and 10): fair cash = wholesale x 1.15 + a flat dispensing fee.
  var MARGIN_MULTIPLIER = 1.15;
  var DISPENSING_FEE = 6.0;
  var MARGIN_PERCENT = Math.round((MARGIN_MULTIPLIER - 1) * 100);                 // 15
  var FORMULA_SHORT = '+' + MARGIN_PERCENT + '% + $' + DISPENSING_FEE.toFixed(0);   // "+15% + $6"
  var MIN_DRUGS = 1; // the page accepts any non-empty file; the ETL's fail-loud guard (>= 1,000) protects the real one
  var MAX_QTY = 9999;
  var SEARCH_LIMIT = 25;
  var SIBLING_LIMIT = 8;

  // Pricing units of the CMS file. `unit` is the label shown to people.
  var UNIT_PRESETS = {
    EA: { label: 'tablets / capsules / units', presets: [30, 60, 90], defaultQty: 30 },
    GM: { label: 'grams', presets: [1, 5, 15, 30], defaultQty: 1 },
    ML: { label: 'mL', presets: [10, 30, 100], defaultQty: 30 }
  };
  var TYPE_LABELS = { G: 'Generic (G)', B: 'Brand (B)', 'B-ANDA': 'Brand-name generic (B-ANDA)', 'B-BIO': 'Brand biologic (B-BIO)' };

  // The four reasons a fill is blocked (PRD FR-3.3), each with a script for the pharmacist and a doctor message.
  // [DRUG] is replaced with the drug name that is shown on the card (rule 9: what is copied is what is shown).
  var PLAYBOOKS = {
    'prior-auth': {
      label: 'Prior authorization',
      pharm: 'Insurance flagged this for a prior authorization. What is your cash price without insurance today, and can you hold the fill or give me a short supply while my doctor submits it?',
      doc: 'Hi Dr. [NAME], the pharmacy put [DRUG] on hold for a prior authorization. Could your office submit it, or tell me a covered alternative I can start right away?'
    },
    'non-formulary': {
      label: 'Not covered',
      pharm: 'My plan says this drug is not on its formulary. What is the cash price, and is there a generic equivalent you can fill?',
      doc: 'Hi Dr. [NAME], [DRUG] is not covered by my plan. Could you prescribe a covered alternative in the same class, or support an exception request?'
    },
    'high-copay': {
      label: 'High copay',
      pharm: 'My copay is high. What is your lowest cash price without billing insurance, and does a discount card beat it?',
      doc: 'Hi Dr. [NAME], my cost for [DRUG] is high. Would a generic or a lower-cost option work for ongoing refills?'
    },
    'daw-brand': {
      label: 'Brand only (DAW 1)',
      pharm: 'Does this prescription allow generic substitution, or is it marked Dispense As Written? How does the price compare?',
      doc: 'Hi Dr. [NAME], the pharmacy flagged [DRUG] as brand only (DAW). Is a generic substitution acceptable, or do you need to send an updated prescription?'
    }
  };

  // --- Text safety (rule 5) -------------------------------------------------------------------------------------
  // Control characters, DEL and C1, zero-width and bidirectional/format characters.
  var BAD = /[\u0000-\u0008\u000b-\u001f\u007f-\u009f​-‏‪-‮⁠-⁯﻿]/g;

  // One line: every run of whitespace becomes a single space.
  function clean(text) {
    return String(text == null ? '' : text).replace(BAD, ' ').replace(/\s+/g, ' ').trim();
  }

  // Only http(s) links are ever used as href. Returns {href, host} or null.
  function safeUrl(raw) {
    try {
      var u = new URL(String(raw == null ? '' : raw).trim());
      if (u.protocol !== 'https:' && u.protocol !== 'http:') return null;
      return { href: u.href, host: u.hostname.replace(/^www\./, '') };
    } catch (e) { return null; }
  }

  // Create an element: el('p', {className, ...attrs}, 'text' | node | [children]). Text is always a text node.
  function el(tag, attrs, kids) {
    var n = document.createElement(tag);
    Object.keys(attrs || {}).forEach(function (k) {
      if (k === 'className') n.className = attrs[k]; else n.setAttribute(k, attrs[k]);
    });
    [].concat(kids == null ? [] : kids).forEach(function (k) {
      n.appendChild(typeof k === 'string' || typeof k === 'number' ? document.createTextNode(String(k)) : k);
    });
    return n;
  }

  // Replace the contents of a container with a designed state: title, text, optional button (S5).
  function state(container, title, text, action) {
    container.textContent = '';
    container.hidden = false;
    container.appendChild(el('strong', {}, title));
    container.appendChild(el('span', {}, text));
    if (action) {
      var b = el('button', { type: 'button', className: 'rw-rx-btn' }, action.label);
      b.addEventListener('click', action.run);
      container.appendChild(el('div', {}, b));
    }
  }

  // --- Prices (rules 1 and 10) -----------------------------------------------------------------------------------
  function calcPrices(nadacPerUnit, qty) {
    var wholesale = nadacPerUnit * qty;
    return { wholesale: wholesale, fairCash: wholesale * MARGIN_MULTIPLIER + DISPENSING_FEE };
  }

  // One conversion to whole cents, used for the card, every line and every total, so a shown amount and a sum of shown amounts always agree.
  function toCents(n) { return Math.round(Number((Number(n) * 100).toPrecision(12))); }
  function centsText(c) { return '$' + (c / 100).toFixed(2); }
  function money(n) { return centsText(toCents(n)); }

  function unitInfo(unit) { return UNIT_PRESETS[unit] || UNIT_PRESETS.EA; }

  // A usable quantity: a whole number from 1 to MAX_QTY, else the unit's default.
  function cleanQty(value, unit) {
    var n = parseQty(value);
    return n === null ? unitInfo(unit).defaultQty : n;
  }

  // Brand price vs its generic: percent saved, or null when there is no generic price or it is not lower.
  function genericSavings(drug) {
    if (drug.gp == null || !(drug.gp > 0) || !(drug.gp < drug.p)) return null;
    var pct = Math.round((1 - drug.gp / drug.p) * 100);
    return pct >= 1 ? pct : null;           // 0% lower is not worth a callout
  }

  // --- Search (FR-1.2, 5.1) ---------------------------------------------------------------------------------------
  // Every token must appear in the name; prefix match on the first token first, then shorter names, then A-Z.
  function rankSearch(drugs, query, limit) {
    var tokens = String(query == null ? '' : query).trim().toLowerCase().split(/\s+/).filter(Boolean);
    if (!tokens.length) return [];
    var cap = limit == null ? SEARCH_LIMIT : limit;
    return drugs
      .map(function (d) { return { d: d, lower: d.n.toLowerCase() }; })
      .filter(function (x) { return tokens.every(function (t) { return x.lower.indexOf(t) !== -1; }); })
      .sort(function (a, b) {
        var pa = a.lower.indexOf(tokens[0]) === 0 ? 0 : 1, pb = b.lower.indexOf(tokens[0]) === 0 ? 0 : 1;
        if (pa !== pb) return pa - pb;
        if (a.lower.length !== b.lower.length) return a.lower.length - b.lower.length;
        return a.lower < b.lower ? -1 : a.lower > b.lower ? 1 : 0;
      })
      .slice(0, cap)
      .map(function (x) { return x.d; });
  }

  // The base ingredient: the first word of the name.
  function baseName(drug) { return String(drug.n).split(' ')[0]; }

  // Other forms of the same ingredient (FR-2.5), at most SIBLING_LIMIT, cheapest-form differences visible per unit.
  function siblings(drugs, drug, limit) {
    var base = baseName(drug).toLowerCase() + ' ';
    return drugs.filter(function (d) { return d !== drug && d.n.toLowerCase().indexOf(base) === 0; }).slice(0, limit == null ? SIBLING_LIMIT : limit);
  }

  // Outbound link slug (5.4): the base ingredient, letters and digits only.
  function goodRxSlug(drug) { return baseName(drug).toLowerCase().replace(/[^a-z0-9]/g, ''); }
  function goodRxUrl(drug) { return 'https://www.goodrx.com/' + goodRxSlug(drug); }
  var COST_PLUS_URL = 'https://www.costplusdrugs.com/medications/';

  // --- Scripts (FR-3.4, rule 9) --------------------------------------------------------------------------------------
  // Put values into [SLOT] markers as plain text: split/join, never String.replace with a string (it would act on $&, $1, $` in a name).
  function fill(template, values) {
    return template.replace(/\[([A-Z]+)\]/g, function (slot, key) { return Object.prototype.hasOwnProperty.call(values, key) ? values[key] : slot; });
  }
  function pharmacistScript(reason, drug) {
    var p = PLAYBOOKS[reason] || PLAYBOOKS['prior-auth'];
    return fill(p.pharm, { DRUG: clean(drug.n) });
  }
  function doctorMessage(reason, drug, name) {
    var p = PLAYBOOKS[reason] || PLAYBOOKS['prior-auth'];
    return fill(p.doc, { DRUG: clean(drug.n), NAME: clean(name) || '[Name]' });
  }

  // --- The data file (rule 4's reader; rule 12 uses it for the fixture too) ------------------------------------------
  // Throws an Error with a plain message; the page turns it into a designed state.
  // Own keys only: 'constructor' and 'toString' are not units or types.
  function has(table, key) { return typeof key === 'string' && Object.prototype.hasOwnProperty.call(table, key); }

  function validateDrugs(data) {
    function fail(msg) { throw new Error('drugs.json: ' + msg); }
    if (!data || typeof data !== 'object' || Array.isArray(data)) fail('not an object');
    if (typeof data.as_of !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(data.as_of) || isNaN(Date.parse(data.as_of)) ||
        new Date(data.as_of).toISOString().slice(0, 10) !== data.as_of) fail('as_of is not an ISO date'); // the round trip rejects 2026-02-30
    if (typeof data.source !== 'string' || !data.source) fail('source is missing');
    if (!Array.isArray(data.drugs) || data.drugs.length < MIN_DRUGS) fail('drugs is empty or not a list');
    if (data.count !== data.drugs.length) fail('count (' + data.count + ') does not match the list (' + data.drugs.length + ')');
    data.drugs.forEach(function (d, i) {
      var at = 'drugs[' + i + ']: ';
      if (!d || typeof d !== 'object') fail(at + 'not an object');
      if (typeof d.n !== 'string' || !d.n.trim()) fail(at + 'n (name) is blank');
      if (!has(UNIT_PRESETS, d.u)) fail(at + 'u (unit) is not EA, GM or ML');
      if (typeof d.p !== 'number' || !(d.p > 0) || !Number.isFinite(d.p)) fail(at + 'p (price) is not a positive number');
      if (!has(TYPE_LABELS, d.t)) fail(at + 't (type) is not G, B, B-ANDA or B-BIO');
      if (typeof d.otc !== 'boolean') fail(at + 'otc is not true or false');
      if (d.gp !== null && !(typeof d.gp === 'number' && d.gp > 0 && Number.isFinite(d.gp))) fail(at + 'gp is not null or a positive number');
      if (typeof d.ndc !== 'string' || !/^\d{11}$/.test(d.ndc)) fail(at + 'ndc is not 11 digits');
    });
    return data;
  }

  // Loads and validates the data file. `signal` (an AbortSignal) lets a newer start cancel this one (rule 8).
  function loadDrugs(signal, fetchImpl) {
    return (fetchImpl || fetch)(PATHS.data + 'drugs.json', { cache: 'no-cache', signal: signal })
      .then(function (r) {
        if (!r.ok) throw new Error('HTTP ' + r.status);
        return r.json();
      })
      .then(validateDrugs);
  }

  // --- Page logic that has to be right and is therefore tested without a browser (rules 8 and 10) -----------------------
  // Brand-name rows (B, B-ANDA, B-BIO) are one group for the filter; G is the other.
  function typeGroup(t) { return t === 'G' ? 'G' : 'B'; }

  // The result list for a query and the two filters, plus the live counts the filter buttons show.
  // Counts for one filter respect the other filter, so a button never promises rows that it would not show.
  function searchView(drugs, query, filters) {
    var f = filters || {};
    var type = f.type || 'all', unit = f.unit || 'all';
    var matches = rankSearch(drugs, query, Infinity);
    var counts = { type: { all: 0, G: 0, B: 0 }, unit: { all: 0, EA: 0, GM: 0, ML: 0 } };
    var kept = [];
    matches.forEach(function (d) {
      var typeOk = type === 'all' || typeGroup(d.t) === type;
      var unitOk = unit === 'all' || d.u === unit;
      if (unitOk) { counts.type.all++; counts.type[typeGroup(d.t)]++; }
      if (typeOk) { counts.unit.all++; counts.unit[d.u]++; }
      if (typeOk && unitOk) kept.push(d);
    });
    return { shown: kept.slice(0, SEARCH_LIMIT), total: kept.length, matches: matches.length, counts: counts };
  }

  // A generation token (rule 8): `next()` starts a piece of async work, `current(t)` says whether it may still draw,
  // `cancel()` (Clear, a newer start) makes every older token stale.
  function generation() {
    var n = 0;
    return { next: function () { n += 1; return n; }, current: function (t) { return t === n; }, cancel: function () { n += 1; } };
  }

  // A price per single unit, as many decimals as the data has (up to 5) but never fewer than 2: $0.36675, $5.00.
  function unitPrice(n) {
    if (Number(n) > 0 && Number(n) < 0.000005) return '<$0.00001';   // never show a real price as $0.00
    var s = Number(n).toFixed(5).replace(/0+$/, '');
    var decimals = s.length - s.indexOf('.') - 1;
    return '$' + (decimals < 2 ? s + '00'.slice(0, 2 - decimals) : s);
  }

  // What a person typed into the quantity box: a whole number of at least 1 (clamped to MAX_QTY), or null for empty, 0, negative, text.
  // null means "keep the quantity that is priced".
  // Plain decimal digits only: '1e3', '0x10' and '0b11' are not quantities.
  function parseQty(value) {
    var text = typeof value === 'number' ? (Number.isFinite(value) ? String(Math.floor(value)) : '') : String(value == null ? '' : value).trim();
    if (!/^\d+(\.\d*)?$/.test(text)) return null;
    var n = Math.floor(Number(text));
    return n >= 1 ? Math.min(n, MAX_QTY) : null;
  }

  // A sensible quantity after switching to another form: kept when the unit is the same, else that unit's default.
  function qtyForUnit(qty, fromUnit, toUnit) { return fromUnit === toUnit ? cleanQty(qty, toUnit) : unitInfo(toUnit).defaultQty; }

  // Everything the price card shows, from the one formula (rules 1, 9 and 10). The page draws these values and nothing else.
  function cardModel(drug, qty, asOf) {
    var q = cleanQty(qty, drug.u);
    var prices = calcPrices(drug.p, q);
    var info = unitInfo(drug.u);
    var pct = genericSavings(drug);
    return {
      name: clean(drug.n), qty: q, unit: drug.u, unitLabel: info.label, presets: info.presets,
      perUnit: unitPrice(drug.p) + ' / ' + drug.u,
      wholesale: money(prices.wholesale), fairCash: money(prices.fairCash),
      kind: drug.t, kindLabel: TYPE_LABELS[drug.t] || drug.t, otc: !!drug.otc,
      saving: pct == null ? null : {
        pct: pct, genericWholesale: money(calcPrices(drug.gp, q).wholesale), brandWholesale: money(prices.wholesale), genericPerUnit: unitPrice(drug.gp) + ' / ' + drug.u
      },
      asOfNote: 'CMS NADAC' + (asOf ? ' as of ' + clean(asOf) : '') + ': what pharmacies pay on average, not a retail price.'
    };
  }

  // Other forms of the same ingredient for the card (T4): at most SIBLING_LIMIT, each priced PER ITS OWN UNIT. A form in another unit is flagged,
  // because $0.53 / GM and $9.00 / GM can be compared but $0.04 / EA and $0.53 / GM cannot (never compare EA to GM as if equal).
  function formsView(drugs, drug) {
    var all = siblings(drugs, drug, Infinity);
    return {
      total: all.length,
      items: all.slice(0, SIBLING_LIMIT).map(function (d) {
        return { drug: d, name: clean(d.n), perUnit: unitPrice(d.p) + ' / ' + d.u, otherUnit: d.u !== drug.u };
      })
    };
  }

  // The brand-vs-generic callout, built from the card's own numbers; null when there is no lower generic price.
  function savingLine(model) {
    var v = model.saving;
    if (!v) return null;
    return 'The generic is ' + v.pct + '% lower: ' + v.genericWholesale + ' instead of ' + v.brandWholesale + ' wholesale for ' + model.qty + ' ' + model.unit +
      ' (' + v.genericPerUnit + ' vs ' + model.perUnit + '). Ask whether the prescription allows a generic.';
  }

  // --- Handoff (T5) ----------------------------------------------------------------------------------------------------
  var DOCTOR_NAME_MAX = 60;
  var DEFAULT_REASON = 'prior-auth';
  function reasonKey(reason) { return has(PLAYBOOKS, reason) ? reason : DEFAULT_REASON; }

  // Outbound links and both scripts for the drug and the reason. A link that does not pass safeUrl is null (the page hides it).
  // The doctor's name is cut to DOCTOR_NAME_MAX and cleaned; it only ever goes into the message text on this page.
  function handoff(drug, reason, doctorName) {
    var key = reasonKey(reason);
    var name = clean(doctorName).slice(0, DOCTOR_NAME_MAX);
    return {
      reason: key,
      goodRx: goodRxSlug(drug) ? safeUrl(goodRxUrl(drug)) : null,   // no usable first word: no link, never the GoodRx home page
      costPlus: safeUrl(COST_PLUS_URL),
      pharm: pharmacistScript(key, drug),
      doc: doctorMessage(key, drug, name)
    };
  }

  // Copy `text` with the browser clipboard: resolves true when copied, false when blocked or missing. It never rejects (the page
  // shows a message instead). `clipboard` is passed in so the Node tests can fake a denied clipboard.
  function copyText(text, clipboard) {
    if (!clipboard || typeof clipboard.writeText !== 'function') return Promise.resolve(false);
    try {
      return Promise.resolve(clipboard.writeText(String(text))).then(function () { return true; }, function () { return false; });
    } catch (e) { return Promise.resolve(false); }
  }

  // --- On-device AI (T6, rule 7) ---------------------------------------------------------------------------------------
  // The model may only reword the doctor message. It is given NO price, NO doctor name and nothing the person did not choose to give:
  // the medicine name, the reason, the quantity and an optional note. Its answer is checked before it is shown, and the template
  // from doctorMessage stays available and is the fallback.
  var AI_NOTE_MAX = 200;
  var AI_REPLY_MAX = 1200;
  var AI_REPLY_MIN = 20;
  var NAME_SLOT = '[NAME]';
  // A currency sign or word, a percentage, cents, an amount like 5.00, or a cost word followed by a number.
  var PRICE_WORDS = /[$\u20ac\u00a3%]|\busd\b|\bdollars?\b|\bbucks?\b|\bcents?\b|\bpercent(?:age)?\b|\d+\.\d{2}\b|\b(?:cost|costs|costing|price|priced|pay|paying|charge|charged)\b[^.]{0,20}?\b\d+\b(?!\s*(?:tablets?|capsules?|pills?|units?|mg|ml|gm|grams?|days?|doses?|refills?|months?|weeks?)\b)/;

  // Like clean(), but keeps line breaks (a message has paragraphs); at most one blank line in a row.
  function cleanBlock(text) {
    return String(text == null ? '' : text).replace(BAD, ' ').replace(/[^\S\n]+/g, ' ').replace(/ ?\n ?/g, '\n').replace(/\n{3,}/g, '\n\n').trim();
  }

  var GREETING = 'Hi Dr. ' + NAME_SLOT + ', ';
  // The part of the template that asks for something. It is fixed text: the model may not rewrite it, only put a friendly line around it.
  function fixedRequest(key, drug) { return fill(PLAYBOOKS[key].doc, { DRUG: clean(drug.n), NAME: NAME_SLOT }).slice(GREETING.length); }

  function aiPrompt(reason, drug, qty, note) {
    var key = reasonKey(reason);
    var extra = clean(note).slice(0, AI_NOTE_MAX);
    var q = cleanQty(qty, drug.u);
    return [
      'Write a short, polite message to a doctor\'s office. Plain text only, no markdown, no list, under 90 words.',
      'Begin exactly with "Hi Dr. ' + NAME_SLOT + ',". Write in the first person.',
      'You may add ONE friendly sentence before the request and ONE after it. Nothing else.',
      'The request must appear EXACTLY as written here, word for word. Do not change, shorten or add to it: ' + fixedRequest(key, drug),
      'Do not ask for anything else. Do not suggest stopping, changing, cancelling or replacing any medicine. No medical advice. No price, cost, number or percentage.',
      'Situation: ' + PLAYBOOKS[key].label + '. Quantity discussed: ' + q + ' ' + unitInfo(drug.u).label + '.',
      extra ? 'The patient also wants to say: ' + extra : ''
    ].filter(Boolean).join('\n');
  }

  // Spelled-out numbers other than "one": a price can be written without a digit ("fifty a month").
  var NUMBER_WORDS = /\b(?:two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|thirteen|fourteen|fifteen|sixteen|seventeen|eighteen|nineteen|twenty|thirty|forty|fifty|sixty|seventy|eighty|ninety|hundred|thousand|million|dozen|half|double|triple)\b/;
  // Words that would make the added sentences a clinical instruction of their own.
  var CLINICAL_WORDS = /\b(?:cancel(?:l?ed|l?ing)?|stop(?:ped|ping)?|discontinu\w*|switch\w*|replac\w*|chang\w*|lower\w*|rais\w*|increas\w*|decreas\w*|doubl\w*|skip\w*|taper\w*|dose|doses|dosage|instead|rather than|do not|don't|not to)\b/i;
  var AI_EXTRA_WORDS_MAX = 45;
  // The only words the model may add around the fixed request, besides the person's own note: greetings, thanks and goodwill. A second request ("please prescribe a different medicine") needs words outside this list.
  var FRIENDLY_WORDS = ('a about all also am an and any appreciate are have been doing appreciated as at be best by care day for from good great happy hello help helping hi hope hoping how i if in is it kind kindly know let little looking me morning much my need of ok okay on or please regards sincerely so thank thanks that the this time to understand very we well with would you your yours afternoon evening busy week tablet tablets capsule capsules pills units').split(' ');
  var FRIENDLY_SET = {};
  FRIENDLY_WORDS.forEach(function (w) { FRIENDLY_SET[w] = true; });
  function unfriendlyWords(extra, drug, note) {
    var own = {};
    (clean(note).toLowerCase().match(/[a-z']+/g) || []).forEach(function (w) { own[w] = true; });
    (clean(drug.n).toLowerCase().match(/[a-z]+/g) || []).forEach(function (w) { own[w] = true; });
    return (extra.match(/[a-z']+/g) || []).filter(function (w) { return !FRIENDLY_SET[w] && !own[w]; });
  }

  // Is the model's reply fit to show? Returns {ok:true, text} or {ok:false, why}.
  // 1. The clinical request is the template's own sentence, word for word: the model cannot swap it for another (cancel, change, stop).
  // 2. What it adds (around the request) is at most AI_EXTRA_WORDS_MAX words and carries no clinical instruction word.
  // 3. No number the page did not give: only the medicine name's digits, the quantity asked about and the person's own note (ctx = {qty, note, reason}),
  //    and no spelled-out number. The keyword filter for money stays as a second layer.
  // Anything else is dropped and the page keeps the template.
  function aiReplyOk(raw, drug, ctx) {
    var text = cleanBlock(raw);
    if (text.length > AI_REPLY_MAX) return { ok: false, why: 'The model wrote far more than a short message.' };
    if (text.length < AI_REPLY_MIN) return { ok: false, why: 'The model returned nothing usable.' };
    var name = clean(drug.n).toLowerCase();
    if (text.toLowerCase().indexOf(name) === -1) return { ok: false, why: 'The model changed the medicine name.' };
    if (text.indexOf(NAME_SLOT) === -1) return { ok: false, why: 'The model dropped the greeting.' };
    var squash = function (t) { return String(t).replace(/\s+/g, ' ').trim().toLowerCase(); };
    var request = squash(fixedRequest(reasonKey(ctx && ctx.reason), drug));
    var flat = squash(text);
    var at = flat.indexOf(request);
    if (at === -1) return { ok: false, why: 'The model changed the request to the doctor, so the standard message stays.' };
    var extra = (flat.slice(0, at) + ' ' + flat.slice(at + request.length)).replace(squash(NAME_SLOT), ' ').replace(/hi dr\.?\s*,?/g, ' ');
    if (extra.split(/\s+/).filter(Boolean).length > AI_EXTRA_WORDS_MAX) return { ok: false, why: 'The model added too much around the request.' };
    if (CLINICAL_WORDS.test(extra) || unfriendlyWords(extra, drug, ctx && ctx.note).length) return { ok: false, why: 'The model added a request of its own, so the standard message stays.' };
    var rest = text.toLowerCase().split(name).join(' ');        // the medicine's own name contains digits ("5 MG")
    if (PRICE_WORDS.test(rest)) return { ok: false, why: 'The model mentioned a price, which it must not do.' };
    var allowed = String((ctx && ctx.qty) || '') + ' ' + String((ctx && ctx.note) || '');
    var allowedNumbers = allowed.match(/\d+(?:\.\d+)?/g) || [];
    var numbers = rest.replace(/(\d),(?=\d{3}\b)/g, '$1').match(/\d+(?:\.\d+)?/g) || [];
    if (numbers.some(function (n) { return allowedNumbers.indexOf(n) === -1; }) || NUMBER_WORDS.test(rest)) {
      return { ok: false, why: 'The model used a number the page cannot check, so the standard message stays.' };
    }
    return { ok: true, text: text };
  }

  // Plain words for a model failure (S5): the browser's own message is never shown.
  function describeAiError(err) {
    var name = err && err.name;
    if (name === 'NotAllowedError') return 'Chrome did not allow the on-device model here.';
    if (name === 'NotSupportedError') return 'This browser or language is not supported by the on-device model.';
    if (name === 'QuotaExceededError') return 'The request was too long for the on-device model.';
    return 'Something went wrong on this device.';
  }

  // The doctor's name is only ever put in on this page, after the model has answered.
  function fillDoctorName(text, name) {
    var n = clean(name).slice(0, DOCTOR_NAME_MAX) || '[Name]';
    return String(text).split(NAME_SLOT).join(n);
  }

  // --- Cost Plus search text ---------------------------------------------------------------------------------------------
  // Cost Plus has no documented public API and its pages cannot be read by this page (rule 3: links are only clicked, never fetched),
  // so the page gives the person the words to search for there, as plain text.
  function costPlusTerm(drug) { return clean(drug.n).toLowerCase().slice(0, 80); }

  // --- Insurance said no, in plain English (a fixed lookup table: no AI, no guessing) ----------------------------------------
  // `codes` are NCPDP reject codes as pharmacies see them; `words` are phrases that appear in the message text.
  // `reason` is the PLAYBOOKS script that fits, or null when no script helps (then the card says what to ask instead).
  var DENIALS = [
    { id: 'prior-auth', codes: ['75'], words: [/prior auth/i, /pre-?auth/i, /\bPA\s*[:\-]?\s*(?:is\s+)?(?:req|required|needed|denied)/i, /\b(?:requires?|needs?)\s+PA\b/i, /\bPA\s+on file\b/i, /authorization (?:is )?required/i],
      term: 'prior-auth',
      title: 'Prior authorization needed',
      plain: 'Your plan wants your doctor\'s office to send it a request first (a prior authorization), and the plan then decides whether to approve it. Nothing is wrong with the prescription. The pharmacy cannot bill the plan until that request is approved, which can take a few days.',
      ask: ['Can I have a few days\' supply now, or what is the cash price today?', 'Can you tell my doctor\'s office that the plan needs a prior authorization request, and what the plan\'s fax or phone number is?'],
      reason: 'prior-auth' },
    { id: 'not-covered', codes: ['70'], words: [/(?<!(?:patient|member|cardholder|beneficiary)(?: is| was)?(?: currently)? )not covered/i, /non-?formulary/i, /not on (?:the )?formulary/i, /plan exclusion/i, /benefit exclusion/i, /excluded/i],
      term: 'formulary',
      title: 'This drug is not on your plan\'s list',
      plain: 'Your plan does not pay for this particular drug (it is "non-formulary" or excluded). A different drug, or a generic version, may be covered. Your doctor can also ask the plan for an exception.',
      ask: ['Is there a generic or a covered alternative for this?', 'What is the cash price compared with my plan\'s cost for a covered option?'],
      reason: 'non-formulary' },
    { id: 'quantity', codes: ['76'], words: [/plan limitations? exceeded/i, /quantity limit/i, /days?[ -]supply (?:limit|too)/i, /max(?:imum)? quantity/i, /exceeds? (?:the )?(?:plan )?limit/i],
      term: 'quantity-limit',
      title: 'More than your plan allows at once',
      plain: 'Your plan limits how much of this drug it pays for in one fill (for example 30 tablets a month). The prescription asks for more than that limit.',
      ask: ['What is the largest amount the plan will pay for? Can you fill that and bill the rest as cash?', 'Can you ask my doctor to change the quantity or request an override?'],
      reason: 'prior-auth' },
    { id: 'refill-too-soon', codes: ['79'], words: [/refill too soon/i, /early refill/i, /too soon to (?:fill|refill)/i],
      term: 'refill-too-soon',
      title: 'Refilled too early',
      plain: 'Your plan thinks you have not used up the last fill yet. Plans usually allow a refill only after most of the days supply has passed (often around 75% to 80%).',
      ask: ['What is the earliest date my plan will pay for this?', 'The dose changed, or I am travelling, or the last fill was lost: can you ask the plan for an override?'],
      reason: null },
    { id: 'step-therapy', codes: ['608'], words: [/step therapy/i, /try (?:another|a different) drug first/i, /alternate drug therapy/i],
      term: 'step-therapy',
      title: 'Plan wants you to try another drug first',
      plain: 'Your plan has a "step" rule: it pays for this drug only after you have tried a cheaper one (and it did not work or caused problems). Your doctor can ask the plan to skip the step if there is a medical reason.',
      ask: ['Which drug does the plan want me to try first?', 'Can my doctor ask for a step therapy exception?'],
      reason: 'prior-auth' },
    { id: 'safety-check', codes: ['88'], words: [/\bDUR\b/, /drug[ -]drug/i, /interaction/i, /duplicate therapy/i, /therapeutic duplication/i],
      term: 'safety-check',
      title: 'A pharmacy safety check stopped it',
      plain: 'This is not really an insurance denial. A safety check flagged something, such as two drugs that interact or two drugs that do the same job. The pharmacist has to review it, and often only needs to call your doctor.',
      ask: ['What did the safety check find?', 'Can you call my doctor to confirm it is fine, and fill it after that?'],
      reason: null },
    { id: 'coverage', codes: ['65', '67', '68', '69'], words: [/not covered patient/i, /(?:patient|member|cardholder|beneficiary) (?:is |was )?(?:currently )?not covered/i, /coverage (?:has )?(?:terminated|expired|ended|inactive)/i, /\binactive\b/i, /not eligible/i, /eligibility/i, /member not found/i, /filled (?:before|after) coverage/i],
      term: null,
      title: 'The plan says you are not covered right now',
      plain: 'The plan does not show active coverage for you on this date. It can be a lapsed policy, a new plan the pharmacy does not have yet, or a typo in your member ID.',
      ask: ['Can you check my member ID and date of birth against my card?', 'Can you run it with my newest card? Meanwhile, what is the cash price today?'],
      reason: null },
    { id: 'other-payer', codes: ['41'], words: [/other (?:processor|payer|insurance)/i, /primary payer/i, /coordination of benefits/i, /bill (?:medicare|medicaid)/i],
      term: null,
      title: 'Another insurer should be billed first',
      plain: 'The plan says a different insurance (for example Medicare, Medicaid or a second plan) pays first. The pharmacy has to bill that one before this plan.',
      ask: ['Which insurer does the plan say should be billed first?', 'Can you bill that one, then this plan for what is left?'],
      reason: null },
    { id: 'paperwork', codes: [], words: [/\bM\/I\b/i, /\b(?:missing|invalid)\b[^.]{0,30}\b(?:id|npi|ndc|prescriber|quantity|days?|number|field|data|information|info|code|date|dob)\b/i, /not on file/i],
      term: null,
      title: 'A detail on the claim is missing or wrong',
      plain: 'The claim had a missing or wrong detail (such as the doctor\'s ID, the drug code or your birth date). This is usually a paperwork fix the pharmacy can make with a phone call, not a refusal to pay.',
      ask: ['Which detail was missing or wrong, and can you correct it now?', 'Do you need anything from me or from my doctor\'s office?'],
      reason: null },
    { id: 'no-refills', codes: [], words: [/\b(?:no|zero|0)\s+(?:more\s+)?refills?\b/i, /\brefills? (?:exceeded|exhausted|used up)\b/i, /prescription (?:has )?expired/i, /expired prescription/i, /out of refills/i],
      term: 'refills',
      title: 'No refills left, or the prescription expired',
      plain: 'The prescription has used all its refills or is too old to fill. The pharmacy needs a new prescription from your doctor. This is not an insurance problem.',
      ask: ['Can you send my doctor a renewal request today?', 'Can I have a short emergency supply while we wait?'],
      reason: null },
    { id: 'copay', codes: [], words: [/deductible/i, /co-?pay/i, /co-?insurance/i, /patient pay/i, /tier [3-5]\b/i, /cost[ -]share/i],
      term: 'copay',
      title: 'Covered, but you pay a lot of it',
      plain: 'The plan did approve the drug. What you owe is high because you have not met your deductible yet, or because the drug sits on an expensive tier. Sometimes the cash price (or a discount card) is lower than the copay.',
      ask: ['What is the cash price compared with my copay?', 'Is there a lower-tier or generic version my plan covers for less?'],
      reason: 'high-copay' },
    { id: 'brand-only', codes: [], words: [/dispense as written/i, /\bDAW\b/i, /brand (?:medically )?necessary/i, /substitution (?:not|isn)/i],
      term: 'daw',
      title: 'The prescription says brand only',
      plain: 'The prescriber marked the prescription so that only the brand may be given ("dispense as written"). The pharmacy cannot swap in a cheaper generic unless your doctor agrees.',
      ask: ['Does this prescription allow a generic, or is it marked Dispense As Written?', 'If a generic is fine, can you ask my doctor to update it?'],
      reason: 'daw-brand' }
  ];

  // Short messages a person can tap instead of typing. Each is tested to match an entry above (rule 12).
  var DENIAL_EXAMPLES = [
    { label: 'Prior authorization', text: 'Reject 75: Prior authorization required' },
    { label: 'Not covered', text: 'Reject 70: Product/service not covered' },
    { label: 'Refill too soon', text: '79 Refill too soon' },
    { label: 'Quantity limit', text: 'Reject 76: Plan limitations exceeded' },
    { label: 'Step therapy', text: 'Reject 608: Step therapy, alternate drug required' },
    { label: 'Coverage problem', text: 'Patient not covered, coverage terminated' }
  ];

  // Reject codes in a message: a message made only of numbers ("75, 76"), numbers after "reject" / "code" / "error", or one leading code ("75 - ...").
  function denialCodes(text) {
    var found = [];
    var bare = text.replace(/\b(?:reject(?:ed)?|codes?|errors?|ncpdp|and)\b/gi, ' ');
    if (/^[\s,;\/&#:.\-]*\d{1,3}(?:[\s,;\/&#:.\-]+\d{1,3})*[\s,;\/&#:.\-]*$/.test(bare)) found = bare.match(/\d{1,3}/g) || [];
    var re = /\b(?:reject(?:ed)?|code|error|ncpdp)s?(?:\s+code)?s?\s*[:#\-]?\s*((?:\d{1,3}\b(?:\s*(?:,|;|\/|&|and)\s*)?)+)/ig, m;
    while ((m = re.exec(text))) found = found.concat(m[1].match(/\d{1,3}/g) || []);
    var lead = /^\s*#?\s*(\d{2,3})\s*[\-:–]/.exec(text);
    if (lead) found.push(lead[1]);
    return found.map(function (c) { return String(Number(c)); }).filter(function (c, i, all) { return all.indexOf(c) === i; });
  }

  var PATIENT_NOT_COVERED = /\b(?:patient|member|cardholder|beneficiary)(?: is| was)?(?: currently)? not covered\b/gi;

  // What the insurance message means. Returns {empty, matches[], codes[]}; never echoes the person's text back.
  function explainDenial(raw) {
    var text = cleanBlock(raw).slice(0, 2000);
    if (!text) return { empty: true, matches: [], codes: [] };
    var codes = denialCodes(text);
    var matches = DENIALS.filter(function (d) {
      return d.codes.some(function (c) { return codes.indexOf(c) !== -1; }) || d.words.some(function (w) { return w.test(text); });
    });
    // A coverage problem for the PERSON outranks "the drug is not covered" when both only matched the same WORDS. Code 70 is explicit: it stays.
    if (matches.some(function (d) { return d.id === 'coverage'; })) {
      var withoutPatientPhrase = text.replace(PATIENT_NOT_COVERED, ' ');      // what is left after the patient phrase is taken out is the drug's own wording
      matches = matches.filter(function (d) {
        return d.id !== 'not-covered' || d.codes.some(function (c) { return codes.indexOf(c) !== -1; }) || d.words.some(function (w) { return w.test(withoutPatientPhrase); });
      });
    }
    return { empty: false, matches: matches, codes: codes };
  }

  // --- Reading a prescription photo (on-device model only; the person confirms the answer) -----------------------------------
  // A prescription can list several medicines. The model is asked for a list of items with six fields each (and a unit for the quantity),
  // and nothing about who the patient or the doctor is. Whatever it answers is untrusted: parseScan keeps only these fields, as short clean
  // text and whole numbers in range, and at most SCAN_ITEMS_MAX items.
  var SCAN_ITEMS_MAX = 10;
  var SCAN_ITEM_SCHEMA = {
    type: 'object',
    properties: {
      drug_name: { type: 'string' }, strength: { type: 'string' }, form: { type: 'string' },
      quantity: { type: 'integer' }, quantity_unit: { type: 'string' }, days_supply: { type: 'integer' }, directions: { type: 'string' }
    },
    required: ['drug_name', 'strength', 'form', 'quantity', 'quantity_unit', 'days_supply', 'directions']
  };
  var SCAN_SCHEMA = { type: 'object', properties: { medicines: { type: 'array', items: SCAN_ITEM_SCHEMA } }, required: ['medicines'] };

  // What the built-in sample prescription says (tests compare this with the image's own text, rule 12).
  var SAMPLE_SCAN = { medicines: [
    { drug_name: 'Atorvastatin Calcium', strength: '20 mg', form: 'tablet', quantity: 90, quantity_unit: 'tablets', days_supply: 90, directions: 'Take 1 tablet by mouth once daily' },
    { drug_name: 'Lisinopril', strength: '10 mg', form: 'tablet', quantity: 30, quantity_unit: 'tablets', days_supply: 30, directions: 'Take 1 tablet by mouth once daily' },
    { drug_name: 'Acyclovir', strength: '5%', form: 'ointment', quantity: 30, quantity_unit: 'g', days_supply: 0, directions: 'Apply to the sore 5 times daily' }
  ] };

  function scanPrompt() {
    return [
      'This is a photo of a prescription. It may list one medicine or several. Read only what is printed on it and do not guess.',
      'Answer as JSON: {"medicines": [ ... ]} with one item per medicine, at most ' + SCAN_ITEMS_MAX + ', in the order printed. Each item has:',
      'drug_name: the medicine as printed (generic or brand).',
      'strength: for example "20 mg" ("" if not shown).',
      'form: tablet, capsule, cream, ointment, patch, inhaler and so on ("" if not shown).',
      'quantity: the amount to dispense, the number after "Disp", "Dispense", "Qty" or "#" (0 if not shown).',
      'quantity_unit: what that number counts, exactly as printed, for example "tablets", "g", "mL", "tube", "pen". When the number is a plain count with no unit word (for example "#90" or "Qty 30") write "count". Use "" only if you cannot tell.',
      'days_supply: the days supply (0 if not shown).',
      'directions: the directions, the "Sig", in a few words ("" if not shown).',
      'Never include a patient name, a doctor name, an address, a date of birth or an ID number.'
    ].join('\n');
  }

  // A whole number from 1 to max written as plain digits; anything else (0, fractions, 1e3, out of range) is null. Never clamped:
  // a quantity the model got wrong must not turn into a different quantity.
  function wholeIn(value, max) {
    var t = String(value == null ? '' : value).trim();
    if (!/^[0-9]+$/.test(t)) return null;
    var n = Number(t);
    return n >= 1 && n <= max ? n : null;
  }

  function oneScanItem(obj) {
    if (!obj || typeof obj !== 'object' || Array.isArray(obj)) return null;
    var text = function (v, n) { return typeof v === 'string' ? clean(v).slice(0, n) : ''; };
    var item = {
      drug: text(obj.drug_name, 80), strength: text(obj.strength, 30), form: text(obj.form, 30),
      quantity: wholeIn(obj.quantity, MAX_QTY), quantityUnit: text(obj.quantity_unit, 20), days: wholeIn(obj.days_supply, 365), directions: text(obj.directions, 120)
    };
    return item.drug ? item : null;
  }

  // Check what the model said: {ok:true, items:[...], skipped:n} or {ok:false, why}. Nothing outside the known fields is kept.
  // A single object (no "medicines" list) is accepted as a list of one.
  function parseScan(raw) {
    var obj = raw;
    if (typeof raw === 'string') {
      try { obj = JSON.parse(raw); } catch (e) { return { ok: false, why: 'The answer was not readable.' }; }
    }
    if (!obj || typeof obj !== 'object' || Array.isArray(obj)) return { ok: false, why: 'The answer was not readable.' };
    var list = Array.isArray(obj.medicines) ? obj.medicines : [obj];
    var considered = list.slice(0, SCAN_ITEMS_MAX);
    var items = considered.map(oneScanItem).filter(Boolean);
    if (!items.length) return { ok: false, why: 'No medicine name was found in the photo.' };
    return { ok: true, items: items, skipped: considered.length - items.length, overLimit: Math.max(0, list.length - SCAN_ITEMS_MAX) };
  }

  // --- Reading a rejection notice (the same on-device model; the text is then explained by the fixed table above) -----------------
  var DENIAL_SCAN_SCHEMA = {
    type: 'object',
    properties: { rejections: { type: 'array', items: { type: 'object', properties: { medicine: { type: 'string' }, message: { type: 'string' } }, required: ['medicine', 'message'] } } },
    required: ['rejections']
  };

  var SAMPLE_REJECTIONS = { rejections: [
    { medicine: 'Eliquis 5 mg tablet', message: 'Reject 75 - Prior authorization required' },
    { medicine: 'Lisinopril 10 mg tablet', message: 'Reject 79 - Refill too soon' },
    { medicine: 'Ozempic 0.25 mg pen', message: 'Reject 70 - Product/service not covered. Step therapy required' }
  ] };

  function denialScanPrompt() {
    return [
      'This is a photo of a pharmacy receipt, a claim printout or an insurance letter that says a prescription was rejected or denied.',
      'Answer as JSON: {"rejections": [ ... ]} with one item per rejected medicine, at most ' + SCAN_ITEMS_MAX + '. Each item has:',
      'medicine: the medicine name as printed ("" if none is named).',
      'message: the reason or reject code text, copied as printed, short (for example "Reject 75 - Prior authorization required").',
      'Never include a patient name, a member ID, a claim number, an address, a date of birth or a dollar amount.'
    ].join('\n');
  }

  function parseDenialScan(raw) {
    var obj = raw;
    if (typeof raw === 'string') {
      try { obj = JSON.parse(raw); } catch (e) { return { ok: false, why: 'The answer was not readable.' }; }
    }
    if (!obj || typeof obj !== 'object' || Array.isArray(obj)) return { ok: false, why: 'The answer was not readable.' };
    var list = Array.isArray(obj.rejections) ? obj.rejections : [obj];
    var considered = list.slice(0, SCAN_ITEMS_MAX);
    var items = considered.map(function (r) {
      if (!r || typeof r !== 'object' || Array.isArray(r)) return null;
      var message = typeof r.message === 'string' ? cleanBlock(r.message).slice(0, 300) : '';
      return message ? { medicine: typeof r.medicine === 'string' ? clean(r.medicine).slice(0, 80) : '', message: message } : null;
    }).filter(Boolean);
    if (!items.length) return { ok: false, why: 'No rejection message was found in the photo.' };
    return { ok: true, items: items, skipped: considered.length - items.length, overLimit: Math.max(0, list.length - SCAN_ITEMS_MAX) };
  }

  // Words for matching: lower case, "20mg" -> "20 mg", plural -> singular ("tablets" -> "tablet").
  function scanWords(text) {
    return clean(text).toLowerCase().replace(/(\d),(?=\d{3}\b)/g, '$1').replace(/\/(?:day|dose|hr|hour|wk|week|patch)\b/g, '').replace(/\.(?=\s|$)/g, '').replace(/(\d)([a-z])/g, '$1 $2').replace(/[^a-z0-9.%\/ ]+/g, ' ').split(/\s+/).filter(Boolean)
      .map(function (w) { return w.length > 3 && /s$/.test(w) && !/ss$/.test(w) ? w.slice(0, -1) : w; }).join(' ');
  }

  // Every number in the query ("20", "0.5") must appear as a whole number in the name: "5" is not "2.5", "15" or "50".
  function numbersAgree(query, name) {
    var lower = String(name).toLowerCase();
    return (query.match(/\d+(?:\.\d+)?/g) || []).every(function (n) {
      return new RegExp('(^|[^0-9.])' + n.replace('.', '\\.') + '([^0-9.]|$)').test(lower);
    });
  }

  // Strength as pairs: "5 mg" is the pair (5, mg). A row named "DRUG 5 MCG/10 MG" has (5, mcg) and (10, mg): it is not "5 mg".
  var STRENGTH_PAIR = /(\d+(?:\.\d+)?)\s*(mg|mcg|ug|gm|grams?|g|ml|iu|units?|meq|mmol)(?![a-z])|(\d+(?:\.\d+)?)\s*%/g;
  var UNIT_NAME = { ug: 'mcg', gm: 'g', gram: 'g', grams: 'g', unit: 'unit', units: 'unit' };
  function strengthPairs(text) {
    var out = [], m;
    var re = new RegExp(STRENGTH_PAIR.source, 'g');
    var lower = String(text).toLowerCase();
    while ((m = re.exec(lower))) out.push(m[3] !== undefined ? m[3] + '%' : m[1] + (has(UNIT_NAME, m[2]) ? UNIT_NAME[m[2]] : m[2]));
    return out;
  }
  function pairsAgree(query, name) {
    var have = strengthPairs(name);
    return strengthPairs(query).every(function (p) { return have.indexOf(p) !== -1; });
  }
  // Both checks: every number of the question is a whole number of the row, and every "number + unit" of the question is that pair of the row.
  function strengthAgrees(query, name) { return numbersAgree(query, name) && pairsAgree(query, name); }

  // Only a row whose own first word IS the prescribed medicine counts as verified: LOSARTAN-HYDROCHLOROTHIAZIDE is not "losartan".
  // How a tablet releases: plain, extended (ER, XL, SR, CR, XR, LA), delayed (DR) or one that dissolves or is chewed. Different kinds are different products and prices.
  function releaseKind(tokens) {
    var kinds = [];
    tokens.forEach(function (w) {
      var k = /^(?:er|xl|sr|cr|xr|la|extended|xt)$/.test(w) ? 'extended' : /^(?:dr|delayed|ec)$/.test(w) ? 'delayed' : /^(?:odt|chewable|chew)$/.test(w) ? 'dissolving' : null;
      if (k && kinds.indexOf(k) === -1) kinds.push(k);
    });
    return kinds.sort().join('+');
  }
  function ingredientVerified(scanDrug, rowName) {
    var plain = function (w) { return String(w).toLowerCase().replace(/s$/, ''); };
    var want = scanWords(scanDrug).split(' ')[0];
    var haveWords = String(rowName).toLowerCase().split(/\s+/);
    if (!want || plain(want) !== plain(haveWords[0])) return false;
    // A second ingredient on the prescription ("lisinopril hydrochlorothiazide") that the row does not name makes the row a candidate, not the medicine.
    var haveTokens = String(rowName).toLowerCase().split(/[\s\-\/]+/);      // HYDROCODONE BITARTRATE-ACETAMINOPHEN: two words, as on a prescription
    var scanTokens = scanWords(scanDrug).split(/[\s\-\/]+/);
    var scanOk = scanTokens.slice(1).every(function (w) {
      return /\d/.test(w) || has(NOT_AN_INGREDIENT, w) || haveTokens.some(function (h) { return plain(h) === plain(w); });
    });
    if (!scanOk) return false;
    if (releaseKind(scanTokens) !== releaseKind(String(rowName).toLowerCase().split(/[\s\-\/]+/))) return false;      // "extended release" is not the plain tablet, and the plain scan is not the ER row
    // And the other way round: the row's own ingredients (the words before its first number) must all be on the prescription, or a scan of
    // "hydrocodone bitartrate" would be priced as HYDROCODONE BITARTRATE-ACETAMINOPHEN.
    for (var i = 1; i < haveTokens.length && !/\d/.test(haveTokens[i]); i++) {
      var h = haveTokens[i];
      if (h && !has(NOT_AN_INGREDIENT, h) && !scanTokens.some(function (w) { return plain(w) === plain(h); })) return false;
    }
    return true;
  }
  // Words after the first one that are a salt, a release type or a form, not another medicine.
  var NOT_AN_INGREDIENT = {};
  ('calcium potassium sodium magnesium hydrochloride hcl hydrobromide besylate maleate tartrate succinate sulfate sulphate mesylate acetate phosphate citrate fumarate nitrate bromide chloride bitartrate dihydrate monohydrate anhydrous hydrate disodium er xl sr cr la xr dr odt chewable delayed extended release tablet tablets tab capsule capsules cap oral mg mcg ml gm').split(' ').forEach(function (w) { NOT_AN_INGREDIENT[w] = true; });

  // What a prescription's quantity counts: a plain count (tablets, patches, units, or the word "count"), unknown (no unit was given: never assumed), grams, millilitres, a device that is one priced piece (inhaler, pen,
  // vial), or any other package (bottle, box, tube, pack, kit, pump: how many pieces or doses are in it is not known).
  function unitKind(text) {
    var t = clean(text).toLowerCase().replace(/\./g, '');
    if (!t) return 'unknown';
    if (/^(?:g|gm|gms|gram|grams)$/.test(t)) return 'gram';
    if (/^(?:ml|mls|milliliters?|millilitres?|cc)$/.test(t)) return 'ml';
    if (/^(?:tabs?|tablets?|caps?|capsules?|patch(?:es)?|each|ea|units?|pills?|counts?|ct|softgels?|#)$/.test(t)) return 'count';
    if (/^(?:inhalers?|pens?|vials?)$/.test(t)) return 'device';
    return 'package';
  }

  // The quantity to price for a picked medicine, or null and a note telling the person what to set. The number is used only when what it
  // counts agrees with how the medicine is priced (EA: a count or one device such as an inhaler; GM: grams; ML: millilitres).
  // Otherwise "1 tube" would price 1 gram, and a wrong amount is a wrong price (rule 1).
  // "1 vial" fits a product whose name says VIAL, not a tablet: the device word must be in the product's own name.
  function deviceInName(unitText, name) {
    var word = clean(unitText).toLowerCase().replace(/\./g, '').replace(/s$/, '');
    return !!word && new RegExp('\\b' + word + 's?\\b').test(String(name).toLowerCase());      // a whole word: "pen" is not in PENICILLIN
  }

  var ASSUME_BULK_MIN = 5;     // below this a bare number for a gram or millilitre medicine is not assumed

  function scanQuantity(drug, scan) {
    if (scan.quantity === null || scan.quantity === undefined) return { qty: null, note: 'The prescription gave no quantity, so set it yourself.' };
    var kind = unitKind(scan.quantityUnit);
    if (kind === 'unknown') {
      // No unit is printed. The default is that the number counts the medicine's own unit (tablets for a tablet, grams for a cream), and the
      // answer is FLAGGED so the page can say in words that it is made up. Exception: for a cream, ointment, liquid or pen a small bare number
      // (under ASSUME_BULK_MIN) is far more likely a tube or a pen than 1 gram or 1 mL, so that case asks instead of guessing.
      if (drug.u !== 'EA' && scan.quantity < ASSUME_BULK_MIN) {
        return { qty: null, note: 'The prescription gave ' + scan.quantity + ' without saying what it counts. For a cream, liquid or pen a small number like that is usually a tube or a pen, so we did not guess. Type the real amount in ' + unitInfo(drug.u).label + ' yourself.' };
      }
      return { qty: scan.quantity, assumed: true, note: 'ASSUMED: no unit is printed next to ' + scan.quantity + ', so we assumed ' + scan.quantity + ' ' + unitInfo(drug.u).label + '. That is our guess, not something on your prescription. Check it, and change the number if it is wrong.' };
    }
    var fits = drug.u === 'EA' ? (kind === 'count' || (kind === 'device' && deviceInName(scan.quantityUnit, drug.n))) : drug.u === 'GM' ? kind === 'gram' : kind === 'ml';
    if (fits) return { qty: scan.quantity, note: '' };
    var per = drug.u === 'EA' ? 'piece (tablet, capsule, patch or one device)' : drug.u === 'GM' ? 'gram' : 'millilitre';
    var said = scan.quantity + (clean(scan.quantityUnit) ? ' ' + clean(scan.quantityUnit) : '');
    return { qty: null, note: 'The prescription says ' + said + ', but this medicine is priced per ' + per + '. Set the real amount in ' + unitInfo(drug.u).label + ' yourself.' };
  }

  // Candidate medicines for a scan, most specific first: name + strength + form, then name + strength, then the name alone.
  // The person picks one; nothing is selected for them.
  var FORM_ALIAS = { tablet: 'tab', capsule: 'cap', caplet: 'tab' };   // the file writes TAB and CAP as often as TABLET and CAPSULE

  function matchScan(drugs, scan) {
    var first = scan.drug.split(/\s+/)[0];            // "Atorvastatin Calcium" -> "Atorvastatin": the file often leaves the salt out
    var formWords = scan.form ? scanWords(scan.form) : '';
    var formWord = has(FORM_ALIAS, formWords) ? FORM_ALIAS[formWords] : scan.form;
    var tries = [
      { name: scan.drug, strength: true, form: true }, { name: scan.drug, strength: true, form: false },
      { name: first, strength: true, form: true }, { name: first, strength: true, form: false },
      { name: scan.drug, strength: false, form: false }, { name: first, strength: false, form: false }
    ];
    var seen = {};
    for (var i = 0; i < tries.length; i++) {
      var t = tries[i];
      var q = scanWords([t.name, t.strength ? scan.strength : '', t.form ? formWord : ''].join(' '));
      if (!q || seen[q]) continue;
      seen[q] = true;
      var found = rankSearch(drugs, q, Infinity).filter(function (d) { return strengthAgrees(q, d.n); }).slice(0, 5);
      // "exact" = the strength AND, when the prescription gave one, the form were part of the query that matched, AND a row IS the prescribed
      // ingredient (not a combination that merely contains the word). Anything else stays a candidate the person must pick.
      if (found.length) return { query: q, matches: found, exact: !!scan.strength && t.strength && (!scan.form || t.form) && found.some(function (d) { return ingredientVerified(scan.drug, d.n); }) };
    }
    return { query: scanWords(scan.drug), matches: [], exact: false };
  }

  // --- Plain-English help for every medical or insurance term the page uses (the little "i" icons) ---------------------------------
  var GLOSSARY = {
    'nadac': { label: 'NADAC', plain: 'The average price US pharmacies actually pay to buy a drug, published every week by Medicare and Medicaid (CMS). It is what the drug costs the pharmacy, not what you are charged.' },
    'wholesale': { label: 'Pharmacy wholesale', plain: 'What the pharmacy pays to get the medicine. A fair price for you is a bit higher, because the pharmacy has to cover its costs and make a small profit.' },
    'fair-cash': { label: 'Fair cash target', plain: 'A reasonable price to pay in cash without insurance: the wholesale price plus ' + MARGIN_PERCENT + '%, plus $' + DISPENSING_FEE.toFixed(0) + ' for the pharmacist\'s work. Use it as a starting point when you talk to the pharmacy. It is not a quote.' },
    'per-unit': { label: 'Price per unit', plain: 'The cost of one tablet, one gram or one millilitre. Multiply it by how much you get to see the total.' },
    'unit-ea': { label: 'EA (each)', plain: 'Priced per piece: one tablet, one capsule, one patch or one inhaler.' },
    'unit-gm': { label: 'GM (gram)', plain: 'Priced per gram. Creams and ointments are sold this way, so a 30 g tube is 30 grams.' },
    'unit-ml': { label: 'ML (millilitre)', plain: 'Priced per millilitre. Liquids and pens are sold this way. A small teaspoon is about 5 mL.' },
    'generic': { label: 'Generic', plain: 'The same medicine as the brand-name one, with the same active ingredient, usually much cheaper. The FDA requires it to work the same way.' },
    'brand': { label: 'Brand', plain: 'The medicine sold under the company\'s own name (for example Lipitor). It is usually more expensive than the generic with the same ingredient.' },
    'brand-generic': { label: 'Brand-name generic (B-ANDA)', plain: 'A generic medicine that is sold under a brand-style name. Its price is set like a generic.' },
    'biologic': { label: 'Brand biologic (B-BIO)', plain: 'A brand medicine made from living cells, such as some injections. These are expensive, and cheaper copies are only starting to appear.' },
    'otc': { label: 'OTC (over the counter)', plain: 'You can buy it without a prescription. Your insurance may not pay for it.' },
    'rx': { label: 'Prescription (Rx)', plain: 'You need a doctor\'s prescription to get this medicine.' },
    'ndc': { label: 'NDC', plain: 'An 11-digit number on the box that identifies exactly one product, like a barcode for medicines.' },
    'prior-auth': { label: 'Prior authorization', plain: 'Your insurance wants your doctor\'s office to ask for approval first, and the insurance decides whether to give it. It often takes a few days.' },
    'formulary': { label: 'Formulary', plain: 'The list of medicines your insurance plan agrees to pay for. A drug that is not on it is called non-formulary.' },
    'step-therapy': { label: 'Step therapy', plain: 'Your insurance wants you to try a cheaper medicine first. It pays for this one only if the cheaper one did not work for you.' },
    'quantity-limit': { label: 'Quantity limit', plain: 'The most your insurance will pay for at one time, for example 30 tablets a month.' },
    'refill-too-soon': { label: 'Refill too soon', plain: 'Your insurance thinks you still have enough of the last fill. It usually allows a refill only after about three quarters of the days have passed.' },
    'days-supply': { label: 'Days supply', plain: 'How many days the medicine should last if you take it as directed.' },
    'sig': { label: 'Sig (directions)', plain: 'The doctor\'s instructions for how to take it, for example "1 tablet by mouth once daily". Short for the Latin "signa", write.' },
    'disp': { label: 'Disp (dispense)', plain: 'How much the pharmacy should hand you, for example #90 means 90 tablets.' },
    'refills': { label: 'Refills', plain: 'How many more times you can get the same prescription without seeing the doctor again.' },
    'daw': { label: 'DAW (dispense as written)', plain: 'The doctor ticked a box saying the pharmacy must give exactly this brand and not swap in a generic.' },
    'copay': { label: 'Copay', plain: 'The fixed amount you pay at the counter for a medicine when you use insurance.' },
    'deductible': { label: 'Deductible', plain: 'The amount you must pay yourself each year before your insurance starts paying.' },
    'tier': { label: 'Tier', plain: 'Plans sort medicines into price levels. Higher tiers cost you more. Generics are usually on the lowest tier.' },
    'reject-code': { label: 'Reject code', plain: 'A short number the insurance computer sends back to the pharmacy to say why it did not pay, for example 75. The pharmacist can read it to you.' },
    'assumed': { label: 'Assumed amount', plain: 'Your prescription gave a number but not what it counts (tablets? grams? a tube?). So we guessed it counts the medicine\'s own unit. That guess is ours, not your doctor\'s instruction. Check it against the label, and change the number if it is wrong.' },
    'safety-check': { label: 'Safety check (DUR)', plain: 'A check the pharmacy computer runs for problems such as two medicines that clash. It is not about money.' }
  };

  var KIND_TERM = { G: 'generic', B: 'brand', 'B-ANDA': 'brand-generic', 'B-BIO': 'biologic' };
  var UNIT_TERM = { EA: 'unit-ea', GM: 'unit-gm', ML: 'unit-ml' };

  function termHelp(key) { return has(GLOSSARY, key) ? GLOSSARY[key] : null; }

  // --- Which tab to show and whether demo mode is on, from the address (?demo, #demo, #scan, #insurance&demo ...) ----------------------
  // Demo mode only shows the quick tries and the sample buttons; the people who use the page normally never see them.
  var TAB_IDS = ['price', 'scan', 'insurance', 'list'];
  function parseMode(search, hash) {
    var demo = false, tab = 'price';
    String(search || '').replace(/^\?/, '').split('&').filter(Boolean).forEach(function (pair) {
      var kv = pair.split('=');
      var name = '', value = '';
      try { name = decodeURIComponent(kv[0]).toLowerCase(); value = decodeURIComponent(kv[1] || ''); } catch (e) { return; }
      if (name === 'demo' && !/^(?:0|false|no|off)$/i.test(value)) demo = true;
    });
    String(hash || '').replace(/^#/, '').split(/[&,;\/]+/).forEach(function (token) {
      var t = token.trim().toLowerCase();
      if (t === 'demo') demo = true;
      else if (TAB_IDS.indexOf(t) !== -1) tab = t;
    });
    return { demo: demo, tab: tab };
  }

  // Is this hash one of ours (empty, a tab name or demo)? Other hashes (#content, a skip link) must not reset the page.
  function isModeHash(hash) {
    var h = String(hash || '').replace(/^#/, '');
    if (!h) return true;
    return h.split(/[&,;\/]+/).some(function (token) {
      var t = token.trim().toLowerCase();
      return t === 'demo' || TAB_IDS.indexOf(t) !== -1;
    });
  }

  function buildHash(tab, demo) {
    var parts = [];
    if (TAB_IDS.indexOf(tab) > 0) parts.push(tab);
    if (demo) parts.push('demo');
    return parts.length ? '#' + parts.join('&') : '';
  }

  // --- "My list": several medicines priced together, kept only in memory ------------------------------------------------------------
  // Each row is priced with the one formula; the totals add the rows' rounded cents, so the numbers shown always add up.
  var LIST_MAX = 20;
  // opts.assumed: the amount was made up by the page (a prescription with no unit), not typed or printed. It stays marked until a person changes it.
  function listAdd(list, drug, qty, opts) {
    var q = cleanQty(qty, drug.u);
    var assumed = !!(opts && opts.assumed);
    var i = list.findIndex(function (x) { return x.drug === drug; });
    if (i !== -1) return { list: list.map(function (x, j) { return j === i ? { drug: drug, qty: q, assumed: assumed } : x; }), result: 'updated' };
    if (list.length >= LIST_MAX) return { list: list, result: 'full' };
    return { list: list.concat([{ drug: drug, qty: q, assumed: assumed }]), result: 'added' };
  }
  function listRemove(list, drug) { return list.filter(function (x) { return x.drug !== drug; }); }
  function listSetQty(list, drug, qty) {
    return list.map(function (x) { return x.drug === drug ? { drug: drug, qty: cleanQty(qty, drug.u), assumed: false } : x; });   // a person typed it: no longer assumed
  }
  function listView(list) {
    var wholesale = 0, fair = 0;
    var rows = list.map(function (x) {
      var p = calcPrices(x.drug.p, x.qty);
      var w = toCents(p.wholesale), f = toCents(p.fairCash);
      wholesale += w;
      fair += f;
      return { drug: x.drug, name: clean(x.drug.n), qty: x.qty, assumed: !!x.assumed, unit: x.drug.u, unitLabel: unitInfo(x.drug.u).label, perUnit: unitPrice(x.drug.p) + ' / ' + x.drug.u, wholesale: centsText(w), fairCash: centsText(f) };
    });
    return { rows: rows, count: rows.length, assumedCount: rows.filter(function (r) { return r.assumed; }).length, wholesale: centsText(wholesale), fairCash: centsText(fair), full: rows.length >= LIST_MAX };
  }
  // The text of the Copy button, built from the same view the page draws (rule 9).
  function listText(view, asOf, source) {
    var sample = /^SAMPLE/.test(String(source || ''));
    var lines = view.rows.map(function (r) { return '- ' + r.name + ', ' + r.qty + ' ' + r.unit + (r.assumed ? ' (ASSUMED amount: not printed on the prescription)' : '') + ': wholesale ' + r.wholesale + ', fair cash ' + r.fairCash; });
    return (sample ? ['SAMPLE DATA: these are illustrative numbers, not real prices.'] : []).concat(['My medicine list (' + (sample ? 'sample file' : 'CMS NADAC') + (asOf ? ' as of ' + clean(asOf) : '') + ')'], lines, [
      'Total wholesale ' + view.wholesale + ', total fair cash target ' + view.fairCash + ' (each fill includes the $' + DISPENSING_FEE.toFixed(0) + ' dispensing fee).',
      'Wholesale is what pharmacies pay on average, not a retail price.'
    ], view.assumedCount ? [view.assumedCount + (view.assumedCount === 1 ? ' amount is' : ' amounts are') + ' marked ASSUMED: the prescription did not say what its number counts. Check them before relying on the totals.'] : []).join('\n');
  }

  // --- Tools for the visitor's own agent (WebMCP) -----------------------------------------------------------------------------
  // The same functions the page uses, offered to an agent the visitor chose to bring (Chrome's document.modelContext, or window.RxReality).
  // Rules for every tool: prices are the page's arithmetic on the one NADAC number (rule 1), every answer carries its date (rule 2),
  // nothing is fetched, stored or sent anywhere (rules 3 and 6), and an unclear medicine returns the candidates, never a guess (checklist 3).
  var AGENT_LIMIT_MAX = 25;
  var AGENT_PRESCRIPTION_MAX = 10;
  var FORMULA_TEXT = 'fair cash = wholesale x ' + MARGIN_MULTIPLIER + ' + $' + DISPENSING_FEE.toFixed(2) + ' dispensing fee; wholesale = NADAC per-unit price x quantity';

  function drugSummary(d) {
    var pct = genericSavings(d);
    return {
      name: clean(d.n), unit: d.u, unit_label: unitInfo(d.u).label, per_unit_price: d.p, per_unit_text: unitPrice(d.p) + ' / ' + d.u,
      class: d.t, class_label: TYPE_LABELS[d.t] || d.t, over_the_counter: !!d.otc, ndc: d.ndc,
      generic_per_unit_price: pct === null ? null : d.gp, generic_saving_percent: pct
    };
  }

  // An agent often passes the person's whole question ("What does acyclovir cost?") instead of a name. Every word of a search must appear in a
  // drug name, so the question words ("what", "does", "cost") used to make every search find nothing. Question words and punctuation are dropped first.
  var QUESTION_WORDS = /\b(?:what|whats|what's|which|does|do|did|is|are|was|the|a|an|how|much|many|cost|costs|price|prices|pricing|priced|for|of|to|me|my|i|it|its|tell|show|find|search|look|up|please|can|you|could|would|get|give|about|medicine|medication|drug|pills?|on|in|at|per|fair|cash|wholesale|pharmacy|pharmacies|pay|pays|much|need|want|ill|i'm|im)\b/g;
  // A search needs a real word: three letters, or letters mixed with digits (B12, 12HR). "1", "x" or "5 mg" alone would match half the file.
  function hasRealWord(q) { return /[a-z]{3,}/.test(q) || /[a-z]\d|\d[a-z]/.test(q); }
  function cleanQuery(text) {
    var raw = clean(text).toLowerCase();
    var t = raw.replace(/['’]/g, '').replace(/[?!;:()"“”]/g, ' ').replace(/[.,](?=\s|$)/g, ' ').replace(QUESTION_WORDS, ' ').replace(/\s+/g, ' ').trim();
    return t || raw;
  }

  // When no drug name holds every word, keep only the words that still find something, in the order given: "atorvastatin 20 90 tablets" keeps
  // "atorvastatin 20" (nothing is named "... 90"). What is found is only ever offered as candidates, never picked.
  var AMOUNT_WORD = /^(?:\d+(?:\.\d+)?|tablets?|capsules?|pills?|patch(?:es)?|grams?|g|mls?|units?|doses?|days?|pens?|tubes?|bottles?|boxes?|weeks?|months?)$/;
  // A dropped number is an amount to ask about only when a count word follows it ("90 tablets"); "20 mg" is a strength this data does not have, and must not become the 10 mg row.
  var COUNT_WORD = /^(?:tablets?|capsules?|pills?|patch(?:es)?|doses?|days?|pens?|tubes?|bottles?|boxes?|weeks?|months?)$/;      // not "unit(s)": it is a strength unit (50 units/mL) as often as a count
  function onlyAmounts(query, dropped) {
    var tokens = query.split(' ').filter(Boolean);
    return dropped.length > 0 && dropped.every(function (w) {
      if (!/^\d+(?:\.\d+)?$/.test(w)) return AMOUNT_WORD.test(w);
      var i = tokens.indexOf(w);
      return i !== -1 && i + 1 < tokens.length && COUNT_WORD.test(tokens[i + 1]);
    });
  }
  function relaxedRows(drugs, query) {
    var kept = [], rows = [], dropped = [];
    query.split(' ').filter(Boolean).forEach(function (w) {
      var found = rankSearch(drugs, kept.concat([w]).join(' '), Infinity);
      if (found.length) { kept.push(w); rows = found; } else dropped.push(w);
    });
    var real = kept.some(function (w) { return /[a-z]{3,}/.test(w); });      // "1" or "x" alone must not find rows
    return { words: kept, rows: real ? rows : [], droppedAll: dropped, dropped: dropped.map(function (w) { return w.slice(0, 20); }).slice(0, 5) };
  }

  // The rows for a question, for a search (many results are fine): {query, rows, relaxed, dropped}.
  function findMedicines(drugs, text) {
    var q = cleanQuery(text).replace(/(\d)([a-z])/g, '$1 $2');
    var rows = q && hasRealWord(q) ? rankSearch(drugs, q, Infinity) : [];
    if (rows.length || !q || !hasRealWord(q)) return { query: q, rows: rows, relaxed: false, dropped: [] };
    var r = relaxedRows(drugs, q);
    return { query: r.words.join(' '), rows: r.rows, relaxed: r.rows.length > 0, dropped: r.dropped };
  }

  // Which medicine does a name mean? {status:'one', drug} only when exactly one row fits; otherwise the candidates (never a pick).
  function resolveMedicine(drugs, text) {
    var raw = clean(text).toLowerCase();
    if (!raw) return { status: 'none', candidates: [], total: 0 };
    var exact = drugs.filter(function (d) { return clean(d.n).toLowerCase() === raw; });
    if (exact.length === 1) return { status: 'one', drug: exact[0], candidates: exact, total: 1 };
    var qn = cleanQuery(text).replace(/(\d)([a-z])/g, '$1 $2');      // "What does acyclovir cost?" -> "acyclovir"; "5mg" and "5 mg" are the same question
    if (!hasRealWord(qn)) return { status: 'none', candidates: [], total: 0 };
    // One try with a question as asked. rows that have every word, then those whose strength agrees with every number of it.
    function attempt(q, ignored) {
      var rough = rankSearch(drugs, q, Infinity);
      var found = rough.filter(function (d) { return strengthAgrees(q, d.n); });     // "warfarin 5" is not WARFARIN 15 MG, "drug 5 mg" is not 5 MCG/10 MG
      if (found.length === 1) return { status: 'one', drug: found[0], candidates: found, total: 1, searchedFor: q, ignored: ignored };
      if (found.length) return { status: 'many', candidates: found.slice(0, 8), total: found.length, searchedFor: q, ignored: ignored };
      if (rough.length) return { status: 'none', candidates: [], total: 0 };      // rows have the words but another strength: not offered as that medicine
      return null;
    }
    var first = attempt(qn, undefined);
    if (first && first.status !== 'none') return first;
    // "warfarin 15 mg 5 tablets": a number followed by a count word is an amount, taken out by its own position (the other 5 of
    // "warfarin 5 tablets 5 mg" stays a strength) BEFORE any row is chosen, so the rows it would have hidden are back in.
    var tokens = qn.split(' ').filter(Boolean), kept = [], counts = [];
    for (var i = 0; i < tokens.length; i++) {
      if (/^\d+(?:\.\d+)?$/.test(tokens[i]) && i + 1 < tokens.length && COUNT_WORD.test(tokens[i + 1])) { counts.push(tokens[i], tokens[i + 1]); i += 1; } else kept.push(tokens[i]);
    }
    var qc = kept.join(' ');
    if (counts.length && hasRealWord(qc)) {
      var second = attempt(qc, counts);
      if (second) return second;
    } else if (first) return first;
    var qr = counts.length && hasRealWord(qc) ? qc : qn;
    var r = relaxedRows(drugs, qr);                                              // no row has every word: offer the rows that have the words that matter
    var keptWords = r.words.join(' ');
    r.rows = r.rows.filter(function (d) { return strengthAgrees(keptWords, d.n); });   // the kept words must still name the row's own strength ("warfarin 5" is not 15 mg)
    if (!r.rows.length) return { status: 'none', candidates: [], total: 0 };
    if (r.rows.length === 1 && onlyAmounts(qr, r.droppedAll)) {
      return { status: 'one', drug: r.rows[0], candidates: r.rows, total: 1, searchedFor: keptWords, ignored: counts.concat(r.dropped) };     // "... 20 mg for 90 tablets": one medicine, and an amount to ask about
    }
    return { status: 'many', relaxed: true, candidates: r.rows.slice(0, 8), total: r.rows.length, searchedFor: keptWords, dropped: counts.concat(r.dropped) };
  }

  function priceOf(d, qty, asOf, source) {
    var m = cardModel(d, qty, asOf);
    var p = calcPrices(d.p, m.qty);
    var out = {
      medicine: m.name, quantity: m.qty, unit: m.unit, unit_label: m.unitLabel, per_unit_text: m.perUnit,
      wholesale_total: m.wholesale, fair_cash_total: m.fairCash,
      wholesale_number: toCents(p.wholesale) / 100, fair_cash_number: toCents(p.fairCash) / 100,
      formula: FORMULA_TEXT, as_of: asOf, source: source,
      note: 'NADAC is what pharmacies pay on average, not a retail price. The fair cash target is a starting point for a conversation, not a quote.'
    };
    if (m.saving) out.generic_alternative = m.saving;
    return out;
  }

  function agentFail(error, extra) { return Object.assign({ error: error, message: error }, extra || {}); }
  function candidateLines(list) { return list.map(function (d) { return '- ' + clean(d.n) + ' (' + unitPrice(d.p) + ' / ' + d.u + ')'; }).join('\n'); }

  function notClear(r, text, asOf) {
    var said = clean(text).slice(0, 80);
    if (r.nothingOpen) return agentFail('No medicine was given and none is open on the page. Name one, for example "atorvastatin 20".');
    if (r.status === 'none') return agentFail('No medicine in the NADAC file matches "' + said + '". Try the generic name or only the first word.', { candidates: [] });
    var lead = r.relaxed
      ? 'No medicine name has every word of "' + said + '", but these contain "' + r.searchedFor + '"' + (r.dropped && r.dropped.length ? ' (not found in any name: ' + r.dropped.join(', ') + '; if one is an amount, pass it as `quantity`)' : '') + '.'
      : '"' + said + '" matches ' + r.total + ' medicines.';
    return agentFail(lead + ' Ask the person which one, then call again with the full name.',
      { ambiguous: true, relaxed: !!r.relaxed, searched_for: r.searchedFor, total_matches: r.total, as_of: asOf, candidates: r.candidates.map(drugSummary), message: 'Which one did you mean?\n' + candidateLines(r.candidates) + (asOf ? '\n(CMS NADAC as of ' + asOf + ')' : '') });
  }

  function qtyArg(value, drug) {
    if (value === undefined || value === null || value === '') return { qty: unitInfo(drug.u).defaultQty, defaulted: true };
    var n = wholeIn(value, MAX_QTY);              // strict: an agent that asks for 10,000 gets an error, not 9,999
    return n === null ? null : { qty: n, defaulted: false };
  }

  var BAD_QTY = 'quantity must be a whole number from 1 to ' + MAX_QTY + ' (digits only).';

  // host: {whenReady() -> Promise<data>, getList(), setList(list), showTab(id), showMedicine(drug, qty)}. It is looked up at call time because the
  // page may still be starting when the tools are declared.
  function agentTools(getHost, loadFallback) {
    var SAMPLE_WORDS = 'SAMPLE DATA: these are illustrative numbers, not real prices. ';
    // The data comes from the open page when there is one. Without it (the page's script did not start, or the tool is called from somewhere else)
    // the same static data file is read directly: the same-origin file the page itself reads, never anything else (rule 3).
    var standalone = null;
    function readDataFile() {
      if (!standalone) standalone = Promise.resolve().then(function () { return loadFallback ? loadFallback() : loadDrugs(); }).catch(function (e) { standalone = null; throw e; });
      return standalone;
    }
    // The medicine the person named; with no name, the one open on the page (and its quantity), if any.
    function which(host, data, text) {
      if (clean(text)) return resolveMedicine(data.drugs, text);
      var sel = host && typeof host.getSelected === 'function' ? host.getSelected() : null;
      if (sel && sel.drug) return { status: 'one', drug: sel.drug, candidates: [sel.drug], total: 1, fromPage: true, qty: sel.qty, assumed: !!sel.assumed, assumedNote: clean(sel.note) };
      return { status: 'none', candidates: [], total: 0, nothingOpen: true };
    }
    var NEEDS_PAGE = 'This tool works on the open RxReality page (rawweights.com/rx-reality/). Open it and try again.';
    function guarded(run) {
      return function (args) {
        var host = getHost();
        var source = host && typeof host.whenReady === 'function' ? host.whenReady() : readDataFile();
        return source.then(function (data) {
          var out;
          try { out = run(host, data, args && typeof args === 'object' ? args : {}); } catch (e) { return agentFail('The tool failed: ' + clean(e && e.message)); }
          if (out && typeof out === 'object' && /^SAMPLE/.test(String(data.source))) {   // rule 12: a page showing sample data says so in words, and so does an agent's answer
            out.sample_data = true;
            if (typeof out.message === 'string') out.message = SAMPLE_WORDS + out.message;
          }
          return out;
        }, function () { return agentFail('The NADAC price file could not be loaded, so nothing can be priced right now.'); });
      };
    }
    var str = function (description) { return { type: 'string', description: description }; };
    var reasons = Object.keys(PLAYBOOKS);

    var tools = [
      {
        name: 'rx_page_info',
        description: 'What RxReality is, which NADAC date the prices come from, how prices are worked out, and which tools exist. Call this first when you need the date, the formula or the limits to quote them.',
        inputSchema: { type: 'object', properties: {}, additionalProperties: false },
        execute: guarded(function (host, data) {
          return {
            name: 'RxReality', purpose: 'A wholesale price anchor for a prescription (CMS NADAC), a fair cash target, other forms of the same drug, and plain-English help when insurance says no.',
            as_of: data.as_of, source: data.source, medicines_in_file: data.count, formula: FORMULA_TEXT,
            page: host && typeof host.getState === 'function' ? host.getState() : null,       // what is open on the page right now (null when called without the page)
            units: { EA: 'each (tablet, capsule, patch, device)', GM: 'gram', ML: 'millilitre' }, quantity_limit: MAX_QTY,
            tabs: TAB_IDS, tools: AGENT_TOOL_NAMES,
            limits: ['Prices are arithmetic on one public number; nothing is estimated.', 'NADAC is an average acquisition cost, not a retail price.', 'Not medical, insurance or legal advice.', 'Nothing is stored or sent by the page; the list lives in the tab.'],
            message: 'RxReality prices medicines from CMS NADAC data as of ' + data.as_of + ' (' + data.count + ' medicines). ' + FORMULA_TEXT + '.'
          };
        })
      },
      {
        name: 'rx_search_medicines',
        description: 'Find medicines in the NADAC file by name (every word must appear, e.g. "acyclovir ointment"). Returns up to `limit` ranked matches with the per-unit price. Use rx_price for a total.',
        inputSchema: { type: 'object', properties: {
          query: str('Words from the medicine name, e.g. "atorvastatin 20". A whole question works too ("What does acyclovir cost?"): question words are ignored. Optional: the page\'s own search text is used when it is left out.'),
          limit: { type: 'integer', minimum: 1, maximum: AGENT_LIMIT_MAX, description: 'How many results (default 10).' },
          brand_or_generic: { type: 'string', enum: ['any', 'generic', 'brand'], description: 'Optional filter.' },
          unit: { type: 'string', enum: ['any', 'EA', 'GM', 'ML'], description: 'Optional filter by pricing unit.' }
        }, additionalProperties: false },
        execute: guarded(function (host, data, a) {
          var limit = Math.min(parseQty(a.limit) || 10, AGENT_LIMIT_MAX);
          var asked = clean(a.query) || (host && typeof host.getSearchText === 'function' ? clean(host.getSearchText()) : '');
          var f = findMedicines(data.drugs, asked);
          var rows = f.rows.filter(function (d) {
            var okType = a.brand_or_generic === 'generic' ? d.t === 'G' : a.brand_or_generic === 'brand' ? d.t !== 'G' : true;
            return okType && (!has(UNIT_PRESETS, a.unit) || d.u === a.unit);
          });
          var shown = rows.slice(0, limit).map(drugSummary);
          var how = f.relaxed ? 'No medicine name has every word of "' + asked.slice(0, 80) + '"; showing those that contain "' + f.query + '"' + (f.dropped.length ? ' (not found in any name: ' + f.dropped.join(', ') + ')' : '') + '. '
            : f.query && f.query !== clean(asked).toLowerCase() ? 'Searched for "' + f.query + '". ' : '';
          return { query: asked, searched_for: f.query, relaxed: f.relaxed, words_not_found: f.dropped, as_of: data.as_of, total_matches: rows.length, returned: shown.length, results: shown,
            message: how + (shown.length ? shown.length + ' of ' + rows.length + ' matches (NADAC as of ' + data.as_of + '):\n' + shown.map(function (r) { return '- ' + r.name + ' (' + r.per_unit_text + ')'; }).join('\n') : 'No medicine matches "' + asked.slice(0, 80) + '".') };
        })
      },
      {
        name: 'rx_price',
        description: 'Price one medicine for a quantity: what pharmacies pay (wholesale, CMS NADAC) and the fair cash target. `medicine` may be a name or a whole question (\"What does acyclovir cost?\"): question words are ignored. It must identify exactly one row; if it matches several you get the candidates back and must ask the person. If `medicine` is left out, the medicine open on the page is used (with the quantity shown there). quantity is a count of tablets/units for EA medicines, grams for GM and millilitres for ML. Omit quantity to use the default for the unit (' + UNIT_PRESETS.EA.defaultQty + ' / ' + UNIT_PRESETS.GM.defaultQty + ' / ' + UNIT_PRESETS.ML.defaultQty + ') and say so.',
        inputSchema: { type: 'object', properties: { medicine: str('Full or partial name, e.g. "ATORVASTATIN 20 MG TABLET" or "atorvastatin 20".'), quantity: { type: 'integer', minimum: 1, maximum: MAX_QTY, description: 'Amount in the medicine\'s own unit.' } }, additionalProperties: false },
        execute: guarded(function (host, data, a) {
          var r = which(host, data, a.medicine);
          if (r.status !== 'one') return notClear(r, a.medicine, data.as_of);
          var q = r.fromPage && (a.quantity === undefined || a.quantity === null || a.quantity === '') ? { qty: r.qty, defaulted: false } : qtyArg(a.quantity, r.drug);
          if (!q) return agentFail(BAD_QTY);
          var out = priceOf(r.drug, q.qty, data.as_of, data.source);
          out.quantity_was_defaulted = q.defaulted;
          var assumedQty = !!(r.fromPage && r.assumed && (a.quantity === undefined || a.quantity === null || a.quantity === ''));      // the card's own made-up amount, not one the agent supplied
          if (assumedQty) out.quantity_assumed = true;
          if (r.ignored) out.ignored_words = r.ignored;
          if (r.fromPage) out.used_page_selection = true;
          out.message = out.medicine + ', ' + out.quantity + ' ' + out.unit_label + ' at ' + out.per_unit_text + ': the pharmacy pays about ' + out.wholesale_total + ', fair cash target ' + out.fair_cash_total + ' (CMS NADAC as of ' + data.as_of + ').' +
            (q.defaulted ? ' (No quantity was given, so the default of ' + q.qty + ' was used: ask the person for the real amount.)' : '') +
            (out.generic_alternative ? ' A generic is about ' + out.generic_alternative.pct + '% lower (' + out.generic_alternative.genericWholesale + ').' : '') +
            (r.ignored ? ' Note: "' + r.ignored.join(' ') + '" is not part of any medicine name; if it is the amount, call again with `quantity`.' : '') +
            (assumedQty ? ' ASSUMED amount: ' + (r.assumedNote || 'the prescription did not say what its number counts') + ' Tell the person it is a guess and ask for the real amount.' : '') +
            (r.fromPage ? ' (No medicine was named, so the one open on the page was used.)' : '');
          return out;
        })
      },
      {
        name: 'rx_other_forms',
        description: 'Other forms of the same medicine (cream vs ointment vs tablet), each priced per its OWN unit: never compare EA with GM as if equal. Matched on the first word of the name, so check strength and form.',
        inputSchema: { type: 'object', properties: { medicine: str('One medicine, as for rx_price. Optional: the one open on the page is used when it is left out.') }, additionalProperties: false },
        execute: guarded(function (host, data, a) {
          var r = which(host, data, a.medicine);
          if (r.status !== 'one') return notClear(r, a.medicine, data.as_of);
          var v = formsView(data.drugs, r.drug);
          return { medicine: clean(r.drug.n), as_of: data.as_of, total_forms: v.total, forms: v.items.map(function (f) { return { name: f.name, per_unit_text: f.perUnit, different_unit_from_selected: f.otherUnit }; }),
            message: v.total ? 'Other forms of ' + clean(r.drug.n) + ' (' + v.total + '):\n' + v.items.map(function (f) { return '- ' + f.name + ' ' + f.perUnit + (f.otherUnit ? ' (a different unit: not comparable)' : ''); }).join('\n') + '\n(CMS NADAC as of ' + data.as_of + ')' : 'No other forms in the file.' };
        })
      },
      {
        name: 'rx_explain_insurance_message',
        description: 'Explain, in plain English, what an insurance or pharmacy rejection message or reject code means (for example "Reject 75", "refill too soon", "step therapy"), what to ask the pharmacist, and which script fits. It is a fixed table, not a guess: if the message is not recognised the result says so.',
        inputSchema: { type: 'object', properties: { message: str('The text or code exactly as the pharmacy or plan gave it. Do not include names or IDs.') }, required: ['message'], additionalProperties: false },
        execute: function (a) {
          var r = explainDenial(a && a.message);
          if (r.empty) return agentFail('No message was given.');
          return { recognised: r.matches.length > 0, codes_found: r.codes,
            explanations: r.matches.map(function (m) { return { id: m.id, title: m.title, plain_english: m.plain, what_to_ask: m.ask, script_reason: m.reason, related_term: m.term }; }),
            message: r.matches.length ? r.matches.map(function (m) { return '**' + m.title + '**\n' + m.plain + '\nAsk: ' + m.ask.join(' / '); }).join('\n\n') : 'That message is not in the table. Ask the pharmacist what exactly the plan said and which reject code it returned.' };
        }
      },
      {
        name: 'rx_get_scripts',
        description: 'The words to say to the pharmacist and to send to the doctor when insurance blocks a fill, for one medicine and one reason, plus the GoodRx and Cost Plus links and the words to search for on Cost Plus (their site cannot be searched from here).',
        inputSchema: { type: 'object', properties: { medicine: str('One medicine, as for rx_price. Optional: the one open on the page is used when it is left out.'), reason: { type: 'string', enum: reasons, description: 'Why the fill was blocked (default prior-auth).' }, doctor_name: str('Optional, used only in the message text.') }, additionalProperties: false },
        execute: guarded(function (host, data, a) {
          var r = which(host, data, a.medicine);
          if (r.status !== 'one') return notClear(r, a.medicine, data.as_of);
          var h = handoff(r.drug, a.reason, a.doctor_name);
          return { medicine: clean(r.drug.n), reason: h.reason, reason_label: PLAYBOOKS[h.reason].label, say_to_pharmacist: h.pharm, message_to_doctor: h.doc,
            goodrx_url: h.goodRx ? h.goodRx.href : null, cost_plus_url: h.costPlus ? h.costPlus.href : null, cost_plus_search_for: costPlusTerm(r.drug),
            message: 'Pharmacist: ' + h.pharm + '\n\nDoctor: ' + h.doc };
        })
      },
      {
        name: 'rx_explain_term',
        description: 'Plain-English meaning of a medical or insurance word used by the page (NADAC, generic, prior authorization, formulary, Sig, Disp, copay, deductible, EA/GM/ML ...). Without `term` it lists every term it can explain.',
        inputSchema: { type: 'object', properties: { term: str('A term or its key, e.g. "prior authorization" or "prior-auth".') }, additionalProperties: false },
        execute: function (a) {
          var q = clean(a && a.term).toLowerCase();
          var keys = Object.keys(GLOSSARY);
          var hit = keys.filter(function (k) { return k === q || GLOSSARY[k].label.toLowerCase() === q || k === q.replace(/\s+/g, '-'); })[0] ||
            keys.filter(function (k) { return q && GLOSSARY[k].label.toLowerCase().indexOf(q) !== -1; })[0];
          if (hit) return { key: hit, term: GLOSSARY[hit].label, plain_english: GLOSSARY[hit].plain, message: GLOSSARY[hit].label + ': ' + GLOSSARY[hit].plain };
          return { found: false, terms: keys.map(function (k) { return { key: k, term: GLOSSARY[k].label }; }), message: q ? 'No term "' + q + '". Available terms: ' + keys.map(function (k) { return GLOSSARY[k].label; }).join(', ') : 'Available terms: ' + keys.map(function (k) { return GLOSSARY[k].label; }).join(', ') };
        }
      },
      {
        name: 'rx_price_prescription',
        description: 'Price every line of a prescription YOU have already read (for example from a photo with your own vision). Pass each line as drug_name, strength, form, quantity and quantity_unit exactly as printed. Each line comes back as priced (one clear match and a quantity that fits the price unit), needs_quantity (e.g. "1 tube" for a per-gram medicine), choose (several matches) or not_found. The price is never guessed, but a missing quantity_unit is ASSUMED (quantity_assumed: true): say so to the person. The totals cover only the priced lines.',
        inputSchema: { type: 'object', properties: { medicines: { type: 'array', maxItems: AGENT_PRESCRIPTION_MAX, items: { type: 'object', properties: {
          drug_name: str('Medicine as printed.'), strength: str('e.g. "20 mg" (optional).'), form: str('tablet, capsule, ointment, patch ... (optional).'),
          quantity: { type: 'integer', minimum: 1, maximum: MAX_QTY, description: 'The number after Disp / Qty / #.' }, quantity_unit: str('What the number counts, as printed: tablets, g, mL, tube, pen ... Write "count" for a plain count. If it is missing the number is ASSUMED to count the medicine\'s own unit and the line says quantity_assumed: true; for a gram or mL medicine a number under 5 comes back as needs_quantity instead.') }, required: ['drug_name'] } } }, required: ['medicines'], additionalProperties: false },
        execute: guarded(function (host, data, a) {
          var input = Array.isArray(a.medicines) ? a.medicines : [];
          var considered = input.slice(0, AGENT_PRESCRIPTION_MAX);
          var readable = considered.map(oneScanItem);
          if (!readable.some(Boolean)) return agentFail('No line has a usable drug_name. Pass at least one line with a drug_name.');
          var priced = [];
          var lines = readable.map(function (item, idx) {
            if (!item) return { line: idx + 1, status: 'unreadable', note: 'Line ' + (idx + 1) + ' has no usable drug_name: correct it and call again.' };
            var m = matchScan(data.drugs, item);
            var line = { line: idx + 1, read_as: [item.drug, item.strength, item.form].filter(Boolean).join(' '), quantity_read: item.quantity, quantity_unit_read: item.quantityUnit };
            if (!m.matches.length) return Object.assign(line, { status: 'not_found', note: 'Nothing in the NADAC file matches "' + m.query + '".' });
            if (!(m.matches.length === 1 && m.exact)) return Object.assign(line, { status: 'choose', note: m.exact ? 'Several strengths or forms match: ask the person which one.' : 'No exact match for the strength and form given: ask the person which one.', candidates: m.matches.map(drugSummary) });
            var d = m.matches[0], q = scanQuantity(d, item);
            line.medicine = clean(d.n);
            if (!q.qty) return Object.assign(line, { status: 'needs_quantity', note: q.note, per_unit_text: unitPrice(d.p) + ' / ' + d.u });
            priced.push({ drug: d, qty: q.qty, assumed: !!q.assumed });
            return Object.assign(line, { status: 'priced' }, q.assumed ? { quantity_assumed: true, assumption_note: q.note } : {}, priceOf(d, q.qty, data.as_of, data.source));
          });
          var view = listView(priced);
          var counts = lines.reduce(function (c, l) { c[l.status] = (c[l.status] || 0) + 1; return c; }, {});
          var ignored = input.length - considered.length;
          var partial = view.count < input.length;
          return { as_of: data.as_of, lines: lines, counts: counts, lines_given: input.length, lines_ignored_over_limit: ignored,
            totals_for_priced_lines: { count: view.count, wholesale: view.wholesale, fair_cash: view.fairCash, partial: partial, includes_assumed_quantities: view.assumedCount > 0 },
            message: lines.map(function (l) { return '- ' + (l.medicine || l.read_as || 'line ' + l.line) + ': ' + (l.status === 'priced' ? l.quantity + ' ' + l.unit + (l.quantity_assumed ? ' [ASSUMED: no unit was given, we guessed this counts ' + l.unit_label + ']' : '') + ', pharmacy pays ' + l.wholesale_total + ', fair cash ' + l.fair_cash_total : l.status + ' (' + l.note + ')'); }).join('\n') +
              (ignored ? '\n' + ignored + ' more line' + (ignored === 1 ? ' was' : 's were') + ' ignored: at most ' + AGENT_PRESCRIPTION_MAX + ' per call.' : '') +
              (view.count ? '\nTotal for ' + view.count + ' of ' + input.length + ' line' + (input.length === 1 ? '' : 's') + (partial ? ' (PARTIAL: the other lines are not priced yet)' : '') + (view.assumedCount ? ' (includes ' + view.assumedCount + ' ASSUMED amount' + (view.assumedCount === 1 ? '' : 's') + ')' : '') + ': wholesale ' + view.wholesale + ', fair cash ' + view.fairCash + '.' : '') + '\n(CMS NADAC as of ' + data.as_of + ')' };
        })
      },
      {
        name: 'rx_my_list',
        description: 'The visitor\'s "My list" of medicines on the page (several medicines priced together, kept only in this tab). action: get, add (medicine + quantity), remove (medicine) or clear. The page updates on screen when you change it.',
        inputSchema: { type: 'object', properties: { action: { type: 'string', enum: ['get', 'add', 'remove', 'clear'] }, medicine: str('For add and remove: one medicine, as for rx_price (optional: the one open on the page).'), quantity: { type: 'integer', minimum: 1, maximum: MAX_QTY, description: 'For add.' } }, required: ['action'], additionalProperties: false },
        execute: guarded(function (host, data, a) {
          if (!host || typeof host.getList !== 'function') return agentFail(NEEDS_PAGE);
          var list = host.getList();
          var action = a.action;
          if (['get', 'add', 'remove', 'clear'].indexOf(action) === -1) return agentFail('action must be get, add, remove or clear.');
          var note = '';
          if (action === 'clear') { list = []; host.setList(list); note = 'The list is empty now.'; }
          if (action === 'add' || action === 'remove') {
            var r = which(host, data, a.medicine);
            if (r.status !== 'one') return notClear(r, a.medicine, data.as_of);
            if (action === 'add') {
              var q = qtyArg(a.quantity, r.drug);
              if (!q) return agentFail(BAD_QTY);
              var res = listAdd(list, r.drug, q.qty);
              if (res.result === 'full') return agentFail('The list is full (' + LIST_MAX + ' medicines). Remove one first.');
              list = res.list; host.setList(list);
              note = (res.result === 'updated' ? 'Updated ' : 'Added ') + clean(r.drug.n) + ' (' + q.qty + ').' + (q.defaulted ? ' No quantity was given, so the default was used.' : '');
            } else {
              var before = list.length;
              list = listRemove(list, r.drug); host.setList(list);
              note = list.length < before ? 'Removed ' + clean(r.drug.n) + '.' : clean(r.drug.n) + ' was not on the list.';
            }
          }
          var v = listView(list);
          return { action: action, as_of: data.as_of, count: v.count, items: v.rows.map(function (r) { return { medicine: r.name, quantity: r.qty, quantity_assumed: r.assumed, unit: r.unit, wholesale: r.wholesale, fair_cash: r.fairCash }; }),
            totals: { wholesale: v.wholesale, fair_cash: v.fairCash, note: 'Each medicine includes its own $' + DISPENSING_FEE.toFixed(2) + ' dispensing fee.' },
            message: (note ? note + '\n' : '') + (v.count ? listText(v, data.as_of, data.source) : 'The list is empty.') };
        })
      },
      {
        name: 'rx_show',
        description: 'Show something to the visitor on the page: switch tab (price, scan, insurance, list) and/or open a medicine\'s price card with a quantity. This changes what is on screen, so use it when the person asks to "show me".',
        inputSchema: { type: 'object', properties: { tab: { type: 'string', enum: TAB_IDS }, medicine: str('One medicine, as for rx_price. Opens its price card.'), quantity: { type: 'integer', minimum: 1, maximum: MAX_QTY } }, additionalProperties: false },
        execute: guarded(function (host, data, a) {
          if (!host || typeof host.showTab !== 'function') return agentFail(NEEDS_PAGE);
          if (a.tab !== undefined && TAB_IDS.indexOf(a.tab) === -1) return agentFail('tab must be one of ' + TAB_IDS.join(', ') + '.');
          if (a.medicine) {
            var r = resolveMedicine(data.drugs, a.medicine);
            if (r.status !== 'one') return notClear(r, a.medicine, data.as_of);
            var q = a.quantity === undefined ? null : wholeIn(a.quantity, MAX_QTY);
            if (a.quantity !== undefined && q === null) return agentFail(BAD_QTY);
            host.showMedicine(r.drug, q);
            return { shown: 'price card', medicine: clean(r.drug.n), message: 'Opened the price card for ' + clean(r.drug.n) + (q ? ' at quantity ' + q : '') + '.' };
          }
          if (!a.tab) return agentFail('Give a tab, a medicine, or both.');
          host.showTab(a.tab);
          return { shown: a.tab, message: 'Showing the "' + a.tab + '" tab.' };
        })
      }
    ];
    // Whatever a caller passes in, a tool answers with an object (never a thrown error, never a rejected promise).
    return tools.map(function (t) {
      var run = t.execute;
      t.execute = function (args) {
        try { return Promise.resolve(run(args)).catch(function (e) { return agentFail('The tool failed: ' + clean(e && e.message)); }); }
        catch (e) { return Promise.resolve(agentFail('The tool failed: ' + clean(e && e.message))); }
      };
      return t;
    });
  }

  var AGENT_TOOL_NAMES = ['rx_page_info', 'rx_search_medicines', 'rx_price', 'rx_other_forms', 'rx_explain_insurance_message', 'rx_get_scripts', 'rx_explain_term', 'rx_price_prescription', 'rx_my_list', 'rx_show'];

  // The tools as plain data (name, description, schema), for the static manifest and the docs.
  function agentManifest() {
    return agentTools(function () { return null; }).map(function (t) { return { name: t.name, description: t.description, inputSchema: t.inputSchema }; });
  }

  // A designed message for a file that did not load (S5): missing, invalid, offline or anything else.
  function describeLoadError(err, online) {
    var msg = clean(err && err.message);
    if (online === false) return { title: 'You are offline', text: 'Reconnect to load the price file, then try again.' };
    if (/^drugs\.json:/.test(msg)) return { title: 'The price file is not valid', text: msg + '. Nothing is shown rather than a wrong price.' };
    var http = /^HTTP (\d{3})$/.exec(msg);
    if (http) {
      var code = Number(http[1]);
      if (code === 404) return { title: 'The price file is missing', text: 'It should be next to this page. Try again in a few minutes.' };
      if (code >= 500) return { title: 'The price server is having a problem', text: 'This is on the server side, not your connection. Try again later.' };
      return { title: 'The price file is not available', text: 'The server would not hand it over. Try again later.' };
    }
    if (err && err.name === 'SyntaxError') return { title: 'The price file is damaged', text: 'It could not be read as price data. Nothing is shown rather than a wrong price. Try again later.' };
    return { title: 'The price file could not be loaded', text: 'Something went wrong while loading it. Check your connection and try again.' };
  }

  var RX = {
    paths: PATHS, MARGIN_MULTIPLIER: MARGIN_MULTIPLIER, DISPENSING_FEE: DISPENSING_FEE, MAX_QTY: MAX_QTY,
    SEARCH_LIMIT: SEARCH_LIMIT, SIBLING_LIMIT: SIBLING_LIMIT, UNIT_PRESETS: UNIT_PRESETS, TYPE_LABELS: TYPE_LABELS,
    PLAYBOOKS: PLAYBOOKS, COST_PLUS_URL: COST_PLUS_URL,
    clean: clean, safeUrl: safeUrl, el: el, state: state,
    calcPrices: calcPrices, money: money, unitInfo: unitInfo, cleanQty: cleanQty, genericSavings: genericSavings,
    rankSearch: rankSearch, baseName: baseName, siblings: siblings, goodRxSlug: goodRxSlug, goodRxUrl: goodRxUrl,
    pharmacistScript: pharmacistScript, doctorMessage: doctorMessage,
    validateDrugs: validateDrugs, loadDrugs: loadDrugs,
    typeGroup: typeGroup, searchView: searchView, generation: generation, unitPrice: unitPrice, qtyForUnit: qtyForUnit, parseQty: parseQty,
    cardModel: cardModel, describeLoadError: describeLoadError, formsView: formsView, savingLine: savingLine,
    costPlusTerm: costPlusTerm, DENIALS: DENIALS, DENIAL_EXAMPLES: DENIAL_EXAMPLES, explainDenial: explainDenial,
    scanQuantity: scanQuantity, unitKind: unitKind, ASSUME_BULK_MIN: ASSUME_BULK_MIN, SCAN_SCHEMA: SCAN_SCHEMA, SCAN_ITEMS_MAX: SCAN_ITEMS_MAX,
    DENIAL_SCAN_SCHEMA: DENIAL_SCAN_SCHEMA, SAMPLE_REJECTIONS: SAMPLE_REJECTIONS, denialScanPrompt: denialScanPrompt, parseDenialScan: parseDenialScan,
    MARGIN_PERCENT: MARGIN_PERCENT, FORMULA_SHORT: FORMULA_SHORT, GLOSSARY: GLOSSARY, KIND_TERM: KIND_TERM, UNIT_TERM: UNIT_TERM, termHelp: termHelp, TAB_IDS: TAB_IDS, parseMode: parseMode, isModeHash: isModeHash, buildHash: buildHash,
    LIST_MAX: LIST_MAX, listAdd: listAdd, listRemove: listRemove, listSetQty: listSetQty, listView: listView, listText: listText, SAMPLE_SCAN: SAMPLE_SCAN, scanPrompt: scanPrompt, parseScan: parseScan, matchScan: matchScan, scanWords: scanWords,
    resolveMedicine: resolveMedicine, agentTools: agentTools, cleanQuery: cleanQuery, ingredientVerified: ingredientVerified, findMedicines: findMedicines, agentManifest: agentManifest, AGENT_TOOL_NAMES: AGENT_TOOL_NAMES, FORMULA_TEXT: FORMULA_TEXT,
    reasonKey: reasonKey, handoff: handoff, copyText: copyText,
    cleanBlock: cleanBlock, aiPrompt: aiPrompt, aiReplyOk: aiReplyOk, fixedRequest: fixedRequest, fillDoctorName: fillDoctorName, describeAiError: describeAiError, AI_NOTE_MAX: AI_NOTE_MAX, DOCTOR_NAME_MAX: DOCTOR_NAME_MAX, DEFAULT_REASON: DEFAULT_REASON
  };

  if (typeof module !== 'undefined' && module.exports) module.exports = RX;
  else root.RX = RX;
})(typeof window !== 'undefined' ? window : globalThis);
