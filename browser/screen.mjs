// The sign-in page: the browser's window on the owner's phone or computer, so that a person signs in and nobody writes a
// password in a file or a chat. It is there only for the minutes it was asked for, over https with a certificate made here,
// and opens with a code that works once. What is typed is passed on and never logged.
//
// Behind the code is the browser with every sign-in and no passes, so the code is written only in the container's log, as the
// setup page's is: a session that has the browser's token can open this page, but can't get in.

import https from 'node:https';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { accept } from './websocket.mjs';

const PAGE = path.join(path.dirname(fileURLToPath(import.meta.url)), 'screen.html');
const CSP = "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data:; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'";
const KEYS = new Set(['Enter', 'Tab', 'Shift+Tab', 'Backspace', 'Delete', 'Escape', 'ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown', 'Home', 'End', 'PageUp', 'PageDown', 'Control+a']);
const WRONG = 5;   // wrong codes until it closes

/** The certificate, made the first time (openssl). */
export function certificate(dir) {
  const key = path.join(dir, 'screen-key.pem'), cert = path.join(dir, 'screen-cert.pem');
  const good = () => { try { return Date.parse(new crypto.X509Certificate(fs.readFileSync(cert)).validTo) > Date.now() + 864e5 && fs.existsSync(key); } catch { return false; } };
  if (!good()) {
    fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
    execFileSync('openssl', ['req', '-x509', '-newkey', 'ec', '-pkeyopt', 'ec_paramgen_curve:prime256v1', '-nodes', '-days', '700', '-subj', '/CN=buildbox browser', '-keyout', key, '-out', cert], { stdio: 'ignore' });
    fs.chmodSync(key, 0o600);
  }
  return { key: fs.readFileSync(key), cert: fs.readFileSync(cert) };
}

const same = (a, b) => { const h = (x) => crypto.createHash('sha256').update(String(x)).digest(); return crypto.timingSafeEqual(h(a), h(b)); };

/**
 * Open the page on `port` for `minutes`. browser: the Browser. urls: the sites to open tabs for.
 * Resolves to { code, until, port, closed (a promise), stop(why) }.
 */
