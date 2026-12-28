import { Data, Result } from "effect";
/**
 * Canonical server-side outbound URL policy (SSRF guard).
 *
 * Every server-side fetch or headless-browser navigation that targets a
 * user-controlled URL MUST use this policy via the Core Worker's
 * safeFetchEffect. It enforces the same rules at each call site:
 *
 *   - only `http:` / `https:` schemes are allowed
 *   - embedded credentials (`user:pass@host`) are rejected
 *   - only the standard web ports are allowed (80, 443, or none)
 *   - the hostname is resolved via DNS and every resolved address must be a
 *     public, routable IP (loopback / private / link-local / metadata /
 *     reserved ranges are blocked for both IPv4 and IPv6)
 *   - automatic redirects are disabled; each redirect hop is re-validated
 */

/**
 * Resolves a hostname to one or more IP address strings. Implementations must
 * return every address the host resolves to (A and AAAA records). Throwing or
 * returning an empty array is treated as a resolution failure.
 */
export type DnsResolver = (hostname: string) => Promise<string[]>;

export type PinnedFetch = (
  url: string,
  validatedAddresses: string[],
  init: RequestInit
) => Promise<Response>;

export class SsrfError extends Data.TaggedError("SsrfError")<{
  readonly message: string;
  readonly reason: string;
}> {
  override readonly name: string = "SsrfError";

  constructor(reason: string, message?: string) {
    super({ message: message ?? reason, reason });
  }
}

/** A redirect chain that cannot be followed: the page failing, not the policy refusing it. */
export class RedirectError extends SsrfError {
  override readonly name = "RedirectError";

  // eslint-disable-next-line @typescript-eslint/no-useless-constructor -- it narrows the reasons.
  constructor(
    reason: "invalid_redirect" | "too_many_redirects",
    message: string
  ) {
    super(reason, message);
  }
}

const ALLOWED_PROTOCOLS = new Set(["http:", "https:"]);
const ALLOWED_PORTS = new Set(["", "80", "443"]);
export const MAX_REDIRECTS = 5;
export const SAFE_FETCH_TIMEOUT_MS = 30_000;
export const SAFE_FETCH_MAX_DURATION_MS =
  (MAX_REDIRECTS + 1) * SAFE_FETCH_TIMEOUT_MS;

type Bytes = number[];
interface Cidr {
  base: Bytes;
  bits: number;
}

const parseIpv4ToBytes = (ip: string): Bytes | null => {
  const parts = ip.split(".");
  if (parts.length !== 4) {
    return null;
  }
  const bytes: Bytes = [];
  for (const part of parts) {
    if (!/^\d{1,3}$/.test(part)) {
      return null;
    }
    const octet = Number(part);
    if (octet > 255) {
      return null;
    }
    bytes.push(octet);
  }
  return bytes;
};

const parseIpv6ToBytes = (ip: string): Bytes | null => {
  const withoutZone = ip.split("%")[0];

  const lastColon = withoutZone.lastIndexOf(":");
  let head = withoutZone;
  let embeddedIpv4: Bytes | null = null;
  const tail = withoutZone.slice(lastColon + 1);
  if (tail.includes(".")) {
    embeddedIpv4 = parseIpv4ToBytes(tail);
    if (embeddedIpv4 === null) {
      return null;
    }
    head = withoutZone.slice(0, lastColon + 1);
  }

  const doubleColonIndex = head.indexOf("::");
  let groups: string[];
  if (doubleColonIndex === -1) {
    groups = head.split(":").filter((g) => g.length > 0);
  } else {
    const left = head.slice(0, doubleColonIndex).split(":").filter(Boolean);
    const right = head
      .slice(doubleColonIndex + 2)
      .split(":")
      .filter(Boolean);
    const embeddedGroups = embeddedIpv4 === null ? 0 : 2;
    const missing = 8 - left.length - right.length - embeddedGroups;
    if (missing < 0) {
      return null;
    }
    groups = [...left, ...new Array(missing).fill("0"), ...right];
  }

  const expectedGroups = embeddedIpv4 === null ? 8 : 6;
  if (groups.length !== expectedGroups) {
    return null;
  }

  const bytes: Bytes = [];
  for (const group of groups) {
    if (!/^[0-9a-fA-F]{1,4}$/.test(group)) {
      return null;
    }
    const value = Number.parseInt(group, 16);
    bytes.push((value >> 8) & 0xff, value & 0xff);
  }
  if (embeddedIpv4 !== null) {
    bytes.push(...embeddedIpv4);
  }
  return bytes;
};

const cidr = (base: string, bits: number, version: 4 | 6): Cidr => {
  const baseValue =
    version === 4 ? parseIpv4ToBytes(base) : parseIpv6ToBytes(base);
  if (baseValue === null) {
    throw new Error(`Invalid CIDR base: ${base}`);
  }
  return { base: baseValue, bits };
};

