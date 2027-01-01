// The browser's Chrome: one lasting profile with the owner's sign-ins, started when it is needed and closed when nobody
// uses it. Agents work in tabs that go nowhere by themselves: each page a tab opens needs a pass from a project
// (pass.mjs), and a link, a form or a script that leads to another page is stopped with its address.
// The process that starts Chrome holds the only connection to it (a pipe, no debugging port).

import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { startEgress } from './egress.mjs';
import { pdfInfo, pdfText, pdfPicture, isCut } from './pdf.mjs';

const IDLE_MS = 5 * 60_000;        // Chrome closes after this long without a tab
const TAB_IDLE_MS = 20 * 60_000;   // a tab whose agent is gone
const MAX_TABS = 9;                // several agents at once, a few each; a PDF is a file, and hardly counts
const MAX_ALL = 24;
const WIDTH = 1280, HEIGHT = 1000; // the window, which the pictures and act's places are measured in
const FULL = 5000;                 // pixels of a page in one picture of all of it
const PART = 18_000;               // characters of a page in one answer
const SHORT = 5000;                // a longer page is not repeated when a step changed a part of it
const CHECK = /too many requests|unusual traffic|are you a robot|verify(ing)? (that )?you are (a )?human|not a bot|captcha|access denied|request (was )?blocked/i;
const PDF_MAX = 400 * 1024 * 1024;
const PATIENCE = 40_000;           // how long an answer waits for a PDF that is on its way; after a minute nobody listens
const STALL = 20_000;              // a PDF of which nothing more has come for this long was cut off
const mb = (n) => `${(n / 1048576).toFixed(n < 10485760 ? 1 : 0)} MB`;
const KEYS = new Set(['Enter', 'Tab', 'Escape', 'Backspace', 'ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown', 'PageUp', 'PageDown', 'Home', 'End', 'Space', '+', '-', 'Control+a']);
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const plain = (u) => { try { const x = new URL(u); x.hash = ''; return x.href; } catch { return String(u); } };
const samePage = (a, b) => { try { const x = new URL(a), y = new URL(b); return x.origin === y.origin && x.pathname === y.pathname; } catch { return false; } };
const within = (u, domains) => { try { const h = new URL(u).hostname.toLowerCase(); return domains.some((d) => h === d || h.endsWith(`.${d}`)); } catch { return false; } };

export class BrowserError extends Error {}

// A signed-in page also has what changes things in the owner's name: a form to save, a list to add to, a shop. What such a
// button's name begins with, by language (README.md names them); BROWSER_NEVER_PRESS adds words.
const CHANGES = [
  'save|delete|create|edit|new data ?entry|data ?entry|add to|publish|upload|comment|buy|order|subscribe',
  'gem|slet|slett|opret|rediger|redigér|føj til|tilføj til|udgiv|kommenter|køb|bestil|abonnér|abonner|lagre|spara|radera|redigera|köp',   // Danish, Norwegian, Swedish
  'speichern|löschen|bearbeiten|erstellen|veröffentlichen|hochladen|kaufen|bestellen|abonnieren',   // German
  'opslaan|verwijderen|bewerken|wijzigen|aanmaken|publiceren|uploaden|kopen|koop|bestel',   // Dutch
  'enregistrer|supprimer|modifier|créer|publier|acheter|commander|s[\'’]abonner',   // French
  'guardar|eliminar|borrar|editar|crear|modificar|publicar|comprar|suscribirse',   // Spanish
  'salvar|excluir|apagar|criar|assinar',   // Portuguese, with the Spanish ones
  'salva|elimina|modifica|crea|pubblica|acquista|compra|abbonati',   // Italian
  'zapisz|usuń|edytuj|kup|zamów',   // Polish
].join('|');
const HARMLESS = /search|søg|filter|filtr|suche|szuk|sök|zoek|recherch|ricerca|buscar|búsqueda|busca|pesquisa|cookie|order by/iu;
/** The test for a button's name: would pressing it change something? more: other words that such a name begins with. */
export function changesWith(more = []) {
  const begins = (words) => new RegExp(`^[^\\p{L}]*(${words})(?!\\p{L})`, 'iu');
  const known = begins(CHANGES), own = more.length ? begins(more.map((w) => w.replace(/[\\^$.*+?()[\]{}|/]/g, '\\$&')).join('|')) : null;
  return (name) => (known.test(name) && !HARMLESS.test(name)) || Boolean(own?.test(name));
}
export const changes = changesWith();
/** In the page: the name of the button or link an element is (in); with enter, of the button that Enter there presses. */
const nameOf = (e, enter) => {
  let b = e?.closest?.('button, a, summary, input[type=submit], input[type=button], input[type=image], [role=button], [role=menuitem], [onclick]');
  if (!b && enter && e?.form) b = e.form.querySelector('[type=submit], [type=image], button:not([type=button]):not([type=reset])');
  return b ? String(b.getAttribute('aria-label') || (b.tagName === 'INPUT' ? b.value || b.alt : b.innerText) || b.title || '').trim().replace(/\s+/g, ' ').slice(0, 80) : '';
};

