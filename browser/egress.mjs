// The browser's way out: a small proxy on 127.0.0.1 that Chrome sends everything through. It connects to
// websites only, never to an address on the home network, whatever a page asks for, a redirect or a WebSocket included.
// The name is looked up here and the connection made to the address that was checked.

import http from 'node:http';
import net from 'node:net';
import dns from 'node:dns';
import { privateIp } from './private-ip.mjs';

const PORTS = new Set([80, 443]);

/** Start it. local: also let it reach this machine (for the tests). Resolves to { port, close }. */
export async function startEgress({ local = false } = {}) {
  const find = async (host, port) => {
    const name = host.replace(/^\[|\]$/g, '');
    if (!local && !PORTS.has(port)) throw new Error('port');
    const all = net.isIP(name) ? [{ address: name }] : await dns.promises.lookup(name, { all: true });
    if (!all.length || (!local && all.some((a) => privateIp(a.address)))) throw new Error('local');
    return (all.find((a) => net.isIPv4(a.address)) || all[0]).address;
  };
  const server = http.createServer(async (req, res) => {
    let up;
    try {
      const u = new URL(req.url);
      const port = Number(u.port) || 80;
      if (u.protocol !== 'http:') throw new Error('protocol');
      const headers = { ...req.headers, host: u.host };
      delete headers['proxy-connection'];
      up = http.request({ host: await find(u.hostname, port), port, method: req.method, path: u.pathname + u.search, headers, setHost: false });
    } catch { res.writeHead(403); return res.end(); }
    up.on('response', (r) => { res.writeHead(r.statusCode, r.rawHeaders); r.pipe(res); });
    up.on('error', () => { if (!res.headersSent) res.writeHead(502); res.end(); });
    res.on('close', () => up.destroy());
    req.pipe(up);
  });
  const open = new Set();
  server.on('connect', async (req, sock, head) => {
    open.add(sock);
    sock.on('close', () => open.delete(sock));
    sock.on('error', () => {});
    try {
      const u = new URL(`http://${req.url}`);
      const port = Number(u.port) || 80;
      const up = net.connect(port, await find(u.hostname, port));
      up.on('error', () => sock.destroy());
      up.on('close', () => sock.destroy());
      sock.on('close', () => up.destroy());
      up.on('connect', () => { sock.write('HTTP/1.1 200 OK\r\n\r\n'); if (head.length) up.write(head); up.pipe(sock); sock.pipe(up); });
    } catch { sock.end('HTTP/1.1 403 Forbidden\r\n\r\n'); }
  });
  await new Promise((resolve, reject) => server.once('error', reject).listen(0, '127.0.0.1', resolve));
  return { port: server.address().port, close: () => new Promise((r) => { for (const s of open) s.destroy(); server.close(r); server.closeAllConnections(); }) };
}
