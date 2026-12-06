// Writes site/rx-reality/webmcp-tools.json from the tool definitions in rx.js (the one source). A Node test fails when the committed file is stale.
// Run: node scripts/make-webmcp-manifest.js
'use strict';
const fs = require('node:fs');
const path = require('node:path');
const RX = require('../site/rx-reality/rx.js');
const out = path.join(__dirname, '..', 'site', 'rx-reality', 'webmcp-tools.json');
fs.writeFileSync(out, JSON.stringify({ site: 'RxReality', page: 'https://rawweights.com/rx-reality/', protocol: 'WebMCP (document.modelContext.registerTool) and window.RxReality.call(name, args)', docs: 'docs/webmcp.md', tools: RX.agentManifest() }, null, 2) + '\n');
console.log('wrote', out, RX.AGENT_TOOL_NAMES.length, 'tools');
