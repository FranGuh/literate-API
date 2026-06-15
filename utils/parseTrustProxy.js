// utils/parseTrustProxy.js
//
// Interprets the TRUST_PROXY env var into a value Express accepts for the
// 'trust proxy' setting.
//
// WHY this defaults to `false`:
//   With `trust proxy` enabled (e.g. `true`), Express derives `req.ip` from the
//   client-supplied X-Forwarded-For header. A direct client can then spoof XFF
//   to rotate its apparent IP on every request and bypass any IP-keyed rate
//   limiter (proven 20/20 bypass against the auth limiter). We therefore trust
//   NO proxy unless an operator explicitly opts in via TRUST_PROXY, naming the
//   exact hop count or the proxy IPs/subnets that are actually in front of us.
//
// Accepted inputs:
//   'true' / 'false'      -> boolean
//   integer hop count     -> number (e.g. '1' means "1 proxy in front of us")
//   comma-separated list  -> array of trusted IPs/subnets or named presets
//                            (loopback / linklocal / uniquelocal)
//   unset / empty / junk  -> false (secure default)

const net = require('node:net');

// Express's named address presets that are valid in a trust-proxy list.
const NAMED_PRESETS = new Set(['loopback', 'linklocal', 'uniquelocal']);

// Validate a single token as either a named preset or a real IPv4/IPv6 address
// (optionally with a CIDR suffix). We use node:net so arbitrary garbage that is
// merely hex/dot/colon-shaped (e.g. 'abc', '1.5', 'deadbeef', 'a/8') is rejected
// and collapses to the secure default instead of being handed to proxy-addr,
// which compiles eagerly in Express 5 and throws synchronously on a bad address
// (a typo would otherwise crash the app at boot rather than failing safe).
const isIpToken = (token) => {
  const slash = token.indexOf('/');
  const addr = slash === -1 ? token : token.slice(0, slash);
  const family = net.isIP(addr); // 0 (invalid), 4 (IPv4), or 6 (IPv6)
  if (family === 0) return false;
  if (slash !== -1) {
    const suffix = token.slice(slash + 1);
    // CIDR prefix length: 1-3 digits AND within the family's valid range
    // (IPv4 0-32, IPv6 0-128). An out-of-range prefix (e.g. /999, /33, /129)
    // is accepted by net.isIP on the address part but makes proxy-addr's eager
    // compile throw "invalid range" at boot, so we reject it here.
    if (!/^\d{1,3}$/.test(suffix)) return false;
    const prefix = Number(suffix);
    const maxPrefix = family === 4 ? 32 : 128;
    if (prefix > maxPrefix) return false;
  }
  return true;
};

const isListToken = (token) => {
  if (NAMED_PRESETS.has(token.toLowerCase())) return true;
  return isIpToken(token);
};

// Normalize a token for the returned list: named presets are lowercased so
// proxy-addr (which only knows lowercase preset names) accepts them; IP tokens
// pass through unchanged.
const normalizeToken = (token) =>
  NAMED_PRESETS.has(token.toLowerCase()) ? token.toLowerCase() : token;

const parseTrustProxy = (raw) => {
  if (raw == null) return false;
  if (typeof raw !== 'string') return false;

  const value = raw.trim();
  if (value === '') return false;

  // Boolean strings.
  const lower = value.toLowerCase();
  if (lower === 'true') return true;
  if (lower === 'false') return false;

  // Integer hop count (non-negative).
  if (/^\d+$/.test(value)) {
    const hops = Number.parseInt(value, 10);
    return Number.isNaN(hops) ? false : hops;
  }

  // Comma-separated IP / subnet / preset list.
  const tokens = value
    .split(',')
    .map((t) => t.trim())
    .filter((t) => t.length > 0);

  if (tokens.length === 0) return false;
  if (!tokens.every(isListToken)) return false;

  return tokens.map(normalizeToken);
};

module.exports = parseTrustProxy;
