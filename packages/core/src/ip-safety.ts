import { BlockList, isIP } from 'node:net';

const blocklist = new BlockList();

// IPv4 blocked ranges (security.md §2)
blocklist.addSubnet('0.0.0.0', 8, 'ipv4'); // "This network"
blocklist.addSubnet('10.0.0.0', 8, 'ipv4'); // RFC1918
blocklist.addSubnet('100.64.0.0', 10, 'ipv4'); // Carrier-grade NAT
blocklist.addSubnet('127.0.0.0', 8, 'ipv4'); // Loopback
blocklist.addSubnet('169.254.0.0', 16, 'ipv4'); // Link-local & cloud metadata (169.254.169.254)
blocklist.addSubnet('172.16.0.0', 12, 'ipv4'); // RFC1918
blocklist.addSubnet('192.0.0.0', 24, 'ipv4'); // IETF protocol assignments
blocklist.addSubnet('192.0.2.0', 24, 'ipv4'); // TEST-NET-1
blocklist.addSubnet('192.168.0.0', 16, 'ipv4'); // RFC1918
blocklist.addSubnet('198.18.0.0', 15, 'ipv4'); // Benchmarking
blocklist.addSubnet('198.51.100.0', 24, 'ipv4'); // TEST-NET-2
blocklist.addSubnet('203.0.113.0', 24, 'ipv4'); // TEST-NET-3
blocklist.addSubnet('224.0.0.0', 4, 'ipv4'); // Multicast
blocklist.addSubnet('240.0.0.0', 4, 'ipv4'); // Reserved / broadcast (includes 255.255.255.255/32)

// IPv6 blocked ranges (security.md §2)
blocklist.addAddress('::', 'ipv6'); // Unspecified (::/128)
blocklist.addAddress('::1', 'ipv6'); // Loopback (::1/128)
blocklist.addSubnet('fc00::', 7, 'ipv6'); // Unique local (covers fd00:ec2::254 AWS metadata)
blocklist.addSubnet('fe80::', 10, 'ipv6'); // Link-local
blocklist.addSubnet('ff00::', 8, 'ipv6'); // Multicast
blocklist.addSubnet('2001:db8::', 32, 'ipv6'); // Documentation
blocklist.addSubnet('64:ff9b::', 96, 'ipv6'); // NAT64
blocklist.addSubnet('2002::', 16, 'ipv6'); // 6to4

/**
 * Unwraps an IPv4-mapped IPv6 address (::ffff:0:0/96) to its dotted-quad IPv4
 * representation so the IPv4 blocklist applies uniformly.
 */
function unwrapIpv4Mapped(ipv6: string): string | null {
  const lower = ipv6.toLowerCase();
  if (!lower.startsWith('::ffff:')) {
    return null;
  }

  const tail = lower.slice('::ffff:'.length);
  if (isIP(tail) === 4) {
    return tail;
  }

  const hexMatch = /^([0-9a-f]{1,4}):([0-9a-f]{1,4})$/.exec(tail);
  if (!hexMatch) {
    return null;
  }

  const hi = Number.parseInt(hexMatch[1]!, 16);
  const lo = Number.parseInt(hexMatch[2]!, 16);
  return `${(hi >> 8) & 0xff}.${hi & 0xff}.${(lo >> 8) & 0xff}.${lo & 0xff}`;
}

/**
 * Returns true if the given IPv4 or IPv6 address is in a private, reserved,
 * loopback, link-local, or otherwise blocked range. Invalid IPs are treated as blocked.
 */
export function isBlockedIp(rawIp: string): boolean {
  const ip = rawIp.trim().replace(/^\[|\]$/g, '');
  // Strip IPv6 zone index if present (e.g. fe80::1%eth0)
  const zoneIdx = ip.indexOf('%');
  const cleanIp = zoneIdx === -1 ? ip : ip.slice(0, zoneIdx);

  const version = isIP(cleanIp);
  if (version === 0) {
    return true;
  }

  if (version === 4) {
    return blocklist.check(cleanIp, 'ipv4');
  }

  const mappedIpv4 = unwrapIpv4Mapped(cleanIp);
  if (mappedIpv4) {
    return blocklist.check(mappedIpv4, 'ipv4');
  }

  return blocklist.check(cleanIp, 'ipv6');
}