export async function openScreen(browser, { dir, port, host = '0.0.0.0', minutes = 20, urls = [], log = () => {} }) {
  const tls = certificate(dir);
  const code = Array.from({ length: 8 }, () => crypto.randomInt(10)).join(''), token = crypto.randomBytes(32).toString('hex');
  const html = fs.readFileSync(PAGE);
  const letGo = browser.hold();
  const pages = [];
  let active = null, socket = null, cdp = null, used = false, wrong = 0, over = false, attaching = Promise.resolve(), W = 430, H = 720, S = 1;
  let closed; const done = new Promise((r) => { closed = r; });

  const add = (p) => {
    pages.push(p); active = p;
    p.on('close', () => { pages.splice(pages.indexOf(p), 1); if (active === p) { active = pages.at(-1) || null; attach(); } else tabs(); });
    attach();
  };
  const send = (o) => { if (socket) socket.send(JSON.stringify(o)); };
  const hostOf = (p) => { try { return new URL(p.url()).host; } catch { return ''; } };
  async function tabs() { send({ tabs: await Promise.all(pages.map(async (p, i) => ({ i, on: p === active, host: hostOf(p), title: (await p.title().catch(() => '')).slice(0, 80) }))) }); }
  async function detach() {
    const c = cdp; cdp = null;
    if (!c) return;
    await c.send('Page.stopScreencast').catch(() => {});
    await c.send('Emulation.clearDeviceMetricsOverride').catch(() => {});
    await c.detach().catch(() => {});
  }
  function attach() {
    attaching = attaching.then(async () => {
      await detach();
      const p = active;
      if (over || !socket || !p) return;
      await p.bringToFront();
      const c = cdp = await p.context().newCDPSession(p);
      c.on('Page.screencastFrame', (f) => { send({ f: f.data }); c.send('Page.screencastFrameAck', { sessionId: f.sessionId }).catch(() => {}); });
      await c.send('Emulation.setDeviceMetricsOverride', { width: W, height: H, deviceScaleFactor: S, mobile: false });
      await c.send('Page.startScreencast', { format: 'jpeg', quality: 70, maxWidth: Math.round(W * S), maxHeight: Math.round(H * S) });
      await tabs();
    }).catch(() => {});
    return attaching;
  }
  const at = (xy) => [Number(xy[0]) * W, Number(xy[1]) * H];
  async function input(m) {
    if (m.done) return stop('you pressed Done');
    if (m.size) {
      const [w, h, s] = m.size.map(Number);
      if (![w, h, s].every(Number.isFinite)) return;
      W = Math.round(Math.min(1920, Math.max(320, w))); H = Math.round(Math.min(1400, Math.max(300, h))); S = Math.min(2, Math.max(1, s));
      return attach();
    }
    if (Number.isInteger(m.tab) && pages[m.tab]) { active = pages[m.tab]; return attach(); }
    const p = active;
    if (!p) return;
    if (m.move) await p.mouse.move(...at(m.move));
    else if (m.tap) { await p.mouse.click(...at(m.tap)); setTimeout(tabs, 1200); }
    else if (m.scroll) await p.mouse.wheel(0, Number(m.scroll) || 0);
    else if (typeof m.text === 'string') await p.keyboard.insertText(m.text.slice(0, 5000));
    else if (KEYS.has(m.key)) { await p.keyboard.press(m.key); setTimeout(tabs, 1500); }
    else if (m.back) { p.goBack().catch(() => {}); setTimeout(tabs, 1500); }
    else if (typeof m.go === 'string' && /^https:\/\//.test(m.go)) { p.goto(m.go).catch(() => {}); setTimeout(tabs, 2500); }
  }

  const server = https.createServer(tls, async (req, res) => {
    res.setHeader('Content-Security-Policy', CSP); res.setHeader('Cache-Control', 'no-store'); res.setHeader('X-Content-Type-Options', 'nosniff'); res.setHeader('Referrer-Policy', 'no-referrer');
    if (req.method === 'GET' && req.url === '/') { res.setHeader('Content-Type', 'text/html; charset=utf-8'); return res.end(html); }
    if (req.method === 'POST' && req.url === '/code') {
      let body = '';
      for await (const c of req) { body += c; if (body.length > 100) return req.destroy(); }
      if (over || used || !same(body.replace(/\s/g, ''), code)) {
        res.statusCode = 403; res.end();
        if (!used && ++wrong >= WRONG) stop('too many wrong codes');
        return undefined;
      }
      used = true;
      log('the sign-in page was opened with its code');
      res.setHeader('Set-Cookie', `s=${token}; Secure; HttpOnly; SameSite=Strict; Path=/`);
      return res.end();
    }
    res.statusCode = 404;
    return res.end();
  });
  server.on('upgrade', (req, sock, head) => {
    const cookie = /(?:^|;\s*)s=([0-9a-f]{64})/.exec(req.headers.cookie || '')?.[1] || '';
    if (over || !same(cookie, token) || req.headers.origin !== `https://${req.headers.host}`) return sock.destroy();
    let turn = Promise.resolve();
    socket?.close();
    const ws = socket = accept(req, sock, head, {
      // in order: a tap, then the text for the field that was tapped. The first message is the window's size
      message: (text) => { turn = turn.then(() => input(JSON.parse(text))).catch(() => {}); },
      close: () => { if (socket === ws) { socket = null; detach(); } },
    });
    return undefined;
  });
  const timer = setTimeout(() => stop('the time is up'), minutes * 60_000);

  function stop(why = 'closed') {
    if (over) return;
    over = true;
    clearTimeout(timer);
    send({ end: why });
    browser.onStray = null;
    log(`the sign-in page is closed: ${why}`);
    const s = socket; socket = null;
    setTimeout(async () => {
      s?.close();
      server.close(); server.closeAllConnections();
      await detach();
      await Promise.all(pages.slice().map((p) => p.close().catch(() => {})));
      letGo();
      closed(why);
    }, 200);
  }

  try {
    await new Promise((resolve, reject) => server.once('error', reject).listen(port, host, resolve));
    browser.onStray = (p) => { if (over) return false; add(p); return true; };
    for (const u of urls.length ? urls : [null]) {
      const p = await browser.page();
      add(p);
      if (u) p.goto(u).then(tabs, () => {});
    }
    active = pages[0];
  } catch (e) { stop('it could not be opened'); throw e; }
  log(`the sign-in page is open for ${minutes} minutes. Its code, which works once: ${code}`);
  return { code, until: new Date(Date.now() + minutes * 60_000), port: server.address().port, closed: done, stop };
}
