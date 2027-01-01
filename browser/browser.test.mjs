// The browser: the passes, the way out, and the browser itself on a small website served from this process. The parts with a
// browser are skipped where there is none (BROWSER_EXE names one).
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import https from 'node:https';
import crypto from 'node:crypto';
import { passChecker, MAX_MS } from './pass.mjs';
import { startEgress } from './egress.mjs';
import { startService } from './service.mjs';
import { changes, changesWith } from './chrome.mjs';
import { connect, hashToken } from './connect.mjs';

const made = [];
const tmpdir = () => { const d = fs.mkdtempSync(path.join(os.tmpdir(), 'buildbox-browser-')); made.push(d); return d; };
after(() => { for (const d of made) fs.rmSync(d, { recursive: true, force: true, maxRetries: 5 }); });

// a project's half, as README.md shows it
const newProject = () => { const { privateKey, publicKey } = crypto.generateKeyPairSync('ed25519'); return { key: privateKey, publicKey: publicKey.export({ format: 'jwk' }).x }; };
function signPass(key, { url, domains = [], keep = null }, { ms = 180_000 } = {}) {
  const body = Buffer.from(JSON.stringify({ u: url, ...(keep ? { k: 'keep', p: keep } : { d: domains }), e: Date.now() + ms, n: crypto.randomUUID() })).toString('base64url');
  return `${body}.${crypto.sign(null, Buffer.from(body), key).toString('base64url')}`;
}

test('a pass is good for one page, once, for a short time, and only from a project whose key the browser has', () => {
  const a = newProject(), b = newProject(), check = passChecker([a.publicKey, b.publicKey]), url = 'https://archive.example/a?b=1';
  const pass = signPass(a.key, { url, domains: ['archive.example'] });
  assert.deepEqual(check(pass), { url, domains: ['archive.example'] });
  assert.throws(() => check(pass), /used already/);
  assert.equal(check(signPass(b.key, { url })).url, url);
  assert.throws(() => check(signPass(a.key, { url }, { ms: -1 })), /run out/);
  assert.throws(() => check(signPass(a.key, { url }, { ms: MAX_MS + 60_000 })), /not a pass/);
  assert.throws(() => check(signPass(newProject().key, { url })), /not a pass/);
  assert.throws(() => check(signPass(a.key, { url: 'file:///etc/passwd' })), /not a pass/);
  const [body, sig] = signPass(a.key, { url }).split('.');
  const other = Buffer.from(Buffer.from(body, 'base64url').toString().replace('archive.example', 'another.example')).toString('base64url');
  assert.throws(() => check(`${other}.${sig}`), /not a pass/);
  for (const x of ['', null, 'x', 'a.b.c', `${body}.`]) assert.throws(() => check(x), /not a pass/);
  // the leave to keep a picture opens no page, and the other way round; the wrong try does not use it up
  const keep = signPass(a.key, { url: 'https://project.example/k/1', keep: url }), open = signPass(a.key, { url });
  assert.throws(() => check(keep), /for keeping a picture/);
  assert.deepEqual(check(keep, 'keep'), { url: 'https://project.example/k/1', page: url });
  assert.throws(() => check(open, 'keep'), /for opening a page/);
  assert.equal(check(open).url, url);
});

test('connect gives Claude Code the token, and returns only its hash', () => {
  const calls = [];
  const hash = connect('http://192.168.1.10:4451', (args) => calls.push(args) > 0);
  const add = calls.at(-1), token = /^Authorization: Bearer (\S{32})$/.exec(add.at(-1))[1];
  assert.equal(hash, hashToken(token));
  assert.ok(add.includes('http://192.168.1.10:4451/mcp') && add.includes('buildbox-browser'));
  assert.throws(() => connect('http://192.168.1.10:4451', () => false), /failed/);
});

// ---------- the browser ----------

