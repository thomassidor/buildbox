import net from 'node:net';

// Addresses that are not the public internet. A BlockList also matches IPv4-mapped IPv6 addresses in
// either spelling ("::ffff:127.0.0.1" and "::ffff:7f00:1", which is how URL writes them) against the
// IPv4 ranges.
const PRIVATE = (() => {
  const b = new net.BlockList();
  for (const [a, n] of [['0.0.0.0', 8], ['10.0.0.0', 8], ['100.64.0.0', 10], ['127.0.0.0', 8], ['169.254.0.0', 16], ['172.16.0.0', 12],
    ['192.0.0.0', 24], ['192.168.0.0', 16], ['198.18.0.0', 15], ['224.0.0.0', 3]]) b.addSubnet(a, n, 'ipv4');
  // unspecified, loopback and IPv4-compatible (::/96); NAT64 and 6to4, which carry an IPv4 address;
  // unique local, link-local and multicast
  for (const [a, n] of [['::', 96], ['64:ff9b::', 96], ['64:ff9b:1::', 48], ['2002::', 16], ['fc00::', 7], ['fe80::', 10], ['ff00::', 8]]) b.addSubnet(a, n, 'ipv6');
  return b;
})();

export function privateIp(ip) {
  const v = String(ip).replace(/^\[|\]$/g, '').replace(/%.*$/, '');
  const family = net.isIP(v);
  if (!family) return true;   // not an address at all: refuse rather than guess
  return PRIVATE.check(v, family === 4 ? 'ipv4' : 'ipv6');
}
