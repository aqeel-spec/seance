// A fetch for URLs that visitors choose (the "Custom LLM" option).
//
// Why not plain fetch: the server would call any address a visitor types, including 127.0.0.1,
// other services on the same machine and the cloud metadata address 169.254.169.254, and it follows
// redirects, so a public URL could bounce it to one of those. This guard:
//   - allows only https (http only when explicitly allowed for local testing),
//   - refuses private, loopback, link-local, carrier-grade NAT, multicast and reserved addresses,
//   - checks the address at connect time, so a hostname that resolves to a private address is refused
//     and DNS rebinding cannot swap the answer between a check and the connection,
//   - never follows redirects (a 3xx is returned as an ordinary response),
//   - caps the response size.
import dns from 'node:dns';
import http from 'node:http';
import https from 'node:https';
import net from 'node:net';

function blockedIPv4(address) {
  const p = address.split('.').map(Number);
  if (p.length !== 4 || p.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) return true;
  const [a, b, c] = p;
  return (
    a === 0 ||
    a === 10 ||
    a === 127 ||
    (a === 100 && b >= 64 && b <= 127) || // carrier-grade NAT
    (a === 169 && b === 254) || // link-local, includes the cloud metadata address
    (a === 172 && b >= 16 && b <= 31) ||
    (a === 192 && b === 0) || // 192.0.0.0/24 and documentation 192.0.2.0/24
    (a === 192 && b === 168) ||
    (a === 198 && (b === 18 || b === 19)) || // benchmarking
    (a === 198 && b === 51 && c === 100) ||
    (a === 203 && b === 0 && c === 113) ||
    a >= 224 // multicast, reserved, broadcast
  );
}

function parseIPv6(input) {
  let a = input.toLowerCase().split('%')[0];
  if (a.split('::').length > 2) return null;
  if (a.includes('.')) {
    const cut = a.lastIndexOf(':');
    const v4 = a.slice(cut + 1).split('.').map(Number);
    if (v4.length !== 4 || v4.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) return null;
    a = `${a.slice(0, cut + 1)}${((v4[0] << 8) | v4[1]).toString(16)}:${((v4[2] << 8) | v4[3]).toString(16)}`;
  }
  const compressed = a.includes('::');
  const [head, tail = ''] = a.split('::');
  const h = head ? head.split(':') : [];
  const t = tail ? tail.split(':') : [];
  const fill = 8 - h.length - t.length;
  if (compressed ? fill < 1 : fill !== 0) return null;
  const groups = [...h, ...Array(compressed ? fill : 0).fill('0'), ...t].map((g) => (/^[0-9a-f]{1,4}$/.test(g) ? parseInt(g, 16) : NaN));
  return groups.length === 8 && groups.every((n) => Number.isInteger(n)) ? groups : null;
}

const v4From = (hi, lo) => `${hi >> 8}.${hi & 255}.${lo >> 8}.${lo & 255}`;

export function isBlockedAddress(address) {
  if (net.isIPv4(address)) return blockedIPv4(address);
  if (!net.isIPv6(address)) return true; // not an IP: fail closed
  const g = parseIPv6(address);
  if (!g) return true;
  if (g.every((n) => n === 0)) return true; // ::
  if (g.slice(0, 7).every((n) => n === 0) && g[7] === 1) return true; // ::1
  if (g.slice(0, 5).every((n) => n === 0) && (g[5] === 0xffff || g[5] === 0)) return blockedIPv4(v4From(g[6], g[7])); // mapped / compatible
  if (g[0] === 0x64 && g[1] === 0xff9b && g.slice(2, 6).every((n) => n === 0)) return blockedIPv4(v4From(g[6], g[7])); // NAT64
  if (g[0] === 0x2002) return blockedIPv4(v4From(g[1], g[2])); // 6to4
  if (g[0] === 0x2001 && g[1] === 0x0db8) return true; // documentation
  return (g[0] & 0xfe00) === 0xfc00 || (g[0] & 0xffc0) === 0xfe80 || (g[0] & 0xffc0) === 0xfec0 || (g[0] & 0xff00) === 0xff00;
}

export function createGuardedFetch({ allowPrivate = false, allowHttp = false, maxBytes = 1_000_000, lookup = dns.lookup } = {}) {
  return function guardedFetch(url, init = {}) {
    return new Promise((resolve, reject) => {
      let target;
      try {
        target = new URL(url);
      } catch {
        return reject(new Error('Not a valid URL'));
      }
      if (target.protocol !== 'https:' && !(allowHttp && target.protocol === 'http:')) return reject(new Error('Only https endpoints are allowed'));
      if (target.username || target.password) return reject(new Error('Credentials inside the URL are not allowed'));
      const host = target.hostname.replace(/^\[|\]$/g, '');
      if (!allowPrivate && (host === 'localhost' || host.endsWith('.localhost'))) return reject(new Error('localhost is not allowed'));
      if (!allowPrivate && net.isIP(host) && isBlockedAddress(host)) return reject(new Error(`The address ${host} is private or reserved and is not allowed`));

      const mod = target.protocol === 'https:' ? https : http;
      const req = mod.request(target, {
        method: init.method || 'GET',
        headers: init.headers,
        signal: init.signal,
        // Runs for every hostname lookup, so the address that is connected to is the address that was checked.
        lookup: (hostname, options, cb) => {
          lookup(hostname, { ...options, all: true }, (err, addresses) => {
            if (err) return cb(err);
            const list = Array.isArray(addresses) ? addresses : [{ address: addresses, family: net.isIPv6(addresses) ? 6 : 4 }];
            if (!allowPrivate && list.some((a) => isBlockedAddress(a.address))) {
              return cb(new Error(`${hostname} resolves to a private or reserved address and is not allowed`));
            }
            return options.all ? cb(null, list) : cb(null, list[0].address, list[0].family);
          });
        },
      }, (res) => {
        const chunks = [];
        let size = 0;
        res.on('data', (chunk) => {
          size += chunk.length;
          if (size > maxBytes) {
            req.destroy(new Error('The response was too large'));
            return;
          }
          chunks.push(chunk);
        });
        res.on('end', () => {
          const body = Buffer.concat(chunks).toString('utf8');
          resolve({
            ok: res.statusCode >= 200 && res.statusCode < 300,
            status: res.statusCode,
            headers: res.headers,
            text: async () => body,
            json: async () => JSON.parse(body),
          });
        });
        res.on('error', reject);
      });
      req.on('error', (err) => reject(init.signal?.aborted ? (init.signal.reason ?? err) : err));
      if (init.body) req.write(init.body);
      req.end();
    });
  };
}
