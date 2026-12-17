// URL / private-network guard shared by direct navigation and in-page requests.
// Pure Node built-ins only (no extra dependency) so it is easy to unit-test.
import net from 'node:net';
import dns from 'node:dns';

// RFC 6890 special-purpose IPv4 ranges that must never be reachable from a
// "public web" browser session.
const BLOCKED_V4 = [
  ['0.0.0.0', 8],
  ['10.0.0.0', 8],
  ['100.64.0.0', 10],
  ['127.0.0.0', 8],
  ['169.254.0.0', 16],
  ['172.16.0.0', 12],
  ['192.0.0.0', 24],
  ['192.0.2.0', 24],
  ['192.168.0.0', 16],
  ['198.18.0.0', 15],
  ['198.51.100.0', 24],
  ['203.0.113.0', 24],
  ['224.0.0.0', 4],
  ['240.0.0.0', 4]
];

const BLOCKED_V6 = [
  ['::', 128],
  ['::1', 128],
  ['fc00::', 7],
  ['fe80::', 10],
  ['ff00::', 8],
  ['100::', 64],
  ['2001:db8::', 32]
];

const blockList = new net.BlockList();
for (const [addr, prefix] of BLOCKED_V4) blockList.addSubnet(addr, prefix, 'ipv4');
for (const [addr, prefix] of BLOCKED_V6) blockList.addSubnet(addr, prefix, 'ipv6');

/** Lowercase a URL hostname, strip IPv6 brackets, zone ids and trailing dots. */
export function normalizeHost(hostname) {
  let h = String(hostname ?? '').trim().toLowerCase();
  if (h.startsWith('[') && h.endsWith(']')) h = h.slice(1, -1);
  const zone = h.indexOf('%');
  if (zone !== -1) h = h.slice(0, zone);
  while (h.endsWith('.')) h = h.slice(0, -1);
  return h;
}

// IPv4 addresses embedded in IPv4-mapped IPv6 (::ffff:127.0.0.1) or the
// deprecated IPv4-compatible form (::127.0.0.1) must be checked as IPv4.
function embeddedIPv4(address) {
  const lower = address.toLowerCase();
  if (lower.startsWith('::ffff:')) {
    const tail = lower.slice(7);
    if (net.isIP(tail) === 4) return tail;
    const parts = tail.split(':');
    if (parts.length === 2 && /^[0-9a-f]{1,4}$/.test(parts[0]) && /^[0-9a-f]{1,4}$/.test(parts[1])) {
      const hi = parseInt(parts[0], 16);
      const lo = parseInt(parts[1], 16);
      return `${hi >> 8}.${hi & 255}.${lo >> 8}.${lo & 255}`;
    }
    return null;
  }
  if (lower.startsWith('::') && lower.includes('.') && !lower.slice(2).includes(':')) {
    const tail = lower.slice(2);
    if (net.isIP(tail) === 4) return tail;
  }
  return null;
}

/** True when an IPv4/IPv6 literal is loopback/private/link-local/reserved. */
export function isPrivateAddress(address) {
  const h = normalizeHost(address);
  const kind = net.isIP(h);
  if (kind === 4) return blockList.check(h, 'ipv4');
  if (kind === 6) {
    const mapped = embeddedIPv4(h);
    if (mapped) return blockList.check(mapped, 'ipv4');
    return blockList.check(h, 'ipv6');
  }
  return false;
}

/** True when a URL hostname is localhost / a private literal / a LAN-only TLD. */
export function isPrivateHost(hostname) {
  const h = normalizeHost(hostname);
  if (!h) return false;
  if (h === 'localhost' || h.endsWith('.localhost')) return true;
  if (h === 'local' || h.endsWith('.local')) return true;
  if (h === 'internal' || h.endsWith('.internal')) return true;
  if (net.isIP(h)) return isPrivateAddress(h);
  return false;
}

function hostMatches(host, suffix) {
  const s = normalizeHost(String(suffix ?? '').replace(/^\*\./, '').replace(/^\./, ''));
  if (!s) return false;
  return host === s || host.endsWith(`.${s}`);
}

/**
 * Synchronous URL policy: http/https only, blockedHosts, allowedHosts and
 * (unless allowLocalNetwork) private hostnames / IP literals.
 */
export function hostAllowed(url, cfg) {
  let u;
  try { u = new URL(url); } catch { return { ok: false, reason: `Invalid URL: ${url}` }; }
  if (!['http:', 'https:'].includes(u.protocol)) {
    return { ok: false, reason: `Blocked scheme ${u.protocol}; only http/https are allowed` };
  }
  const host = normalizeHost(u.hostname);
  if ((cfg.blockedHosts || []).some((suffix) => hostMatches(host, suffix))) {
    return { ok: false, reason: `Host ${host} is blocked by configuration` };
  }
  if (cfg.allowedHosts?.length && !cfg.allowedHosts.some((suffix) => hostMatches(host, suffix))) {
    return { ok: false, reason: `Host ${host} is not in allowedHosts` };
  }
  if (!cfg.allowLocalNetwork && isPrivateHost(host)) {
    return { ok: false, reason: `Private/local host ${host} blocked (set allowLocalNetwork=true to permit)` };
  }
  return { ok: true };
}

/**
 * Async DNS check used when allowLocalNetwork is false: every resolved address
 * must be public. A hostname that cannot be resolved is allowed through so the
 * browser can report the ordinary network error. Results are cached per host.
 */
export function createHostResolver(options = {}) {
  const lookup = options.lookup || ((host) => dns.promises.lookup(host, { all: true, verbatim: true }));
  const ttlMs = options.ttlMs ?? 60000;
  const maxEntries = options.maxEntries ?? 500;
  const cache = new Map();

  return async function checkHost(hostname) {
    const host = normalizeHost(hostname);
    if (!host) return { ok: true };
    if (isPrivateHost(host)) {
      return { ok: false, reason: `Private/local host ${host} blocked (set allowLocalNetwork=true to permit)` };
    }
    if (net.isIP(host)) return { ok: true };

    const now = Date.now();
    const hit = cache.get(host);
    if (hit && hit.expires > now) return hit.result;

    let result;
    try {
      const resolved = await lookup(host);
      const list = (Array.isArray(resolved) ? resolved : [resolved])
        .map((item) => (typeof item === 'string' ? item : item?.address))
        .filter(Boolean);
      const bad = list.find((address) => isPrivateAddress(address));
      result = bad
        ? { ok: false, reason: `Host ${host} resolves to private address ${bad} (set allowLocalNetwork=true to permit)` }
        : { ok: true };
    } catch {
      // DNS failure is not a policy violation; let the browser surface it.
      result = { ok: true };
    }

    if (cache.size >= maxEntries) cache.delete(cache.keys().next().value);
    cache.set(host, { expires: now + ttlMs, result });
    return result;
  };
}
