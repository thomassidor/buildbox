#!/usr/bin/env node
// The browser as a service in a container of its own, beside the box (README.md here). It speaks MCP on one port, for Claude
// Code sessions on the box, and opens the sign-in page (screen.mjs) on another while the owner signs in. It opens the pages
// that a project has signed a pass for (pass.mjs), and nothing else.
//
//   BROWSER_KEYS    the public keys of the projects that may give passes, with commas between them
//   BROWSER_TOKEN   the SHA-256 (hex) of the token that sessions send; connect.mjs makes both
//   BROWSER_PAGE    the sign-in page's address, for the answer that names it (https://192.168.1.10:4450)
//   BROWSER_NEVER_PRESS  more words that a button it leaves alone begins with, with commas (README.md)
//   BROWSER_DIR     where the profile is kept (default ./data)
//   BROWSER_EXE     a Chrome or Chromium to use (default: Playwright's)

import http from 'node:http';
import path from 'node:path';
import crypto from 'node:crypto';
import { pathToFileURL } from 'node:url';
import { createMcp } from 'keeperkit/mcp';
import { passChecker } from './pass.mjs';
import { hashToken } from './connect.mjs';
import { Browser } from './chrome.mjs';
import { openScreen } from './screen.mjs';

const INSTRUCTIONS = 'A browser beside the box, where the owner is signed in to some websites. It opens only pages that a project gave a pass for: '
  + 'the project\'s own instructions say how to get one, and what to do when a site refuses or is signed out. '
  + 'sign_in_page and forget_sign_ins are for the owner: call them only when the owner asks, and never look at, or ask for, a password or the page\'s code.';

const jpeg = (b) => ({ data: b.toString('base64'), mimeType: 'image/jpeg' });
const REF = { type: 'string', description: 'What the page\'s text shows in [ref=…], such as e12.' };
const TAB = { type: 'integer', description: 'The number of the tab, from open.' };
const PASS = { type: 'string', description: 'The pass that the project\'s tool gave you, unchanged.' };
const tool = (name, description, properties, required, run, annotations) => ({ name, description, inputSchema: { type: 'object', properties, required }, run, ...(annotations ? { annotations } : {}) });

/** Send a picture to the project that signed the address for it. Returns what to say of it: the project's own words, or why it was not kept. */
async function send(url, picture) {
  try {
    const r = await fetch(url, { method: 'POST', headers: { 'Content-Type': 'image/jpeg' }, body: picture, redirect: 'error', signal: AbortSignal.timeout(20_000) });
    const said = (await r.text()).trim().slice(0, 500);
    return r.ok ? said || 'The picture is kept.' : `THE PICTURE WAS NOT KEPT: ${said || `the project answered ${r.status}`}`;
  } catch (e) { return `THE PICTURE WAS NOT KEPT: the project could not be reached (${e.cause?.code || e.name}). Ask it for a new pass, and look once more.`; }
}

