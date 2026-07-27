import { isIP } from "node:net";

/**
 * Parse a TRUSTED_PROXIES value into a lookup set.
 * Accepts a comma-separated list of bare IPv4/IPv6 addresses.
 */
export function parseTrustedProxies(value) {
  return new Set(
    String(value ?? "127.0.0.1,::1")
      .split(",")
      .map((entry) => normalise(entry))
      .filter((entry) => isIP(entry) !== 0)
  );
}

function normalise(address) {
  const value = String(address || "").trim().toLowerCase();
  // Node reports IPv4-mapped IPv6 peers as ::ffff:192.168.1.5.
  return value.startsWith("::ffff:") && isIP(value.slice(7)) === 4 ? value.slice(7) : value;
}

/**
 * Resolve the client address to use for rate limiting and audit records.
 *
 * `cf-connecting-ip` and `x-forwarded-for` are just request headers: a client
 * reaching the portal over the IPv6 or STUN route never passes through
 * Cloudflare and can set them freely. Honouring them unconditionally let an
 * attacker rotate the value per request and never trip the login lockout.
 *
 * So the headers are only believed when the socket peer is itself a trusted
 * proxy; otherwise the peer address is authoritative.
 */
export function clientAddress(request, trustedProxies) {
  const peer = normalise(request.socket?.remoteAddress || "");
  if (!trustedProxies.has(peer)) return peer || "unknown";
  const forwarded = request.headers["cf-connecting-ip"] || request.headers["x-forwarded-for"] || "";
  const candidate = normalise(String(forwarded).split(",")[0]);
  return isIP(candidate) !== 0 ? candidate : peer || "unknown";
}
