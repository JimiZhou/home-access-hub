const required = ["ROOT_DOMAIN", "CF_API_TOKEN", "CF_ZONE_ID", "LUCKY_BASE_URL", "LUCKY_OPEN_TOKEN"];
for (const name of required) if (!process.env[name]) throw new Error(`Missing ${name}`);

const rootDomain = process.env.ROOT_DOMAIN;
const direct6Base = process.env.DIRECT6_BASE || `direct6.home.${rootDomain}`;
const direct4Base = process.env.DIRECT4_BASE || `direct4.home.${rootDomain}`;
const gameBase = process.env.GAME_BASE || `game.${rootDomain}`;
const stunTxtName = process.env.STUN_TXT_NAME || `_stun.home.${rootDomain}`;
const ipv6Host = process.env.IPV6_HOST || `v6.${rootDomain}`;
const luckyInterface = process.env.LUCKY_INTERFACE || "br-lan";
const luckyStunRule = process.env.LUCKY_STUN_RULE || "HOMEHTTPS";
const cfApi = "https://api.cloudflare.com/client/v4";
const cfHeaders = { Authorization: `Bearer ${process.env.CF_API_TOKEN}`, "Content-Type": "application/json" };
const luckyHeaders = { openToken: process.env.LUCKY_OPEN_TOKEN };

async function jsonFetch(url, options = {}) {
  const response = await fetch(url, { ...options, signal: AbortSignal.timeout(10000) });
  if (!response.ok) throw new Error(`${response.status} ${response.statusText}: ${url}`);
  return response.json();
}

async function lucky(path) {
  const result = await jsonFetch(`${process.env.LUCKY_BASE_URL}${path}`, { headers: luckyHeaders });
  if (result.ret !== 0) throw new Error(result.msg || `Lucky API failed: ${path}`);
  return result;
}

async function findRecord(type, name) {
  const query = new URL(`${cfApi}/zones/${process.env.CF_ZONE_ID}/dns_records`);
  query.searchParams.set("type", type);
  query.searchParams.set("name", name);
  const result = await jsonFetch(query, { headers: cfHeaders });
  if (!result.success) throw new Error(JSON.stringify(result.errors));
  return result.result[0] || null;
}

async function upsertRecord(type, name, content, ttl = 60) {
  const current = await findRecord(type, name);
  if (current?.content === content && current.proxied === false) return false;
  const result = await jsonFetch(current
    ? `${cfApi}/zones/${process.env.CF_ZONE_ID}/dns_records/${current.id}`
    : `${cfApi}/zones/${process.env.CF_ZONE_ID}/dns_records`, {
    method: current ? "PUT" : "POST",
    headers: cfHeaders,
    body: JSON.stringify({ type, name, content, ttl, proxied: false })
  });
  if (!result.success) throw new Error(JSON.stringify(result.errors));
  return true;
}

function publicIPv6(addresses) {
  return addresses.find((address) => {
    const value = String(address).toLowerCase();
    return value.includes(":") && !value.startsWith("fd") && !value.startsWith("fe80:");
  });
}

const interfaces = await lucky("/api/netinterfaces");
const lan = interfaces.data.IPv6NewInterfaces.find((item) => item.NetInterfaceName === luckyInterface);
const ipv6 = publicIPv6(lan?.AddressList || []);
if (!ipv6) throw new Error(`No public IPv6 found on Lucky interface ${luckyInterface}`);

const stunRules = await lucky("/api/stunrulelist");
const stunRule = (stunRules.list || []).find((item) => item.Name === luckyStunRule);
const match = stunRule?.PublicAddr?.match(/^([^:]+):(\d+)$/);
if (!match) throw new Error(`${luckyStunRule} has no valid STUN public address`);
const [, stunIPv4, stunPort] = match;
const endpointJson = JSON.stringify({ host: `probe.${direct4Base}`, port: Number(stunPort) });

const changes = await Promise.all([
  upsertRecord("AAAA", ipv6Host, ipv6),
  upsertRecord("AAAA", `*.${direct6Base}`, ipv6),
  upsertRecord("AAAA", `*.${gameBase}`, ipv6),
  upsertRecord("A", `*.${direct4Base}`, stunIPv4),
  upsertRecord("TXT", stunTxtName, endpointJson)
]);

console.log(JSON.stringify({ ipv6, stunIPv4, stunPort: Number(stunPort), changed: changes.filter(Boolean).length }));
