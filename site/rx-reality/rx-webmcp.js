/* RxReality tools for the visitor's own agent (WebMCP). Loaded in <head>, after rx.js and BEFORE ../includes/rw-nav.js, because the site's nav script
   reads window.RW_PAGE_TOOLS once when it registers its own tools with document.modelContext. The tools are defined in rx.js (RX.agentTools, tested in
   Node); rx-app.js fills in window.RxAgentHost (the page's data, My list and display), so a tool called before the page has loaded waits for the data.
   Nothing here fetches, stores or sends anything. Documented in docs/webmcp.md. */
(function () {
  'use strict';
  var RX = window.RX;
  if (!RX || typeof RX.agentTools !== 'function') return;     // an old cached rx.js: no tools, and the page still works

  window.RxAgentHost = window.RxAgentHost || null;
  var tools = RX.agentTools(function () { return window.RxAgentHost; });

  // 1. Declared for the site's nav script, which registers them next to its own shell tools (search_rawweights, get_navigation ...).
  window.RW_PAGE_TOOLS = (Array.isArray(window.RW_PAGE_TOOLS) ? window.RW_PAGE_TOOLS : []).concat(tools);

  // 2. A plain call for agents that drive the page without modelContext (Playwright, a bookmarklet, a test): window.RxReality.call('rx_price', {...}).
  var byName = {};
  tools.forEach(function (t) { byName[t.name] = t; });
  window.RxReality = {
    version: 1,
    tools: RX.agentManifest(),
    call: function (name, args) {
      if (!Object.prototype.hasOwnProperty.call(byName, name)) return Promise.resolve({ error: 'Unknown tool: ' + String(name).slice(0, 60), tools: RX.AGENT_TOOL_NAMES });
      return new Promise(function (resolve) { resolve(byName[name].execute(args || {})); });   // a throw inside is a rejection, never an exception out of call()
    }
  };

  // 3. If the site's nav script did NOT register the tools (a page without it, or an older nav), register them here. When the nav script ran it already
  //    registered window.RW_PAGE_TOOLS, so registering again would only collide with itself: a duplicate and a real failure (an invalid name or
  //    schema) are both rejected with InvalidStateError and cannot be told apart. So no second attempt is made, and every rejection of THIS
  //    attempt is a real one and is reported.
  function warn(name, e) {
    if (window.console && console.warn) console.warn('RxReality: the tool ' + name + ' could not be registered (' + (e && e.name) + ': ' + (e && e.message) + ')');
  }
  function registerMissing() {
    var mc = document.modelContext || (navigator && navigator.modelContext);
    if (!mc || typeof mc.registerTool !== 'function') return;
    var nav = document.getElementById('rw-nav');
    if (nav && nav.dataset && nav.dataset.rwNavInit === '1') return;       // the nav script ran and registered the page tools itself
    tools.forEach(function (t) {
      try {
        var r = mc.registerTool(t);
        if (r && typeof r.catch === 'function') r.catch(function (e) { warn(t.name, e); });
      } catch (e) { warn(t.name, e); }
    });
  }
  window.addEventListener('load', registerMissing);
})();
