// The server's half of a WebSocket (RFC 6455), as much as the sign-in page needs: text both ways, one page at a time.

import crypto from 'node:crypto';

const MAX = 64 * 1024;   // the longest message a page may send

function frame(op, payload) {
  const n = payload.length;
  const head = n < 126 ? Buffer.from([0x80 | op, n]) : n < 65536 ? Buffer.from([0x80 | op, 126, n >> 8, n & 255]) : Buffer.concat([Buffer.from([0x80 | op, 127]), (() => { const b = Buffer.alloc(8); b.writeBigUInt64BE(BigInt(n)); return b; })()]);
  return Buffer.concat([head, payload]);
}

/** Answer an upgrade request. on: { message(text), close() }. Returns { send(text), close() }. */
export function accept(req, sock, head, on) {
  const key = req.headers['sec-websocket-key'];
  if (!key || !/websocket/i.test(req.headers.upgrade || '')) { sock.destroy(); return { send() {}, close() {} }; }
  const hash = crypto.createHash('sha1').update(`${key}258EAFA5-E914-47DA-95CA-C5AB0DC85B11`).digest('base64');
  sock.write(`HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${hash}\r\n\r\n`);
  sock.setNoDelay(true);
  let buf = Buffer.alloc(0), parts = [], size = 0, open = true;
  const end = () => { if (open) { open = false; on.close?.(); } sock.destroy(); };
  const write = (op, data) => { if (open && !sock.destroyed) sock.write(frame(op, data)); };
  function read(chunk) {
    buf = Buffer.concat([buf, chunk]);
    while (open && buf.length >= 2) {
      const fin = buf[0] & 0x80, op = buf[0] & 0x0f, masked = buf[1] & 0x80;
      let n = buf[1] & 0x7f, at = 2;
      if (n === 126) { if (buf.length < 4) return; n = buf.readUInt16BE(2); at = 4; } else if (n === 127) return end();   // longer than anything the page sends
      if (!masked || n > MAX) return end();
      if (buf.length < at + 4 + n) return;
      const mask = buf.subarray(at, at + 4), data = Buffer.from(buf.subarray(at + 4, at + 4 + n));
      for (let i = 0; i < n; i++) data[i] ^= mask[i & 3];
      buf = buf.subarray(at + 4 + n);
      if (op === 8) return end();
      if (op === 9) { write(10, data); continue; }
      if (op === 10) continue;
      parts.push(data); size += n;
      if (size > MAX) return end();
      if (fin) { const text = Buffer.concat(parts).toString('utf8'); parts = []; size = 0; on.message(text); }
    }
  }
  sock.on('data', read);
  sock.on('close', end);
  sock.on('error', end);
  if (head?.length) read(head);
  return {
    // pictures of a page that nobody could fetch in time are dropped, not queued
    send: (text) => { if (sock.writableLength < 4 * 1024 * 1024) write(1, Buffer.from(text)); },
    close: () => { write(8, Buffer.alloc(0)); sock.end(); setTimeout(end, 500).unref(); },
  };
}
