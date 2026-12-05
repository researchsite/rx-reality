/* RxReality shared code. Plain script, no build. Exposes window.RX (and module.exports for the Node tests).
   Everything that comes from drugs.json or from a person is untrusted text: it is only ever written
   with textContent / createTextNode, never innerHTML (AGENTS.md rule 5). Prices are arithmetic on the NADAC
   per-unit price and the constants below, nothing else (rule 1). */
(function (root) {
  'use strict';

  // WHERE FILES LIVE. The only place the page learns the location of its data.
  // Dev and live are the same layout (the folder is copied as a whole), so the value does not change.
  var PATHS = { data: './data/', sample: './sample-prescription.svg' };

  // The one formula (AGENTS.md rules 1 and 10): fair cash = wholesale x 1.15 + a flat dispensing fee.
  var MARGIN_MULTIPLIER = 1.15;
  var DISPENSING_FEE = 6.0;
  var MIN_DRUGS = 1; // the page accepts any non-empty file; the ETL's fail-loud guard (>= 1,000) protects the real one
  var MAX_QTY = 9999;
  var SEARCH_LIMIT = 25;
  var SIBLING_LIMIT = 8;

  // Pricing units of the CMS file. `unit` is the label shown to people.
  var UNIT_PRESETS = {
    EA: { label: 'tablets / capsules / units', presets: [30, 60, 90], defaultQty: 30 },
    GM: { label: 'grams', presets: [5, 15, 30], defaultQty: 15 },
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

  function money(n) { return '$' + Number(n).toFixed(2); }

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

  function aiPrompt(reason, drug, qty, note) {
    var key = reasonKey(reason);
    var extra = clean(note).slice(0, AI_NOTE_MAX);
    var q = cleanQty(qty, drug.u);
    return [
      'Reword this short patient message to a doctor\'s office so it is polite, clear and under 90 words. Plain text only, no markdown, no list.',
      'Begin exactly with "Hi Dr. ' + NAME_SLOT + ',". Write in the first person.',
      'Keep the medicine name exactly as written here: ' + clean(drug.n) + '.',
      'Do not mention any price, cost figure, dollar amount or percentage. Do not add medical advice.',
      'Situation: ' + PLAYBOOKS[key].label + '. Quantity discussed: ' + q + ' ' + unitInfo(drug.u).label + '.',
      'Starting message: ' + fill(PLAYBOOKS[key].doc, { DRUG: clean(drug.n), NAME: NAME_SLOT }),
      extra ? 'The patient also wants to say: ' + extra : ''
    ].filter(Boolean).join('\n');
  }

  // Is the model's reply fit to show? Returns {ok:true, text} or {ok:false, why}. It must keep the medicine name, must not state a price,
  // and must be a sensible length. Anything else is dropped and the page keeps the template.
  function aiReplyOk(raw, drug) {
    var text = cleanBlock(raw);
    if (text.length > AI_REPLY_MAX) return { ok: false, why: 'The model wrote far more than a short message.' };
    if (text.length < AI_REPLY_MIN) return { ok: false, why: 'The model returned nothing usable.' };
    var name = clean(drug.n).toLowerCase();
    if (text.toLowerCase().indexOf(name) === -1) return { ok: false, why: 'The model changed the medicine name.' };
    if (text.indexOf(NAME_SLOT) === -1) return { ok: false, why: 'The model dropped the greeting.' };
    // Rule 7: no price, however it is written. The medicine's own name is taken out first: it contains digits ("5 MG").
    var rest = text.toLowerCase().split(name).join(' ');
    if (PRICE_WORDS.test(rest)) return { ok: false, why: 'The model mentioned a price, which it must not do.' };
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
      title: 'Prior authorization needed',
      plain: 'Your plan will pay only after your doctor gets its approval first. Nothing is wrong with the prescription. The pharmacy cannot bill the plan until the doctor\'s office sends the plan a request, which can take a few days.',
      ask: ['Can I have a few days\' supply now, or what is the cash price today?', 'Can you tell my doctor\'s office that the plan needs a prior authorization, and what the plan\'s fax or phone number is?'],
      reason: 'prior-auth' },
    { id: 'not-covered', codes: ['70'], words: [/(?<!(?:patient|member)(?: is| was)? )not covered/i, /non-?formulary/i, /not on (?:the )?formulary/i, /plan exclusion/i, /benefit exclusion/i, /excluded/i],
      title: 'This drug is not on your plan\'s list',
      plain: 'Your plan does not pay for this particular drug (it is "non-formulary" or excluded). A different drug, or a generic version, may be covered. Your doctor can also ask the plan for an exception.',
      ask: ['Is there a generic or a covered alternative for this?', 'What is the cash price compared with my plan\'s cost for a covered option?'],
      reason: 'non-formulary' },
    { id: 'quantity', codes: ['76'], words: [/plan limitations? exceeded/i, /quantity limit/i, /days?[ -]supply (?:limit|too)/i, /max(?:imum)? quantity/i, /exceeds? (?:the )?(?:plan )?limit/i],
      title: 'More than your plan allows at once',
      plain: 'Your plan limits how much of this drug it pays for in one fill (for example 30 tablets a month). The prescription asks for more than that limit.',
      ask: ['What is the largest amount the plan will pay for? Can you fill that and bill the rest as cash?', 'Can you ask my doctor to change the quantity or request an override?'],
      reason: 'prior-auth' },
    { id: 'refill-too-soon', codes: ['79'], words: [/refill too soon/i, /early refill/i, /too soon to (?:fill|refill)/i],
      title: 'Refilled too early',
      plain: 'Your plan thinks you have not used up the last fill yet. Plans usually allow a refill only after most of the days supply has passed (often around 75% to 80%).',
      ask: ['What is the earliest date my plan will pay for this?', 'The dose changed, or I am travelling, or the last fill was lost: can you ask the plan for an override?'],
      reason: null },
    { id: 'step-therapy', codes: ['608'], words: [/step therapy/i, /try (?:another|a different) drug first/i, /alternate drug therapy/i],
      title: 'Plan wants you to try another drug first',
      plain: 'Your plan has a "step" rule: it pays for this drug only after you have tried a cheaper one (and it did not work or caused problems). Your doctor can ask the plan to skip the step if there is a medical reason.',
      ask: ['Which drug does the plan want me to try first?', 'Can my doctor ask for a step therapy exception?'],
      reason: 'prior-auth' },
    { id: 'safety-check', codes: ['88'], words: [/\bDUR\b/, /drug[ -]drug/i, /interaction/i, /duplicate therapy/i, /therapeutic duplication/i],
      title: 'A pharmacy safety check stopped it',
      plain: 'This is not really an insurance denial. A safety check flagged something, such as two drugs that interact or two drugs that do the same job. The pharmacist has to review it, and often only needs to call your doctor.',
      ask: ['What did the safety check find?', 'Can you call my doctor to confirm it is fine, and fill it after that?'],
      reason: null },
    { id: 'coverage', codes: ['65', '67', '68', '69'], words: [/not covered patient/i, /(?:patient|member) (?:is |was )?not covered/i, /coverage (?:has )?(?:terminated|expired|ended|inactive)/i, /\binactive\b/i, /not eligible/i, /eligibility/i, /member not found/i, /filled (?:before|after) coverage/i],
      title: 'The plan says you are not covered right now',
      plain: 'The plan does not show active coverage for you on this date. It can be a lapsed policy, a new plan the pharmacy does not have yet, or a typo in your member ID.',
      ask: ['Can you check my member ID and date of birth against my card?', 'Can you run it with my newest card? Meanwhile, what is the cash price today?'],
      reason: null },
    { id: 'other-payer', codes: ['41'], words: [/other (?:processor|payer|insurance)/i, /primary payer/i, /coordination of benefits/i, /bill (?:medicare|medicaid)/i],
      title: 'Another insurer should be billed first',
      plain: 'The plan says a different insurance (for example Medicare, Medicaid or a second plan) pays first. The pharmacy has to bill that one before this plan.',
      ask: ['Which insurer does the plan say should be billed first?', 'Can you bill that one, then this plan for what is left?'],
      reason: null },
    { id: 'paperwork', codes: [], words: [/\bM\/I\b/i, /\b(?:missing|invalid)\b[^.]{0,30}\b(?:id|npi|ndc|prescriber|quantity|days?|number|field|data|information|info|code|date|dob)\b/i, /not on file/i],
      title: 'A detail on the claim is missing or wrong',
      plain: 'The claim had a missing or wrong detail (such as the doctor\'s ID, the drug code or your birth date). This is usually a paperwork fix the pharmacy can make with a phone call, not a refusal to pay.',
      ask: ['Which detail was missing or wrong, and can you correct it now?', 'Do you need anything from me or from my doctor\'s office?'],
      reason: null },
    { id: 'no-refills', codes: [], words: [/no refills?/i, /refills? (?:remaining|exceeded|authorization)/i, /prescription (?:has )?expired/i, /expired prescription/i, /out of refills/i],
      title: 'No refills left, or the prescription expired',
      plain: 'The prescription has used all its refills or is too old to fill. The pharmacy needs a new prescription from your doctor. This is not an insurance problem.',
      ask: ['Can you send my doctor a renewal request today?', 'Can I have a short emergency supply while we wait?'],
      reason: null },
    { id: 'copay', codes: [], words: [/deductible/i, /co-?pay/i, /co-?insurance/i, /patient pay/i, /tier [3-5]\b/i, /cost[ -]share/i],
      title: 'Covered, but you pay a lot of it',
      plain: 'The plan did approve the drug. What you owe is high because you have not met your deductible yet, or because the drug sits on an expensive tier. Sometimes the cash price (or a discount card) is lower than the copay.',
      ask: ['What is the cash price compared with my copay?', 'Is there a lower-tier or generic version my plan covers for less?'],
      reason: 'high-copay' },
    { id: 'brand-only', codes: [], words: [/dispense as written/i, /\bDAW\b/i, /brand (?:medically )?necessary/i, /substitution (?:not|isn)/i],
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

  // What the insurance message means. Returns {empty, matches[], codes[]}; never echoes the person's text back.
  function explainDenial(raw) {
    var text = cleanBlock(raw).slice(0, 2000);
    if (!text) return { empty: true, matches: [], codes: [] };
    var codes = denialCodes(text);
    var matches = DENIALS.filter(function (d) {
      return d.codes.some(function (c) { return codes.indexOf(c) !== -1; }) || d.words.some(function (w) { return w.test(text); });
    });
    // A coverage problem for the PERSON outranks "the drug is not covered": both can match the same words.
    if (matches.some(function (d) { return d.id === 'coverage'; })) matches = matches.filter(function (d) { return d.id !== 'not-covered'; });
    return { empty: false, matches: matches, codes: codes };
  }

  // --- Reading a prescription photo (on-device model only; the person confirms the answer) -----------------------------------
  // The model is asked for six fields and nothing about who the patient or the doctor is. Whatever it answers is untrusted: parseScan keeps
  // only these fields, as short clean text and whole numbers in range.
  var SCAN_SCHEMA = {
    type: 'object',
    properties: {
      drug_name: { type: 'string' }, strength: { type: 'string' }, form: { type: 'string' },
      quantity: { type: 'integer' }, days_supply: { type: 'integer' }, directions: { type: 'string' }
    },
    required: ['drug_name', 'strength', 'form', 'quantity', 'days_supply', 'directions']
  };

  // What the sample prescription image says (tests compare this with the image's own text, rule 12).
  var SAMPLE_SCAN = { drug_name: 'Atorvastatin Calcium', strength: '20 mg', form: 'tablet', quantity: 90, days_supply: 90, directions: 'Take 1 tablet by mouth once daily' };

  function scanPrompt() {
    return [
      'This is a photo of a prescription. Read only what is printed on it and do not guess.',
      'Answer as JSON with these fields:',
      'drug_name: the medicine as printed (generic or brand).',
      'strength: for example "20 mg" ("" if not shown).',
      'form: tablet, capsule, cream, ointment, patch, inhaler and so on ("" if not shown).',
      'quantity: the amount to dispense, the number after "Disp", "Dispense", "Qty" or "#" (0 if not shown).',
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

  // Check what the model said. {ok:true, scan} or {ok:false, why}. Nothing outside the six fields is kept.
  function parseScan(raw) {
    var obj = raw;
    if (typeof raw === 'string') {
      try { obj = JSON.parse(raw); } catch (e) { return { ok: false, why: 'The answer was not readable.' }; }
    }
    if (!obj || typeof obj !== 'object' || Array.isArray(obj)) return { ok: false, why: 'The answer was not readable.' };
    var text = function (v, n) { return typeof v === 'string' ? clean(v).slice(0, n) : ''; };
    var scan = {
      drug: text(obj.drug_name, 80), strength: text(obj.strength, 30), form: text(obj.form, 30),
      quantity: wholeIn(obj.quantity, MAX_QTY), days: wholeIn(obj.days_supply, 365), directions: text(obj.directions, 120)
    };
    if (!scan.drug) return { ok: false, why: 'No medicine name was found in the photo.' };
    return { ok: true, scan: scan };
  }

  // Words for matching: lower case, "20mg" -> "20 mg", plural -> singular ("tablets" -> "tablet").
  function scanWords(text) {
    return clean(text).toLowerCase().replace(/(\d),(?=\d{3}\b)/g, '$1').replace(/\.(?=\s|$)/g, '').replace(/(\d)([a-z])/g, '$1 $2').replace(/[^a-z0-9.%\/ ]+/g, ' ').split(/\s+/).filter(Boolean)
      .map(function (w) { return w.length > 3 && /s$/.test(w) && !/ss$/.test(w) ? w.slice(0, -1) : w; }).join(' ');
  }

  // Every number in the query ("20", "0.5") must appear as a whole number in the name: "5" is not "2.5", "15" or "50".
  function numbersAgree(query, name) {
    var lower = String(name).toLowerCase();
    return (query.match(/\d+(?:\.\d+)?/g) || []).every(function (n) {
      return new RegExp('(^|[^0-9.])' + n.replace('.', '\\.') + '([^0-9.]|$)').test(lower);
    });
  }

  // The quantity to price for a picked medicine. Only a count of tablets, capsules or units (unit EA) is used; for grams and millilitres the
  // prescription's number may be a tube or a pen, so the person sets the amount (a wrong amount would be a wrong price, rule 1).
  function scanQuantity(drug, scan) {
    if (scan.quantity === null || scan.quantity === undefined) return { qty: null, note: 'The prescription gave no quantity, so set it yourself.' };
    if (drug.u !== 'EA') return { qty: null, note: 'This one is priced per ' + (drug.u === 'GM' ? 'gram' : 'millilitre') + '. The prescription says ' + scan.quantity + ', which may be a tube or a pen, so set the real amount in ' + unitInfo(drug.u).label + ' yourself.' };
    return { qty: scan.quantity, note: '' };
  }

  // Candidate medicines for a scan, most specific first: name + strength + form, then name + strength, then the name alone.
  // The person picks one; nothing is selected for them.
  function matchScan(drugs, scan) {
    var first = scan.drug.split(/\s+/)[0];            // "Atorvastatin Calcium" -> "Atorvastatin": the file often leaves the salt out
    var tries = [[scan.drug, scan.strength, scan.form], [scan.drug, scan.strength], [first, scan.strength, scan.form], [first, scan.strength], [scan.drug], [first]];
    var seen = {};
    for (var i = 0; i < tries.length; i++) {
      var q = scanWords(tries[i].join(' '));
      if (!q || seen[q]) continue;
      seen[q] = true;
      var found = rankSearch(drugs, q, Infinity).filter(function (d) { return numbersAgree(q, d.n); }).slice(0, 5);
      if (found.length) return { query: q, matches: found, exact: !!scan.strength && i <= 3 };
    }
    return { query: scanWords(scan.drug), matches: [], exact: false };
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
    scanQuantity: scanQuantity, SCAN_SCHEMA: SCAN_SCHEMA, SAMPLE_SCAN: SAMPLE_SCAN, scanPrompt: scanPrompt, parseScan: parseScan, matchScan: matchScan, scanWords: scanWords,
    reasonKey: reasonKey, handoff: handoff, copyText: copyText,
    cleanBlock: cleanBlock, aiPrompt: aiPrompt, aiReplyOk: aiReplyOk, fillDoctorName: fillDoctorName, describeAiError: describeAiError, AI_NOTE_MAX: AI_NOTE_MAX, DOCTOR_NAME_MAX: DOCTOR_NAME_MAX, DEFAULT_REASON: DEFAULT_REASON
  };

  if (typeof module !== 'undefined' && module.exports) module.exports = RX;
  else root.RX = RX;
})(typeof window !== 'undefined' ? window : globalThis);
