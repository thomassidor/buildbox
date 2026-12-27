// A pass: the leave to open one page in the browser. A project signs it when its own rules allow the page (a limit on
// requests, a list of sites), and the browser opens nothing without one. The browser knows only the projects' public keys, so a
// session that drives it can open no page that a project hasn't allowed. README.md here has the signing half.
//
// A pass is <base64url JSON>.<base64url Ed25519 signature of that text>. The JSON: u the address, d the domains a redirect may
// lead to, e when it ends (ms), n a number used once.
//
// With k "keep" it is another leave: to send one picture of a page that is open here to the project, which keeps it. Then u is
// the project's address that takes the picture, and p the page it has to be of. A pass of one kind is never good for the other.

import crypto from 'node:crypto';

/** The longest a pass may last: used ones are remembered until they end. */
export const MAX_MS = 10 * 60_000;

/** Checks passes for some public keys (43 characters each); a pass is good once. check(pass) returns { url, domains }, and check(pass, 'keep') { url, page }; both throw with the reason. */
export function passChecker(publicKeys) {
  const keys = publicKeys.map((x) => crypto.createPublicKey({ key: { kty: 'OKP', crv: 'Ed25519', x }, format: 'jwk' }));
  const used = new Map();
  return (pass, kind = 'open') => {
    const [body, sig, more] = String(pass || '').trim().split('.');
    let p = null;
    if (body && sig && more === undefined && keys.some((k) => crypto.verify(null, Buffer.from(body), k, Buffer.from(sig, 'base64url')))) {
      try { p = JSON.parse(Buffer.from(body, 'base64url').toString('utf8')); } catch { /* not ours */ }
    }
    if (!p || typeof p.u !== 'string' || !/^https?:\/\//i.test(p.u) || typeof p.n !== 'string' || !(p.e < Date.now() + MAX_MS)) throw new Error('That is not a pass from a project this browser knows. Ask the project\'s tool for a pass for the page, and give it unchanged.');
    if ((p.k ?? 'open') !== kind) throw new Error(p.k === 'keep' ? 'That pass is for keeping a picture: give it to look, as keep.' : 'That pass is for opening a page, not for keeping a picture.');
    for (const [n, e] of used) if (e < Date.now()) used.delete(n);
    if (p.e < Date.now()) throw new Error('This pass has run out. Ask for a new one, and use it right away.');
    if (used.has(p.n)) throw new Error('This pass was used already: each opens one page, once. Ask for one for the next page.');
    used.set(p.n, p.e);
    if (kind === 'keep') return { url: p.u, page: String(p.p || '') };
    return { url: p.u, domains: Array.isArray(p.d) ? p.d.map((d) => String(d).toLowerCase()) : [] };
  };
}