/** A PDF of three pages with a line of text each. */
const PDF = (() => {
  const objs = ['<</Type/Catalog/Pages 2 0 R>>', '<</Type/Pages/Count 3/Kids[3 0 R 4 0 R 5 0 R]>>'], lines = ['Title page', 'Oswin Quarrel, miller', 'Index of names'], at = [];
  for (let i = 0; i < 3; i++) objs.push(`<</Type/Page/Parent 2 0 R/MediaBox[0 0 400 500]/Contents ${6 + i} 0 R/Resources<</Font<</F 9 0 R>>>>>>`);
  for (const l of lines) { const c = `BT /F 20 Tf 60 250 Td (${l}) Tj ET`; objs.push(`<</Length ${c.length}>>stream\n${c}\nendstream`); }
  objs.push('<</Type/Font/Subtype/Type1/BaseFont/Helvetica>>');
  let s = '%PDF-1.4\n';
  objs.forEach((o, i) => { at.push(s.length); s += `${i + 1} 0 obj${o}endobj\n`; });
  return Buffer.from(`${s}xref\n0 ${objs.length + 1}\n0000000000 65535 f \n${at.map((a) => `${String(a).padStart(10, '0')} 00000 n \n`).join('')}trailer<</Size ${objs.length + 1}/Root 1 0 R>>\nstartxref\n${s.length}\n%%EOF`, 'latin1');
})();

/** The width and height of a JPEG. */
const size = (im) => { const b = Buffer.from(im.data, 'base64'); for (let i = 2; ;) { const m = b[i + 1], n = b.readUInt16BE(i + 2); if (m >= 0xc0 && m <= 0xc2) return [b.readUInt16BE(i + 7), b.readUInt16BE(i + 5)]; i += 2 + n; } };

