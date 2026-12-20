import { describe, it, expect } from 'vitest';
import { isBlockedIp } from './ip-safety.js';

describe('isBlockedIp', () => {
  it.each([
    // IPv4 blocked ranges
    ['0.0.0.0', true],
    ['0.1.2.3', true],
    ['10.0.0.1', true],
    ['10.255.255.254', true],
    ['100.64.0.1', true],
    ['100.127.255.254', true],
    ['127.0.0.1', true],
    ['127.255.255.254', true],
    ['169.254.169.254', true],
    ['169.254.0.1', true],
    ['172.16.0.1', true],
    ['172.31.255.254', true],
    ['192.0.0.1', true],
    ['192.0.2.1', true],
    ['192.168.1.5', true],
    ['198.18.0.1', true],
    ['198.51.100.1', true],
    ['203.0.113.1', true],
    ['224.0.0.1', true],
    ['240.0.0.1', true],
    ['255.255.255.255', true],

    // IPv6 blocked ranges
    ['::', true],
    ['::1', true],
    ['[::1]', true],
    ['fc00::1', true],
    ['fd00:ec2::254', true],
    ['fe80::1', true],
    ['fe80::1%eth0', true],
    ['ff02::1', true],
    ['2001:db8::1', true],
    ['64:ff9b::127.0.0.1', true],
    ['2002:7f00:0001::', true],

    // IPv4-mapped IPv6
    ['::ffff:127.0.0.1', true],
    ['::ffff:7f00:1', true],
    ['::ffff:169.254.169.254', true],
    ['::ffff:10.0.0.1', true],

    // Invalid IPs treated as blocked
    ['', true],
    ['not-an-ip', true],

    // Public IPs allowed
    ['8.8.8.8', false],
    ['1.1.1.1', false],
    ['93.184.216.34', false],
    ['172.32.0.1', false],
    ['100.128.0.1', false],
    ['2606:4700:4700::1111', false],
    ['::ffff:8.8.8.8', false],
  ])('isBlockedIp(%s) -> %s', (ip, expected) => {
    expect(isBlockedIp(ip)).toBe(expected);
  });
});
