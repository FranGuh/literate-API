// __tests__/parseTrustProxy.test.js
// Unit tests for the parseTrustProxy helper that interprets the TRUST_PROXY
// env var. Default MUST be `false` to prevent X-Forwarded-For spoofing.

const parseTrustProxy = require('../utils/parseTrustProxy');

describe('parseTrustProxy', () => {
  // --- Boolean strings ---
  it("parses 'true' (any case) to boolean true", () => {
    expect(parseTrustProxy('true')).toBe(true);
    expect(parseTrustProxy('TRUE')).toBe(true);
    expect(parseTrustProxy(' True ')).toBe(true);
  });

  it("parses 'false' (any case) to boolean false", () => {
    expect(parseTrustProxy('false')).toBe(false);
    expect(parseTrustProxy('FALSE')).toBe(false);
    expect(parseTrustProxy(' False ')).toBe(false);
  });

  // --- Integer hop count ---
  it('parses a positive integer hop count to a number', () => {
    expect(parseTrustProxy('1')).toBe(1);
    expect(parseTrustProxy('2')).toBe(2);
    expect(parseTrustProxy(' 3 ')).toBe(3);
  });

  it('treats 0 as a valid hop count (trust no proxy)', () => {
    expect(parseTrustProxy('0')).toBe(0);
  });

  it('rejects negative integers -> false', () => {
    expect(parseTrustProxy('-1')).toBe(false);
  });

  // --- Comma-separated IP / subnet list ---
  it('parses a single IP/subnet to a trimmed array', () => {
    expect(parseTrustProxy('127.0.0.1')).toEqual(['127.0.0.1']);
  });

  it('parses a comma-separated IP/subnet list to a trimmed array', () => {
    expect(parseTrustProxy('127.0.0.1, 10.0.0.0/8 ,192.168.1.1')).toEqual([
      '127.0.0.1',
      '10.0.0.0/8',
      '192.168.1.1',
    ]);
  });

  it("recognizes named loopback/linklocal/uniquelocal tokens as a list", () => {
    expect(parseTrustProxy('loopback')).toEqual(['loopback']);
    expect(parseTrustProxy('loopback, 10.0.0.0/8')).toEqual(['loopback', '10.0.0.0/8']);
  });

  it('normalizes uppercase/mixed-case named presets to lowercase', () => {
    // proxy-addr only knows lowercase preset names; an uppercase preset must be
    // normalized so it works instead of being handed to proxy-addr verbatim.
    expect(parseTrustProxy('LOOPBACK')).toEqual(['loopback']);
    expect(parseTrustProxy('LinkLocal, UNIQUELOCAL')).toEqual([
      'linklocal',
      'uniquelocal',
    ]);
  });

  it('accepts IPv6 addresses and CIDR subnets', () => {
    expect(parseTrustProxy('::1')).toEqual(['::1']);
    expect(parseTrustProxy('::1/128')).toEqual(['::1/128']);
  });

  it('accepts in-range CIDR prefixes at the family boundary', () => {
    expect(parseTrustProxy('10.0.0.0/0')).toEqual(['10.0.0.0/0']);
    expect(parseTrustProxy('10.0.0.0/32')).toEqual(['10.0.0.0/32']);
    expect(parseTrustProxy('::/0')).toEqual(['::/0']);
    expect(parseTrustProxy('::1/128')).toEqual(['::1/128']);
  });

  it('rejects out-of-range CIDR prefixes that would crash proxy-addr -> false', () => {
    // net.isIP accepts the address part, but a prefix above the family max
    // (IPv4 > 32, IPv6 > 128) makes proxy-addr throw "invalid range" at boot.
    // These MUST collapse to the secure default, not produce a throwing list.
    expect(parseTrustProxy('10.0.0.0/999')).toBe(false);
    expect(parseTrustProxy('10.0.0.0/33')).toBe(false);
    expect(parseTrustProxy('::1/129')).toBe(false);
    // A list with one valid subnet plus an out-of-range one rejects the whole list.
    expect(parseTrustProxy('127.0.0.1, 10.0.0.0/33')).toBe(false);
  });

  // --- Unset / empty / invalid -> false (SECURE DEFAULT) ---
  it('returns false when unset (undefined)', () => {
    expect(parseTrustProxy(undefined)).toBe(false);
  });

  it('returns false for null', () => {
    expect(parseTrustProxy(null)).toBe(false);
  });

  it('returns false for an empty string', () => {
    expect(parseTrustProxy('')).toBe(false);
    expect(parseTrustProxy('   ')).toBe(false);
  });

  it('returns false for a non-string, non-nullish value', () => {
    expect(parseTrustProxy(42)).toBe(false);
    expect(parseTrustProxy({})).toBe(false);
  });

  it('returns false for garbage tokens that are neither bool/int/IP-ish', () => {
    // A list containing an obviously invalid token collapses to the secure default.
    expect(parseTrustProxy('not-an-ip')).toBe(false);
    expect(parseTrustProxy('127.0.0.1, garbage!!')).toBe(false);
  });

  it('returns false for IP-shaped-but-invalid tokens that would crash proxy-addr', () => {
    // These tokens are only hex/dot/colon chars and slipped past the old loose
    // IP_LIKE regex, producing a list that makes Express 5's eager proxy-addr
    // compile throw at boot (e.g. 'invalid IP address: abc'). They MUST collapse
    // to the secure `false` default instead.
    expect(parseTrustProxy('abc')).toBe(false);
    expect(parseTrustProxy('1.5')).toBe(false);
    expect(parseTrustProxy('1e3')).toBe(false);
    expect(parseTrustProxy('3.14')).toBe(false);
    expect(parseTrustProxy('a/8')).toBe(false);
    expect(parseTrustProxy('loopbak')).toBe(false);
  });

  it('returns false for pure-hex word tokens (deadbeef/ff/cafe)', () => {
    // Bare hex words look like an IP to the old regex but are not valid
    // addresses; they crash proxy-addr's eager compile. Collapse to false.
    expect(parseTrustProxy('deadbeef')).toBe(false);
    expect(parseTrustProxy('ff')).toBe(false);
    expect(parseTrustProxy('cafe')).toBe(false);
    expect(parseTrustProxy('ab')).toBe(false);
    // A list with one valid IP plus a hex-word junk token rejects the whole list.
    expect(parseTrustProxy('10.0.0.0/8,cafe')).toBe(false);
  });

  it('never returns a list that throws when compiled by proxy-addr', () => {
    // End-to-end guarantee: whatever parseTrustProxy returns for these inputs
    // must be safe to hand to proxy-addr (no synchronous throw at app boot).
    const proxyaddr = require('proxy-addr');
    const inputs = [
      'abc',
      '1.5',
      '1e3',
      'a/8',
      'LOOPBACK',
      'loopbak',
      'deadbeef',
      'ff',
      'cafe',
      '10.0.0.0/8,cafe',
      '10.0.0.0/999',
      '10.0.0.0/33',
      '::1/129',
      'loopback',
      '127.0.0.1, 10.0.0.0/8',
      '::1/128',
    ];
    for (const input of inputs) {
      const parsed = parseTrustProxy(input);
      // proxy-addr.compile throws synchronously on an invalid trust value.
      expect(() => proxyaddr.compile(parsed === false ? [] : parsed)).not.toThrow();
    }
  });
});