export class Browser {
  /**
   * dir: the profile's folder. exe: Chrome or Chromium (default: Playwright's). headless, local: for the tests.
   * log(text): what happens, never what is on a page. neverPress: words for buttons it leaves alone, besides its own.
   */
  constructor({ dir, exe = null, headless = false, local = false, log = () => {}, idleMs = IDLE_MS, neverPress = [] }) {
    Object.assign(this, { dir, exe, headless, local, log, idleMs, changes: changesWith(neverPress), tabs: new Map(), next: 1, ctx: null, starting: null, mine: new Set(), making: 0, held: 0, onStray: null });
  }

  /** Where the PDFs of open tabs are. */
  get #files() { return `${this.dir}-files`; }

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
    fs.rmSync(this.#files, { recursive: true, force: true });   // PDFs of a run that was cut off
    this.egress = await startEgress({ local: this.local });
    const env = { ...process.env };
    if (!this.headless && !env.DISPLAY && process.platform === 'linux') env.DISPLAY = await this.#screen();
    const options = { ...(this.exe ? { executablePath: this.exe } : {}), headless: this.headless, env, viewport: { width: WIDTH, height: HEIGHT }, acceptDownloads: false,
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
      const pages = [...this.tabs.values()].filter((x) => !x.pdf).length;
      if (pages >= MAX_TABS || this.tabs.size >= MAX_ALL) throw new BrowserError(`${pages >= MAX_TABS ? `${MAX_TABS} pages are` : `${MAX_ALL} tabs are`} open already, those of others who use this browser included. Close one of yours, or open this page in it (tab). If you have none, wait a little and try again. The pass is still good until it runs out.`);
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
      t.page.on('close', () => { this.tabs.delete(id); this.#dropPdf(t); this.#rest(); });
    }
    return this.#turn(t, async () => {
      t.refused = null;
      // another page of the PDF that is here
      if (t.pdf?.ready && plain(t.page.url()) === plain(pass.url)) { t.at = pass.url; return this.#view(t); }
      // the same address but for what follows #, such as #page=12: Chrome would stay where it is
      if (plain(t.page.url()) === plain(pass.url)) await t.page.goto('about:blank').catch(() => {});
      t.at = pass.url;
      const since = Date.now();
      const go = async () => {
        // again: some sites load the same address once more on a first visit, when their cookies are set
        const g = t.grant = { url: plain(pass.url), domains: pass.domains, id: null, again: 1 };
        // some pages load advertisements for a minute: what can be read by then is enough
        // what was stopped may never finish: a moment for the page it was on, and no more
        let over = false;
        const stopped = async () => { while (!over && !t.refused) await wait(100); await wait(2000); return null; };
        const opened = async () => {
          const e = await t.page.goto(pass.url, { waitUntil: 'domcontentloaded', timeout: 35_000 }).then(() => null, (x) => x);
          if (!e || g.again || t.refused) return e;
          return t.page.waitForLoadState('domcontentloaded', { timeout: Math.max(1000, 35_000 - (Date.now() - since)) }).then(() => null, (x) => x);
        };
        const e = await Promise.race([opened(), stopped()]);
        over = true;
        if (!e && !t.pdf && !t.refused) await t.page.waitForLoadState('load', { timeout: 8000 }).catch(() => {});
        if (!t.pdf) await this.#steady(t, Math.min(10_000, 44_000 - (Date.now() - since)));
        t.grant = null;
        return e;
      };
      let err = await go();
      // a PDF that was cut off is fetched once more, when there is time for it
      if (t.pdf) await Promise.race([t.pdf.done, wait(Math.max(0, PATIENCE - (Date.now() - since)))]);
      if (t.pdf?.cut && Date.now() - since < PATIENCE / 2) {
        this.log(`a PDF arrived incomplete (${t.pdf.error}): once more`);
        await t.page.goto('about:blank').catch(() => {});
        await wait(1500);
        err = await go();
      }
      if (err && !t.refused && !t.pdf && !/timeout/i.test(err.message)) throw new BrowserError(`The page did not open: ${String(err.message).split('\n')[0].replace(/^page\.goto: /, '')}`);
      return this.#view(t);
    });
  }

  /** Stop every page that the tab was not given: only the main frame's documents are held up, all else goes through. */
  async #guard(t) {
    const cdp = t.cdp = await this.ctx.newCDPSession(t.page);
    t.asking = new Set();
    t.page.on('request', (r) => { if (['xhr', 'fetch'].includes(r.resourceType())) t.asking.add(r); });
    for (const over of ['requestfinished', 'requestfailed']) t.page.on(over, (r) => t.asking.delete(r));
    t.page.on('framenavigated', (f) => { if (f === t.page.mainFrame()) t.asking.clear(); });
    const main = (await cdp.send('Page.getFrameTree')).frameTree.frame.id;
    cdp.on('Fetch.requestPaused', (e) => {
      if (e.responseStatusCode !== undefined || e.responseErrorReason) return void this.#answered(t, e, main);
      const g = t.grant, url = plain(e.request.url);
      let ok = e.frameId !== main;
      if (!ok && g) {
        if (g.id && e.redirectedRequestId === g.id) ok = within(url, g.domains);
        else if (!g.id) ok = g.click ? samePage(url, g.url) : url === g.url;
        else if (g.again && url === g.url && e.request.method === 'GET') { ok = true; g.again--; }
        if (ok) g.id = e.requestId;
      }
      if (!ok) { t.refused = url; cdp.send('Page.stopLoading').catch(() => {}); }
      cdp.send(...(ok ? ['Fetch.continueRequest', { requestId: e.requestId }] : ['Fetch.failRequest', { requestId: e.requestId, errorReason: 'Aborted' }])).catch(() => {});
    });
    await cdp.send('Fetch.enable', { patterns: [{ resourceType: 'Document', requestStage: 'Request' }, { resourceType: 'Document', requestStage: 'Response' }] });
  }

