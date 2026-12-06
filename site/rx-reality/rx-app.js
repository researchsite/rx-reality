/* RxReality page controller: wires the DOM to the tested helpers in rx.js. No price, ranking or script text is worked out here:
   it asks RX (rules 1, 9 and 10). Every string that comes from the data file or from a person is written with textContent / RX.el
   (rule 5). Nothing a person types or scans is stored or sent (rule 6). */
(function () {
  'use strict';
  var RX = window.RX;
  if (!RX || !RX.generation) {                    // an old cached rx.js next to this file: say so instead of a blank page
    var box = document.getElementById('rx-state');
    box.hidden = false;
    box.textContent = 'The page files are out of date. Reload the page (Ctrl+F5) to fix this.';
    return;
  }
  var el = RX.el;
  function $(id) { return document.getElementById(id); }
  function all(sel) { return [].slice.call(document.querySelectorAll(sel)); }

  var S = {
    data: null,                       // the validated drugs.json
    tab: 'price',
    demo: false,
    filters: { type: 'all', unit: 'all' },
    drug: null,                       // the selected row of S.data.drugs
    qty: 0,
    qtyAssumed: false,                // the amount on the price card was made up by the page (a prescription with no unit), not typed or printed
    qtyAssumedNote: '',
    list: [],                         // My list: [{drug, qty}], in memory only
    reason: RX.DEFAULT_REASON,
    pendingReason: null,              // {reason, word}: the reason of a scanned notice, waiting for its medicine to be picked
    aiRaw: '',                        // the model's answer with [NAME] still in it, so the doctor's name can change after
    shown: {}                         // what is on screen per text box: Copy reads THIS, not a second copy (rule 9)
  };
  // Tools for the visitor's own agent wait for the price file here (rx-webmcp.js declares them; RX.agentTools runs them).
  var resolveReady = null, rejectReady = null, dataReady = null, readyState = 'pending';
  function newReady() {
    readyState = 'pending';
    dataReady = new Promise(function (resolve, reject) { resolveReady = resolve; rejectReady = reject; });
    dataReady.catch(function () {});               // a rejection nobody waits for is not an error
  }
  // pending -> ready (after a successful draw) or failed (a failed load or a failed draw). A failed state is kept: a tool that asks AFTER the failure
  // gets the failure at once. Only a retry (load) starts a new pending state, and then callers wait for that request.
  function settleReady(ok, data) {
    if (readyState !== 'pending') return;
    readyState = ok ? 'ready' : 'failed';
    if (ok) resolveReady(data); else rejectReady(new Error('The price file is not loaded.'));
  }
  newReady();
  var loadGen = RX.generation();      // a newer load or Clear makes an older answer stale (rule 8)
  var loadCtl = null;
  var footerNode = document.getElementById('rx-footer-note');
  var footerText = footerNode ? footerNode.textContent : '';   // as written in index.html, kept so a later load can put it back
  var aiGen = RX.generation();        // a newer ask, another drug or reason, or Clear makes an older model answer stale (rule 8)
  var aiCtl = null;
  var scanGen = { rx: RX.generation(), deny: RX.generation() };   // a newer scan of the same kind, another file or Clear makes an older read stale (rule 8)
  var scanCtl = { rx: null, deny: null };
  var sampleRun = { rx: false, deny: false };   // which result on screen came from a sample button: only those are removed when demo mode turns off
  var cpAttempt = 0;                          // the newest "open Cost Plus" click: an older answer must not write over a newer one
  var ASSUMED_LIST_NOTE = 'ASSUMED amount: the prescription did not say what its number counts, so we guessed it counts this medicine\'s own unit. Check it and change it if it is wrong.';
  var copyPress = {};                         // per Copy button: the newest press
  var copyEpoch = 0;                          // bumped when the text a Copy button was about to copy is cleared or replaced
  var denyNotes = [];                 // "pick a medicine first" notes of the insurance cards, cleared once a medicine is picked
  var scanReady = false;              // the on-device model can read pictures
  var SCAN_OPTS = { expectedInputs: [{ type: 'text', languages: ['en'] }, { type: 'image' }], expectedOutputs: [{ type: 'text', languages: ['en'] }] };
  var MAX_PHOTO_BYTES = 10 * 1024 * 1024;
  var AI_OPTS = { expectedInputs: [{ type: 'text', languages: ['en'] }], expectedOutputs: [{ type: 'text', languages: ['en'] }] };

  // The two things a photo can be read for. Each has its own prompt, schema, checker, sample answer, sample picture and result list.
  var KINDS = {
    rx: { out: 'rx-scan-out', prompt: RX.scanPrompt, schema: RX.SCAN_SCHEMA, parse: RX.parseScan, sample: RX.SAMPLE_SCAN, samplePath: function () { return RX.paths.sample; }, what: 'prescription' },
    deny: { out: 'rx-deny-scan-out', prompt: RX.denialScanPrompt, schema: RX.DENIAL_SCAN_SCHEMA, parse: RX.parseDenialScan, sample: RX.SAMPLE_REJECTIONS, samplePath: function () { return RX.paths.sampleRejection; }, what: 'rejection notice' }
  };

  // ---------------------------------------------------------------------------------------------------------------
  // Plain-English term help: every "i" icon opens one small note (RX.GLOSSARY), closed again by Escape or a click elsewhere
  function termButton(key, withLabel) {
    var t = RX.termHelp(key);
    if (!t) return document.createTextNode('');
    if (!withLabel) return el('button', { type: 'button', className: 'rw-rx-info', 'data-rx-term': key, 'aria-label': 'What is ' + t.label + '?', 'aria-expanded': 'false' }, 'i');
    return el('button', { type: 'button', className: 'rw-rx-term-chip', 'data-rx-term': key, 'aria-label': 'What is ' + t.label + '?', 'aria-expanded': 'false' },
      [t.label, el('span', { className: 'rw-rx-info-dot', 'aria-hidden': 'true' }, 'i')]);
  }

  var popFor = null;
  function closePop() {
    var pop = $('rx-term-pop');
    pop.hidden = true;
    if (popFor) { popFor.setAttribute('aria-expanded', 'false'); popFor.removeAttribute('aria-describedby'); }
    popFor = null;
  }

  function openPop(btn) {
    var t = RX.termHelp(btn.getAttribute('data-rx-term'));
    if (!t) return;
    if (popFor === btn) { closePop(); return; }
    closePop();
    var pop = $('rx-term-pop');
    pop.textContent = '';
    pop.appendChild(el('strong', {}, t.label));
    pop.appendChild(document.createTextNode(t.plain));
    pop.hidden = false;
    var wrap = $('content').getBoundingClientRect(), r = btn.getBoundingClientRect();
    var left = Math.max(0, Math.min(r.left - wrap.left, wrap.width - pop.offsetWidth));
    pop.style.left = left + 'px';
    pop.style.top = (r.bottom - wrap.top + 6) + 'px';
    btn.setAttribute('aria-expanded', 'true');
    btn.setAttribute('aria-describedby', 'rx-term-pop');
    popFor = btn;
  }

  function dropStalePop() { if (popFor && !document.body.contains(popFor)) closePop(); }

  document.addEventListener('click', function (e) {
    var btn = e.target.closest ? e.target.closest('[data-rx-term]') : null;
    if (btn) { openPop(btn); return; }
    if (popFor && !(e.target.closest && e.target.closest('#rx-term-pop'))) closePop();
  });
  document.addEventListener('keydown', function (e) { if (e.key === 'Escape' && popFor) { var b = popFor; closePop(); b.focus(); } });
  all('[data-rx-term]').forEach(function (b) {                       // static icons in index.html: add their accessible name
    var t = RX.termHelp(b.getAttribute('data-rx-term'));
    if (t) { b.setAttribute('aria-label', 'What is ' + t.label + '?'); b.setAttribute('aria-expanded', 'false'); }
  });

  // ---------------------------------------------------------------------------------------------------------------
  // Tabs and demo mode (from the address: ?demo, #demo, #scan, #insurance&demo ...)
  function applyDemo(on) {
    S.demo = on;
    all('[data-rx-demo]').forEach(function (n) { n.hidden = !on; });
    if (!on) ['rx', 'deny'].forEach(function (k) { if (sampleRun[k]) scanClearKind(k); });
  }

  function showTab(id, fromUser) {
    if (RX.TAB_IDS.indexOf(id) === -1) id = 'price';
    S.tab = id;
    closePop();
    all('[data-rx-tab]').forEach(function (b) {
      var on = b.getAttribute('data-rx-tab') === id;
      b.setAttribute('aria-selected', on ? 'true' : 'false');
      b.tabIndex = on ? 0 : -1;
    });
    RX.TAB_IDS.forEach(function (t) { $('rx-panel-' + t).hidden = t !== id; });
    if (fromUser && window.history && history.replaceState) history.replaceState(null, '', location.pathname + location.search + RX.buildHash(id, RX.parseMode('', location.hash).demo));
  }

  function applyAddress() {
    var mode = RX.parseMode(location.search, location.hash);
    applyDemo(mode.demo);
    showTab(mode.tab, false);
  }

  all('[data-rx-tab]').forEach(function (b) {
    b.addEventListener('click', function () { showTab(b.getAttribute('data-rx-tab'), true); });
    b.addEventListener('keydown', function (e) {
      var i = RX.TAB_IDS.indexOf(S.tab), n = RX.TAB_IDS.length;
      var j = e.key === 'ArrowRight' ? (i + 1) % n : e.key === 'ArrowLeft' ? (i + n - 1) % n : e.key === 'Home' ? 0 : e.key === 'End' ? n - 1 : -1;
      if (j === -1) return;
      e.preventDefault();
      showTab(RX.TAB_IDS[j], true);
      $('rx-tab-' + RX.TAB_IDS[j]).focus();
    });
  });
  window.addEventListener('hashchange', function () { if (RX.isModeHash(location.hash)) applyAddress(); });

  // ---------------------------------------------------------------------------------------------------------------
  // Loading
  function load() {
    if (readyState !== 'pending') newReady();     // a retry: tools that ask now wait for THIS request
    if (loadCtl) loadCtl.abort();
    var ctl = loadCtl = new AbortController();
    var token = loadGen.next();
    $('rx-layout').hidden = true;
    RX.state($('rx-state'), 'Loading prices', 'Reading the weekly CMS NADAC file.');
    RX.loadDrugs(ctl.signal).then(function (data) {
      if (!loadGen.current(token)) return;
      try { ready(data); } catch (e) {
        S.data = null;
        settleReady(false);
        $('rx-layout').hidden = true;
        RX.state($('rx-state'), 'The page hit a problem', 'The price file loaded, but the page could not draw it. Reloading usually fixes this.', { label: 'Try again', run: load });
      }
    }, function (e) {
      if (!loadGen.current(token) || (e && e.name === 'AbortError')) return;
      S.data = null;
      settleReady(false);
      $('rx-asof').textContent = 'Price file not available';
      var m = RX.describeLoadError(e, navigator.onLine);
      RX.state($('rx-state'), m.title, m.text, { label: 'Try again', run: load });
    });
  }

  function ready(data) {
    aiReset();                                    // an old model call must not draw over the new file
    scanClearKind('rx');                          // and neither may an old prescription scan, whose pick buttons hold rows of the old file (a rejection scan does not use the file)
    S.list = [];                                  // list rows hold rows of the old file too
    renderList();
    S.data = data;
    S.drug = null;                                // a selection of the old file must not outlive it
    $('rx-detail').hidden = true;
    $('rx-hint').hidden = false;
    $('rx-state').hidden = true;
    $('rx-asof').textContent = 'CMS NADAC as of ' + RX.clean(data.as_of);
    $('rx-kpi-count').textContent = data.count.toLocaleString('en-US');
    $('rx-sample-badge').hidden = !/^SAMPLE/.test(data.source);
    var note = $('rx-footer-note');
    note.textContent = $('rx-sample-badge').hidden ? footerText : 'This page is showing SAMPLE data: ' + RX.clean(data.source) + '. These are not real prices.';
    $('rx-layout').hidden = false;
    onReady();
    render();
    settleReady(true, data);                      // only now: a tool that waited gets the data the page actually drew
  }

  // ---------------------------------------------------------------------------------------------------------------
  // Search and results
  function query() { return $('rx-search').value; }

  function render() {
    if (!S.data) return;
    var v = RX.searchView(S.data.drugs, query(), S.filters);
    renderFilters(v);
    renderResults(v);
  }

  function renderFilters(v) {
    all('[data-rx-type]').forEach(function (b) {
      var on = b.getAttribute('data-rx-type') === S.filters.type;
      b.classList.toggle('is-active', on);
      b.setAttribute('aria-pressed', on ? 'true' : 'false');
    });
    all('[data-rx-unit]').forEach(function (b) {
      var on = b.getAttribute('data-rx-unit') === S.filters.unit;
      b.classList.toggle('is-active', on);
      b.setAttribute('aria-pressed', on ? 'true' : 'false');
    });
    all('[data-rx-count]').forEach(function (n) { n.textContent = String(v.counts.type[n.getAttribute('data-rx-count')]); });
    all('[data-rx-ucount]').forEach(function (n) { n.textContent = String(v.counts.unit[n.getAttribute('data-rx-ucount')]); });
    all('[data-rx-q]').forEach(function (c) {
      c.classList.toggle('is-active', query().trim().toLowerCase() === c.getAttribute('data-rx-q').toLowerCase());
    });
  }

  function message(title, text) {
    var box = el('div', { className: 'rw-rx-state' });
    RX.state(box, title, text);
    return box;
  }

  function renderResults(v) {
    var grid = $('rx-results');
    grid.textContent = '';
    if (!query().trim()) {
      $('rx-summary').textContent = '';
      grid.appendChild(message('Search a medicine', 'Type its name above. The file covers ' + S.data.count.toLocaleString('en-US') + ' medicines sold at US retail pharmacies. Have a prescription in your hand? Use "Scan a prescription" instead.'));
      return;
    }
    if (!v.matches) {
      $('rx-summary').textContent = 'No matches';
      grid.appendChild(message('No match in the NADAC file',
        'Check the spelling or try the first word only. NADAC covers drugs that retail pharmacies buy, so a drug can be missing when it is a mail-order specialty drug, is given in a hospital or clinic, or comes from a manufacturer that is not in the rebate programme.'));
      return;
    }
    if (!v.total) {
      $('rx-summary').textContent = '0 of ' + v.matches + ' matches pass the filters';
      grid.appendChild(message('Nothing passes the filters', v.matches + ' medicines match your search, but none match the filters. Use Reset to clear them.'));
      return;
    }
    $('rx-summary').textContent = v.total > v.shown.length ? 'Showing ' + v.shown.length + ' of ' + v.total + ' matches. Type more to narrow it.' : v.total + (v.total === 1 ? ' match' : ' matches');
    v.shown.forEach(function (d) { grid.appendChild(resultCard(d)); });
  }

  function resultCard(d) {
    var pct = RX.genericSavings(d);
    var kids = [
      el('div', { className: 'rw-rx-card-head' }, [
        el('span', { className: 'rw-rx-drug' }, RX.clean(d.n)),
        el('span', { className: 'rw-rx-kind rw-rx-kind--' + (d.t === 'G' ? 'g' : 'b') }, d.t)
      ]),
      el('div', { className: 'rw-rx-card-prices' }, [el('span', {}, RX.unitPrice(d.p) + ' / ' + d.u), el('span', { className: 'rw-rx-muted' }, d.otc ? 'OTC' : 'Rx')])
    ];
    if (pct) kids.push(el('div', { className: 'rw-rx-card-sub' }, 'Generic is ' + pct + '% lower'));
    var b = el('button', { type: 'button', className: 'rw-rx-card' + (d === S.drug ? ' is-selected' : ''), 'aria-pressed': d === S.drug ? 'true' : 'false' }, kids);
    b.addEventListener('click', function () { select(d); });
    return b;
  }

  // ---------------------------------------------------------------------------------------------------------------
  // The price card
  function select(d) {
    var pend = S.pendingReason && RX.scanWords(d.n).split(' ')[0] === S.pendingReason.word ? S.pendingReason : null;   // a scanned notice's reason, only for ITS medicine
    if (pend) S.pendingReason = null;
    if (d === S.drug) {
      if (pend) setReason(pend.reason);              // the reason changed: redraw the scripts and drop a rewrite made for the old one
      focusDetail();                                 // nothing else changed: a finished rewrite is kept
      return;
    }
    copyEpoch += 1;                                 // another medicine: an older Copy answer is about the old text
    cpAttempt += 1;
    var wasAssumed = S.qtyAssumed;
    S.qtyAssumed = false;   // nothing changed: keep the quantity, the scripts and any reworded message
    S.qtyAssumedNote = '';
    var from = S.drug ? S.drug.u : null;
    // a person's own number follows them to a medicine priced the same way; an amount the page made up for ANOTHER medicine does not
    S.qty = from == null || wasAssumed ? RX.unitInfo(d.u).defaultQty : RX.qtyForUnit(S.qty, from, d.u);
    S.drug = d;
    $('rx-detail').hidden = false;
    $('rx-hint').hidden = true;
    $('rx-add-note').textContent = '';
    $('rx-costplus-note').textContent = '';
    renderQtyControls();
    updateCard();
    onSelect();
    if (pend) setReason(pend.reason);
    render();
    focusDetail();
  }

  function focusDetail() {
    var title = $('rx-sel-name');
    title.setAttribute('tabindex', '-1');
    title.focus({ preventScroll: true });
    $('rx-detail').scrollIntoView({ block: 'nearest' });
  }

  function renderQtyControls() {
    var m = RX.cardModel(S.drug, S.qty, S.data.as_of);
    var box = $('rx-qty');
    box.textContent = '';
    m.presets.forEach(function (n) {
      var b = el('button', { type: 'button', className: 'rw-rx-qty-btn', 'data-qty': String(n) }, String(n));
      b.addEventListener('click', function () { setQty(n); $('rx-qty-custom').value = String(S.qty); });
      box.appendChild(b);
    });
    var input = el('input', { type: 'number', id: 'rx-qty-custom', className: 'rw-rx-qty-num', min: '1', max: String(RX.MAX_QTY), step: '1', inputmode: 'numeric', 'data-clarity-mask': 'True', 'aria-label': 'Custom quantity in ' + m.unitLabel });
    input.value = String(S.qty);
    input.addEventListener('input', function () {
      var n = RX.parseQty(input.value);
      if (n !== null) setQty(n);
    });
    input.addEventListener('change', function () {
      var n = RX.parseQty(input.value);
      if (n !== null) setQty(n);                // empty, 0, negative or text keeps the quantity that was priced
      input.value = String(S.qty);
      updateCard();                             // refreshes the "Priced for" hint after the box is corrected
    });
    box.appendChild(input);
    box.appendChild(el('span', { className: 'rw-rx-qty-hint', id: 'rx-qty-hint' }, ''));
  }

  function setQty(v, keepAssumed) {
    var before = S.qty;
    S.qty = RX.cleanQty(v, S.drug.u);
    if (!keepAssumed) S.qtyAssumed = false;                      // a person chose this number
    if (S.qty !== before) aiReset();         // the model was asked about the old quantity (rule 9)
    updateCard();
  }

  function updateCard() {
    var m = RX.cardModel(S.drug, S.qty, S.data.as_of);
    $('rx-sel-name').textContent = m.name;
    $('rx-sel-meta').textContent = m.perUnit + ' · priced per ' + m.unit;
    var info = $('rx-sel-info');
    info.textContent = '';
    [RX.KIND_TERM[m.kind], RX.UNIT_TERM[m.unit], m.otc ? 'otc' : 'rx'].forEach(function (k) { if (k) info.appendChild(termButton(k, true)); });
    $('rx-sel-kind').textContent = m.kindLabel;
    $('rx-val-wholesale').textContent = m.wholesale;
    $('rx-note-wholesale').textContent = m.qty + ' ' + m.unitLabel + ' × ' + m.perUnit + '. ' + m.asOfNote;
    $('rx-val-cash').textContent = m.fairCash;
    $('rx-callout').textContent = 'The fair cash target is a negotiating anchor, not a quote: your pharmacy sets its own price, and NADAC is an average of what pharmacies pay.';
    all('#rx-qty .rw-rx-qty-btn').forEach(function (b) { b.classList.toggle('is-active', Number(b.getAttribute('data-qty')) === m.qty); });
    var hint = $('rx-qty-hint');
    var typed = $('rx-qty-custom');
    var range = 'Whole numbers, 1 to ' + RX.MAX_QTY.toLocaleString('en-US');
    if (hint) {
      hint.textContent = S.qtyAssumed ? S.qtyAssumedNote : typed && typed.value !== '' && Number(typed.value) !== m.qty ? 'Priced for ' + m.qty + '. ' + range : range;
      hint.classList.toggle('rw-rx-assumed', S.qtyAssumed);          // an amount the page made up is shown as made up
    }
    renderSaving(m);
    dropStalePop();
  }

  function onReady() { checkAi(); checkScan(); }
  function onSelect() { denyNotes.forEach(function (n) { n.textContent = ''; }); denyNotes = []; aiReset(); renderForms(); renderTabs(); renderHandoff(); }

  // Other forms of the same medicine (T4): each in its own unit; picking one selects it and keeps a sensible quantity.
  function renderForms() {
    var v = RX.formsView(S.data.drugs, S.drug);
    var list = $('rx-forms-list');
    list.textContent = '';
    $('rx-forms').hidden = !v.total;
    v.items.forEach(function (f) {
      var b = el('button', { type: 'button' }, [
        el('span', {}, f.name),
        el('span', { className: 'rw-rx-mono' }, f.perUnit + (f.otherUnit ? ' (different unit)' : ''))
      ]);
      b.addEventListener('click', function () { select(f.drug); });
      list.appendChild(el('li', {}, b));
    });
    if (v.total > v.items.length) list.appendChild(el('li', { className: 'rw-rx-muted' }, 'Showing ' + v.items.length + ' of ' + v.total + ' forms. Search the full name to see the others.'));
  }

  // Links and the two scripts (T5). The links only get an href after RX.safeUrl accepted them (rule 5).
  function renderTabs() {
    var box = $('rx-tabs');
    var keys = Object.keys(RX.PLAYBOOKS);
    if (box.children.length !== keys.length) {          // built once; later calls only move the highlight, so a focused tab keeps focus
      box.textContent = '';
      keys.forEach(function (key) {
        var b = el('button', { type: 'button', className: 'rw-rx-tab', 'data-rx-reason': key }, RX.PLAYBOOKS[key].label);
        b.addEventListener('click', function () { setReason(key); });
        box.appendChild(b);
      });
    }
    [].forEach.call(box.children, function (b) {
      var on = b.getAttribute('data-rx-reason') === S.reason;
      b.classList.toggle('is-active', on);
      b.setAttribute('aria-pressed', on ? 'true' : 'false');
    });
  }

  function setReason(key) {
    S.reason = key;
    aiReset();
    renderTabs();
    renderHandoff();
  }

  function setLink(id, safe) {
    var a = $(id);
    a.hidden = !safe;
    if (safe) a.setAttribute('href', safe.href); else a.removeAttribute('href');
  }

  function show(id, text) {
    S.shown[id] = text;
    $(id).textContent = text;
  }

  function renderHandoff() {
    var h = RX.handoff(S.drug, S.reason, $('rx-doc-name').value);
    setLink('rx-link-goodrx', h.goodRx);
    setLink('rx-link-costplus', h.costPlus);
    show('rx-script-pharm', h.pharm);
    show('rx-script-doc', h.doc);
    show('rx-costplus-term', RX.costPlusTerm(S.drug));
    resetCopyButtons();
  }

  function resetCopyButtons() {
    all('[data-rx-copy]').forEach(function (b) {
      if (b.hasAttribute('data-rx-label')) b.textContent = b.getAttribute('data-rx-label');
    });
    $('rx-copy-status').textContent = '';
    $('rx-list-note').textContent = '';
  }

  // Is the element visible to the person: none of its ancestors (the element itself is allowed to be a hidden <pre>) is hidden.
  function onScreen(node) {
    for (var n = node.parentElement; n && n !== document.body; n = n.parentElement) if (n.hidden) return false;
    return true;
  }

  function copyFrom(btn) {
    var id = btn.getAttribute('data-rx-copy');
    var text = S.shown[id];
    var status = id === 'rx-list-text' ? $('rx-list-note') : $('rx-copy-status');
    if (!btn.hasAttribute('data-rx-label')) btn.setAttribute('data-rx-label', btn.textContent);
    var epoch = copyEpoch;
    var press = copyPress[id] = (copyPress[id] || 0) + 1;      // an older press that answers late must not overwrite the newer one's message
    RX.copyText(text, navigator.clipboard).then(function (ok) {
      if (epoch !== copyEpoch || S.shown[id] !== text || press !== copyPress[id]) return;           // another medicine, reason or message is on screen now: this answer is about the old text
      if (ok) {
        btn.textContent = 'Copied';
        status.textContent = 'Copied to the clipboard.';
        return;
      }
      var node = $(id);
      if (!onScreen(node)) { status.textContent = 'That text is no longer on screen. Press Copy again once it is.'; return; }   // never select text nobody can see
      node.hidden = false;                          // clipboard blocked: show the text, select it, so Ctrl+C / long-press works
      var range = document.createRange();
      range.selectNodeContents(node);
      var sel = window.getSelection();
      sel.removeAllRanges();
      sel.addRange(range);
      status.textContent = 'Your browser blocked copying. The text is selected: press Ctrl+C (or long-press) to copy it.';
    });
  }

  // On-device AI (T6, rule 7): off until the person asks; it only rewords the doctor message; the template is always there.
  function aiSay(text) { $('rx-ai-msg').textContent = text; }

  function checkAi() {
    var LM = window.LanguageModel;
    var tag = $('rx-ai-status');
    if (!LM || typeof LM.availability !== 'function') {
      tag.textContent = 'On-device AI: not in this browser';
      return;
    }
    LM.availability(AI_OPTS).then(function (a) {
      var text = { available: 'ready, off until you ask', downloadable: 'needs a one-time download', downloading: 'downloading' }[a];
      if (!text) { tag.textContent = 'On-device AI: not available on this device'; return; }
      tag.textContent = 'On-device AI: ' + text;
      $('rx-ai').hidden = false;
      $('rx-ai-btn').hidden = false;
    }).catch(function () { tag.textContent = 'On-device AI: not available on this device'; });
  }

  // Stop a model call that is running; whatever reply is already on screen stays.
  function aiCancel() {
    aiGen.cancel();
    if (aiCtl) aiCtl.abort();
    aiCtl = null;
    $('rx-ai-btn').disabled = false;
  }

  // Drop the reply as well (another drug or reason, a new quantity, Clear).
  function aiReset() {
    aiCancel();
    S.aiRaw = '';
    delete S.shown['rx-ai-text'];
    $('rx-ai-out').hidden = true;
    $('rx-ai-btn').disabled = false;
    aiSay('');
  }

  function showAi() {
    var text = RX.fillDoctorName(S.aiRaw, $('rx-doc-name').value);
    show('rx-ai-text', text);
    $('rx-ai-out').hidden = false;
  }

  function runAi() {
    aiCancel();                       // a failed second try must not take away the first reworded message
    var token = aiGen.next();
    var ctl = aiCtl = new AbortController();
    var drug = S.drug;
    var ask = { reason: S.reason, qty: RX.cleanQty(S.qty, drug.u), note: RX.clean($('rx-ai-note').value).slice(0, RX.AI_NOTE_MAX) };   // a snapshot: the note may change while the model works
    var prompt = RX.aiPrompt(ask.reason, drug, ask.qty, ask.note);
    $('rx-ai-btn').disabled = true;
    aiSay('Working on this computer. The first use may download the model.');
    window.LanguageModel.create({ expectedInputs: AI_OPTS.expectedInputs, expectedOutputs: AI_OPTS.expectedOutputs, signal: ctl.signal }).then(function (session) {
      return session.prompt(prompt, { signal: ctl.signal }).then(
        function (reply) { session.destroy(); return reply; },
        function (e) { session.destroy(); throw e; }
      );
    }).then(function (reply) {
      if (!aiGen.current(token)) return;
      var r = RX.aiReplyOk(reply, drug, ask);
      $('rx-ai-btn').disabled = false;
      if (!r.ok) { aiSay(r.why + ' The standard message above is unchanged.'); return; }
      S.aiRaw = r.text;
      aiSay('');
      showAi();
    }).catch(function (e) {
      if (!aiGen.current(token) || (e && e.name === 'AbortError')) return;
      $('rx-ai-btn').disabled = false;
      aiSay(RX.describeAiError(e) + ' The standard message above is unchanged.');
    });
  }

  function renderSaving(m) {
    var line = RX.savingLine(m);
    $('rx-saving').hidden = !line;
    $('rx-saving').textContent = line || '';
  }

  // ---------------------------------------------------------------------------------------------------------------
  // My list: several medicines priced together (in memory only)
  function addToList(drug, qty, assumed) {
    var r = RX.listAdd(S.list, drug, qty, { assumed: !!assumed });
    S.list = r.list;
    renderList();
    return r.result;
  }

  var listCells = [];                   // the money cells of each drawn row, and the totals, so a quantity change can update them in place
  var listTotals = null;

  function renderList() {
    var v = RX.listView(S.list);
    $('rx-list-count').textContent = String(v.count);
    var out = $('rx-list-out');
    out.textContent = '';
    listCells = [];
    listTotals = null;
    dropStalePop();
    $('rx-list-actions').hidden = !v.count;
    if (!v.count) {
      delete S.shown['rx-list-text'];
      $('rx-list-text').hidden = true;
      out.appendChild(message('Your list is empty', 'Add a medicine with "Add to my list" on its price card, or scan a prescription and add everything it lists.'));
      return;
    }
    v.rows.forEach(function (r) {
      var qty = el('input', { type: 'number', className: 'rw-rx-qty-num', min: '1', max: String(RX.MAX_QTY), step: '1', inputmode: 'numeric', 'data-clarity-mask': 'True', 'aria-label': 'Quantity of ' + r.name + ' in ' + r.unitLabel });
      qty.value = String(r.qty);
      var whole = el('div', {}, '');
      var fair = el('div', {}, '');
      var badge = el('div', { className: 'rw-rx-assumed' }, ['ASSUMED amount: not on your prescription ', termButton('assumed')]);
      badge.hidden = !r.assumed;
      listCells.push({ drug: r.drug, whole: whole, fair: fair, badge: badge });
      qty.addEventListener('change', function () {
        var n = RX.parseQty(qty.value);
        if (n !== null) S.list = RX.listSetQty(S.list, r.drug, n);
        var now = S.list.filter(function (x) { return x.drug === r.drug; })[0];
        if (now) qty.value = String(now.qty);       // empty, 0 or text keeps the quantity that was priced
        refreshList();                              // only numbers change: the focused control stays where it is
      });
      var rm = el('button', { type: 'button', className: 'rw-rx-btn rw-rx-btn--small', 'aria-label': 'Remove ' + r.name + ' from my list' }, 'Remove');
      rm.addEventListener('click', function () { S.list = RX.listRemove(S.list, r.drug); renderList(); });
      var open = el('button', { type: 'button', className: 'rw-rx-link-btn' }, 'See price and what to say');
      open.addEventListener('click', function () { showTab('price', true); select(r.drug); var cur = S.list.filter(function (x) { return x.drug === r.drug; })[0]; var asm = !!(cur ? cur.assumed : r.assumed); setQty(cur ? cur.qty : r.qty, asm); S.qtyAssumed = asm; S.qtyAssumedNote = asm ? ASSUMED_LIST_NOTE : ''; if (asm) updateCard(); var box = $('rx-qty-custom'); if (box) box.value = String(S.qty); });
      out.appendChild(el('div', { className: 'rw-rx-list-row' }, [
        el('div', {}, [el('div', { className: 'rw-rx-list-name' }, r.name), el('div', { className: 'rw-rx-qty-hint' }, r.perUnit),
          badge, open]),
        el('label', {}, [el('span', { className: 'rw-rx-qty-hint' }, 'Quantity'), qty]),
        el('div', { className: 'rw-rx-list-money' }, [el('div', { className: 'rw-rx-qty-hint' }, 'Wholesale'), whole]),
        el('div', { className: 'rw-rx-list-money' }, [el('div', { className: 'rw-rx-qty-hint' }, 'Fair cash'), fair]),
        rm
      ]));
    });
    var totalWhole = el('div', { className: 'rw-rx-cell-val' }, '');
    var totalFair = el('div', { className: 'rw-rx-cell-val' }, '');
    var assumedBox = el('div', { className: 'rw-rx-assumed' }, '');
    listTotals = { whole: totalWhole, fair: totalFair, assumed: assumedBox };
    out.appendChild(el('div', { className: 'rw-rx-list-total' }, [
      el('div', { className: 'rw-rx-cell' }, [el('div', { className: 'rw-rx-cell-lbl' }, ['Total the pharmacy pays ', termButton('wholesale')]), totalWhole]),
      el('div', { className: 'rw-rx-cell is-main' }, [el('div', { className: 'rw-rx-cell-lbl' }, ['Total fair cash target ', termButton('fair-cash')]), totalFair,
        el('div', { className: 'rw-rx-cell-note' }, 'Each medicine includes its own $' + RX.DISPENSING_FEE.toFixed(0) + ' dispensing fee.')])
    ]));
    out.appendChild(assumedBox);
    if (v.full) out.appendChild(el('p', { className: 'rw-rx-qty-hint' }, 'The list is full (' + RX.LIST_MAX + ' medicines). Remove one to add another.'));
    refreshList();
  }

  // Put the numbers of the current list into the cells that are on screen (and into the text that Copy uses).
  function refreshList() {
    var v = RX.listView(S.list);
    if (listCells.length !== v.rows.length || v.rows.some(function (r, i) { return listCells[i].drug !== r.drug; })) { renderList(); return; }
    v.rows.forEach(function (r, i) {
      if (!listCells[i]) return;
      listCells[i].whole.textContent = r.wholesale;
      listCells[i].fair.textContent = r.fairCash;
      listCells[i].badge.hidden = !r.assumed;                    // a number a person typed is no longer marked made up
    });
    if (listTotals) {
      listTotals.whole.textContent = v.wholesale;
      listTotals.fair.textContent = v.fairCash;
      listTotals.assumed.hidden = !v.assumedCount;
      listTotals.assumed.textContent = v.assumedCount ? v.assumedCount + (v.assumedCount === 1 ? ' amount is' : ' amounts are') + ' ASSUMED: the prescription did not say what its number counts, so these totals rest on a guess. Check ' + (v.assumedCount === 1 ? 'it' : 'them') + ' and change the number if it is wrong.' : '';
    }
    $('rx-list-count').textContent = String(v.count);
    show('rx-list-text', RX.listText(v, S.data ? S.data.as_of : '', S.data ? S.data.source : ''));
    resetCopyButtons();
  }

  $('rx-link-costplus').addEventListener('click', function () {
    var term = S.shown['rx-costplus-term'];
    var note = $('rx-costplus-note');
    if (!term) return;
    note.textContent = 'Opening Cost Plus. Paste "' + term + '" into their search box.';
    var mine = ++cpAttempt, drug = S.drug;
    RX.copyText(term, navigator.clipboard).then(function (ok) {
      if (mine !== cpAttempt || drug !== S.drug) return;       // a newer click, or another medicine, owns this note now
      note.textContent = ok ? 'Copied "' + term + '". On the Cost Plus page, paste it into their search box (Ctrl+V, or long-press and Paste).'
        : 'We could not copy automatically. Use "Copy again" below, then paste it into the Cost Plus search box.';
    });
  });
  $('rx-add-list').addEventListener('click', function () {
    if (!S.drug) return;
    var result = addToList(S.drug, S.qty, S.qtyAssumed);
    $('rx-add-note').textContent = result === 'full' ? 'Your list is full (' + RX.LIST_MAX + ' medicines). Remove one first.'
      : (result === 'updated' ? 'Updated the quantity on your list.' : 'Added to your list.') + ' It now has ' + S.list.length + (S.list.length === 1 ? ' medicine.' : ' medicines.') + ' See the "My list" tab.';
  });
  $('rx-list-clear').addEventListener('click', function () { S.list = []; renderList(); });

  // ---------------------------------------------------------------------------------------------------------------
  // Insurance said no: plain English (a fixed table in RX.DENIALS, no AI)
  // `forMedicine`: the medicine a scanned notice names. Its script is never written for whichever medicine happens to be open.
  function denialCards(out, r, forMedicine) {
    if (!r.matches.length) {
      out.appendChild(message('We do not recognise that message', 'Ask the pharmacist: "What exactly did the plan say, and what reject code did it return?" Then paste the code or the words here.'));
      return;
    }
    r.matches.forEach(function (m) {
      var title = el('h3', {}, m.title);
      if (m.term) title.appendChild(termButton(m.term));
      var card = el('div', { className: 'rw-rx-deny-card' }, [
        title,
        el('p', {}, m.plain),
        el('div', { className: 'rw-rx-deny-lbl' }, 'What to ask'),
        el('ul', {}, m.ask.map(function (a) { return el('li', {}, a); }))
      ]);
      if (m.reason) {
        var note = el('p', { className: 'rw-rx-qty-hint' }, '');
        var b = el('button', { type: 'button', className: 'rw-rx-btn rw-rx-btn--small' }, forMedicine ? 'Find this medicine, then show the script' : 'Show the script for this');
        b.addEventListener('click', function () {
          if (forMedicine) {
            S.pendingReason = { reason: m.reason, word: RX.scanWords(forMedicine).split(' ')[0] };      // applied when that medicine is picked, never to another one
            goSearch(forMedicine);
            note.textContent = 'Pick the row for ' + forMedicine + ' on the "Price a medicine" tab. The script will use this reason.';
            denyNotes.push(note);
            return;
          }
          if (!S.drug) {
            S.reason = m.reason;
            note.textContent = 'Pick a medicine first (on the "Price a medicine" tab). The script will use this reason.';
            denyNotes.push(note);
            return;
          }
          setReason(m.reason);
          showTab('price', true);
          $('rx-tabs').scrollIntoView({ block: 'center' });
        });
        card.appendChild(b);
        card.appendChild(note);
      }
      out.appendChild(card);
    });
  }

  function renderDenial() {
    var out = $('rx-deny-out');
    var r = RX.explainDenial($('rx-deny-text').value);
    out.textContent = '';
    dropStalePop();
    denyNotes = [];                    // the cards are rebuilt, so their old notes are gone
    if (r.empty) return;
    denialCards(out, r);
  }

  // One group per rejected medicine found on a notice: the medicine, what the notice said, and the explanation of it.
  function skippedNote(unreadable, over, what) {
    var parts = [];
    if (unreadable) parts.push(unreadable + (unreadable === 1 ? ' line' : ' lines') + ' in the photo could not be read (no ' + what + ')');
    if (over) parts.push(over + (over === 1 ? ' more line was' : ' more lines were') + ' left out: at most ' + RX.SCAN_ITEMS_MAX + ' are read at a time');
    return parts.length ? el('div', { className: 'rw-rx-callout' }, parts.join('. ') + '. Check the photo against what is listed here.') : document.createTextNode('');
  }

  function renderDenialItems(items, demo, skipped, over) {
    var out = $('rx-deny-scan-out');
    out.textContent = '';
    dropStalePop();
    denyNotes = [];
    out.appendChild(el('p', {}, [el('strong', {}, demo ? 'Sample answer: ' : 'Read from your photo (check it): '),
      items.length + (items.length === 1 ? ' rejected medicine.' : ' rejected medicines.')]));
    if (demo) out.appendChild(el('p', { className: 'rw-rx-muted' }, 'This is the answer printed on the sample, not read by AI (the on-device model is not available or did not run).'));
    out.appendChild(skippedNote(skipped, over, 'message'));
    items.forEach(function (it, i) {
      var group = el('div', { className: 'rw-rx-item' }, [
        el('h3', {}, (i + 1) + '. ' + (it.medicine || 'Rejected claim')),
        el('p', { className: 'rw-rx-item-said' }, 'The notice says: "' + it.message + '"')
      ]);
      if (it.medicine) {
        var find = el('button', { type: 'button', className: 'rw-rx-btn rw-rx-btn--small' }, 'Look this medicine up');
        find.addEventListener('click', function () { goSearch(it.medicine); });
        group.appendChild(find);
      }
      var cards = el('div', { className: 'rw-rx-deny-out' });
      denialCards(cards, RX.explainDenial(it.message), it.medicine);
      group.appendChild(cards);
      out.appendChild(group);
    });
  }

  function goSearch(text) {
    S.filters = { type: 'all', unit: 'all' };       // an old filter must not hide the medicine that was asked for
    $('rx-search').value = RX.scanWords(text.split(/\s+/)[0] || text);
    showTab('price', true);
    render();
    $('rx-search').focus();
  }

  // ---------------------------------------------------------------------------------------------------------------
  // Scan a photo (rule 7: on-device model, photo never leaves the device, the person confirms what was read)
  function say(kind, text) {
    var out = $(KINDS[kind].out);
    out.textContent = '';
    dropStalePop();
    out.appendChild(el('p', {}, text));
  }

  function checkScan() {
    var LM = window.LanguageModel;
    var tag = $('rx-scan-status');
    var no = 'Scanning needs Chrome with built-in AI. You can type instead.';
    if (!LM || typeof LM.availability !== 'function') { tag.textContent = no; return; }
    LM.availability(SCAN_OPTS).then(function (a) {
      var text = { available: 'ready, off until you ask', downloadable: 'needs a one-time download', downloading: 'downloading' }[a];
      scanReady = !!text;
      tag.textContent = text ? 'Scanning: ' + text : no;
    }).catch(function () { tag.textContent = no; });
  }

  function fileError(text) { var e = new Error(text); e.name = 'ScanFileError'; return e; }

  function fileBitmap(file) {
    if (!file || !/^image\//.test(file.type)) return Promise.reject(fileError('That file is not a picture. Choose a photo.'));
    if (file.size > MAX_PHOTO_BYTES) return Promise.reject(fileError('That photo is larger than 10 MB. Choose a smaller one.'));
    return createImageBitmap(file).catch(function () { throw fileError('That picture format cannot be read. Try a JPG or PNG.'); });
  }

  function sampleBitmap(path) {
    return new Promise(function (resolve, reject) {
      var img = new Image();
      img.onload = function () {
        var canvas = document.createElement('canvas');
        canvas.width = img.naturalWidth || 800;
        canvas.height = img.naturalHeight || 1000;
        canvas.getContext('2d').drawImage(img, 0, 0, canvas.width, canvas.height);
        createImageBitmap(canvas).then(resolve, reject);
      };
      img.onerror = function () { reject(fileError('The sample picture could not be loaded.')); };
      img.src = path;
    });
  }

  function readWithModel(kind, bitmap, ctl) {
    var k = KINDS[kind];
    var content = [{ type: 'text', value: k.prompt() }, { type: 'image', value: bitmap }];
    return window.LanguageModel.create({ expectedInputs: SCAN_OPTS.expectedInputs, expectedOutputs: SCAN_OPTS.expectedOutputs, signal: ctl.signal }).then(function (session) {
      return session.prompt([{ role: 'user', content: content }], { responseConstraint: k.schema, signal: ctl.signal }).then(
        function (reply) { session.destroy(); return reply; },
        function (e) { session.destroy(); throw e; }
      );
    }).then(function (reply) { bitmap.close(); return reply; }, function (e) { bitmap.close(); throw e; });
  }

  function scanCancel(kind) {
    scanGen[kind].cancel();
    if (scanCtl[kind]) scanCtl[kind].abort();
    scanCtl[kind] = null;
  }

  function scanClearKind(kind) { scanCancel(kind); sampleRun[kind] = false; $(KINDS[kind].out).textContent = ''; }

  function scanClear() { scanClearKind('rx'); scanClearKind('deny'); }

  function runScan(kind, source) {
    var k = KINDS[kind];
    scanCancel(kind);
    if (kind === 'rx' && !S.data) { say(kind, 'The price file is not loaded yet. Wait for it, or press Try again above.'); return; }
    scanClearKind(kind);                             // only this kind: a scan of the other kind keeps running and keeps its results
    var token = scanGen[kind].next();
    var ctl = scanCtl[kind] = new AbortController();
    var sample = source === 'sample';
    sampleRun[kind] = sample;
    var printed = function () { return { demo: true, parsed: k.parse(k.sample) }; };     // the answer printed on the built-in sample picture
    say(kind, sample && !scanReady ? 'Loading the sample.' : 'Reading the ' + k.what + ' on this device. The first use may download the model.');
    (sample ? sampleBitmap(k.samplePath()) : fileBitmap(source)).then(function (bitmap) {
      if (sample && !scanReady) { bitmap.close(); return printed(); }
      return readWithModel(kind, bitmap, ctl).then(function (raw) { return { demo: false, parsed: k.parse(raw) }; });
    }).then(function (r) {
      return sample && !r.demo && !r.parsed.ok ? printed() : r;                           // the model answered with nothing usable: the sample still works
    }).catch(function (e) {
      if (sample && !(e && e.name === 'AbortError') && scanGen[kind].current(token)) return printed();   // the picture or the model failed: so does not the sample
      throw e;
    }).then(function (r) {
      if (!scanGen[kind].current(token)) return;
      if (!r.parsed.ok) { say(kind, r.parsed.why + ' Try a clearer, straight-on photo, or type it instead.'); return; }
      if (kind === 'rx') renderScanItems(r.parsed.items, r.demo, r.parsed.skipped, r.parsed.overLimit); else renderDenialItems(r.parsed.items, r.demo, r.parsed.skipped, r.parsed.overLimit);
    }).catch(function (e) {
      if (!scanGen[kind].current(token) || (e && e.name === 'AbortError')) return;
      var why = e && e.name === 'ScanFileError' ? e.message : e && e.name === 'NotAllowedError' ? 'Chrome needs a fresh click to start the model. Press the scan button again.' : RX.describeAiError(e);
      say(kind, why + ' You can still type it instead.');
    });
  }

  // One card per medicine on the prescription: what was read, a list of matching medicines to choose from, and what to do with it.
  function renderScanItems(items, demo, skipped, over) {
    var out = $('rx-scan-out');
    out.textContent = '';
    dropStalePop();
    out.appendChild(el('p', {}, [el('strong', {}, demo ? 'Sample answer: ' : 'Read from your photo (check it): '),
      items.length + (items.length === 1 ? ' medicine.' : ' medicines.')]));
    if (demo) out.appendChild(el('p', { className: 'rw-rx-muted' }, 'This is the answer printed on the sample, not read by AI (the on-device model is not available or did not run). In Chrome with built-in AI, the model reads the picture.'));
    out.appendChild(skippedNote(skipped, over, 'medicine name'));
    var addAllNote = el('p', { className: 'rw-rx-copy-status' }, '');
    var adders = [];
    items.forEach(function (scan, i) { out.appendChild(scanItemCard(scan, i, adders, addAllNote)); });
    if (items.length > 1) {
      var addAll = el('button', { type: 'button', className: 'rw-rx-btn rw-rx-btn--primary' }, 'Add everything I can to my list');
      addAll.addEventListener('click', function () {
        var added = 0, updated = 0, skipped = 0, full = 0;
        adders.forEach(function (add) { var r = add(); if (r === 'added') added += 1; else if (r === 'updated') updated += 1; else if (r === 'full') full += 1; else skipped += 1; });
        addAllNote.textContent = 'Added ' + added + (added === 1 ? ' medicine' : ' medicines') + ' to your list.' +
          (updated ? ' Updated ' + updated + ' already on it (the later quantity replaced the earlier one).' : '') +
          (full ? ' ' + full + ' did not fit: the list is full (' + RX.LIST_MAX + ' medicines).' : '') +
          (skipped ? ' ' + skipped + (skipped === 1 ? ' needs' : ' need') + ' a quantity from you or a matching medicine: open ' + (skipped === 1 ? 'it' : 'them') + ' below.' : '') + ' See the "My list" tab.';
      });
      out.insertBefore(addAll, out.querySelector('.rw-rx-item'));
      out.insertBefore(addAllNote, addAll.nextSibling);
    }
  }

  function scanItemCard(scan, i, adders, allNote) {
    var m = RX.matchScan(S.data.drugs, scan);
    var said = [scan.drug, scan.strength, scan.form].filter(Boolean).join(' ');
    var line = el('p', { className: 'rw-rx-item-said' }, [
      el('span', {}, (scan.quantity ? 'Quantity ' + scan.quantity + (scan.quantityUnit ? ' ' + scan.quantityUnit : '') : 'No quantity found') + (scan.days ? ' · ' + scan.days + ' days' : '') + (scan.directions ? ' · ' + scan.directions : '')),
      ' ', termButton('disp'), termButton('sig')
    ]);
    var card = el('div', { className: 'rw-rx-item' }, [el('h3', {}, (i + 1) + '. ' + said), line]);
    if (!m.matches.length) {
      card.appendChild(el('p', {}, 'Nothing in the NADAC file matches "' + m.query + '". Try the generic name, or the first word, in the "Price a medicine" tab.'));
      adders.push(function () { return 'ask'; });                   // counted as "needs attention" in the bulk summary
      return card;
    }
    // The person picks the matching medicine before anything is priced (rule 7), even when only one row fits: every card starts on a prompt
    // and nothing is priced or added until a choice is made.
    var needChoice = true;
    card.appendChild(el('p', { className: 'rw-rx-qty-hint' }, m.matches.length === 1 && m.exact ? 'One medicine matches. Confirm it:' : m.exact ? 'Several medicines match. Pick the right one:' : 'No exact strength or form match. These share the name, so pick the right one:'));
    var options = m.matches.map(function (d, j) { return el('option', { value: String(j) }, RX.clean(d.n) + ' (' + RX.unitPrice(d.p) + ' / ' + d.u + ')'); });
    if (needChoice) options.unshift(el('option', { value: '' }, 'Choose the matching medicine...'));
    var selectBox = el('select', { className: 'rw-rx-input', 'data-clarity-mask': 'True', 'aria-label': 'Matching medicine for ' + said }, options);
    selectBox.value = needChoice ? '' : '0';
    card.appendChild(selectBox);
    function chosen() { return selectBox.value === '' ? null : m.matches[Number(selectBox.value)]; }

    // The price, right here: the quantity comes from the prescription when it fits the price unit, otherwise the person types it in this box.
    var qtyBox = el('input', { type: 'number', className: 'rw-rx-qty-num', min: '1', max: String(RX.MAX_QTY), step: '1', inputmode: 'numeric', 'data-clarity-mask': 'True', 'aria-label': 'Quantity for ' + said });
    var assumedNow = false;                          // the number in the box was made up by the page (no unit on the prescription)
    var assumedNote = '';
    var qtyLabel = el('span', { className: 'rw-rx-qty-hint' }, '');
    var price = el('div', { className: 'rw-rx-item-price', 'aria-live': 'polite' });
    var note = el('p', { className: 'rw-rx-copy-status' }, '');
    function qtyNow() { return RX.parseQty(qtyBox.value); }
    function drawPrice() {
      var d = chosen(), q = qtyNow();
      price.textContent = '';
      if (!d) {
        qtyLabel.textContent = 'Quantity:';
        price.appendChild(el('p', { className: 'rw-rx-qty-hint' }, 'Pick the matching medicine above to see its price.'));
        return;
      }
      qtyLabel.textContent = 'Quantity in ' + RX.unitInfo(d.u).label + ':';
      if (!q) {
        price.appendChild(el('p', { className: 'rw-rx-qty-hint' }, 'Type the quantity to see the price. ' + RX.unitPrice(d.p) + ' / ' + d.u + ' (CMS NADAC as of ' + RX.clean(S.data.as_of) + ').'));
        return;
      }
      var cm = RX.cardModel(d, q, S.data.as_of);
      if (assumedNow) price.appendChild(el('div', { className: 'rw-rx-assumed' }, [el('strong', {}, 'ASSUMED amount. '), 'The price below uses ' + cm.qty + ' ' + cm.unitLabel + ', which we guessed because the prescription gave no unit. ', termButton('assumed')]));
      price.appendChild(el('div', { className: 'rw-rx-calc' }, [
        el('div', { className: 'rw-rx-cell' }, [el('div', { className: 'rw-rx-cell-lbl' }, ['The pharmacy pays ', termButton('wholesale')]), el('div', { className: 'rw-rx-cell-val' }, cm.wholesale)]),
        el('div', { className: 'rw-rx-cell is-main' }, [el('div', { className: 'rw-rx-cell-lbl' }, ['Fair cash target ', termButton('fair-cash')]), el('div', { className: 'rw-rx-cell-val' }, cm.fairCash)])
      ]));
      price.appendChild(el('p', { className: 'rw-rx-qty-hint' }, cm.qty + ' ' + cm.unitLabel + ' × ' + cm.perUnit + '. ' + cm.asOfNote));
      var saving = RX.savingLine(cm);
      if (saving) price.appendChild(el('div', { className: 'rw-rx-callout rw-rx-callout--saving' }, saving));
    }
    function useScanQuantity() {                    // after a new pick: the prescription's quantity if it fits this medicine, else empty and say why
      if (!chosen()) { assumedNow = false; qtyBox.value = ''; note.textContent = ''; drawPrice(); return; }
      var t = RX.scanQuantity(chosen(), scan);
      assumedNow = !!(t.qty && t.assumed);
      assumedNote = assumedNow ? t.note : '';
      qtyBox.value = t.qty ? String(t.qty) : '';
      note.textContent = t.qty && !assumedNow ? '' : t.note;      // an assumed amount keeps its explanation on screen
      note.className = assumedNow ? 'rw-rx-assumed' : 'rw-rx-copy-status';
      drawPrice();
    }
    selectBox.addEventListener('change', useScanQuantity);
    qtyBox.addEventListener('input', function () { assumedNow = false; note.className = 'rw-rx-copy-status'; note.textContent = ''; drawPrice(); });   // a person typed it: no longer assumed
    var qtyRow = el('label', { className: 'rw-rx-item-qty' }, [qtyLabel, qtyBox]);
    card.appendChild(qtyRow);
    card.appendChild(price);

    var actions = el('div', { className: 'rw-rx-item-actions' });
    var add = el('button', { type: 'button', className: 'rw-rx-btn rw-rx-btn--small' }, 'Add to my list');
    var open = el('button', { type: 'button', className: 'rw-rx-btn rw-rx-btn--small' }, 'What to say at the pharmacy');
    function tryAdd() {
      if (!chosen()) { note.textContent = 'Pick the matching medicine first.'; return 'ask'; }
      var q = qtyNow();
      if (!q) { note.textContent = 'Type the quantity first.'; return 'ask'; }
      var result = addToList(chosen(), q, assumedNow);
      note.className = assumedNow ? 'rw-rx-assumed' : 'rw-rx-copy-status';
      note.textContent = result === 'full' ? 'Your list is full (' + RX.LIST_MAX + ' medicines).' : (result === 'updated' ? 'Updated on your list (this quantity replaced the earlier one).' : 'Added to your list.') + (assumedNow ? ' It is marked ASSUMED there too.' : '');
      return result;
    }
    add.addEventListener('click', tryAdd);
    open.addEventListener('click', function () {
      if (!chosen()) { note.textContent = 'Pick the matching medicine first.'; return; }
      if (!qtyNow()) { note.textContent = 'Type the quantity first: the price card uses it.'; return; }   // never open a card with a default or an old quantity
      selectWith(chosen(), { qty: qtyNow(), note: assumedNow ? assumedNote : '', assumed: assumedNow });
    });
    actions.appendChild(add);
    actions.appendChild(open);
    card.appendChild(actions);
    card.appendChild(note);
    adders.push(function () { return tryAdd(); });
    useScanQuantity();
    return card;
  }

  // Select a medicine and price the quantity the doctor wrote when it is a plain count (RX.scanQuantity); otherwise say what to set.
  function selectWith(d, q) {
    showTab('price', true);
    select(d);
    if (q.qty) {
      setQty(q.qty, true);
      var box = $('rx-qty-custom');
      if (box) box.value = String(S.qty);
    }
    S.qtyAssumed = !!(q.qty && q.assumed);
    S.qtyAssumedNote = S.qtyAssumed ? q.note : '';
    var hint = $('rx-qty-hint');
    if (S.qtyAssumed) updateCard();
    else if (hint && q.note) hint.textContent = q.note;
  }

  // ---------------------------------------------------------------------------------------------------------------
  // Controls
  function clearAll() {
    copyEpoch += 1;                                 // a Copy still waiting for the clipboard is about text that is going away
    ['rx-script-pharm', 'rx-script-doc', 'rx-ai-text', 'rx-costplus-term'].forEach(function (id) { delete S.shown[id]; });
    $('rx-copy-status').textContent = '';
    $('rx-search').value = '';
    $('rx-doc-name').value = '';
    $('rx-ai-note').value = '';
    $('rx-deny-text').value = '';
    renderDenial();
    scanClear();
    S.reason = RX.DEFAULT_REASON;
    S.pendingReason = null;
    S.drug = null;
    $('rx-detail').hidden = true;
    $('rx-hint').hidden = false;
    aiReset();
    if (!S.data) load(); else render();     // while nothing is loaded, Clear starts a fresh load and drops the old one (rule 8)
    $('rx-search').focus();
  }

  function resetAll() {
    S.filters = { type: 'all', unit: 'all' };
    clearAll();
  }

  $('rx-doc-name').addEventListener('input', function () { if (S.drug) { renderHandoff(); if (S.aiRaw) showAi(); } });
  $('rx-ai-btn').addEventListener('click', runAi);
  $('rx-ai-note').addEventListener('input', aiReset);        // the reworded text may mention the old note: drop it, keep the standard message
  $('rx-ai-reset').addEventListener('click', function () { aiReset(); $('rx-ai-btn').focus(); });
  all('[data-rx-copy]').forEach(function (b) {
    b.addEventListener('click', function () { copyFrom(b); });
    b.addEventListener('blur', function () { if (b.hasAttribute('data-rx-label')) b.textContent = b.getAttribute('data-rx-label'); });
  });
  $('rx-deny-text').addEventListener('input', renderDenial);
  RX.DENIAL_EXAMPLES.forEach(function (ex) {
    var b = el('button', { type: 'button', className: 'rw-rx-chip' }, ex.label);
    b.addEventListener('click', function () { $('rx-deny-text').value = ex.text; renderDenial(); });
    $('rx-deny-chips').appendChild(b);
  });

  function wireScan(kind, buttonId, fileId, sampleId) {
    $(buttonId).addEventListener('click', function () {
      if (kind === 'rx' && !S.data) { say(kind, 'The price file is not loaded yet. Wait for it, or press Try again above.'); return; }
      if (!scanReady) { say(kind, 'Reading a photo needs Chrome with its built-in AI model, which is not available here. Type it instead' + (S.demo ? ', or press the sample button to see how it works.' : '.')); return; }
      $(fileId).click();
    });
    $(fileId).addEventListener('change', function () {
      var file = $(fileId).files && $(fileId).files[0];
      $(fileId).value = '';
      if (file) runScan(kind, file);
    });
    $(sampleId).addEventListener('click', function () { runScan(kind, 'sample'); });
  }
  wireScan('rx', 'rx-scan-btn', 'rx-scan-file', 'rx-scan-sample');
  wireScan('deny', 'rx-deny-btn', 'rx-deny-file', 'rx-deny-sample');

  $('rx-search').addEventListener('input', render);
  $('rx-clear').addEventListener('click', clearAll);
  $('rx-reset').addEventListener('click', resetAll);
  all('[data-rx-type]').forEach(function (b) {
    b.addEventListener('click', function () { S.filters.type = b.getAttribute('data-rx-type'); render(); });
  });
  all('[data-rx-unit]').forEach(function (b) {
    b.addEventListener('click', function () { S.filters.unit = b.getAttribute('data-rx-unit'); render(); });
  });
  all('[data-rx-q]').forEach(function (c) {
    c.addEventListener('click', function () { $('rx-search').value = c.getAttribute('data-rx-q'); render(); $('rx-search').focus(); });
  });

  window.RxAgentHost = {
    whenReady: function () { return S.data ? Promise.resolve(S.data) : dataReady; },
    getList: function () { return S.list; },
    getSelected: function () { return S.drug ? { drug: S.drug, qty: S.qty, assumed: S.qtyAssumed, note: S.qtyAssumedNote } : null; },        // the medicine open on the price card, for "price this one"
    getSearchText: function () { return $('rx-search').value; },
    getState: function () { return { tab: S.tab, demo: S.demo, selected: S.drug ? RX.clean(S.drug.n) : null, quantity: S.drug ? S.qty : null, search_text: RX.clean($('rx-search').value), list_count: S.list.length }; },
    setList: function (list) { S.list = list; renderList(); },
    showTab: function (id) { showTab(id, true); },
    showMedicine: function (drug, qty) {
      showTab('price', true);
      select(drug);
      if (qty) { setQty(qty); var box = $('rx-qty-custom'); if (box) box.value = String(S.qty); }
    }
  };

  all('[data-rx-formula]').forEach(function (n) {      // the words of the formula are printed from the constants the prices use
    n.textContent = n.getAttribute('data-rx-formula') === 'short' ? RX.FORMULA_SHORT : 'Wholesale ' + RX.FORMULA_SHORT + ' dispensing margin';
  });
  applyAddress();
  renderList();
  load();
})();
