// The browser's Chrome: one lasting profile with the owner's sign-ins, started when it is needed and closed when nobody
// uses it. Agents work in tabs that go nowhere by themselves: each page a tab opens needs a pass from a project
// (pass.mjs), and a link, a form or a script that leads to another page is stopped with its address.
// The process that starts Chrome holds the only connection to it (a pipe, no debugging port).

import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { startEgress } from './egress.mjs';

const IDLE_MS = 5 * 60_000;        // Chrome closes after this long without a tab
const TAB_IDLE_MS = 20 * 60_000;   // a tab whose agent is gone
const MAX_TABS = 6;
const PART = 18_000;               // characters of a page in one answer
const CHECK = /too many requests|unusual traffic|are you a robot|verify(ing)? (that )?you are (a )?human|not a bot|captcha|access denied|request (was )?blocked/i;
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const plain = (u) => { try { const x = new URL(u); x.hash = ''; return x.href; } catch { return String(u); } };
const samePage = (a, b) => { try { const x = new URL(a), y = new URL(b); return x.origin === y.origin && x.pathname === y.pathname; } catch { return false; } };
const within = (u, domains) => { try { const h = new URL(u).hostname.toLowerCase(); return domains.some((d) => h === d || h.endsWith(`.${d}`)); } catch { return false; } };

export class BrowserError extends Error {}

export class Browser {
  /**
   * dir: the profile's folder. exe: Chrome or Chromium (default: Playwright's). headless, local: for the tests.
   * log(text): what happens, never what is on a page.
   */
  constructor({ dir, exe = null, headless = false, local = false, log = () => {}, idleMs = IDLE_MS }) {
    Object.assign(this, { dir, exe, headless, local, log, idleMs, tabs: new Map(), next: 1, ctx: null, starting: null, mine: new Set(), making: 0, held: 0, onStray: null });
  }

  /** The browser's context, started when there is none. */
  async context() {
    clearTimeout(this.idle);
    this.starting ||= this.#start().catch((e) => { this.starting = null; throw e; });
    return this.starting;
  }

  async #start() {
    const pw = await import('playwright-core');
    const chromium = pw.chromium || pw.default.chromium;
    fs.mkdirSync(this.dir, { recursive: true, mode: 0o700 });
    // a Chrome that was cut off leaves these, and the next one then thinks that the profile is in use elsewhere
    for (const f of ['SingletonLock', 'SingletonSocket', 'SingletonCookie']) fs.rmSync(path.join(this.dir, f), { force: true });
    this.egress = await startEgress({ local: this.local });
    const env = { ...process.env };
    if (!this.headless && !env.DISPLAY && process.platform === 'linux') env.DISPLAY = await this.#screen();
    const options = { ...(this.exe ? { executablePath: this.exe } : {}), headless: this.headless, env, viewport: { width: 1280, height: 1000 }, acceptDownloads: false,
      proxy: { server: `http://127.0.0.1:${this.egress.port}` },
      args: ['--disable-dev-shm-usage', '--force-webrtc-ip-handling-policy=disable_non_proxied_udp'] };
    let ctx;
    // Chrome's own sandbox needs user namespaces, which some machines (many a NAS) do not have: then the container is what holds it
    try { ctx = await chromium.launchPersistentContext(this.dir, { ...options, chromiumSandbox: true }); } catch (e) {
      try { ctx = await chromium.launchPersistentContext(this.dir, { ...options, chromiumSandbox: false }); } catch (e2) {
        this.log(`Chrome does not start: ${String(e2.message).split('\n')[0]}`);
        await this.egress.close();
        this.display?.kill();
        this.display = null;
        throw new BrowserError('The browser does not start on that computer. Its log says why.');
      }
      if (!this.said) this.log('Chrome runs without its own sandbox: this machine does not allow one');
      this.said = true;
    }
    this.ctx = ctx;
    ctx.on('close', () => this.#gone(ctx));
    ctx.on('page', (p) => this.#appeared(p));
    this.log('Chrome started');
    return ctx;
  }

  /** A screen for Chrome on a machine without one. */
  async #screen() {
    for (let n = 90; n < 100; n++) {
      const x = spawn('Xvfb', [`:${n}`, '-screen', '0', '1300x1100x24', '-nolisten', 'tcp'], { stdio: 'ignore' });
      const ok = await Promise.race([new Promise((r) => x.once('error', () => r(false)).once('exit', () => r(false))), wait(1200).then(() => true)]);
      if (ok) { this.display = x; return `:${n}`; }
    }
    throw new BrowserError('No virtual screen (Xvfb) could be started.');
  }

