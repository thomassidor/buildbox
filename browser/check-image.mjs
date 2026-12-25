// Checks the browser's image, for GitHub Actions: starts it locked down, as compose.yaml does, and asks it for a
// page and for the sign-in page. Nothing outside this machine is contacted.
//
//   node check-image.mjs <image>

import { execFileSync } from 'node:child_process';
import crypto from 'node:crypto';
import { hashToken } from './connect.mjs';

const image = process.argv[2];
if (!image) throw new Error('usage: node check-image.mjs <image>');
const docker = (...a) => execFileSync('docker', a, { encoding: 'utf8' });
const { privateKey, publicKey } = crypto.generateKeyPairSync('ed25519'), token = crypto.randomUUID();
const body = Buffer.from(JSON.stringify({ u: 'http://127.0.0.1/', d: ['127.0.0.1'], e: Date.now() + 180_000, n: 'check' })).toString('base64url');
const pass = `${body}.${crypto.sign(null, Buffer.from(body), privateKey).toString('base64url')}`;
const fail = (what) => { throw new Error(what); };
const name = 'buildbox-browser-check';

docker('run', '-d', '--name', name, '--init', '--read-only', '--tmpfs', '/tmp', '--cap-drop', 'ALL', '--security-opt', 'no-new-privileges:true', '--memory', '2500m',
  '-v', 'buildbox-browser-check:/data', '-e', `BROWSER_KEYS=${publicKey.export({ format: 'jwk' }).x}`, '-e', `BROWSER_TOKEN=${hashToken(token)}`, '-p', '127.0.0.1:4450:4450', '-p', '127.0.0.1:4451:4451', image);
try {
  const call = async (tool, args) => {
    const r = await fetch('http://127.0.0.1:4451/mcp', { method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: tool, arguments: args } }) });
    return (await r.json()).result.content[0].text;
  };
  for (let i = 0; ; i++) {
    if (await fetch('http://127.0.0.1:4451/healthz').then((r) => r.ok, () => false)) break;
    if (i > 30) fail('the service does not answer');
    await new Promise((r) => setTimeout(r, 1000));
  }
  if ((await fetch('http://127.0.0.1:4451/mcp', { method: 'POST' })).status !== 401) fail('it answers without the token');
  // Chrome starts, and the way out is closed to this machine: the page is the proxy's refusal
  const page = await call('open', { pass });
  if (!/^tab 1: |ERR_HTTP_RESPONSE_CODE_FAILURE/.test(page)) fail(`Chrome did not open a page: ${page}`);
  await call('sign_in_page', { minutes: 5 });
  const code = /once: (\d{8})/.exec(docker('logs', name))?.[1] || fail('no sign-in page');
  process.env.NODE_TLS_REJECT_UNAUTHORIZED = '0';   // the certificate it made itself
  if ((await fetch('https://127.0.0.1:4450/code', { method: 'POST', body: '00000000' })).status !== 403) fail('a wrong code is taken');
  if (!(await fetch('https://127.0.0.1:4450/code', { method: 'POST', body: code })).ok) fail('the code is not taken');
  console.log('the browser works');
} finally {
  console.log(docker('logs', name));
  docker('rm', '-f', name);
  docker('volume', 'rm', name);
}
