import { isIP } from "node:net";

// RFC 1918 / loopback / link-local ranges, as [firstOctet, secondOctetLow, secondOctetHigh].
// A null second-octet range means the whole /8 qualifies.
const PRIVATE_V4_RANGES = [
  { first: 10, second: null },
  { first: 127, second: null },
  { first: 172, second: [16, 31] },
  { first: 192, second: [168, 168] },
  { first: 169, second: [254, 254] }
];

/**
 * True only for IPv4 *literals* inside a private/loopback range.
 *
 * The previous implementation used `host.startsWith("10.")`, which matched
 * hostnames such as `10.evil.example` and turned every private-address check
 * into an SSRF gadget. Requiring a literal removes both that bypass and the
 * DNS-rebinding window, because there is no name left to resolve.
 */
export function isPrivateIPv4(host) {
  const value = String(host || "").trim().toLowerCase();
  if (isIP(value) !== 4) return false;
  const octets = value.split(".").map(Number);
  if (octets.length !== 4 || octets.some((octet) => !Number.isInteger(octet) || octet < 0 || octet > 255)) return false;
  const [first, second] = octets;
  return PRIVATE_V4_RANGES.some((range) => range.first === first && (!range.second || (second >= range.second[0] && second <= range.second[1])));
}

/**
 * Normalise a user-supplied service target to a bare private origin.
 *
 * Accepts `http(s)://<private-ipv4-literal>[:port]` and the single hostname
 * exception `localhost`. Rejects paths, queries and fragments so the stored
 * value stays a pure origin that nginx can safely `proxy_pass` to.
 * Returns the origin string, or null when the input is not acceptable.
 */
export function privateTarget(value) {
  let url;
  try {
    url = new URL(String(value || ""));
  } catch {
    return null;
  }
  if (!["http:", "https:"].includes(url.protocol)) return null;
  if (url.pathname !== "/" || url.search || url.hash) return null;
  if (url.username || url.password) return null;
  const host = url.hostname.toLowerCase();
  if (host === "localhost") return url.origin;
  return isPrivateIPv4(host) ? url.origin : null;
}

/**
 * Reduce a share/redirect URL to its path portion.
 * Keeps callers from being redirected off-origin by a pasted absolute URL.
 */
export function sharePath(value) {
  try {
    const parsed = new URL(String(value || ""), "https://placeholder.invalid");
    const result = `${parsed.pathname}${parsed.search}${parsed.hash}`;
    return result.startsWith("/") && !result.startsWith("//") && result.length <= 4096 ? result : null;
  } catch {
    return null;
  }
}