const BLOCKED_IPV4: Cidr[] = [
  cidr("0.0.0.0", 8, 4), // "this" network / unspecified
  cidr("10.0.0.0", 8, 4), // private
  cidr("100.64.0.0", 10, 4), // carrier-grade NAT
  cidr("127.0.0.0", 8, 4), // loopback
  cidr("169.254.0.0", 16, 4), // link-local (incl. 169.254.169.254 metadata)
  cidr("172.16.0.0", 12, 4), // private
  cidr("192.0.0.0", 24, 4), // IETF protocol assignments
  cidr("192.0.2.0", 24, 4), // TEST-NET-1
  cidr("192.88.99.0", 24, 4), // 6to4 relay anycast
  cidr("192.168.0.0", 16, 4), // private
  cidr("198.18.0.0", 15, 4), // benchmarking
  cidr("198.51.100.0", 24, 4), // TEST-NET-2
  cidr("203.0.113.0", 24, 4), // TEST-NET-3
  cidr("224.0.0.0", 4, 4), // multicast
  cidr("240.0.0.0", 4, 4), // reserved
];

const BLOCKED_IPV6: Cidr[] = [
  cidr("::", 96, 6), // unspecified, loopback and IPv4-compatible (::a.b.c.d)
  cidr("100::", 64, 6), // discard-only
  cidr("2001::", 32, 6), // Teredo: tunnels to an embedded IPv4
  cidr("2002::", 16, 6), // 6to4: tunnels to an embedded IPv4
  cidr("2001:db8::", 32, 6), // documentation
  cidr("fc00::", 7, 6), // unique local
  cidr("fe80::", 10, 6), // link-local
  cidr("ff00::", 8, 6), // multicast
];

const IPV4_MAPPED_PREFIX = cidr("::ffff:0:0", 96, 6);
const IPV4_TRANSLATED_PREFIX = cidr("64:ff9b::", 96, 6);

const inRange = (value: Bytes, range: Cidr): boolean => {
  if (value.length !== range.base.length) {
    return false;
  }
  let bitsLeft = range.bits;
  for (let i = 0; i < value.length && bitsLeft > 0; i++) {
    if (bitsLeft >= 8) {
      if (value[i] !== range.base[i]) {
        return false;
      }
      bitsLeft -= 8;
    } else {
      const mask = (0xff << (8 - bitsLeft)) & 0xff;
      if ((value[i] & mask) !== (range.base[i] & mask)) {
        return false;
      }
      bitsLeft = 0;
    }
  }
  return true;
};

const ipv4FromMapped = (value: Bytes): Bytes => value.slice(12, 16);

/**
 * Detects the IP version of a literal without relying on `node:net`. Returns 4
 * or 6 for a well-formed literal, or 0 when the string is not an IP literal.
 * The strict byte parsers below are the source of truth for validity; this only
 * needs to pick which parser applies.
 */
export const detectIpVersion = (host: string): 0 | 4 | 6 => {
  if (!host) {
    return 0;
  }
  if (host.includes(":")) {
    return parseIpv6ToBytes(host) === null ? 0 : 6;
  }
  return parseIpv4ToBytes(host) === null ? 0 : 4;
};

export const isBlockedIp = (ip: string): boolean => {
  const version = detectIpVersion(ip);
  if (version === 4) {
    const value = parseIpv4ToBytes(ip);
    if (value === null) {
      return true;
    }
    return BLOCKED_IPV4.some((range) => inRange(value, range));
  }
  if (version === 6) {
    const value = parseIpv6ToBytes(ip);
    if (value === null) {
      return true;
    }
    if (
      inRange(value, IPV4_MAPPED_PREFIX) ||
      inRange(value, IPV4_TRANSLATED_PREFIX)
    ) {
      const embedded = ipv4FromMapped(value);
      if (BLOCKED_IPV4.some((range) => inRange(embedded, range))) {
        return true;
      }
    }
    return BLOCKED_IPV6.some((range) => inRange(value, range));
  }
  return true;
};

export const checkUrlStructure = (
  rawUrl: string
): Result.Result<URL, SsrfError> => {
  const parsed = URL.parse(rawUrl);
  if (!parsed) {
    return Result.fail(
      new SsrfError("invalid_url", `Could not parse URL: ${rawUrl}`)
    );
  }

  if (!ALLOWED_PROTOCOLS.has(parsed.protocol)) {
    return Result.fail(
      new SsrfError("blocked_protocol", `Blocked protocol: ${parsed.protocol}`)
    );
  }

  if (parsed.username || parsed.password) {
    return Result.fail(
      new SsrfError(
        "credentials_in_url",
        "URLs with embedded credentials are not allowed"
      )
    );
  }

  if (!ALLOWED_PORTS.has(parsed.port)) {
    return Result.fail(
      new SsrfError("blocked_port", `Blocked port: ${parsed.port}`)
    );
  }

  const hostname = parsed.hostname.replace(/^\[|\]$/g, "");
  if (!hostname) {
    return Result.fail(
      new SsrfError("empty_host", "URL is missing a hostname")
    );
  }

  if (detectIpVersion(hostname) !== 0 && isBlockedIp(hostname)) {
    return Result.fail(
      new SsrfError(
        "blocked_address",
        `Blocked non-public address: ${hostname}`
      )
    );
  }

  return Result.succeed(parsed);
};

/** `checkUrlStructure` for code that isn't an Effect: throws the refusal. */
export const assertUrlStructureSafe = (rawUrl: string): URL =>
  Result.getOrThrow(checkUrlStructure(rawUrl));