let site, base, got = [], sent = [];
before(async () => {
  site = http.createServer((req, res) => {
    if (req.url.startsWith('/keep/')) {   // the project's side of keeping a picture
      const parts = [];
      return void req.on('data', (c) => parts.push(c)).on('end', () => {
        sent.push({ to: `${req.method} ${req.url}`, type: req.headers['content-type'], data: Buffer.concat(parts).toString('base64') });
        if (req.url === '/keep/moved') { res.writeHead(302, { Location: '/keep/1' }); return res.end(); }
        res.writeHead(req.url === '/keep/no' ? 410 : 200).end(req.url === '/keep/no' ? 'The task has ended.' : 'Kept as scan.jpg.');
      });
    }
    let body = '';
    req.on('data', (c) => { body += c; }).on('end', () => {
      got.push(`${req.method} ${req.headers.host.split(':')[0]}${req.url}${body ? ` ${body}` : ''}`);
      const html = (h) => { res.setHeader('Content-Type', 'text/html; charset=utf-8'); res.end(`<!doctype html><title>Test</title>${h}`); };
      const port = req.socket.localPort;
      if (req.url === '/away') { res.writeHead(302, { Location: `http://localhost:${port}/other` }); return res.end(); }
      if (req.url === '/moved') { res.writeHead(302, { Location: '/book' }); return res.end(); }
      if (req.url === '/login') return html('<form method=post action=/in><input name=u aria-label=Name><input name=p type=password aria-label=Password><button>Sign in</button></form>');
      if (req.url === '/form') return html('<form method=post action=/result><input name=q aria-label="Family name"><button>Search</button></form>');
      if (req.url === '/result') return html(`<h1>Result for ${body.replace(/[^\w=]/g, '')}</h1>`);
      if (req.url === '/first') return html(got.filter((u) => u.endsWith('/first')).length > 1 ? '<h1>The register</h1>' : '<script>setTimeout(() => location.reload(), 900)</script>');
      if (req.url === '/quick') return html(got.filter((u) => u.endsWith('/quick')).length > 1 ? '<h1>The index</h1>' : '<script>location.replace(location.href)</script>');
      if (req.url === '/round') return html('<script>location.reload()</script>');
      if (req.url === '/empty') return html('');
      if (req.url === '/script') return html('<h1>Here</h1><script>setTimeout(() => { location.href = "/hidden"; }, 50)</script>');
      if (req.url === '/viewer') return html(`<body style="margin:0;height:3000px"><canvas id=c width=1280 height=800 style="display:block"></canvas><a href="/page/7" style="position:absolute;left:600px;top:850px">x</a><script>
        const g = c.getContext('2d'); let z = 1, X = 0, Y = 0, d; const paint = () => { g.fillStyle = '#eee'; g.fillRect(0, 0, 1280, 800); g.fillStyle = '#c00'; g.fillRect(X, Y, 100 * z, 100 * z); document.title = 'z' + z + ' x' + Math.round(X) + ' y' + Math.round(Y); };
        c.onwheel = (e) => { e.preventDefault(); z *= e.deltaY < 0 ? 2 : .5; paint(); }; c.onmousedown = (e) => { d = [e.clientX - X, e.clientY - Y]; }; onmousemove = (e) => { if (d) { X = e.clientX - d[0]; Y = e.clientY - d[1]; paint(); } }; onmouseup = () => { d = null; };
        onkeydown = (e) => { if (e.key === 'ArrowRight') { X += 10; paint(); } }; paint();</script>`);
      if (req.url === '/register') { res.setHeader('Content-Type', 'text/html'); return res.end(`<!doctype html><title>Register</title><select aria-label="Page" onchange="document.getElementById('p').textContent = 'You are at page ' + this.value"><option>1</option><option>46</option></select><button onclick="document.getElementById('p').remove()">Hide</button><p id=p>You are at page 1</p>${Array.from({ length: 400 }, (_, i) => `<p>Entry ${i} of Nether Example, with some words about it</p>`).join('')}`); }
      if (req.url === '/own') return html(`<body style="margin:0"><button id=s style="position:absolute;left:100px;top:100px;width:100px;height:40px" onclick="document.title='SAVED'"><b>Gem</b></button><button style="position:absolute;left:300px;top:100px;width:100px;height:40px" onclick="document.title='searched'">Gem søgning</button>
        <iframe style="position:absolute;left:100px;top:300px;width:400px;height:200px;border:5px solid" srcdoc="<body style='margin:0'><button style='position:absolute;left:50px;top:50px;width:100px;height:40px' onclick='parent.document.title=&quot;SAVED&quot;'>Save to tree</button>"></iframe>
        <form onsubmit="document.title='SAVED';return false" style="position:absolute;left:600px;top:100px"><input aria-label=Note><input type=submit value=Slet></form>`);
      if (req.url === '/late') return html(`<div id=l>Loading</div><script>setTimeout(() => fetch('/item').then((r) => r.text()).then(() => { l.innerHTML = Array.from({ length: 50 }, (_, i) => '<p style="height:200px">Hit ' + i + '</p>').join(''); }), 300)</script>`);
      if (req.url === '/item') return void setTimeout(() => res.end('x'), 3500);
      if (req.url.startsWith('/book.pdf')) { res.setHeader('Content-Type', 'application/pdf'); return res.end(PDF); }
      if (req.url === '/get?id=5') { res.setHeader('Content-Type', 'application/octet-stream'); res.setHeader('Content-Disposition', 'attachment; filename="book.pdf"'); return res.end(PDF); }
      if (req.url === '/broken.pdf') { res.setHeader('Content-Type', 'application/pdf'); return res.end('nothing of the kind'); }
      if (req.url === '/slow.pdf') { res.setHeader('Content-Type', 'application/pdf'); res.write(PDF.subarray(0, 300)); setTimeout(() => res.end(PDF.subarray(300)), 2500); return undefined; }
      if (/^\/(cut|once)\.pdf$/.test(req.url)) {
        res.setHeader('Content-Type', 'application/pdf');
        if (req.url === '/once.pdf' && got.filter((u) => u.endsWith('/once.pdf')).length > 1) return res.end(PDF);
        return res.end(PDF.subarray(0, 700));   // it ends too early, and says nothing of it
      }
      if (req.url === '/long') return html(`<p>${'A line of the register. '.repeat(1500)}The last entry: Oswin Quarrel. ${'More lines. '.repeat(200)}</p>`);
      return html(`<h1>Book ${req.url}</h1><a href="/page/5">Next page</a> <a href="/tab" target=_blank>In a new tab</a><img alt=scan width=200 height=100 src="data:image/gif;base64,R0lGODlhAQABAAAAACw=">`);
    });
  });
  await new Promise((r) => site.listen(0, r));
  base = `http://127.0.0.1:${site.address().port}`;
});
after(() => { site.close(); site.closeAllConnections(); });

test('the browser\'s way out leads to websites only, not to the home network', async () => {
  const out = await startEgress();
  const via = (path, connect) => new Promise((resolve) => {
    const req = http.request({ host: '127.0.0.1', port: out.port, ...(connect ? { method: 'CONNECT', path } : { path }) });
    req.on('response', (r) => { r.resume(); resolve(r.statusCode); }).on('connect', (r, s) => { s.destroy(); resolve(r.statusCode); }).on('error', () => resolve('cut')).end();
  });
  got = [];
  assert.equal(await via(`${base}/`), 403);
  for (const h of ['127.0.0.1:443', '192.168.1.1:80', '[::1]:443', 'localhost:443', '10.0.0.5:22']) assert.equal(await via(h, true), 403, h);
  assert.deepEqual(got, []);
  await out.close();
});

