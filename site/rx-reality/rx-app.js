/* RxReality page controller: wires the DOM to the tested helpers in rx.js. No price, ranking or script text is worked out here:
   it asks RX (rules 1, 9 and 10). Every string that comes from the data file or from a person is written with textContent / RX.el
   (rule 5). Nothing a person types is stored or sent (rule 6). */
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

  var S = {
    data: null,                       // the validated drugs.json
    filters: { type: 'all', unit: 'all' },
    drug: null,                       // the selected row of S.data.drugs
    qty: 0,
    reason: RX.DEFAULT_REASON,
    aiRaw: '',                        // the model's answer with [NAME] still in it, so the doctor's name can change after
    shown: {}                         // what is on screen per text box: Copy reads THIS, not a second copy (rule 9)
  };
  var loadGen = RX.generation();      // a newer load or Clear makes an older answer stale (rule 8)
  var loadCtl = null;
  var footerNode = document.getElementById('rx-footer-note');
  var footerText = footerNode ? footerNode.textContent : '';   // as written in index.html, kept so a later load can put it back
  var aiGen = RX.generation();        // a newer ask, another drug or reason, or Clear makes an older model answer stale (rule 8)
  var aiCtl = null;
  var AI_OPTS = { expectedInputs: [{ type: 'text', languages: ['en'] }], expectedOutputs: [{ type: 'text', languages: ['en'] }] };

  // ---------------------------------------------------------------------------------------------------------------
  // Loading
  function load() {
    if (loadCtl) loadCtl.abort();
    var ctl = loadCtl = new AbortController();
    var token = loadGen.next();
    $('rx-layout').hidden = true;
    RX.state($('rx-state'), 'Loading prices', 'Reading the weekly CMS NADAC file.');
    RX.loadDrugs(ctl.signal).then(function (data) {
      if (!loadGen.current(token)) return;
      try { ready(data); } catch (e) {
        S.data = null;
        $('rx-layout').hidden = true;
        RX.state($('rx-state'), 'The page hit a problem', 'The price file loaded, but the page could not draw it. Reloading usually fixes this.', { label: 'Try again', run: load });
      }
    }, function (e) {
      if (!loadGen.current(token) || (e && e.name === 'AbortError')) return;
      S.data = null;
      $('rx-asof').textContent = 'Price file not available';
      var m = RX.describeLoadError(e, navigator.onLine);
      RX.state($('rx-state'), m.title, m.text, { label: 'Try again', run: load });
    });
  }

  function ready(data) {
    aiReset();                                    // an old model call must not draw over the new file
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
    [].forEach.call(document.querySelectorAll('[data-rx-type]'), function (b) {
      var on = b.getAttribute('data-rx-type') === S.filters.type;
      b.classList.toggle('is-active', on);
      b.setAttribute('aria-pressed', on ? 'true' : 'false');
    });
    [].forEach.call(document.querySelectorAll('[data-rx-unit]'), function (b) {
      var on = b.getAttribute('data-rx-unit') === S.filters.unit;
      b.classList.toggle('is-active', on);
      b.setAttribute('aria-pressed', on ? 'true' : 'false');
    });
    [].forEach.call(document.querySelectorAll('[data-rx-count]'), function (n) { n.textContent = String(v.counts.type[n.getAttribute('data-rx-count')]); });
    [].forEach.call(document.querySelectorAll('[data-rx-ucount]'), function (n) { n.textContent = String(v.counts.unit[n.getAttribute('data-rx-ucount')]); });
    [].forEach.call(document.querySelectorAll('[data-rx-q]'), function (c) {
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
      grid.appendChild(message('Search a medicine', 'Type a name above, or use one of the quick tries. The file covers ' + S.data.count.toLocaleString('en-US') + ' medicines sold at US retail pharmacies.'));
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
    if (d === S.drug) { focusDetail(); return; }   // nothing changed: keep the quantity, the scripts and any reworded message
    var from = S.drug ? S.drug.u : null;
    S.qty = from == null ? RX.unitInfo(d.u).defaultQty : RX.qtyForUnit(S.qty, from, d.u);
    S.drug = d;
    $('rx-detail').hidden = false;
    $('rx-hint').hidden = true;
    renderQtyControls();
    updateCard();
    onSelect();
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

  function setQty(v) {
    var before = S.qty;
    S.qty = RX.cleanQty(v, S.drug.u);
    if (S.qty !== before) aiReset();         // the model was asked about the old quantity (rule 9)
    updateCard();
  }

  function updateCard() {
    var m = RX.cardModel(S.drug, S.qty, S.data.as_of);
    $('rx-sel-name').textContent = m.name;
    $('rx-sel-meta').textContent = m.perUnit + ' · ' + (m.otc ? 'over the counter' : 'prescription') + ' · priced per ' + m.unit;
    $('rx-sel-kind').textContent = m.kindLabel;
    $('rx-val-wholesale').textContent = m.wholesale;
    $('rx-note-wholesale').textContent = m.qty + ' ' + m.unitLabel + ' × ' + m.perUnit + '. ' + m.asOfNote;
    $('rx-val-cash').textContent = m.fairCash;
    $('rx-callout').textContent = 'The fair cash target is a negotiating anchor, not a quote: your pharmacy sets its own price, and NADAC is an average of what pharmacies pay.';
    [].forEach.call($('rx-qty').querySelectorAll('.rw-rx-qty-btn'), function (b) { b.classList.toggle('is-active', Number(b.getAttribute('data-qty')) === m.qty); });
    var hint = $('rx-qty-hint');
    var typed = $('rx-qty-custom');
    var range = 'Whole numbers, 1 to ' + RX.MAX_QTY.toLocaleString('en-US');
    if (hint) hint.textContent = typed && typed.value !== '' && Number(typed.value) !== m.qty ? 'Priced for ' + m.qty + '. ' + range : range;
    onCard(m);
  }

  // Hooks the later tickets fill in (other forms, scripts, links, on-device AI).
  function onReady() { checkAi(); }
  function onSelect() { aiReset(); renderForms(); renderTabs(); renderHandoff(); }
  function onCard(m) { renderSaving(m); }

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
        b.addEventListener('click', function () { S.reason = key; aiReset(); renderTabs(); renderHandoff(); });
        box.appendChild(b);
      });
    }
    [].forEach.call(box.children, function (b) {
      var on = b.getAttribute('data-rx-reason') === S.reason;
      b.classList.toggle('is-active', on);
      b.setAttribute('aria-pressed', on ? 'true' : 'false');
    });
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
    resetCopyButtons();
  }

  function resetCopyButtons() {
    [].forEach.call(document.querySelectorAll('[data-rx-copy]'), function (b) {
      if (b.hasAttribute('data-rx-label')) b.textContent = b.getAttribute('data-rx-label');
    });
    $('rx-copy-status').textContent = '';
  }

  function copyFrom(btn) {
    var id = btn.getAttribute('data-rx-copy');
    var text = S.shown[id];
    if (!btn.hasAttribute('data-rx-label')) btn.setAttribute('data-rx-label', btn.textContent);
    RX.copyText(text, navigator.clipboard).then(function (ok) {
      if (ok) {
        btn.textContent = 'Copied';
        $('rx-copy-status').textContent = 'Copied to the clipboard.';
        return;
      }
      var range = document.createRange();         // clipboard blocked: select the text so Ctrl+C / long-press works
      range.selectNodeContents($(id));
      var sel = window.getSelection();
      sel.removeAllRanges();
      sel.addRange(range);
      $('rx-copy-status').textContent = 'Your browser blocked copying. The text is selected: press Ctrl+C (or long-press) to copy it.';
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
    var prompt = RX.aiPrompt(S.reason, drug, S.qty, $('rx-ai-note').value);
    $('rx-ai-btn').disabled = true;
    aiSay('Working on this computer. The first use may download the model.');
    window.LanguageModel.create({ expectedInputs: AI_OPTS.expectedInputs, expectedOutputs: AI_OPTS.expectedOutputs, signal: ctl.signal }).then(function (session) {
      return session.prompt(prompt, { signal: ctl.signal }).then(
        function (reply) { session.destroy(); return reply; },
        function (e) { session.destroy(); throw e; }
      );
    }).then(function (reply) {
      if (!aiGen.current(token)) return;
      var r = RX.aiReplyOk(reply, drug);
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
  // Controls
  function clearAll() {
    $('rx-search').value = '';
    $('rx-doc-name').value = '';
    $('rx-ai-note').value = '';
    S.reason = RX.DEFAULT_REASON;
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
  $('rx-ai-reset').addEventListener('click', function () { aiReset(); $('rx-ai-btn').focus(); });
  [].forEach.call(document.querySelectorAll('[data-rx-copy]'), function (b) {
    b.addEventListener('click', function () { copyFrom(b); });
    b.addEventListener('blur', function () { if (b.hasAttribute('data-rx-label')) b.textContent = b.getAttribute('data-rx-label'); });
  });
  $('rx-search').addEventListener('input', render);
  $('rx-clear').addEventListener('click', clearAll);
  $('rx-reset').addEventListener('click', resetAll);
  [].forEach.call(document.querySelectorAll('[data-rx-type]'), function (b) {
    b.addEventListener('click', function () { S.filters.type = b.getAttribute('data-rx-type'); render(); });
  });
  [].forEach.call(document.querySelectorAll('[data-rx-unit]'), function (b) {
    b.addEventListener('click', function () { S.filters.unit = b.getAttribute('data-rx-unit'); render(); });
  });
  [].forEach.call(document.querySelectorAll('[data-rx-q]'), function (c) {
    c.addEventListener('click', function () { $('rx-search').value = c.getAttribute('data-rx-q'); render(); $('rx-search').focus(); });
  });

  load();
})();
