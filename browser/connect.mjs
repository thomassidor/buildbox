#!/usr/bin/env node
// Connects Claude Code to the browser, for the folder this runs in: makes a token, puts it in Claude Code's own settings,
// and prints only its hash, for BROWSER_TOKEN in the browser's YAML. The token itself is never shown. Run again, it makes a new
// one: the old one stops working once the YAML has the new hash. No packages, so it runs from a plain clone.
//
//   node /work/buildbox/browser/connect.mjs http://<the NAS's address>:4451

import crypto from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';

const NAME = 'buildbox-browser';
export const hashToken = (t) => crypto.createHash('sha256').update(String(t)).digest('hex');

/** Returns the hash. run(args): claude with these arguments; true when it worked. */
export function connect(address, run) {
  const u = new URL(address);
  if (!/^https?:$/.test(u.protocol)) throw new Error('Give the address as http://<the NAS\'s address>:4451');
  const token = crypto.randomBytes(24).toString('base64url');
  run(['mcp', 'remove', '--scope', 'local', NAME]);   // one from before; none is fine
  if (!run(['mcp', 'add', '--scope', 'local', '--transport', 'http', NAME, `${u.origin}/mcp`, '--header', `Authorization: Bearer ${token}`])) throw new Error('claude mcp add failed. Is Claude Code installed and logged in here?');
  return hashToken(token);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    if (!process.argv[2]) throw new Error('usage: node connect.mjs http://<the NAS\'s address>:4451');
    // its output is dropped: it repeats the header
    const hash = connect(process.argv[2], (args) => spawnSync(process.env.CLAUDE_BIN || 'claude', args, { stdio: 'ignore' }).status === 0);
    console.log(`Sessions started in ${process.cwd()} from now on have the browser, once this is in its YAML:\n\n      BROWSER_TOKEN: "${hash}"`);
  } catch (e) { console.error(e.message); process.exit(1); }
}