  #gone(ctx) {
    if (this.ctx !== ctx) return;
    this.ctx = null; this.starting = null; this.tabs.clear(); this.mine.clear();
    this.egress?.close(); this.display?.kill(); this.display = null;
    this.log('Chrome closed');
  }

  async close() {
    clearTimeout(this.idle);
    const s = this.starting;
    if (s) await s.then((c) => c.close()).catch(() => {});
  }

  /** Keep Chrome open while something else uses it (the sign-in page); returns the way to let go. */
  hold() { this.held++; clearTimeout(this.idle); let on = true; return () => { if (on) { on = false; this.held--; this.#rest(); } }; }

  #rest() {
    clearTimeout(this.idle);
    if (this.ctx && !this.held && !this.tabs.size) { this.idle = setTimeout(() => { if (!this.held && !this.tabs.size) this.close(); }, this.idleMs); this.idle.unref?.(); }
  }

  /** A page of our own making. */
  async page() {
    const ctx = await this.context();
    this.making++;
    let p;
    try { p = await ctx.newPage(); this.mine.add(p); } finally { this.making--; }
    p.on('close', () => this.mine.delete(p));
    return p;
  }

  /** A page nobody here made: a pop-up. An agent's is closed, with its address told; another goes to the sign-in page. */
  async #appeared(p) {
    do await wait(300); while (this.making);
    if (this.mine.has(p) || p.isClosed()) return;
    const from = await p.opener().catch(() => null);
    const tab = [...this.tabs.values()].find((t) => t.page === from);
    if (!tab && this.onStray?.(p)) return;
    const url = p.url();
    if (tab && /^https?:/.test(url)) tab.refused = url;
    await p.close().catch(() => {});
  }

  // ---------- agents' tabs ----------

  tab(id) {
    const t = this.tabs.get(Number(id));
    if (!t) throw new BrowserError('There is no such tab (any more). Open the page again, with a new pass.');
    t.last = Date.now();
    return t;
  }

  /** One thing at a time in a tab. */
  #turn(t, fn) { const p = t.queue.then(fn); t.queue = p.catch(() => {}); return p; }

  /** Is there a tab to open a page in? Throws when not: asked before a pass is used up. */
  async room(tabId = null) {
    if (tabId != null) this.tab(tabId);
    else {
      for (const [id, x] of this.tabs) if (Date.now() - x.last > TAB_IDLE_MS) await this.closeTab(id);
      if (this.tabs.size >= MAX_TABS) throw new BrowserError(`There are ${MAX_TABS} tabs open already. Close one of yours, or open this page in it (tab). The pass is still good.`);
    }
  }

  /** Open the page of a pass (what passChecker returned), in a tab of its own or in `tab`. */
  async open(pass, tabId = null) {
    await this.room(tabId);
    let t = tabId == null ? null : this.tab(tabId);
    if (!t) {
      const id = this.next++;
      t = { id, last: Date.now(), queue: Promise.resolve(), grant: null, refused: null };
      this.tabs.set(id, t);
      try { t.page = await this.page(); await this.#guard(t); } catch (e) { this.tabs.delete(id); this.#rest(); throw e; }
      t.page.on('close', () => { this.tabs.delete(id); this.#rest(); });
    }
    return this.#turn(t, async () => {
      t.refused = null;
      // the same address but for what follows #, such as another page of a PDF (#page=12): Chrome would stay where it is
      if (plain(t.page.url()) === plain(pass.url)) await t.page.goto('about:blank').catch(() => {});
      t.grant = { url: plain(pass.url), domains: pass.domains, id: null };
      const err = await t.page.goto(pass.url, { waitUntil: 'load', timeout: 45_000 }).then(() => null, (e) => e);
      await wait(700);
      t.grant = null;
      if (err && !t.refused && !/timeout/i.test(err.message)) throw new BrowserError(`The page did not open: ${String(err.message).split('\n')[0].replace(/^page\.goto: /, '')}`);
      return this.#view(t);
    });
  }

  /** Stop every page that the tab was not given: only the main frame's documents are held up, all else goes through. */
  async #guard(t) {
    const cdp = t.cdp = await this.ctx.newCDPSession(t.page);
    const main = (await cdp.send('Page.getFrameTree')).frameTree.frame.id;
    cdp.on('Fetch.requestPaused', (e) => {
      const g = t.grant, url = plain(e.request.url);
      let ok = e.frameId !== main;
      if (!ok && g) {
        if (g.id && e.redirectedRequestId === g.id) ok = within(url, g.domains);
        else if (!g.id) ok = g.click ? samePage(url, g.url) : url === g.url;
        if (ok) g.id = e.requestId;
      }
      if (!ok) t.refused = url;
      cdp.send(...(ok ? ['Fetch.continueRequest', { requestId: e.requestId }] : ['Fetch.failRequest', { requestId: e.requestId, errorReason: 'Aborted' }])).catch(() => {});
    });
    await cdp.send('Fetch.enable', { patterns: [{ resourceType: 'Document', requestStage: 'Request' }] });
  }

  async #view(t, { from = 0, find = null } = {}) {
    const text = await t.page.ariaSnapshot({ mode: 'ai', timeout: 15_000 }).catch(() => '');
    const signIn = await t.page.locator('input[type=password]:visible').count().catch(() => 0);
    const head = [`tab ${t.id}: ${t.page.url()}`, `title: ${await t.page.title().catch(() => '')}`];
    if (t.refused) {
      head.push('', `STOPPED: this leads to another page, which was not opened: ${t.refused}\nIf you need it, get a pass for that address. Then open it with the pass, or, for a form you filled in, click the same thing again with the pass.`);
      t.refused = null;
    }
    if (signIn) head.push('', 'This page has a field for a password. If it asks for a sign-in before it shows what you came for, the owner is signed out here (signed out): report that, and leave the page.');
    if (text.length < 6000 && CHECK.test(text)) head.push('', 'This looks like a refusal or a check for robots. If it is, report it and stop using this site. Do not try to get past it.');
    if (find) {
      const lines = text.split('\n'), want = String(find).toLowerCase(), keep = new Set();
      lines.forEach((l, i) => { if (l.toLowerCase().includes(want)) for (let k = Math.max(0, i - 2); k <= Math.min(lines.length - 1, i + 4); k++) keep.add(k); });
      // a long line (a register in one paragraph): the part with the word in it
      const cut = (l) => { if (l.length <= 700) return l; const k = Math.max(0, l.toLowerCase().indexOf(want) - 300); return `${k ? '…' : ''}${l.slice(k, k + 700)}…`; };
      const out = [...keep].sort((a, b) => a - b).map((i) => cut(lines[i])).join('\n');
      return [...head, '', out ? out.slice(0, PART) : `"${find}" is not on this page.`].join('\n');
    }
    const at = Math.max(0, Number(from) || 0), end = Math.min(text.length, at + PART);
    return [...head, '', text.slice(at, end) || '(no text)', ...(end < text.length ? ['', `The page goes on: ${text.length - end} more characters. Call read with from: ${end}, or with find: a word.`] : [])].join('\n');
  }

  read(id, o) { const t = this.tab(id); return this.#turn(t, () => this.#view(t, o)); }

  #ref(t, ref) {
    if (!/^[a-z]*\d*e\d+$/i.test(String(ref))) throw new BrowserError('A ref is what the page\'s text shows in [ref=…], such as e12.');
    return t.page.getByRef(String(ref));
  }

  fill(id, fields) {
    const t = this.tab(id);
    return this.#turn(t, async () => {
      for (const { ref, value } of fields) {
        const el = this.#ref(t, ref);
        const kind = await el.evaluate((e) => ({ tag: e.tagName, type: (e.type || '').toLowerCase(), secret: e.type === 'password' || Boolean(e.form?.querySelector('input[type=password]')) }), null, { timeout: 5000 })
          .catch(() => { throw new BrowserError(`${ref} is not on the page now. Read the page again for its refs.`); });
        if (kind.secret) throw new BrowserError('That is a form to sign in with. You never sign in: report that the owner is signed out here, or leave the page.');
        if (kind.type === 'file') throw new BrowserError('Files are never uploaded.');
        try {
          if (kind.tag === 'SELECT') await el.selectOption({ label: String(value) }, { timeout: 5000 }).catch(() => el.selectOption(String(value), { timeout: 5000 }));
          else if (['checkbox', 'radio'].includes(kind.type)) await el.setChecked(!/^(false|no|off|0|)$/i.test(String(value)), { timeout: 5000 });
          else await el.fill(String(value), { timeout: 5000 });
        } catch (e) { throw new BrowserError(`${ref} could not be filled in: ${String(e.message).split('\n')[0]}`); }
      }
      return this.#view(t);
    });
  }

  /** Press something. pass: for a click that leads to another page (it was stopped before). */
  click(id, ref, pass = null) {
    const t = this.tab(id);
    return this.#turn(t, async () => {
      t.refused = null;
      t.grant = pass && { url: plain(pass.url), domains: pass.domains, id: null, click: true };
      // a new tab would load before anything could stop it
      await t.page.evaluate(() => { for (const e of document.querySelectorAll('a[target], form[target], base[target]')) e.removeAttribute('target'); window.open = (u) => { if (u) location.href = u; return null; }; }).catch(() => {});
      try { await this.#ref(t, ref).click({ timeout: 8000, noWaitAfter: true }); } catch (e) {
        t.grant = null;
        if (e instanceof BrowserError) throw e;
        throw new BrowserError(`${ref} could not be clicked: ${String(e.message).split('\n')[0]}. Read the page again for its refs.`);
      }
      await wait(700);
      if (t.grant?.id) await t.page.waitForLoadState('load', { timeout: 45_000 }).catch(() => {});
      await wait(500);
      t.grant = null;
      return this.#view(t);
    });
  }

  /** A JPEG of the page as the window shows it, of one part (ref), or of all of it (full: the first 5000 pixels). */
  look(id, { ref = null, full = false } = {}) {
    const t = this.tab(id);
    return this.#turn(t, async () => {
      const o = { type: 'jpeg', quality: 75, scale: 'css', timeout: 15_000 };
      if (ref) await this.#ref(t, ref).scrollIntoViewIfNeeded({ timeout: 5000 }).catch(() => {});
      try { return await (ref ? this.#ref(t, ref).screenshot(o) : t.page.screenshot({ ...o, ...(full ? { fullPage: true, clip: await t.page.evaluate(() => ({ x: 0, y: 0, width: innerWidth, height: Math.min(document.documentElement.scrollHeight, 5000) })) } : {}) })); } catch (e) {
        throw new BrowserError(`No picture: ${String(e.message).split('\n')[0]}`);
      }
    });
  }

  async closeTab(id) {
    const t = this.tabs.get(Number(id));
    this.tabs.delete(Number(id));
    await t?.page?.close().catch(() => {});
    this.#rest();
  }

  /** Forget every sign-in: the whole profile goes. */
  async forget() {
    await this.close();
    fs.rmSync(this.dir, { recursive: true, force: true });
  }
}