const EXE = [process.env.BROWSER_EXE, '/usr/bin/google-chrome', 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe', '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'].find((f) => f && fs.existsSync(f)) || null;
const freePort = () => new Promise((r) => { const s = http.createServer().listen(0, '127.0.0.1', () => { const { port } = s.address(); s.close(() => r(port)); }); });

async function service(t, more = {}) {
  if (!EXE) { t.skip('no browser on this machine'); return null; }
  const { key, publicKey } = newProject(), token = crypto.randomUUID(), log = [], screenPort = await freePort();
  const s = await startService({ keys: [publicKey], tokenHash: hashToken(token), dir: tmpdir(), port: 0, screenPort, host: '127.0.0.1', exe: EXE, headless: true, local: true, log: (x) => log.push(x), ...more });
  t.after(() => s.close());
  const post = (auth, body) => fetch(`http://127.0.0.1:${s.port}/mcp`, { method: 'POST', headers: { 'Content-Type': 'application/json', ...(auth ? { Authorization: `Bearer ${auth}` } : {}) }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, ...body }) });
  const call = async (name, args = {}) => { const { result } = await (await post(token, { method: 'tools/call', params: { name, arguments: args } })).json(); return { text: result.content[0].text, image: result.content[1], isError: result.isError }; };
  const pass = (path) => signPass(key, { url: base + path, domains: ['127.0.0.1'] });
  return { s, call, pass, key, post, log, screenPort, ref: (text, name) => new RegExp(`${name}"[^\\n]*\\[ref=(\\w+)\\]`).exec(text)?.[1] };
}