  /** A page has answered. A PDF is kept as a file, and the tab gets a small page in its place; all else goes through. */
  async #answered(t, e, main) {
    const requestId = e.requestId, header = (n) => e.responseHeaders?.find((h) => h.name.toLowerCase() === n)?.value || '';
    const redirect = e.responseStatusCode >= 300 && e.responseStatusCode < 400;
    if (e.frameId === main && !redirect) this.#dropPdf(t);
    const named = /\.pdf\b/i.test(header('content-disposition')) || /\.pdf$/i.test(plain(e.request.url).split('?')[0]);
    const isPdf = /^application\/(x-)?pdf\b/i.test(header('content-type')) || (named && /^(application|binary)\/(octet-stream|force-download|download)/i.test(header('content-type')));
    if (e.frameId !== main || e.responseStatusCode !== 200 || !isPdf) return void t.cdp.send('Fetch.continueRequest', { requestId }).catch(() => {});
    const pdf = t.pdf = { file: path.join(this.#files, `${t.id}-${Date.now()}.pdf`), since: Date.now(), got: 0, size: header('content-encoding') ? 0 : Number(header('content-length')) || 0, ready: false, error: null };
    pdf.done = this.#keep(t, pdf, requestId).then(() => { pdf.ready = true; }, (err) => { pdf.error = String(err.message).split('\n')[0]; fs.rmSync(pdf.file, { force: true }); }).then(() => {
      const html = '<!doctype html><title>PDF</title><p>A PDF, kept by the browser: read and look show its pages.</p>';
      return t.cdp.send('Fetch.fulfillRequest', { requestId, responseCode: 200, responseHeaders: [{ name: 'Content-Type', value: 'text/html; charset=utf-8' }], body: Buffer.from(html).toString('base64') }).catch(() => {});
    });
  }

  async #keep(t, pdf, requestId) {
    if (pdf.size > PDF_MAX) throw new Error(`it is ${mb(pdf.size)}, over the limit of ${mb(PDF_MAX)}`);
    const cut = (why) => { pdf.cut = true; throw new Error(why); };
    fs.mkdirSync(this.#files, { recursive: true, mode: 0o700 });
    const { stream } = await t.cdp.send('Fetch.takeResponseBodyAsStream', { requestId });
    const out = await fs.promises.open(pdf.file, 'w', 0o600);
    try {
      for (;;) {
        if (t.pdf !== pdf) throw new Error('the tab went on to something else');
        let timer;
        const part = await Promise.race([t.cdp.send('IO.read', { handle: stream, size: 1 << 20 }), new Promise((r) => { timer = setTimeout(r, STALL); })]).finally(() => clearTimeout(timer));
        if (!part) cut(`nothing more of it came after ${mb(pdf.got)}${pdf.size ? ` of ${mb(pdf.size)}` : ''}`);
        const { data, base64Encoded, eof } = part;
        const b = Buffer.from(data, base64Encoded ? 'base64' : 'latin1');
        await out.write(b);
        pdf.got += b.length;
        if (pdf.got > PDF_MAX) throw new Error(`it is over the limit of ${mb(PDF_MAX)}`);
        if (eof) break;
      }
    } finally { await out.close(); t.cdp.send('IO.close', { handle: stream }).catch(() => {}); }
    if (pdf.size && pdf.got < pdf.size) cut(`only ${mb(pdf.got)} of ${mb(pdf.size)} arrived`);
    // one without its end was cut off too, if it is a PDF at all
    const info = await pdfInfo(pdf.file).catch((e) => { if (isCut(pdf.file)) cut(`only its first ${mb(pdf.got)} arrived`); throw e; });
    Object.assign(pdf, info);
    if (!pdf.pages) throw new Error('it has no pages');
  }

  #dropPdf(t) { const p = t.pdf; t.pdf = null; if (p) fs.rm(p.file, { force: true }, () => {}); }

  /** The tab's PDF, once it is here; null when the tab has none. */
  async #pdf(t) {
    const p = t.pdf;
    if (!p) return null;
    // the time that opening it took counts: an answer that takes too long is lost to the one who asked
    const left = p.asked ? PATIENCE : Math.max(0, PATIENCE - (Date.now() - p.since));
    p.asked = true;
    await Promise.race([p.done, wait(left)]);
    if (p.error) throw new BrowserError(`This PDF could not be opened: ${p.error}.${p.cut ? ' That can be chance: get a new pass and open it again, once.' : ''}`);
    if (!p.ready) throw new BrowserError(`This is a PDF, and it is still on its way: ${mb(p.got)}${p.size ? ` of ${mb(p.size)}` : ''} so far. Call read for tab ${t.id} again in a while. Do not open it again.`);
    return p;
  }

  /** A PDF as text: one page of it, or the pages where a word is. */
  async #viewPdf(t, pdf, { page = null, from = 0, find = null } = {}) {
    pdf.text ||= await pdfText(pdf.file);
    const n = page == null ? Number(/#(?:.*&)?page=(\d+)/.exec(t.at || '')?.[1]) || 1 : Number(page);
    const head = [`tab ${t.id}: ${t.at || t.page.url()}`, `A PDF of ${pdf.pages} pages (${mb(pdf.got)})${pdf.title ? `, "${pdf.title}"` : ''}. It is here in full: turning its pages asks nothing more of the site. read with page or find gives its text, look with page a picture.`, ''];
    if (!pdf.text.some((x) => x)) return [...head, 'It has no text, only pictures of its pages: use look with page, and with area for small writing.'].join('\n');
    if (find) {
      const want = String(find).toLowerCase().replace(/\s+/g, ' '), hits = [];
      pdf.text.forEach((x, i) => {
        const flat = x.replace(/-\n(?=\p{Ll})/gu, '').replace(/\s+/g, ' '), low = flat.toLowerCase();
        for (let k = low.indexOf(want), c = 0; k >= 0 && c < 5; k = low.indexOf(want, k + want.length), c++) hits.push(`page ${i + 1}: …${flat.slice(Math.max(0, k - 150), k + want.length + 200)}…`);
      });
      const out = hits.join('\n\n');
      return [...head, hits.length ? `"${find}" is in ${hits.length} place${hits.length === 1 ? '' : 's'}:\n\n${out.slice(0, PART)}${out.length > PART ? '\n\nThere are more: look for something more precise.' : ''}` : `"${find}" is not in its text. The text of a scan is read by a machine and has mistakes, so try other spellings too, or look at the pages.`].join('\n');
    }
    if (!(Number.isInteger(n) && n >= 1 && n <= pdf.pages)) throw new BrowserError(`It has pages 1 to ${pdf.pages}.`);
    const text = pdf.text[n - 1] || '', at = Math.max(0, Number(from) || 0), end = Math.min(text.length, at + PART);
    return [...head, `Page ${n} of ${pdf.pages}:`, '', text.slice(at, end) || '(no text on this page: use look)', ...(end < text.length ? ['', `The page goes on: call read with page: ${n} and from: ${end}.`] : [])].join('\n');
  }

  async #view(t, o = {}) {
    if (t.pdf && !t.refused) return this.#viewPdf(t, await this.#pdf(t), o);
    return this.#viewPage(t, o);
  }

  /** news: after a step on a page that was read already, only what is new on it. */
  async #viewPage(t, { from = 0, find = null, brief = false, news = false } = {}) {
    const snap = () => t.page.ariaSnapshot({ mode: 'ai', timeout: t.refused ? 4000 : 15_000 }).catch(() => '');
    let text = await snap();
    // caught between two pages
    if (!text && !t.refused) { await wait(1500); text = await snap(); }
    const signIn = await t.page.locator('input[type=password]:visible').count().catch(() => 0);
    const head = [`tab ${t.id}: ${t.page.url()}`, `title: ${await t.page.title().catch(() => '')}`];
    if (t.refused) {
      head.push('', `STOPPED: this leads to another page, which was not opened: ${t.refused}\nIf you need it, get a pass for that address. Then open it with the pass, or, for a form you filled in, click the same thing again with the pass.`);
      t.refused = null;
    }
    if (signIn) head.push('', 'This page has a field for a password. If it asks for a sign-in before it shows what you came for, the owner is signed out here (signed out): report that, and leave the page.');
    if (text.length < 6000 && CHECK.test(text)) head.push('', 'This looks like a refusal or a check for robots. If it is, report it and stop using this site. Do not try to get past it.');
    if (brief) return head.join('\n');
    const lines = text.split('\n'), before = t.seen?.url === t.page.url() ? t.seen.lines : null;
    t.seen = { url: t.page.url(), lines: new Set(lines) };
    if (news && before && text.length > SHORT) {
      const fresh = lines.filter((l) => !before.has(l)).join('\n'), gone = [...before].filter((l) => !t.seen.lines.has(l)).length;
      if (fresh.length < text.length / 2) return [...head, '', fresh ? `New or changed on the page:\n${fresh.slice(0, PART)}${fresh.length > PART ? '\n(there is more)' : ''}` : gone ? 'Nothing new on the page.' : 'Nothing on the page has changed in its text.', '', `${gone ? `${gone} earlier lines are gone or changed. ` : ''}The rest is as it was; read gives the whole page.`].join('\n');
    }
    if (find) {
      const want = String(find).toLowerCase(), keep = new Set();
      lines.forEach((l, i) => { if (l.toLowerCase().includes(want)) for (let k = Math.max(0, i - 2); k <= Math.min(lines.length - 1, i + 4); k++) keep.add(k); });
      // a long line (a whole list in one paragraph): the part with the word in it
      const cut = (l) => { if (l.length <= 700) return l; const k = Math.max(0, l.toLowerCase().indexOf(want) - 300); return `${k ? '…' : ''}${l.slice(k, k + 700)}…`; };
      // where lines are left out it says so: what stands below may belong to something else than what stands above
      const out = [...keep].sort((a, b) => a - b).map((i) => (i && !keep.has(i - 1) ? `  (…)\n${cut(lines[i])}` : cut(lines[i]))).join('\n');
      return [...head, '', out ? out.slice(0, PART) : `"${find}" is not on this page.`, ...(out.length > PART ? ['', `This is only a part of the places with "${find}": look for something more precise, or read the page with from.`] : [])].join('\n');
    }
    const at = Math.max(0, Number(from) || 0), end = Math.min(text.length, at + PART);
    return [...head, '', text.slice(at, end) || (t.refused || at ? '(no text)' : '(no text. A slow page may still be on its way: call read for this tab in a moment. Do not open it again.)'), ...(end < text.length ? ['', `The page goes on: ${text.length - end} more characters. Call read with from: ${end}, or with find: a word.`] : [])].join('\n');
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
      return this.#view(t, { news: true });
    });
  }

  /** Do something that may lead to another page: it opens with the pass for it, and is stopped without one. */
  /** Waits until the page stops filling itself in: many show an empty list first and fetch what is in it afterwards. */
  async #steady(t, max) {
    const until = Date.now() + Math.max(700, max);
    for (let last = null, since = Date.now(); Date.now() < until && !t.refused;) {
      const n = await Promise.race([t.page.evaluate(() => document.body?.innerText.length ?? 0).catch(() => -1), wait(1500).then(() => -1)]);
      if (n !== last) { last = n; since = Date.now(); }
      // asked for something and not answered yet, or nothing to read: a little more patience, but some pages always have a request open
      else if (Date.now() - since >= (t.asking.size || n < 1 ? 5000 : 700)) return;
      await wait(150);
    }
  }

  /** Throws when a click at a place in the window (or on el, or Enter where the keyboard is) would change something in the owner's name. */
  async #onlyLooks(t, { el = null, at = null }) {
    const name = async () => {
      if (el) return el.evaluate(nameOf, false, { timeout: 5000 });
      let frame = t.page.mainFrame(), [x, y] = at || [0, 0];
      for (let deep = 0; deep < 5; deep++) {
        const h = (await frame.evaluateHandle((p) => {
          let e = p ? document.elementFromPoint(...p) : document.activeElement;
          for (let i; e?.shadowRoot && (i = p ? e.shadowRoot.elementFromPoint(...p) : e.shadowRoot.activeElement) && i !== e;) e = i;
          return e;
        }, at && [x, y])).asElement();
        if (!h) return '';
        const inner = await h.contentFrame();
        if (!inner) return h.evaluate(nameOf, !at);
        // the box is measured from the window, a place in the frame from the frame
        const b = await h.boundingBox(), edge = await h.evaluate((e) => [e.clientLeft, e.clientTop]);
        [x, y] = [at[0] - (b?.x ?? 0) - edge[0], at[1] - (b?.y ?? 0) - edge[1]];
        frame = inner;
      }
      return '';
    };
    let found = null;
    for (let i = 0; found === null && i < 3; i++) { if (i) await wait(700); found = await Promise.race([name().catch(() => null), wait(4000).then(() => null)]); }
    if (found === null && !el) throw new BrowserError('The page is busy, so it is not known what is there to press. Look again, then try once more.');
    if (found && this.changes(found)) throw new BrowserError(`"${found}" was not pressed: it may save, change or order something in the owner's name. Only look and search here. Steps before it, if any, were done.`);
  }

  async #leading(t, pass, fn) {
    t.refused = null;
    t.grant = pass && { url: plain(pass.url), domains: pass.domains, id: null, click: true };
    if (pass) t.at = pass.url;
    try {
      // a new tab would load before anything could stop it
      await t.page.evaluate(() => { for (const e of document.querySelectorAll('a[target], form[target], base[target]')) e.removeAttribute('target'); window.open = (u) => { if (u) location.href = u; return null; }; }).catch(() => {});
      await fn();
      await wait(700);
      if (t.grant?.id) await t.page.waitForLoadState('load', { timeout: 25_000 }).catch(() => {});
      await this.#steady(t, 6000);
    } finally { t.grant = null; }
  }

  /** Press something. pass: for a click that leads to another page (it was stopped before). */
  click(id, ref, pass = null) {
    const t = this.tab(id);
    return this.#turn(t, async () => {
      await this.#leading(t, pass, async () => {
        const el = this.#ref(t, ref);
        await this.#onlyLooks(t, { el });
        await el.click({ timeout: 8000, noWaitAfter: true }).catch((e) => { throw new BrowserError(`${ref} could not be clicked: ${String(e.message).split('\n')[0]}. Read the page again for its refs.`); });
      });
      return this.#view(t, { news: true });
    });
  }

  /**
   * Work with a page by hand, for a viewer whose parts have no ref: steps in order, at places in the window as look shows
   * it. Returns { text, picture }: what the page led to, if anything, and how it looks afterwards.
   */
  act(id, steps, pass = null) {
    const t = this.tab(id);
    const at = (xy) => {
      const [x, y] = Array.isArray(xy) ? xy.map(Number) : [];
      if (!(x >= 0 && x < WIDTH && y >= 0 && y < HEIGHT)) throw new BrowserError(`A place is [x, y] in the picture that look gives of the window: 0 to ${WIDTH - 1}, 0 to ${HEIGHT - 1}.`);
      return [x, y];
    };
    if (!Array.isArray(steps) || !steps.length || steps.length > 20) throw new BrowserError('Give 1 to 20 steps.');
    const mid = [WIDTH / 2, HEIGHT / 2];
    const run = steps.map((s) => {
      const m = t.page.mouse;
      if (s.do === 'click' || s.do === 'double_click') { const p = at(s.at); return async () => { await this.#onlyLooks(t, { at: p }); await m.click(...p, { clickCount: s.do === 'click' ? 1 : 2 }); }; }
      if (s.do === 'hover') { const p = at(s.at); return () => m.move(...p); }
      if (s.do === 'scroll') {
        const p = at(s.at || mid), dy = Number(s.down) || 0, dx = Number(s.right) || 0;
        if (!dx && !dy) throw new BrowserError('A scroll needs down or right, in pixels (negative: up or left).');
        return async () => { await m.move(...p); if (s.ctrl) await t.page.keyboard.down('Control'); try { await m.wheel(dx, dy); } finally { if (s.ctrl) await t.page.keyboard.up('Control'); } };
      }
      if (s.do === 'drag') { const a = at(s.at), b = at(s.to); return async () => { await m.move(...a); await m.down(); try { await m.move(...b, { steps: 12 }); } finally { await m.up(); } }; }
      if (s.do === 'key') { if (!KEYS.has(s.key)) throw new BrowserError(`The keys are ${[...KEYS].join(', ')}.`); return async () => { await this.#noSignIn(t); if (s.key === 'Enter' || s.key === 'Space') await this.#onlyLooks(t, {}); await t.page.keyboard.press(s.key); }; }
      if (s.do === 'type') return async () => { await this.#noSignIn(t); await t.page.keyboard.insertText(String(s.text ?? '').slice(0, 500)); };
      if (s.do === 'wait') return () => wait(Math.min(10, Math.max(0, Number(s.seconds) || 1)) * 1000);
      throw new BrowserError('A step does one of: click, double_click, hover, scroll, drag, key, type, wait.');
    });
    return this.#turn(t, async () => {
      await this.#leading(t, pass, async () => { for (const step of run) { await step(); await wait(250); if (t.refused) break; } });
      const text = await this.#view(t, { brief: true });
      return { text, picture: await this.#picture(t) };
    });
  }

  /** Throws when what has the keyboard belongs to a form with a password. */
  async #noSignIn(t) {
    for (const f of t.page.frames()) {
      const secret = await f.evaluate(() => { let e = document.activeElement; while (e?.shadowRoot?.activeElement) e = e.shadowRoot.activeElement; return Boolean(e && (e.type === 'password' || e.form?.querySelector('input[type=password]'))); }).catch(() => false);
      if (secret) throw new BrowserError('That is a form to sign in with. You never sign in: report that the owner is signed out here, or leave the page.');
    }
  }

  /**
   * A JPEG of the page as the window shows it, of one part (ref), of all of it (full: 5000 pixels, counted from `from`), or of an
   * area [x, y, width, height] of the window, drawn larger: what the page has of detail there shows, as on a sharper screen.
   */
  /** of: the address of the page it has to be a picture of (one that a project keeps). */
  look(id, { of = null, ...o } = {}) {
    const t = this.tab(id);
    return this.#turn(t, async () => {
      if (of != null) {
        if (![t.at, t.page.url()].some((u) => u && plain(u) === plain(of))) throw new BrowserError(`This tab does not show the page that the picture is to be kept of: ${of}`);
        if (!o.ref && !o.full && !o.area && !await this.#pdf(t)) o.area = [0, 0, WIDTH, HEIGHT];   // drawn sharper than the plain window
      }
      const picture = await this.#picture(t, o);
      const high = o.full && !o.area && !o.ref && !await this.#pdf(t) ? await t.page.evaluate(() => document.documentElement.scrollHeight).catch(() => 0) : 0;
      const end = Math.max(0, Number(o.from) || 0) + FULL;
      return { picture, more: high > end ? `The page is ${high} pixels high, and this ends at ${end}: look again with full and from: ${end} for what follows.` : '' };
    });
  }

  async #picture(t, { ref = null, full = false, from = 0, area = null, page = null } = {}) {
    const pdf = await this.#pdf(t);
    if (pdf) {
      const n = page == null ? Number(/#(?:.*&)?page=(\d+)/.exec(t.at || '')?.[1]) || 1 : Number(page);
      if (!(Number.isInteger(n) && n >= 1 && n <= pdf.pages)) throw new BrowserError(`It has pages 1 to ${pdf.pages}.`);
      const a = area && area.map(Number);
      if (a && !(a.length === 4 && a[0] >= 0 && a[1] >= 0 && a[2] >= 20 && a[3] >= 20 && a[0] + a[2] <= 1500 && a[1] + a[3] <= 1500)) throw new BrowserError('An area is [x, y, width, height] in the picture that look gives of that page, at least 20 each way.');
      return pdfPicture(pdf.file, n, a);
    }
    if (area) {
      const [x, y, w, h] = Array.isArray(area) ? area.map(Number) : [];
      if (!(x >= 0 && y >= 0 && w >= 20 && h >= 20 && x + w <= WIDTH && y + h <= HEIGHT)) throw new BrowserError(`An area is [x, y, width, height] within the window: ${WIDTH} wide and ${HEIGHT} high, at least 20 each way.`);
      const scale = Math.min(6, 1500 / Math.max(w, h));
      // Chrome counts from the top of the page, not of the window
      const take = async () => { const { cssVisualViewport: v } = await t.cdp.send('Page.getLayoutMetrics'); return t.cdp.send('Page.captureScreenshot', { format: 'jpeg', quality: 85, clip: { x: x + v.pageX, y: y + v.pageY, width: w, height: h, scale } }); };
      const shot = await Promise.race([take(), wait(20_000)]).catch((e) => { throw new BrowserError(`No picture: ${String(e.message).split('\n')[0]}`); });
      if (!shot) throw new BrowserError('No picture: the page took too long.');
      return Buffer.from(shot.data, 'base64');
    }
    const o = { type: 'jpeg', quality: 75, scale: 'css', timeout: 15_000 };
    if (ref) await this.#ref(t, ref).scrollIntoViewIfNeeded({ timeout: 5000 }).catch(() => {});
    try { return await (ref ? this.#ref(t, ref).screenshot(o) : t.page.screenshot({ ...o, ...(full ? { fullPage: true, clip: await t.page.evaluate(([from, most]) => { const high = document.documentElement.scrollHeight, y = Math.max(0, Math.min(from, high - 100)); return { x: 0, y, width: innerWidth, height: Math.min(high - y, most) }; }, [Number(from) || 0, FULL]) } : {}) })); } catch (e) {
      throw new BrowserError(`No picture: ${String(e.message).split('\n')[0]}`);
    }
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