/** Start the service. Resolves to { port, screenPort, browser, close }. */
export async function startService({ keys, tokenHash, dir, port = 4451, screenPort = 4450, host = '0.0.0.0', address = null, exe = null, headless = false, local = false, idleMs, neverPress = [], log = (t) => console.log(`${new Date().toISOString()} ${t}`), version = '0' }) {
  if (!keys.length || !keys.every((k) => /^[\w-]{43}$/.test(k))) throw new Error('BROWSER_KEYS is missing, or one of them is not a public key of 43 characters: the project that gives the passes says it.');
  if (!/^[0-9a-f]{64}$/i.test(tokenHash || '')) throw new Error('BROWSER_TOKEN is missing or not a SHA-256 in hex: connect.mjs makes a token and prints its hash.');
  const check = passChecker(keys);
  const browser = new Browser({ dir: path.join(dir, 'profile'), exe, headless, local, log, neverPress, ...(idleMs ? { idleMs } : {}) });
  let screen = null;

  const mcp = createMcp({ name: 'buildbox-browser', version, instructions: INSTRUCTIONS, tools: [
    tool('open', 'Open one page, with a pass for it from the project you work for. Answers with the page as text, a [ref=…] for each link, button and field, and the number of its tab. A PDF is kept in full while its tab is open: read and look then show any page of it, and nothing more is asked of the site.',
      { pass: PASS, tab: { ...TAB, description: 'Open it in this tab of yours instead of a new one.' } }, ['pass'], async ({ pass, tab = null }) => { await browser.room(tab); return browser.open(check(pass), tab); }),
    tool('read', 'Read a tab again, as it is now: the next part of a long page (from), or only the lines around a word (find). Of a PDF: the text of one page (page), or every place where a word is in all of it (find).',
      { tab: TAB, from: { type: 'integer' }, find: { type: 'string' }, page: { type: 'integer', description: 'The page of a PDF, counted from 1.' } }, ['tab'], ({ tab, from = 0, find = null, page = null }) => browser.read(tab, { from, find, page }), { readOnlyHint: true }),
    tool('fill', 'Write in the fields of a form (a choice in a list by its text; true or false for a box to tick). Not for signing in: that is refused.',
      { tab: TAB, fields: { type: 'array', items: { type: 'object', properties: { ref: REF, value: { type: 'string' } }, required: ['ref', 'value'] } } }, ['tab', 'fields'], ({ tab, fields }) => browser.fill(tab, fields)),
    tool('click', 'Press a link, a button or anything else on the page. When it leads to another page it is stopped, and the answer says which: get a pass for that address, then open it with the pass, or, for a form, click again with the pass. A button that saves, changes or orders something is not pressed.',
      { tab: TAB, ref: REF, pass: PASS }, ['tab', 'ref'], ({ tab, ref, pass = null }) => browser.click(tab, ref, pass ? check(pass) : null)),
    tool('look', 'A picture of the tab as it shows now (1280 by 1000), of one part of it (ref), of the whole page (full), or of an area of the window drawn larger (area): use that to read small writing. It is kept nowhere, unless your project gave you a pass to keep it (keep).',
      { tab: TAB, ref: REF, full: { type: 'boolean' }, from: { type: 'integer', description: 'With full: how many pixels from the top it starts. One picture holds 5000.' }, page: { type: 'integer', description: 'The page of a PDF, counted from 1.' }, area: { type: 'array', items: { type: 'number' }, description: '[x, y, width, height] in the picture of the window, or of that page of the PDF. The smaller the area, the larger it is drawn.' }, keep: { type: 'string', description: 'A pass from your project to keep this very picture: it is sent there. Not the pass that opened the page.' } }, ['tab'],
      async ({ tab, ref = null, full = false, from = 0, area = null, page = null, keep = null }) => {
        browser.tab(tab);
        const to = keep ? check(keep, 'keep') : null;
        const r = await browser.look(tab, { ref, full, from, area, page, ...(to ? { of: to.page } : {}) });
        return { text: [`tab ${tab}`, r.more, to && await send(to.url, r.picture)].filter(Boolean).join('\n'), image: jpeg(r.picture) };
      }),
    tool('act', 'Work with the page by hand, for a viewer of scans or a map, where the parts have no ref: steps in order, at places in the picture of the window. Answers with a picture of how it looks afterwards. Turning to another image in a viewer can count as another page to the site: do first what your project says about that. A step that leads to another page is stopped as with click; do it again with a pass.',
      { tab: TAB, pass: PASS, steps: { type: 'array', items: { type: 'object', properties: {
        do: { type: 'string', enum: ['click', 'double_click', 'hover', 'scroll', 'drag', 'key', 'type', 'wait'] },
        at: { type: 'array', items: { type: 'number' }, description: '[x, y] in the picture of the window. A scroll without it is in the middle.' }, to: { type: 'array', items: { type: 'number' }, description: 'Where a drag ends.' },
        down: { type: 'number', description: 'Pixels to scroll; negative is up. Many viewers zoom with it.' }, right: { type: 'number' }, ctrl: { type: 'boolean', description: 'Hold Ctrl while scrolling: zooms in some viewers.' },
        key: { type: 'string', description: 'Such as PageDown, ArrowRight, + or Enter.' }, text: { type: 'string', description: 'What to type where the cursor is.' }, seconds: { type: 'number' } }, required: ['do'] } } }, ['tab', 'steps'],
      async ({ tab, steps, pass = null }) => { browser.tab(tab); const r = await browser.act(tab, steps, pass ? check(pass) : null); return { text: r.text, image: jpeg(r.picture) }; }),
    tool('close', 'Close a tab.', { tab: TAB }, ['tab'], async ({ tab }) => { await browser.closeTab(tab); return 'Closed.'; }),
    tool('sign_in_page', 'For the owner, when they ask for it: opens the page where they sign in to a site themselves, from a phone or computer at home. Give them the address from the answer. The code is only in the browser container\'s log, where they read it themselves. It closes by itself. Never ask for a password, and never write one down.',
      { sites: { type: 'array', items: { type: 'string' }, description: 'The https addresses to open there, such as https://archive.example/.' }, minutes: { type: 'integer', description: 'How long it stays open (5 to 60; default 20).' } }, [],
      async ({ sites = [], minutes = 20 }) => {
        if (screen) screen.stop('it was asked for again');
        await screen?.closed;
        const urls = sites.map((s) => { const u = new URL(/^[a-z]+:\/\//i.test(s) ? s : `https://${s}`); if (u.protocol !== 'https:' && !local) throw new Error('Only https addresses.'); return u.href; }).slice(0, 5);
        const s = screen = await openScreen(browser, { dir, port: screenPort, host, minutes: Math.min(60, Math.max(5, Number(minutes) || 20)), urls, log });
        s.closed.then(() => { if (screen === s) screen = null; });
        return `The sign-in page is open until ${s.until.toISOString().slice(11, 16)} UTC, on the home network only.\nAddress: ${address || `https://<the address of the machine the browser runs on>:${screenPort}`}\nThe code is in the log of the container buildbox-browser, and works once. The owner reads it there: do not look it up for them.\nTheir phone or computer warns about the certificate, as it was made here: that is expected. They sign in and press Done.`;
      }),
    tool('forget_sign_ins', 'For the owner, when they ask for it: closes the browser and deletes its profile, so it is signed in nowhere.', {}, [], async () => { screen?.stop('the sign-ins are being deleted'); await screen?.closed; await browser.forget(); log('the profile was deleted'); return 'The profile is gone: the browser is signed in nowhere now.'; }, { destructiveHint: true }),
  ] });

  const server = http.createServer((req, res) => {
    if (req.url === '/healthz') { res.writeHead(200, { 'Content-Type': 'text/plain' }); return res.end('ok'); }
    const given = /^Bearer (\S+)$/.exec(req.headers.authorization || '')?.[1] || '';
    if (!crypto.timingSafeEqual(Buffer.from(hashToken(given), 'hex'), Buffer.from(tokenHash, 'hex'))) { res.writeHead(401); return res.end(); }
    if (req.url !== '/mcp') { res.writeHead(404); return res.end(); }
    return mcp.handle(req, res).catch(() => { if (!res.headersSent) res.writeHead(500); res.end(); });
  });
  server.requestTimeout = 0;
  await new Promise((resolve, reject) => server.once('error', reject).listen(port, host, resolve));
  log(`the browser listens on port ${server.address().port}`);
  return { port: server.address().port, browser, close: async () => { screen?.stop('the service stops'); await screen?.closed; await browser.close(); server.close(); server.closeAllConnections(); } };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const env = process.env;
  try {
    const s = await startService({ keys: (env.BROWSER_KEYS || '').split(/[,\s]+/).filter(Boolean), tokenHash: env.BROWSER_TOKEN?.trim(), dir: path.resolve(env.BROWSER_DIR || 'data'),
      exe: env.BROWSER_EXE || null, address: env.BROWSER_PAGE || null, neverPress: (env.BROWSER_NEVER_PRESS || '').split(',').map((w) => w.trim()).filter(Boolean) });
    for (const sig of ['SIGINT', 'SIGTERM']) process.once(sig, () => { s.close().finally(() => process.exit(0)); setTimeout(() => process.exit(0), 8000).unref(); });
  } catch (e) { console.error(e.message); process.exit(1); }
}