test('the browser opens only what it has a pass for', { timeout: 120_000 }, async (t) => {
  const x = await service(t);
  if (!x) return;
  const { call, pass, post, ref } = x;
  assert.equal((await post(null, { method: 'tools/list' })).status, 401);
  assert.equal((await post('wrong', { method: 'tools/list' })).status, 401);
  got = [];
  assert.match((await call('open', { pass: 'made.up' })).text, /not a pass/);
  assert.deepEqual(got, []);

  const p = await call('open', { pass: pass('/book') });
  assert.match(p.text, /^tab 1: .*\/book/, p.text);
  assert.match(p.text, /Book \/book/);
  // a link, also one that wants a new tab, is stopped and named; a click with a pass follows it
  const stopped = await call('click', { tab: 1, ref: ref(p.text, 'Next page') });
  assert.match(stopped.text, /STOPPED: .*\/page\/5/);
  assert.match((await call('click', { tab: 1, ref: ref(stopped.text, 'In a new tab') })).text, /STOPPED: .*\/tab/);
  assert.deepEqual(got.filter((u) => /page|tab/.test(u)), [], 'nothing reached the site');
  const again = await call('read', { tab: 1 });
  assert.match((await call('click', { tab: 1, ref: ref(again.text, 'Next page'), pass: pass('/page/5') })).text, /Book \/page\/5/);

  // a redirect inside the archive is followed, one to another site is not; nor is a page's own script
  assert.match((await call('open', { pass: pass('/moved'), tab: 1 })).text, /Book \/book/);
  assert.match((await call('open', { pass: pass('/away'), tab: 1 })).text, /STOPPED: .*localhost.*\/other/);
  assert.ok(!got.some((u) => u.includes('/other')));
  assert.match((await call('open', { pass: pass('/script'), tab: 1 })).text, /STOPPED: .*\/hidden/);
  assert.ok(!got.some((u) => u.includes('/hidden')));

  // a page that loads itself once more on a first visit opens with its one pass; one that goes on doing so is stopped
  assert.match((await call('open', { pass: pass('/first'), tab: 1 })).text, /The register/);
  assert.match((await call('open', { pass: pass('/quick'), tab: 1 })).text, /The index/);
  assert.match((await call('open', { pass: pass('/round'), tab: 1 })).text, /STOPPED: .*\/round/);
  assert.equal(got.filter((u) => u.endsWith('/round')).length, 2);
  assert.match((await call('open', { pass: pass('/empty'), tab: 1 })).text, /no text\. A slow page/);

  // a form keeps what was filled in: the same button, with a pass
  let f = await call('open', { pass: pass('/form'), tab: 1 });
  f = await call('fill', { tab: 1, fields: [{ ref: ref(f.text, 'Family name'), value: 'Quarrel' }] });
  const held = await call('click', { tab: 1, ref: ref(f.text, 'Search') });
  assert.match(held.text, /STOPPED: .*\/result/);
  assert.match((await call('click', { tab: 1, ref: ref(held.text, 'Search'), pass: pass('/result') })).text, /Result for q=Quarrel/);

  // never a sign-in
  const l = await call('open', { pass: pass('/login'), tab: 1 });
  assert.match(l.text, /signed out here/);
  for (const name of ['Name', 'Password']) {
    const r = await call('fill', { tab: 1, fields: [{ ref: ref(l.text, name), value: 'x' }] });
    assert.ok(r.isError && /You never sign in/.test(r.text), r.text);
  }

  const long = await call('open', { pass: pass('/long'), tab: 1 });
  assert.match(long.text, /The page goes on/);
  const found = (await call('read', { tab: 1, find: 'quarrel' })).text;
  assert.ok(/The last entry: Oswin Quarrel/.test(found) && found.length < 2500, `${found.length} characters`);
  const pic = await call('look', { tab: 1 });
  assert.equal(pic.image.mimeType, 'image/jpeg');
  assert.equal(Buffer.from(pic.image.data, 'base64').readUInt16BE(0), 0xffd8);
  const whole = await call('look', { tab: 1, full: true });
  assert.ok(!whole.isError && Buffer.from(whole.image.data, 'base64').length > Buffer.from(pic.image.data, 'base64').length, whole.text);

  // the same page at another place is loaded again, as a PDF at another page has to be
  await call('open', { pass: pass('/book#page=1'), tab: 1 });
  got = [];
  assert.match((await call('open', { pass: pass('/book#page=9'), tab: 1 })).text, /\/book#page=9/);
  assert.equal(got.filter((u) => u.includes('/book')).length, 1);

  // no tab free: the pass is not used up
  for (let i = 2; i <= 9; i++) assert.match((await call('open', { pass: pass('/book') })).text, new RegExp(`^tab ${i}:`));
  const kept = pass('/book');
  assert.match((await call('open', { pass: kept })).text, /9 pages are open already[^]*pass is still good/);
  await call('close', { tab: 1 });
  assert.match((await call('read', { tab: 1 })).text, /no such tab/);
  assert.match((await call('open', { pass: kept })).text, /^tab 10:/);
});

test('a PDF is fetched once, and then has its text, a search and pictures of its pages', { timeout: 120_000 }, async (t) => {
  const x = await service(t);
  if (!x) return;
  const { call, pass, s, ref } = x;
  got = [];
  const p = await call('open', { pass: pass('/book.pdf#page=2') });
  if (p.isError && /poppler-utils/.test(p.text)) return t.skip(p.text);
  assert.match(p.text, /A PDF of 3 pages[^]*Page 2 of 3:\s+Oswin Quarrel, miller/, p.text);
  assert.match((await call('read', { tab: 1, page: 3 })).text, /Index of names/);
  assert.match((await call('read', { tab: 1, find: 'quarrel' })).text, /in 1 place:\s+page 2: …Oswin Quarrel, miller…/);
  assert.match((await call('read', { tab: 1, find: 'Nobody' })).text, /is not in its text/);
  assert.ok((await call('read', { tab: 1, page: 4 })).isError);
  const whole = await call('look', { tab: 1, page: 2 }), part = await call('look', { tab: 1, page: 2, area: [100, 650, 750, 150] });
  assert.deepEqual([size(whole.image), size(part.image)], [[1200, 1500], [1500, 300]]);
  assert.match((await call('open', { pass: pass('/book.pdf#page=1'), tab: 1 })).text, /Title page/);
  assert.equal(got.filter((u) => u.includes('.pdf')).length, 1, 'one request to the site');

  // one that arrives incomplete is fetched once more by itself, and not again and again
  assert.match((await call('open', { pass: pass('/once.pdf'), tab: 1 })).text, /A PDF of 3 pages/);
  const cut = await call('open', { pass: pass('/cut.pdf'), tab: 1 });
  assert.ok(cut.isError && /only its first .* arrived\. That can be chance/.test(cut.text), cut.text);
  assert.deepEqual(['/once.pdf', '/cut.pdf'].map((x) => got.filter((u) => u.endsWith(x)).length), [2, 2]);

  // a step on a long page answers with what is new, not with all of it again
  const reg = await call('open', { pass: pass('/register'), tab: 1 });
  const turned = await call('fill', { tab: 1, fields: [{ ref: ref(reg.text, 'Page'), value: '46' }] });
  assert.match(turned.text, /New or changed on the page:[^]*You are at page 46/);
  assert.ok(turned.text.length < 1500 && !turned.text.includes('Entry 7 '), `${turned.text.length} characters`);
  assert.match((await call('click', { tab: 1, ref: ref(reg.text, 'Hide') })).text, /earlier lines are gone or changed/);
  assert.match((await call('read', { tab: 1 })).text, /Entry 7 /);
  assert.match((await call('read', { tab: 1, find: 'entry' })).text, /only a part of the places/);
  // what stands apart on the page is shown apart: a link of one entry is not taken for the next one's
  assert.match((await call('read', { tab: 1, find: 'Entry 40 ' })).text, /\n\n {2}\(…\)\n[^]*Entry 40 /);

  // one that is sent as a download, one that takes its time, and one that is no PDF
  assert.match((await call('open', { pass: pass('/get?id=5'), tab: 1 })).text, /A PDF of 3 pages/);
  assert.match((await call('open', { pass: pass('/slow.pdf'), tab: 1 })).text, /A PDF of 3 pages/);
  const bad = await call('open', { pass: pass('/broken.pdf'), tab: 1 });
  assert.ok(bad.isError && /could not be opened/.test(bad.text), bad.text);
  assert.match((await call('open', { pass: pass('/book'), tab: 1 })).text, /Book \/book/, 'the tab is a page again');
  await call('open', { pass: pass('/book.pdf'), tab: 1 });
  const files = `${s.browser.dir}-files`;
  assert.equal(fs.readdirSync(files).length, 1);
  await call('close', { tab: 1 });
  await new Promise((r) => setTimeout(r, 300));
  assert.deepEqual(fs.readdirSync(files), [], 'the file goes with its tab');
});

test('a viewer is worked by hand: zoomed, dragged and turned, under the same rules', { timeout: 120_000 }, async (t) => {
  const x = await service(t);
  if (!x) return;
  const { call, pass } = x;
  await call('open', { pass: pass('/viewer') });
  const r = await call('act', { tab: 1, steps: [{ do: 'scroll', at: [50, 50], down: -100 }, { do: 'drag', at: [50, 50], to: [350, 150] }, { do: 'key', key: 'ArrowRight' }] });
  assert.match(r.text, /title: z2 x310 y100/, r.text);
  assert.deepEqual(size(r.image), [1280, 1000]);
  assert.deepEqual(size((await call('look', { tab: 1, area: [300, 100, 250, 100] })).image), [1500, 600], 'an area is drawn larger');

  // also on a page that is scrolled: the red square is at the top, so nothing of it shows further down
  const bytes = async (area) => Buffer.from((await call('look', { tab: 1, area })).image.data, 'base64');
  const top = await bytes([300, 100, 250, 100]);
  await call('act', { tab: 1, steps: [{ do: 'scroll', at: [600, 900], down: 100 }, { do: 'wait', seconds: 1 }] });
  assert.ok(top.equals(await bytes([300, 0, 250, 100])), 'the same part, 100 pixels higher in the window');
  await call('act', { tab: 1, steps: [{ do: 'scroll', at: [600, 900], down: -100 }, { do: 'wait', seconds: 1 }] });

  // a link is stopped as with click, and followed with a pass
  got = [];
  assert.match((await call('act', { tab: 1, steps: [{ do: 'click', at: [604, 860] }] })).text, /STOPPED: .*\/page\/7/);
  assert.deepEqual(got.filter((u) => u.includes('/page/7')), []);
  assert.match((await call('act', { tab: 1, steps: [{ do: 'click', at: [604, 860] }], pass: pass('/page/7') })).text, /\/page\/7/);

  // what cannot be done says so, before anything is done or a pass is used up
  for (const [steps, why] of [[[{ do: 'click', at: [2000, 5] }], /0 to 1279/], [[{ do: 'fly' }], /A step does one of/], [[], /1 to 20 steps/], [[{ do: 'key', key: 'F12' }], /The keys are/], [[{ do: 'scroll' }], /down or right/]]) {
    const no = await call('act', { tab: 1, steps });
    assert.ok(no.isError && why.test(no.text), no.text);
  }
  assert.ok((await call('look', { tab: 1, area: [1200, 0, 200, 100] })).isError);

  // never a sign-in
  got = [];
  await call('open', { pass: pass('/login'), tab: 1 });
  for (const step of [{ do: 'type', text: 'anna' }, { do: 'key', key: 'Enter' }]) {
    const no = await call('act', { tab: 1, steps: [{ do: 'key', key: 'Tab' }, step] });
    assert.ok(no.isError && /You never sign in/.test(no.text), no.text);
  }
  assert.ok(!got.some((u) => u.startsWith('POST')));
});

test('a project may keep a picture of a page that is open, sharp, and only of that page', { timeout: 120_000 }, async (t) => {
  const x = await service(t);
  if (!x) return;
  const { call, pass, key } = x;
  const keep = (page, to = '/keep/1') => signPass(key, { url: base + to, keep: base + page });
  sent = [];
  await call('open', { pass: pass('/viewer') });
  const r = await call('look', { tab: 1, area: [0, 0, 250, 100], keep: keep('/viewer') });
  assert.match(r.text, /Kept as scan\.jpg\./);
  assert.deepEqual([sent[0].to, sent[0].type, size(sent[0])], ['POST /keep/1', 'image/jpeg', [1500, 600]]);
  assert.equal(sent[0].data, r.image.data, 'what was seen is what is kept');
  await call('look', { tab: 1, keep: keep('/viewer') });
  assert.deepEqual(size(sent[1]), [1500, 1172], 'the window, drawn larger');
  // another page's, a pass that opens pages, none at all, and one used before: nothing is sent
  assert.match((await call('look', { tab: 1, keep: keep('/book') })).text, /does not show the page/);
  assert.match((await call('look', { tab: 1, keep: pass('/viewer') })).text, /for opening a page/);
  assert.match((await call('open', { tab: 1, pass: keep('/viewer') })).text, /for keeping a picture/);
  await call('look', { tab: 1 });
  assert.equal(sent.length, 2);
  // the project says no, or sends it elsewhere: that is said, and the picture is still shown
  const no = await call('look', { tab: 1, keep: keep('/viewer', '/keep/no') });
  assert.match(no.text, /NOT KEPT: The task has ended/);
  assert.ok(no.image);
  assert.match((await call('look', { tab: 1, keep: keep('/viewer', '/keep/moved') })).text, /NOT KEPT: the project could not be reached/);
  assert.equal(sent.at(-1).to, 'POST /keep/moved', 'it is not sent on');
  // a page of a PDF
  await call('open', { tab: 1, pass: pass('/book.pdf') });
  assert.match((await call('look', { tab: 1, page: 2, keep: keep('/book.pdf') })).text, /Kept as/);
});

test('the owner signs in on a page that opens once with a code, and nothing typed is logged', { timeout: 120_000 }, async (t) => {
  const x = await service(t);
  if (!x) return;
  const r = await x.call('sign_in_page', { sites: [`${base}/login`], minutes: 5 });
  if (r.isError && /openssl/i.test(r.text)) return t.skip('no openssl on this machine');
  const code = /once: (\d{8})$/.exec(x.log.at(-1))?.[1];
  assert.ok(code, r.text);
  assert.ok(!r.isError && !r.text.includes(code) && !/\d{8}/.test(r.text), 'the code is in the log only, not in the answer to the session');
  const at = { host: '127.0.0.1', port: x.screenPort, rejectUnauthorized: false };
  const ask = (o, body) => new Promise((resolve, reject) => https.request({ ...at, ...o }, (res) => { res.resume(); resolve(res); }).on('error', reject).end(body));
  const socket = (cookie, origin = `https://127.0.0.1:${x.screenPort}`) => new Promise((resolve) => {
    https.request({ ...at, path: '/', headers: { Connection: 'Upgrade', Upgrade: 'websocket', 'Sec-WebSocket-Version': '13', 'Sec-WebSocket-Key': crypto.randomBytes(16).toString('base64'), Origin: origin, Cookie: cookie } })
      .on('upgrade', (res, s) => resolve(s)).on('error', () => resolve(null)).end();
  });
  assert.equal((await ask({ path: '/' })).statusCode, 200);
  assert.equal((await ask({ path: '/code', method: 'POST' }, '00000000')).statusCode, 403);
  assert.equal(await socket(`s=${'0'.repeat(64)}`), null, 'no window without the code');
  const ok = await ask({ path: '/code', method: 'POST' }, code);
  const cookie = ok.headers['set-cookie'][0].split(';')[0];
  assert.match(ok.headers['set-cookie'][0], /Secure; HttpOnly; SameSite=Strict/);
  assert.equal((await ask({ path: '/code', method: 'POST' }, code)).statusCode, 403, 'the code works once');
  assert.equal(await socket(cookie, 'https://evil.example'), null, 'only from its own page');

  const s = await socket(cookie);
  const say = (o) => { const d = Buffer.from(JSON.stringify(o)), m = crypto.randomBytes(4); s.write(Buffer.concat([Buffer.from([0x81, 0x80 | d.length]), m, d.map((b, i) => b ^ m[i & 3])])); };
  let seen = 0; s.on('data', (d) => { seen += d.length; });
  got = [];
  say({ size: [800, 600, 1] });
  for (let i = 0; i < 100 && seen < 1000; i++) await new Promise((q) => setTimeout(q, 100));
  assert.ok(seen > 1000, 'a picture of the page came');
  say({ key: 'Tab' }); say({ text: 'anna' }); say({ key: 'Tab' }); say({ text: 'Hush-hush1' }); say({ key: 'Enter' });
  for (let i = 0; i < 80 && !got.some((u) => u.includes('/in ')); i++) await new Promise((q) => setTimeout(q, 100));
  assert.deepEqual(got.filter((u) => u.includes('/in ')), ['POST 127.0.0.1/in u=anna&p=Hush-hush1']);
  say({ done: 1 });
  for (let i = 0; i < 50 && !x.log.some((q) => /closed: you pressed Done/.test(q)); i++) await new Promise((q) => setTimeout(q, 100));
  await new Promise((q) => setTimeout(q, 600));
  await assert.rejects(ask({ path: '/' }), 'the port is closed');
  assert.ok(!x.log.join('\n').match(/anna|Hush/), x.log.join('\n'));
});

test('nothing is saved or changed in the owner\'s name, a list may come late, and a long page is shown in parts', { timeout: 120_000 }, async (t) => {
  for (const x of ['Gem', 'Save to tree', '💾 Gem', 'New Dataentry', 'Slet', 'Buy now', 'Opret konto']) assert.ok(changes(x), x);
  for (const x of ['Gem søgning', 'Søg', 'Search', 'Edit search', 'Gemini', 'Originals', 'Næste', '5', '', 'Order by year', 'Saved records', 'Accept cookies']) assert.ok(!changes(x), x);
  for (const x of ['Guardar cambios', 'Enregistrer', 'S’abonner', 'Löschen', 'Opslaan', 'Salva', 'Excluir', 'Usuń']) assert.ok(changes(x), x);
  for (const x of ['Modifier la recherche', 'Carica altro', 'Modificado', 'Zoeken']) assert.ok(!changes(x), x);
  const more = changesWith(['tallenna', 'search (paid)', 'c++']);
  for (const x of ['Tallenna', '• TALLENNA nyt', 'Search (paid)', 'C++', 'Save']) assert.ok(more(x), x);
  for (const x of ['Tallennettu', 'Search', 'c', 'Näytä']) assert.ok(!more(x), x);
  const x = await service(t);
  if (!x) return;
  const { call, pass, ref } = x;
  const p = await call('open', { pass: pass('/own') });
  const title = async () => /title: (.*)/.exec((await call('read', { tab: 1 })).text)[1];
  const no = async (r) => { assert.ok(r.isError && /was not pressed/.test(r.text), r.text); assert.equal(await title(), 'Test'); };
  await no(await call('click', { tab: 1, ref: ref(p.text, 'Gem') }));
  await no(await call('act', { tab: 1, steps: [{ do: 'click', at: [150, 120] }] }));
  await no(await call('act', { tab: 1, steps: [{ do: 'click', at: [205, 375] }] }));
  await no(await call('act', { tab: 1, steps: [{ do: 'click', at: [640, 110] }, { do: 'type', text: 'x' }, { do: 'key', key: 'Enter' }] }));
  assert.ok(!(await call('act', { tab: 1, steps: [{ do: 'click', at: [350, 120] }] })).isError);
  assert.equal(await title(), 'searched');

  const own = await service(t, { neverPress: ['gem søgning'] }), q = await own.call('open', { pass: own.pass('/own') });
  assert.match((await own.call('click', { tab: 1, ref: own.ref(q.text, 'Gem søgning') })).text, /was not pressed/, 'a word of the owner\'s');

  assert.match((await call('open', { pass: pass('/late'), tab: 1 })).text, /Hit 49/);
  const first = await call('look', { tab: 1, full: true });
  assert.match(first.text, /pixels high, and this ends at 5000/);
  assert.equal(size(first.image)[1], 5000);
  const rest = await call('look', { tab: 1, full: true, from: 10_000 });
  assert.ok(!/look again/.test(rest.text) && size(rest.image)[1] < 5000, rest.text);
});
