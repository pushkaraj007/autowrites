import dns from 'node:dns/promises';
import net from 'node:net';

const BLOCKED_HOSTNAMES = new Set([
  'localhost',
  'localhost.localdomain',
  'metadata.google.internal',
  'metadata',
  'instance-data',
]);

function isPrivateIpv4(ip: string): boolean {
  const parts = ip.split('.').map((p) => Number(p));
  if (parts.length !== 4 || parts.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) {
    return true;
  }
  const [a, b] = parts;
  if (a === 0) return true; // 0.0.0.0/8
  if (a === 10) return true; // 10.0.0.0/8
  if (a === 100 && b >= 64 && b <= 127) return true; // 100.64.0.0/10 CGNAT
  if (a === 127) return true; // 127.0.0.0/8 loopback
  if (a === 169 && b === 254) return true; // 169.254.0.0/16 link-local & cloud metadata
  if (a === 172 && b >= 16 && b <= 31) return true; // 172.16.0.0/12
  if (a === 192 && b === 0 && parts[2] === 0) return true; // 192.0.0.0/24
  if (a === 192 && b === 0 && parts[2] === 2) return true; // TEST-NET-1
  if (a === 192 && b === 168) return true; // 192.168.0.0/16
  if (a === 198 && (b === 18 || b === 19)) return true; // benchmark range
  if (a >= 224) return true; // multicast / reserved
  return false;
}

export function isPrivateOrReservedIp(rawIp: string): boolean {
  const ip = rawIp.trim().toLowerCase().replace(/^\[|\]$/g, '');
  const version = net.isIP(ip);
  if (version === 4) {
    return isPrivateIpv4(ip);
  }
  if (version === 6) {
    if (ip === '::' || ip === '::1') return true;
    // IPv4-mapped IPv6 addresses (e.g., ::ffff:127.0.0.1 or ::ffff:169.254.169.254)
    const v4Mapped = ip.match(/^::ffff:(\d{1,3}(?:\.\d{1,3}){3})$/i);
    if (v4Mapped) return isPrivateIpv4(v4Mapped[1]);
    // Unique local (fc00::/7 -> fc.. or fd..), link-local (fe80::/10 -> fe8..feb), multicast (ff..)
    if (
      ip.startsWith('fc') ||
      ip.startsWith('fd') ||
      ip.startsWith('fe8') ||
      ip.startsWith('fe9') ||
      ip.startsWith('fea') ||
      ip.startsWith('feb') ||
      ip.startsWith('ff')
    ) {
      return true;
    }
    return false;
  }
  return true;
}

export function isSyntacticallySafePublicHttpsUrl(rawUrl: string): boolean {
  try {
    const parsed = new URL(rawUrl.trim());
    if (parsed.protocol !== 'https:') return false;
    if (parsed.username || parsed.password) return false;
    const host = parsed.hostname.toLowerCase().replace(/\.+$/, '');
    if (!host || !host.includes('.')) return false;
    if (
      BLOCKED_HOSTNAMES.has(host) ||
      host.endsWith('.local') ||
      host.endsWith('.internal') ||
      host.endsWith('.localhost') ||
      host.endsWith('.arpa')
    ) {
      return false;
    }
    if (net.isIP(host.replace(/^\[|\]$/g, '')) !== 0) {
      return false;
    }
    return true;
  } catch {
    return false;
  }
}

/**
 * Validates that a URL is strictly public HTTPS and that every resolved DNS address
 * is a globally routable public IP (blocking loopback, RFC1918, link-local, CGNAT, and metadata endpoints).
 */
export async function assertPublicHttpsUrlWithDns(rawUrl: string): Promise<URL> {
  if (!isSyntacticallySafePublicHttpsUrl(rawUrl)) {
    throw new Error('Only public https:// domain URLs are permitted.');
  }
  const parsed = new URL(rawUrl.trim());
  const host = parsed.hostname.toLowerCase().replace(/\.+$/, '');

  const records = await dns.lookup(host, { all: true, verbatim: true });
  if (!records || records.length === 0) {
    throw new Error('Host could not be resolved.');
  }
  for (const rec of records) {
    if (isPrivateOrReservedIp(rec.address)) {
      throw new Error('Target host resolves to a restricted network address.');
    }
  }
  return parsed;
}

/**
 * Performs an outbound HTTP fetch while validating both the initial URL and every
 * HTTP redirect hop against the public HTTPS + DNS allow-check (max 3 redirects).
 */
export async function safePublicFetch(
  rawUrl: string,
  init: Omit<RequestInit, 'redirect'> = {},
  maxRedirects = 3,
): Promise<{ response: Response; finalUrl: string }> {
  let currentUrl = rawUrl.trim();
  for (let hop = 0; hop <= maxRedirects; hop++) {
    await assertPublicHttpsUrlWithDns(currentUrl);
    const response = await fetch(currentUrl, {
      ...init,
      redirect: 'manual',
    });

    if (
      response.status >= 300 &&
      response.status < 400 &&
      response.headers.get('location')
    ) {
      const loc = response.headers.get('location')!;
      try {
        await response.body?.cancel();
      } catch {
        // ignore
      }
      if (hop === maxRedirects) {
        throw new Error('Too many redirects.');
      }
      currentUrl = new URL(loc, currentUrl).toString();
      continue;
    }

    return { response, finalUrl: currentUrl };
  }
  throw new Error('Too many redirects.');
}
