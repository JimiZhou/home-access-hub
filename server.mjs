import { createServer } from "node:http";
import { request as httpRequest } from "node:http";
import { request as httpsRequest } from "node:https";
import { createHmac, pbkdf2Sync, timingSafeEqual } from "node:crypto";
import { resolveTxt } from "node:dns/promises";
import { readFile } from "node:fs/promises";
import { connect } from "node:net";
import { extname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { SecurityStore } from "./security-store.mjs";
import { AuditLog } from "./audit.mjs";
import { GameManager } from "./game-manager.mjs";
import { privateTarget, sharePath } from "./lib/net-guard.mjs";
import { atomicWriteJson } from "./lib/atomic-write.mjs";
import { appendJsonLine, readJsonLinesTail } from "./lib/log-tail.mjs";
import { clientAddress, parseTrustedProxies } from "./lib/client-address.mjs";
import { escapeHtml, escapeJsonForScript } from "./lib/escape.mjs";

const root = fileURLToPath(new URL(".", import.meta.url));
const publicRoot = join(root, "public");
const port = Number(process.env.PORT || 8180);
const host = process.env.HOST || "127.0.0.1";
const brandName = process.env.BRAND_NAME || "Home Access Hub";
const rootDomain = process.env.ROOT_DOMAIN || "example.com";
const portalHost = process.env.PORTAL_HOST || `home.${rootDomain}`;
const shareHost = process.env.SHARE_HOST || `share.${rootDomain}`;
const direct6Base = process.env.DIRECT6_BASE || `direct6.home.${rootDomain}`;
const direct4Base = process.env.DIRECT4_BASE || `direct4.home.${rootDomain}`;
const probeDirect6Host = `probe.${direct6Base}`;
const probeDirect4Host = `probe.${direct4Base}`;
const gameBase = process.env.GAME_BASE || `game.${rootDomain}`;
const direct6Port = Number(process.env.DIRECT6_PORT || 10443);
const lanPrefix = process.env.LAN_PREFIX || "192.168.1";
if (!/^\d{1,3}\.\d{1,3}\.\d{1,3}$/.test(lanPrefix)) throw new Error("LAN_PREFIX must contain the first three IPv4 octets, for example 192.168.1");
const stunTxtName = process.env.STUN_TXT_NAME || `_stun.home.${rootDomain}`;
const allowedOrigin = process.env.ALLOWED_ORIGIN || `https://${portalHost}`;
const dohUrl = process.env.DOH_URL || "https://cloudflare-dns.com/dns-query";

// Authentication defaults to ON. Anything other than an explicit "false"
// keeps it enabled, so a typo or a missing variable can never silently strip
// authentication from every administrative endpoint.
const authEnabled = String(process.env.AUTH_ENABLED ?? "true").toLowerCase() !== "false";
const authPasswordSalt = process.env.AUTH_PASSWORD_SALT || "";
const authPasswordHash = process.env.AUTH_PASSWORD_HASH || "";
const authTotpSecret = process.env.AUTH_TOTP_SECRET || "";
const authSessionSecret = process.env.AUTH_SESSION_SECRET || "";
const cookieSecure = String(process.env.COOKIE_SECURE ?? "true").toLowerCase() !== "false";
const trustedProxies = parseTrustedProxies(process.env.TRUSTED_PROXIES);
const passkeyUserName = process.env.PASSKEY_USER_NAME || "owner";
const sessionTtlSeconds = 43200;
const cookieFlags = `Path=/; HttpOnly; ${cookieSecure ? "Secure; " : ""}SameSite=Lax`;

if (authEnabled) {
  // An empty or placeholder session secret still produces a valid HMAC, which
  // would let anyone forge a session cookie. Refuse to start instead.
  const missing = Object.entries({
    AUTH_PASSWORD_SALT: authPasswordSalt,
    AUTH_PASSWORD_HASH: authPasswordHash,
    AUTH_TOTP_SECRET: authTotpSecret,
    AUTH_SESSION_SECRET: authSessionSecret
  }).filter(([, value]) => !value || value === "GENERATE_ME").map(([name]) => name);
  if (missing.length) {
    throw new Error(`Refusing to start: ${missing.join(", ")} ${missing.length === 1 ? "is" : "are"} unset or still the GENERATE_ME placeholder. Run 'npm run init' to generate credentials, or set AUTH_ENABLED=false to knowingly run without authentication.`);
  }
} else {
  console.warn("WARNING: AUTH_ENABLED=false - every administrative endpoint is exposed without authentication. Use this only on a trusted, isolated network.");
}
if (!cookieSecure) {
  console.warn("WARNING: COOKIE_SECURE=false - session cookies will be sent over plain HTTP. Use this only for LAN-only access.");
}
const servicesPath = join(root, "services.json");
const gatewayLogPath = process.env.GATEWAY_LOG_PATH || join(root, "gateway/logs/access.jsonl");
const accessEventPath = join(root, "access-events.jsonl");
const gatewaySecret = process.env.HOME_GATEWAY_SECRET || "";
const security = new SecurityStore({ path: join(root, "security-state.json"), rpID: portalHost, origin: allowedOrigin, brandName, userName: passkeyUserName, aliasSuffixes: [direct4Base, direct6Base, rootDomain] });
const audit = new AuditLog({ logPath: join(root, "security-audit.jsonl"), configPath: join(root, "webhook-config.json"), brandName, trustedProxies });
const gameManager = new GameManager({
  path: join(root, "game-sessions.json"),
  logPath: join(root, "game-access.jsonl"),
  luckyBase: process.env.LUCKY_BASE_URL || "",
  luckyToken: process.env.LUCKY_OPEN_TOKEN || "",
  lanPrefix,
  gameBase
});
const loginAttempts = new Map();
const shareAttempts = new Map();
let scanInProgress = null;

const contentTypes = {
  ".css": "text/css; charset=utf-8",
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".svg": "image/svg+xml"
};
const serviceCategories = new Set(["storage", "media", "productivity", "security", "smart-home", "tools", "network", "games", "other"]);

let endpointCache = { expiresAt: 0, staleUntil: 0, value: null };
let scanCache = { expiresAt: 0, services: [] };

function base32Decode(value) {
  const alphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";
  const clean = value.toUpperCase().replace(/=+$/g, "").replace(/[^A-Z2-7]/g, "");
  let bits = "";
  for (const character of clean) bits += alphabet.indexOf(character).toString(2).padStart(5, "0");
  const bytes = [];
  for (let index = 0; index + 8 <= bits.length; index += 8) bytes.push(Number.parseInt(bits.slice(index, index + 8), 2));
  return Buffer.from(bytes);
}

function totpCode(secret, timestamp = Date.now()) {
  const counter = Math.floor(timestamp / 30000);
  const message = Buffer.alloc(8);
  message.writeBigUInt64BE(BigInt(counter));
  const digest = createHmac("sha1", base32Decode(secret)).update(message).digest();
  const offset = digest[digest.length - 1] & 0x0f;
  const value = (digest.readUInt32BE(offset) & 0x7fffffff) % 1000000;
  return String(value).padStart(6, "0");
}

function safeEqual(left, right) {
  const leftBuffer = Buffer.from(String(left));
  const rightBuffer = Buffer.from(String(right));
  return leftBuffer.length === rightBuffer.length && timingSafeEqual(leftBuffer, rightBuffer);
}

function validTotp(code) {
  return [-30000, 0, 30000].some((offset) => safeEqual(totpCode(authTotpSecret, Date.now() + offset), String(code || "")));
}

function validPassword(password) {
  const candidate = pbkdf2Sync(String(password || ""), authPasswordSalt, 210000, 32, "sha256").toString("hex");
  return safeEqual(candidate, authPasswordHash);
}

function cookies(request) {
  return Object.fromEntries(String(request.headers.cookie || "").split(";").map((part) => part.trim()).filter(Boolean).map((part) => {
    const separator = part.indexOf("=");
    return [part.slice(0, separator), decodeURIComponent(part.slice(separator + 1))];
  }));
}

function createSession() {
  const expires = Math.floor(Date.now() / 1000) + sessionTtlSeconds;
  const signature = createHmac("sha256", authSessionSecret).update(String(expires)).digest("base64url");
  return `${expires}.${signature}`;
}

function sessionCookie() {
  return `home_session=${createSession()}; ${cookieFlags}; Max-Age=${sessionTtlSeconds}`;
}

function validSession(request) {
  const token = cookies(request).home_session || "";
  const [expires, signature] = token.split(".");
  if (!expires || !signature || Number(expires) < Date.now() / 1000) return false;
  const expected = createHmac("sha256", authSessionSecret).update(expires).digest("base64url");
  return safeEqual(signature, expected);
}

class PayloadTooLargeError extends Error {
  constructor(maxBytes) {
    super(`Request body exceeds ${maxBytes} bytes`);
    this.name = "PayloadTooLargeError";
    this.statusCode = 413;
  }
}

async function readBody(request, maxBytes = 8192) {
  const chunks = [];
  let length = 0;
  for await (const chunk of request) {
    length += chunk.length;
    if (length > maxBytes) throw new PayloadTooLargeError(maxBytes);
    chunks.push(chunk);
  }
  return Buffer.concat(chunks).toString("utf8");
}

function loginPage(error = "") {
  const hasPasskey = security.credentialCount() > 0;
  return `<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="color-scheme" content="light dark"><title>Home Access Hub 登录</title><script>try{const t=localStorage.getItem("home-theme");if(t==="light"||t==="dark")document.documentElement.dataset.theme=t}catch{}</script><style>:root{color-scheme:light;--bg:#f4f7fb;--text:#172033;--soft:#526079;--surface:#fff;--border:#dfe6ef;--input:#fff;--accent:#0ea5e9;--on:#fff;--shadow:0 16px 48px #33415518}:root[data-theme=dark]{color-scheme:dark;--bg:#0b1220;--text:#e7edf6;--soft:#9aa8bc;--surface:#121b2b;--border:#34445b;--input:#0b1321;--accent:#7dd3fc;--on:#07111f;--shadow:0 18px 52px #0005}@media(prefers-color-scheme:dark){:root:not([data-theme]){color-scheme:dark;--bg:#0b1220;--text:#e7edf6;--soft:#9aa8bc;--surface:#121b2b;--border:#34445b;--input:#0b1321;--accent:#7dd3fc;--on:#07111f;--shadow:0 18px 52px #0005}}*{box-sizing:border-box}body{margin:0;min-height:100vh;display:grid;place-items:center;background:var(--bg);color:var(--text);font:15px system-ui}.card{width:min(420px,calc(100% - 32px));padding:30px;border:1px solid var(--border);border-radius:18px;background:var(--surface);box-shadow:var(--shadow)}h1{margin:0 0 8px;font-size:32px;letter-spacing:-.03em}p{color:var(--soft);line-height:1.5}label{display:grid;gap:8px;margin-top:18px}input{width:100%;padding:13px 14px;border:1px solid var(--border);border-radius:10px;background:var(--input);color:var(--text);font:inherit}button{width:100%;margin-top:16px;padding:13px;border:0;border-radius:10px;background:var(--accent);color:var(--on);font-weight:800;cursor:pointer}.passkey{color:var(--text);background:var(--input);border:1px solid var(--border)}.divider{display:flex;align-items:center;gap:12px;margin:22px 0;color:var(--soft);font-size:12px}.divider:before,.divider:after{content:"";height:1px;flex:1;background:var(--border)}.error{color:#e11d48}.status{min-height:20px;color:var(--accent)}</style><script src="/vendor/simplewebauthn.js"></script></head><body><section class="card"><h1>欢迎回家</h1><p>${hasPasskey ? "使用 iPhone Face ID、Touch ID 或跨设备扫码登录。" : "首次请使用密码与动态码登录，然后注册 Passkey。"}</p>${error ? `<p class="error">${escapeHtml(error)}</p>` : ""}${hasPasskey ? '<button id="passkey" class="passkey" type="button">使用 Passkey 登录</button><p id="passkey-status" class="status"></p><div class="divider">恢复方式</div>' : ""}<form method="post" action="/login"><label>密码<input name="password" type="password" autocomplete="current-password" required></label><label>六位动态码<input name="otp" inputmode="numeric" pattern="[0-9]{6}" autocomplete="one-time-code" required></label><button type="submit">密码 + TOTP 登录</button></form></section>${hasPasskey ? `<script>document.querySelector('#passkey').onclick=async()=>{const status=document.querySelector('#passkey-status');status.textContent='正在调用系统 Passkey…';try{const o=await fetch('/api/passkey/auth/options',{method:'POST'}).then(r=>r.json());if(o.error)throw new Error(o.error);const credential=await SimpleWebAuthnBrowser.startAuthentication({optionsJSON:o.options});const result=await fetch('/api/passkey/auth/verify',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({flowId:o.flowId,response:credential})}).then(r=>r.json());if(!result.ok)throw new Error(result.error||'验证失败');location.href='/'}catch(e){status.textContent=e.message}}</script>` : ""}</body></html>`;
}

function aliasUrl(alias, launchToken, route, stunPort) {
  const path = `/_home/open/${launchToken}`;
  if (route === "ipv6") return `https://${alias}.${direct6Base}:${direct6Port}${path}`;
  if (route === "stun") return `https://${alias}.${direct4Base}:${stunPort}${path}`;
  return `https://${alias}.${rootDomain}${path}`;
}

async function readServices() {
  try {
    const parsed = JSON.parse(await readFile(servicesPath, "utf8"));
    return Array.isArray(parsed) ? parsed : [];
  } catch (error) {
    // A fresh checkout has no services.json yet; treat that as "no services"
    // rather than failing every endpoint that touches the catalogue.
    if (error.code === "ENOENT") return [];
    throw error;
  }
}

async function saveServices(services) {
  await atomicWriteJson(servicesPath, services);
}

// Applied to every response. The portal renders only its own bundled assets,
// so a restrictive default-src costs nothing and blocks injected remote code.
const securityHeaders = {
  "X-Content-Type-Options": "nosniff",
  "X-Frame-Options": "DENY",
  "Referrer-Policy": "no-referrer",
  "Cross-Origin-Opener-Policy": "same-origin"
};
const htmlCsp = "default-src 'self'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; connect-src *; frame-ancestors 'none'; base-uri 'none'; form-action 'self'";

function sendHtml(response, status, body, extraHeaders = {}) {
  response.writeHead(status, {
    "Cache-Control": "no-store",
    "Content-Type": "text/html; charset=utf-8",
    "Content-Security-Policy": htmlCsp,
    ...securityHeaders,
    ...extraHeaders
  });
  response.end(body);
}

function sendJson(response, status, body, extraHeaders = {}) {
  response.writeHead(status, {
    "Cache-Control": "no-store",
    "Content-Type": "application/json; charset=utf-8",
    ...securityHeaders,
    ...extraHeaders
  });
  response.end(JSON.stringify(body));
}

function parseTxtAnswer(answer) {
  let raw = String(answer || "")
    .replace(/^"|"$/g, "")
    .replace(/"\s+"/g, "")
    .trim();

  raw = raw.replace(/\\"/g, '"').replace(/\\\\/g, "\\");

  if (!raw) return null;

  try {
    const parsed = JSON.parse(raw);
    if (parsed && Number(parsed.port)) {
      return { host: parsed.host || probeDirect4Host, port: Number(parsed.port) };
    }
  } catch {
    // Plain text formats are handled below.
  }

  const addressMatch = raw.match(/^(?:https?:\/\/)?([^:\s]+):(\d{1,5})$/);
  if (addressMatch) {
    return { host: addressMatch[1], port: Number(addressMatch[2]) };
  }

  const portMatch = raw.match(/^(\d{1,5})$/);
  if (portMatch) {
    return { host: probeDirect4Host, port: Number(portMatch[1]) };
  }

  return null;
}

function resolveTxtWithTimeout(name, timeoutMs = 3000) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error("DNS resolver timeout")), timeoutMs);
    resolveTxt(name).then(
      (records) => {
        clearTimeout(timer);
        resolve(records);
      },
      (error) => {
        clearTimeout(timer);
        reject(error);
      }
    );
  });
}

async function getStunEndpoint() {
  if (endpointCache.value && endpointCache.expiresAt > Date.now()) return endpointCache.value;

  let endpoint = null;
  try {
    const query = new URL(dohUrl);
    query.searchParams.set("name", stunTxtName);
    query.searchParams.set("type", "TXT");
    const dnsResponse = await fetch(query, {
      headers: { accept: "application/dns-json" },
      signal: AbortSignal.timeout(3000)
    });
    if (!dnsResponse.ok) throw new Error(`DNS query failed: ${dnsResponse.status}`);
    const dnsResult = await dnsResponse.json();
    endpoint = dnsResult.Answer
      ?.filter((record) => record.type === 16)
      .map((record) => parseTxtAnswer(record.data))
      .find(Boolean);
    if (!endpoint || endpoint.port < 1 || endpoint.port > 65535) throw new Error("Invalid DoH STUN response");
  } catch {
    try {
      const records = await resolveTxtWithTimeout(stunTxtName);
      endpoint = records.map((parts) => parseTxtAnswer(parts.join(""))).find(Boolean);
      if (!endpoint || endpoint.port < 1 || endpoint.port > 65535) throw new Error("Invalid resolver STUN response");
    } catch {
      if (endpointCache.value && endpointCache.staleUntil > Date.now()) return endpointCache.value;
    }
  }

  if (!endpoint || endpoint.port < 1 || endpoint.port > 65535) throw new Error(`No valid STUN endpoint in ${stunTxtName}`);

  endpointCache = {
    expiresAt: Date.now() + 15000,
    staleUntil: Date.now() + 300000,
    value: endpoint
  };
  return endpoint;
}

function requireOrigin(request) {
  return request.headers.origin === allowedOrigin;
}

function probePort(host, port, timeout = 350) {
  return new Promise((resolve) => {
    const socket = connect({ host, port });
    const finish = (open) => {
      socket.destroy();
      resolve(open);
    };
    socket.setTimeout(timeout, () => finish(false));
    socket.once("connect", () => finish(true));
    socket.once("error", () => finish(false));
  });
}

function fetchPrivatePage(target, timeout = 1800) {
  return new Promise((resolve, reject) => {
    const url = new URL(target);
    // Re-validate here as well as at the call site: this function dials an
    // arbitrary address, so it must never rely on a caller's earlier check.
    if (!privateTarget(url.origin)) {
      reject(new Error("仅允许预览 IPv4 私网地址"));
      return;
    }
    const transport = url.protocol === "https:" ? httpsRequest : httpRequest;
    const request = transport(url, {
      headers: { "User-Agent": "Home-Access-Hub-Discovery/1.0", Accept: "text/html,application/json;q=0.8,*/*;q=0.5" },
      rejectUnauthorized: false,
      timeout
    }, (response) => {
      const chunks = [];
      let length = 0;
      response.on("data", (chunk) => {
        if (length >= 131072) return;
        length += chunk.length;
        chunks.push(chunk);
      });
      response.on("end", () => {
        const body = Buffer.concat(chunks).toString("utf8");
        const cleanText = (value) => value
          .replace(/<script[\s\S]*?<\/script>/gi, " ")
          .replace(/<style[\s\S]*?<\/style>/gi, " ")
          .replace(/<[^>]+>/g, " ")
          .replace(/&nbsp;/gi, " ").replace(/&amp;/gi, "&").replace(/&lt;/gi, "<").replace(/&gt;/gi, ">").replace(/&quot;/gi, '"').replace(/&#39;/gi, "'")
          .replace(/\s+/g, " ").trim();
        const title = cleanText(body.match(/<title[^>]*>([\s\S]*?)<\/title>/i)?.[1] || "").slice(0, 100);
        resolve({
          status: response.statusCode || 0,
          title,
          server: String(response.headers.server || ""),
          contentType: String(response.headers["content-type"] || ""),
          excerpt: cleanText(body).slice(0, 600)
        });
      });
    });
    request.once("timeout", () => request.destroy(new Error("预览请求超时")));
    request.once("error", reject);
    request.end();
  });
}

async function describeService(host, port) {
  const knownTitles = new Map([[2283, "Immich"], [32400, "Plex"], [4000, "TeslaMate"], [5000, "Synology DSM"], [5001, "Synology DSM"], [5055, "Jellyseerr"], [5984, "CouchDB"], [8096, "Jellyfin"], [8123, "Home Assistant"], [16601, "Lucky"]]);
  const tlsPorts = new Set([443, 8443, 9443]);
  const schemes = tlsPorts.has(port) ? ["https", "http"] : ["http", "https"];
  for (const scheme of schemes) {
    const defaultPort = (scheme === "http" && port === 80) || (scheme === "https" && port === 443);
    const url = `${scheme}://${host}${defaultPort ? "" : `:${port}`}`;
    try {
      const metadata = await fetchPrivatePage(url);
      return { host, port, scheme, url, ...metadata, title: metadata.title || knownTitles.get(port) || "" };
    } catch {
      // Try the alternate protocol.
    }
  }
  return { host, port, scheme: tlsPorts.has(port) ? "https" : "http", url: `${tlsPorts.has(port) ? "https" : "http"}://${host}:${port}`, status: 0, title: knownTitles.get(port) || "", server: "", contentType: "", excerpt: "" };
}

async function scanLan(force = false) {
  if (!force && scanCache.services.length && scanCache.expiresAt > Date.now()) {
    const configured = await readServices();
    const configuredTargets = new Set(configured.map((service) => service.target));
    return scanCache.services.map((service) => ({ ...service, configured: configuredTargets.has(new URL(service.url).origin) }));
  }
  if (scanInProgress) return scanInProgress;
  scanInProgress = (async () => {
    const ports = [80, 443, 2022, 2283, 3000, 3001, 32400, 4000, 5000, 5001, 5055, 5173, 5984, 7102, 7860, 8000, 8001, 8051, 8080, 8081, 8088, 8090, 8096, 8123, 8443, 8500, 8507, 8888, 8920, 8989, 9000, 9090, 9443, 9696, 10000, 16601, 19999];
    const tasks = [];
    for (let host = 1; host <= 254; host += 1) {
      if (host === 255) continue;
      for (const port of ports) tasks.push({ host: `${lanPrefix}.${host}`, port });
    }
    const open = [];
    let cursor = 0;
    const workers = Array.from({ length: 220 }, async () => {
      while (cursor < tasks.length) {
        const task = tasks[cursor++];
        if (await probePort(task.host, task.port)) open.push(task);
      }
    });
    await Promise.all(workers);
    const described = [];
    let metadataCursor = 0;
    const metadataWorkers = Array.from({ length: 12 }, async () => {
      while (metadataCursor < open.length) {
        const service = open[metadataCursor++];
        described.push(await describeService(service.host, service.port));
      }
    });
    await Promise.all(metadataWorkers);
    const configured = await readServices();
    const configuredTargets = new Set(configured.map((service) => service.target));
    const services = described
      .map((service) => ({ ...service, configured: configuredTargets.has(new URL(service.url).origin) }))
      .sort((left, right) => left.host.localeCompare(right.host, undefined, { numeric: true }) || left.port - right.port);
    scanCache = { expiresAt: Date.now() + 10 * 60 * 1000, services: services.map(({ configured: _, ...service }) => service) };
    return services;
  })();
  try {
    return await scanInProgress;
  } finally {
    scanInProgress = null;
  }
}

async function accessStats() {
  const [events, gatewayRequests] = await Promise.all([readJsonLinesTail(accessEventPath), readJsonLinesTail(gatewayLogPath)]);
  const routes = Object.fromEntries(["ipv6", "stun", "tunnel"].map((route) => [route, { accesses: 0, requests: 0, upload: 0, download: 0 }]));
  for (const event of events) {
    if (routes[event.route]) routes[event.route].accesses += 1;
  }
  for (const request of gatewayRequests) {
    if (!routes[request.route]) continue;
    routes[request.route].requests += 1;
    routes[request.route].upload += Number(request.requestLength) || 0;
    routes[request.route].download += Number(request.bytesSent) || 0;
  }
  return {
    totalAccesses: events.length,
    routes,
    recent: events.slice(-30).reverse().map(({ timestamp, route, service, client }) => ({ timestamp, route, service, client }))
  };
}

async function recordAccess(request, input) {
  if (!["ipv6", "stun", "tunnel"].includes(input.route)) throw new Error("无效访问渠道");
  if (!/^[a-z0-9][a-z0-9-]{0,31}$/.test(input.service || "")) throw new Error("无效服务 ID");
  await appendJsonLine(accessEventPath, {
    timestamp: new Date().toISOString(),
    route: input.route,
    service: input.service,
    client: clientAddress(request, trustedProxies).slice(0, 80),
    userAgent: String(request.headers["user-agent"] || "").slice(0, 240)
  });
}

function sharePage(share) {
  const publicInfo = escapeJsonForScript({ id: share.id, service: share.serviceId, expiresAt: share.expiresAt });
  return `<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Home Access Hub 临时分享</title><style>*{box-sizing:border-box}body{margin:0;min-height:100vh;display:grid;place-items:center;background:radial-gradient(circle at 20% 10%,#07598555,transparent 30rem),#07111f;color:#f8fafc;font:15px system-ui}.card{width:min(560px,calc(100% - 28px));padding:30px;border:1px solid #334155;border-radius:24px;background:#0f172add;box-shadow:0 28px 90px #0009}h1{margin:6px 0 10px;font-size:34px}.eyebrow{color:#38bdf8;font-size:11px;font-weight:800;letter-spacing:.16em}.muted,.status{color:#94a3b8;line-height:1.6}.routes{display:grid;grid-template-columns:repeat(3,1fr);gap:9px;margin:22px 0}.route{padding:13px;border:1px solid #334155;border-radius:14px;background:#020617}.route strong,.route small{display:block}.route small{margin-top:5px;color:#94a3b8}.route.fast{border-color:#22c55e}.route.medium{border-color:#eab308}.route.slow{border-color:#c2410c}label{display:grid;gap:8px}input{width:100%;padding:14px;border:1px solid #334155;border-radius:12px;background:#020617;color:#fff;font:inherit;letter-spacing:.15em}button{width:100%;margin-top:14px;padding:14px;border:0;border-radius:12px;background:#7dd3fc;color:#07111f;font-weight:800;cursor:pointer}@media(max-width:520px){.routes{grid-template-columns:1fr}}</style></head><body><section class="card"><span class="eyebrow">HOME ACCESS SMART SHARE</span><h1>临时分享</h1><p class="muted">输入分享验证码，系统会自动选择 IPv6、STUN IPv4 或 Cloudflare Tunnel 中延迟最低的可用入口。</p><div class="routes"><div class="route" data-route="ipv6"><strong>IPv6</strong><small>检测中</small></div><div class="route" data-route="stun"><strong>STUN IPv4</strong><small>检测中</small></div><div class="route" data-route="tunnel"><strong>Tunnel</strong><small>检测中</small></div></div><form id="unlock"><label>分享验证码<input name="code" inputmode="numeric" autocomplete="one-time-code" required></label><button>验证并打开</button></form><p id="status" class="status">分享服务：${escapeHtml(share.serviceId)}</p></section><script>const info=${publicInfo};const state={latencies:{},stunPort:null};const timed=async(url,mode='cors')=>{const started=performance.now();const controller=new AbortController();const timer=setTimeout(()=>controller.abort(),3000);try{await fetch(url+'?t='+Date.now(),{cache:'no-store',credentials:'omit',mode,signal:controller.signal});return Math.round(performance.now()-started)}catch{return null}finally{clearTimeout(timer)}};const paint=(route,value)=>{state.latencies[route]=value;const card=document.querySelector('[data-route="'+route+'"]');card.classList.remove('fast','medium','slow');card.querySelector('small').textContent=value===null?'不可用':value+' ms';if(value!==null)card.classList.add(value<100?'fast':value<=500?'medium':'slow')};(async()=>{const endpoint=await fetch('/api/public-share/stun?share='+encodeURIComponent(info.id),{cache:'no-store'}).then(r=>r.ok?r.json():null).catch(()=>null);state.stunPort=endpoint?.port||null;await Promise.all([timed('https://${probeDirect6Host}:${direct6Port}/healthz','no-cors').then(v=>paint('ipv6',v)),endpoint?timed('https://${probeDirect4Host}:'+endpoint.port+'/healthz','no-cors').then(v=>paint('stun',v)):paint('stun',null),timed('/healthz').then(v=>paint('tunnel',v))])})();document.querySelector('#unlock').onsubmit=async event=>{event.preventDefault();const status=document.querySelector('#status');status.textContent='正在验证并生成临时入口…';try{const response=await fetch('/api/public-share/unlock',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({id:info.id,code:new FormData(event.target).get('code')})});const result=await response.json();if(!response.ok)throw new Error(result.error||'验证失败');const available=Object.entries(state.latencies).filter(([,v])=>v!==null).sort((a,b)=>a[1]-b[1]);const route=available[0]?.[0]||'tunnel';location.href=result.urls[route]}catch(error){status.textContent=error.message}}</script></body></html>`;
}

async function serveStatic(requestPath, response) {
  if (requestPath === "/vendor/simplewebauthn.js") {
    const data = await readFile(join(root, "node_modules/@simplewebauthn/browser/dist/bundle/index.umd.min.js"));
    response.writeHead(200, { "Cache-Control": "public, max-age=86400", "Content-Type": "text/javascript; charset=utf-8" });
    response.end(data);
    return;
  }
  const relativePath = requestPath === "/" ? "index.html" : requestPath.replace(/^\//, "");
  if (relativePath.includes("..")) {
    response.writeHead(400);
    response.end("Bad request");
    return;
  }

  try {
    const filePath = join(publicRoot, relativePath);
    const data = await readFile(filePath);
    response.writeHead(200, {
      "Cache-Control": "no-cache, no-store, must-revalidate",
      "Content-Type": contentTypes[extname(filePath)] || "application/octet-stream",
      ...securityHeaders
    });
    response.end(data);
  } catch {
    response.writeHead(404, { "Content-Type": "text/plain; charset=utf-8" });
    response.end("Not found");
  }
}

await Promise.all([security.init(), audit.init(), gameManager.init()]);
function pruneAttempts() {
  // These maps are keyed by client address and were never pruned, so they grew
  // for the lifetime of the process.
  for (const map of [loginAttempts, shareAttempts]) {
    for (const [key, attempt] of map) if (attempt.resetAt < Date.now()) map.delete(key);
  }
}

setInterval(async () => {
  try {
    pruneAttempts();
    audit.prune();
    await security.cleanup();
    const closed = await gameManager.cleanup();
    const systemRequest = { headers: { host: portalHost, "user-agent": `${brandName} scheduler` }, socket: { remoteAddress: "local-scheduler" } };
    for (const session of closed) await audit.record(systemRequest, "game_stream_auto_disabled", { profile: session.profileId, host: session.host, domain: session.domain }, { severity: "warning" });
  } catch {
    // The next timer run retries expired sessions.
  }
}, 60000).unref();

async function handle(request, response) {
  const url = new URL(request.url || "/", `http://${request.headers.host || "localhost"}`);

  if (request.method === "OPTIONS") {
    response.writeHead(204, {
      "Access-Control-Allow-Origin": allowedOrigin,
      "Access-Control-Allow-Methods": "GET, POST, DELETE, OPTIONS",
      "Access-Control-Max-Age": "600"
    });
    response.end();
    return;
  }

  if (url.pathname === "/healthz") {
    sendJson(response, 200, { ok: true, timestamp: Date.now() }, {
      "Access-Control-Allow-Origin": allowedOrigin,
      "Timing-Allow-Origin": allowedOrigin
    });
    return;
  }

  if (url.pathname === "/vendor/simplewebauthn.js") {
    await serveStatic(url.pathname, response);
    return;
  }

  if (url.pathname === "/api/passkey/status") {
    sendJson(response, 200, { available: security.credentialCount() > 0, count: security.credentialCount() });
    return;
  }

  if (url.pathname === "/api/passkey/auth/options" && request.method === "POST") {
    try {
      sendJson(response, 200, await security.authenticationOptions());
    } catch (error) {
      sendJson(response, 400, { error: error.message });
    }
    return;
  }

  if (url.pathname === "/api/passkey/auth/verify" && request.method === "POST") {
    try {
      const input = JSON.parse(await readBody(request, 65536));
      await security.verifyAuthentication(input.flowId, input.response);
      await audit.record(request, "login_passkey_success", {}, { severity: "info" });
      sendJson(response, 200, { ok: true }, { "Set-Cookie": sessionCookie() });
    } catch (error) {
      await audit.record(request, "login_passkey_failed", { reason: error.message }, { severity: "warning", throttleKey: audit.client(request), throttleMs: 60000 });
      sendJson(response, 400, { error: error.message });
    }
    return;
  }

  if (url.pathname.startsWith("/_home/open/") && request.method === "GET") {
    try {
      const launchToken = decodeURIComponent(url.pathname.slice("/_home/open/".length));
      const originalHost = String(request.headers["x-original-host"] || request.headers.host || "");
      const opened = await security.consumeLaunch(originalHost, launchToken);
      await audit.record(request, "temporary_entry_opened", { alias: security.aliasFromHost(originalHost) }, { severity: "info" });
      response.writeHead(302, {
        Location: opened.redirectPath,
        "Cache-Control": "no-store",
        "Set-Cookie": `home_access=${opened.accessToken}; ${cookieFlags}; Max-Age=${sessionTtlSeconds}`
      });
      response.end();
    } catch (error) {
      await audit.record(request, "temporary_entry_rejected", { reason: error.message }, { severity: "warning", throttleKey: `${audit.client(request)}:${request.headers["x-original-host"] || request.headers.host}`, throttleMs: 300000 });
      response.writeHead(404, { "Cache-Control": "no-store", "Content-Type": "text/plain; charset=utf-8" });
      response.end("Not found");
    }
    return;
  }

  if (url.pathname === "/api/gateway/authorize") {
    if (!gatewaySecret || !safeEqual(request.headers["x-home-gateway"], gatewaySecret)) {
      response.writeHead(404);
      response.end();
      return;
    }
    const originalHost = String(request.headers["x-original-host"] || "");
    const accessToken = cookies(request).home_access || "";
    const authorization = await security.authorize(originalHost, accessToken);
    if (!authorization) {
      await audit.record(request, "gateway_unauthorized", { alias: security.aliasFromHost(originalHost) }, { severity: "warning", throttleKey: `${audit.client(request)}:${originalHost}`, throttleMs: 300000 });
      response.writeHead(403, { "Cache-Control": "no-store" });
      response.end();
      return;
    }
    response.writeHead(204, {
      "X-Home-Backend": authorization.target,
      "X-Home-Service": authorization.serviceId,
      "Cache-Control": "no-store"
    });
    response.end();
    return;
  }

  if (url.pathname.startsWith("/s/") && request.method === "GET") {
    const share = security.getShare(url.pathname.slice(3));
    if (!share) {
      response.writeHead(404, { "Cache-Control": "no-store", "Content-Type": "text/plain; charset=utf-8" });
      response.end("分享不存在或已过期");
      return;
    }
    sendHtml(response, 200, sharePage(share));
    return;
  }

  if (url.pathname === "/api/public-share/stun") {
    if (!security.getShare(url.searchParams.get("share") || "")) {
      sendJson(response, 404, { error: "分享不存在或已过期" });
      return;
    }
    try {
      sendJson(response, 200, await getStunEndpoint());
    } catch (error) {
      sendJson(response, 503, { error: error.message });
    }
    return;
  }

  if (url.pathname === "/api/public-share/unlock" && request.method === "POST") {
    try {
      const input = JSON.parse(await readBody(request, 4096));
      const client = clientAddress(request, trustedProxies);
      const key = `${client}:${input.id}`;
      const attempt = shareAttempts.get(key) || { count: 0, resetAt: Date.now() + 600000 };
      if (attempt.resetAt < Date.now()) Object.assign(attempt, { count: 0, resetAt: Date.now() + 600000 });
      if (attempt.count >= 5) throw new Error("验证码尝试次数过多，请十分钟后重试");
      let opened;
      try {
        opened = await security.unlockShare(input.id, input.code);
      } catch (error) {
        attempt.count += 1;
        shareAttempts.set(key, attempt);
        await audit.record(request, "share_unlock_failed", { shareId: input.id, reason: error.message, attempts: attempt.count }, { severity: "warning", throttleKey: key, throttleMs: 60000 });
        throw error;
      }
      shareAttempts.delete(key);
      await audit.record(request, "share_unlock_success", { shareId: input.id }, { severity: "info" });
      const endpoint = await getStunEndpoint().catch(async (error) => {
        await audit.record(request, "share_stun_fallback", { shareId: input.id, reason: error.message }, { severity: "warning", notify: false });
        return null;
      });
      sendJson(response, 200, {
        urls: {
          ipv6: aliasUrl(opened.alias, opened.launchTokens[0], "ipv6", endpoint?.port || 0),
          stun: endpoint
            ? aliasUrl(opened.alias, opened.launchTokens[1], "stun", endpoint.port)
            : aliasUrl(opened.alias, opened.launchTokens[1], "tunnel", 0),
          tunnel: aliasUrl(opened.alias, opened.launchTokens[2], "tunnel", 0)
        }
      });
    } catch (error) {
      sendJson(response, 400, { error: error.message });
    }
    return;
  }

  if (authEnabled && url.pathname === "/login" && request.method === "GET") {
    sendHtml(response, 200, loginPage());
    return;
  }

  if (authEnabled && url.pathname === "/login" && request.method === "POST") {
    // Browsers send Origin on cross-site form posts, so this blocks login CSRF.
    if (request.headers.origin && !requireOrigin(request)) {
      sendHtml(response, 403, loginPage("请求来源无效。"));
      return;
    }
    const client = clientAddress(request, trustedProxies);
    const attempt = loginAttempts.get(client) || { count: 0, resetAt: Date.now() + 300000 };
    if (attempt.resetAt < Date.now()) Object.assign(attempt, { count: 0, resetAt: Date.now() + 300000 });
    if (attempt.count >= 8) {
      sendHtml(response, 429, loginPage("尝试次数过多，请五分钟后重试。"));
      return;
    }

    const form = new URLSearchParams(await readBody(request));
    if (validPassword(form.get("password")) && validTotp(form.get("otp"))) {
      loginAttempts.delete(client);
      await audit.record(request, "login_totp_success", {}, { severity: "info" });
      response.writeHead(303, {
        Location: "/",
        "Cache-Control": "no-store",
        "Set-Cookie": sessionCookie(),
        ...securityHeaders
      });
      response.end();
      return;
    }

    attempt.count += 1;
    loginAttempts.set(client, attempt);
    await audit.record(request, "login_totp_failed", { attempts: attempt.count }, { severity: "warning", throttleKey: client, throttleMs: 60000 });
    sendHtml(response, 401, loginPage("密码或动态码不正确。"));
    return;
  }

  if (authEnabled && url.pathname === "/logout") {
    await audit.record(request, "logout", {}, { severity: "info" });
    response.writeHead(303, { Location: "/login", "Cache-Control": "no-store", "Set-Cookie": `home_session=; ${cookieFlags}; Max-Age=0`, ...securityHeaders });
    response.end();
    return;
  }

  if (authEnabled && !validSession(request)) {
    response.writeHead(303, { Location: "/login", "Cache-Control": "no-store", ...securityHeaders });
    response.end();
    return;
  }

  if (url.pathname === "/api/runtime-config") {
    sendJson(response, 200, {
      brandName,
      rootDomain,
      shareBaseUrl: `https://${shareHost}`,
      direct6Port,
      probeDirect6Url: `https://${probeDirect6Host}:${direct6Port}/healthz`,
      probeDirect4Host,
      lanCidr: `${lanPrefix}.0/24`
    });
    return;
  }

  if (url.pathname === "/api/security/webhook" && request.method === "GET") {
    sendJson(response, 200, audit.publicConfig());
    return;
  }

  if (url.pathname === "/api/security/webhook" && request.method === "PUT") {
    if (!requireOrigin(request)) {
      sendJson(response, 403, { error: "Invalid origin" });
      return;
    }
    try {
      const config = await audit.saveConfig(JSON.parse(await readBody(request, 8192)));
      await audit.record(request, "webhook_config_updated", { enabled: config.enabled }, { severity: "info", notify: false });
      sendJson(response, 200, config);
    } catch (error) {
      sendJson(response, 400, { error: error.message });
    }
    return;
  }

  if (url.pathname === "/api/security/webhook/test" && request.method === "POST") {
    if (!requireOrigin(request)) {
      sendJson(response, 403, { error: "Invalid origin" });
      return;
    }
    try {
      await audit.test(request);
      sendJson(response, 200, { ok: true });
    } catch (error) {
      sendJson(response, 400, { error: error.message });
    }
    return;
  }

  if (url.pathname === "/api/security/audit" && request.method === "GET") {
    const entries = await readJsonLinesTail(join(root, "security-audit.jsonl"));
    sendJson(response, 200, { entries: entries.slice(-100).reverse() });
    return;
  }

  if (url.pathname === "/api/games" && request.method === "GET") {
    sendJson(response, 200, { profiles: gameManager.profiles(), sessions: gameManager.list() });
    return;
  }

  if (url.pathname === "/api/games/scan" && request.method === "POST") {
    if (!requireOrigin(request)) {
      sendJson(response, 403, { error: "Invalid origin" });
      return;
    }
    try {
      const force = url.searchParams.get("refresh") === "1";
      const devices = await gameManager.scan(force);
      await audit.record(request, "game_scan_completed", { devices: devices.length }, { severity: "info", notify: false });
      sendJson(response, 200, { devices, profiles: gameManager.profiles() });
    } catch (error) {
      sendJson(response, 500, { error: error.message });
    }
    return;
  }

  if (url.pathname === "/api/games/activate" && request.method === "POST") {
    if (!requireOrigin(request)) {
      sendJson(response, 403, { error: "Invalid origin" });
      return;
    }
    try {
      const input = JSON.parse(await readBody(request, 4096));
      const session = await gameManager.activate({ profileId: input.profile, host: input.host, hours: input.hours });
      await audit.record(request, "game_stream_enabled", { profile: session.profileId, host: session.host, domain: session.domain, expiresAt: session.expiresAt }, { severity: "warning" });
      sendJson(response, 201, { session });
    } catch (error) {
      await audit.record(request, "game_stream_enable_failed", { reason: error.message }, { severity: "warning", throttleKey: audit.client(request), throttleMs: 60000 });
      sendJson(response, 400, { error: error.message });
    }
    return;
  }

  if (url.pathname.startsWith("/api/games/") && request.method === "DELETE") {
    if (!requireOrigin(request)) {
      sendJson(response, 403, { error: "Invalid origin" });
      return;
    }
    try {
      const session = await gameManager.deactivate(decodeURIComponent(url.pathname.slice("/api/games/".length)));
      await audit.record(request, "game_stream_disabled", { profile: session.profileId, host: session.host, domain: session.domain }, { severity: "warning" });
      sendJson(response, 200, { ok: true });
    } catch (error) {
      sendJson(response, 400, { error: error.message });
    }
    return;
  }

  if (url.pathname === "/api/passkey/credentials" && request.method === "GET") {
    sendJson(response, 200, { credentials: security.listCredentials() });
    return;
  }

  if (url.pathname === "/api/passkey/register/options" && request.method === "POST") {
    if (!requireOrigin(request)) {
      sendJson(response, 403, { error: "Invalid origin" });
      return;
    }
    sendJson(response, 200, await security.registrationOptions());
    return;
  }

  if (url.pathname === "/api/passkey/register/verify" && request.method === "POST") {
    if (!requireOrigin(request)) {
      sendJson(response, 403, { error: "Invalid origin" });
      return;
    }
    try {
      const input = JSON.parse(await readBody(request, 65536));
      await security.verifyRegistration(input.flowId, input.response, input.name);
      await audit.record(request, "passkey_registered", { name: String(input.name || "Passkey").slice(0, 60) }, { severity: "info" });
      sendJson(response, 201, { ok: true, credentials: security.listCredentials() });
    } catch (error) {
      sendJson(response, 400, { error: error.message });
    }
    return;
  }

  if (url.pathname.startsWith("/api/passkey/credentials/") && request.method === "DELETE") {
    if (!requireOrigin(request)) {
      sendJson(response, 403, { error: "Invalid origin" });
      return;
    }
    try {
      await security.removeCredential(decodeURIComponent(url.pathname.slice("/api/passkey/credentials/".length)));
      await audit.record(request, "passkey_removed", {}, { severity: "warning" });
      sendJson(response, 200, { ok: true });
    } catch (error) {
      sendJson(response, 400, { error: error.message });
    }
    return;
  }

  if (url.pathname === "/api/launch" && request.method === "POST") {
    if (!requireOrigin(request)) {
      sendJson(response, 403, { error: "Invalid origin" });
      return;
    }
    try {
      const input = JSON.parse(await readBody(request, 4096));
      const services = await readServices();
      const service = services.find((entry) => entry.id === input.service);
      if (!service) throw new Error("服务不存在");
      const route = ["ipv6", "stun", "tunnel"].includes(input.route) ? input.route : "tunnel";
      const opened = await security.createAlias({ serviceId: service.id, target: service.target, kind: "service", idleMinutes: 30, maxHours: 12 });
      const endpoint = route === "stun" ? await getStunEndpoint() : { port: 0 };
      await audit.record(request, "service_launch_created", { service: service.id, route, alias: opened.alias }, { severity: "info" });
      sendJson(response, 201, { url: aliasUrl(opened.alias, opened.launchTokens[0], route, endpoint.port) });
    } catch (error) {
      sendJson(response, 400, { error: error.message });
    }
    return;
  }

  if (url.pathname === "/api/shares" && request.method === "GET") {
    sendJson(response, 200, { shares: security.listShares() });
    return;
  }

  if (url.pathname === "/api/shares" && request.method === "POST") {
    if (!requireOrigin(request)) {
      sendJson(response, 403, { error: "Invalid origin" });
      return;
    }
    try {
      const input = JSON.parse(await readBody(request, 16384));
      const services = await readServices();
      const service = services.find((entry) => entry.id === input.service);
      if (!service) throw new Error("服务不存在");
      const path = sharePath(String(input.url || ""));
      if (!path) throw new Error("分享地址无效，请粘贴服务生成的完整链接或 /sharing/... 路径");
      const created = await security.createShare({
        serviceId: service.id,
        target: service.target,
        path,
        code: String(input.code || "").trim(),
        expiresHours: Number(input.expiresHours) || 24,
        idleMinutes: Number(input.idleMinutes) || 30,
        maxSessions: Number(input.maxSessions) || 1
      });
      await audit.record(request, "share_created", { shareId: created.id, service: service.id, expiresHours: Number(input.expiresHours) || 24, maxSessions: Number(input.maxSessions) || 1 }, { severity: "info" });
      sendJson(response, 201, { share: { id: created.id, url: `https://${shareHost}/s/${created.id}`, code: created.code } });
    } catch (error) {
      sendJson(response, 400, { error: error.message });
    }
    return;
  }

  if (url.pathname.startsWith("/api/shares/") && request.method === "DELETE") {
    if (!requireOrigin(request)) {
      sendJson(response, 403, { error: "Invalid origin" });
      return;
    }
    try {
      await security.revokeShare(decodeURIComponent(url.pathname.slice("/api/shares/".length)));
      await audit.record(request, "share_revoked", { shareId: decodeURIComponent(url.pathname.slice("/api/shares/".length)) }, { severity: "warning" });
      sendJson(response, 200, { ok: true });
    } catch (error) {
      sendJson(response, 400, { error: error.message });
    }
    return;
  }

  if (url.pathname === "/api/stats" && request.method === "GET") {
    sendJson(response, 200, await accessStats());
    return;
  }

  if (url.pathname === "/api/access-events" && request.method === "POST") {
    if (!requireOrigin(request)) {
      sendJson(response, 403, { error: "Invalid origin" });
      return;
    }
    try {
      await recordAccess(request, JSON.parse(await readBody(request, 4096)));
      sendJson(response, 201, { ok: true });
    } catch (error) {
      sendJson(response, 400, { error: error.message });
    }
    return;
  }

  if (url.pathname === "/api/discovery/scan" && request.method === "POST") {
    if (!requireOrigin(request)) {
      sendJson(response, 403, { error: "Invalid origin" });
      return;
    }
    try {
      const force = url.searchParams.get("refresh") === "1";
      sendJson(response, 200, { services: await scanLan(force), cachedUntil: scanCache.expiresAt });
    } catch (error) {
      sendJson(response, 500, { error: error.message });
    }
    return;
  }

  if (url.pathname === "/api/discovery/preview" && request.method === "POST") {
    if (!requireOrigin(request)) {
      sendJson(response, 403, { error: "Invalid origin" });
      return;
    }
    try {
      const input = JSON.parse(await readBody(request, 4096));
      const target = privateTarget(String(input.target || ""));
      if (!target) throw new Error("无效的私网预览地址");
      const metadata = await fetchPrivatePage(target, 3000);
      sendJson(response, 200, { target, metadata });
    } catch (error) {
      sendJson(response, 400, { error: error.message });
    }
    return;
  }

  if (url.pathname === "/api/services" && request.method === "GET") {
    const services = await readServices();
    sendJson(response, 200, { services });
    return;
  }

  if (url.pathname === "/api/services" && request.method === "POST") {
    if (!requireOrigin(request)) {
      sendJson(response, 403, { error: "Invalid origin" });
      return;
    }

    try {
      const input = JSON.parse(await readBody(request, 16384));
      const id = String(input.id || "").trim().toLowerCase();
      const name = String(input.name || "").trim();
      const target = privateTarget(String(input.target || "").trim());
      const category = serviceCategories.has(String(input.category || "")) ? String(input.category) : "other";
      if (!/^[a-z0-9][a-z0-9-]{0,31}$/.test(id)) throw new Error("服务 ID 仅允许小写字母、数字和连字符");
      if (!name || name.length > 40) throw new Error("服务名称不能为空且不能超过 40 字");
      if (!target) throw new Error("内网地址必须是无路径的 HTTP/HTTPS 私网地址，例如 http://192.168.1.10:8080");

      const services = await readServices();
      if (services.some((service) => service.id === id)) throw new Error("该服务 ID 已存在");
      const service = {
        id,
        name,
        description: String(input.description || "内网服务").trim().slice(0, 80),
        icon: String(input.icon || "🌐").trim().slice(0, 8),
        category,
        target
      };

      await saveServices([...services, service]);
      await audit.record(request, "service_added", { service: service.id }, { severity: "info" });
      sendJson(response, 201, { service: (({ target: _, ...publicService }) => publicService)(service) });
    } catch (error) {
      sendJson(response, 400, { error: error.message });
    }
    return;
  }

  if (url.pathname.startsWith("/api/services/") && request.method === "PUT") {
    if (!requireOrigin(request)) {
      sendJson(response, 403, { error: "Invalid origin" });
      return;
    }

    const id = decodeURIComponent(url.pathname.slice("/api/services/".length));
    if (!/^[a-z0-9][a-z0-9-]{0,31}$/.test(id)) {
      sendJson(response, 400, { error: "无效的服务 ID" });
      return;
    }

    try {
      const input = JSON.parse(await readBody(request, 16384));
      const name = String(input.name || "").trim();
      const target = privateTarget(String(input.target || "").trim());
      const requestedCategory = String(input.category || "");
      if (!name || name.length > 40) throw new Error("服务名称不能为空且不能超过 40 字");
      if (!target) throw new Error("内网地址必须是无路径的 HTTP/HTTPS 私网地址，例如 http://192.168.1.10:8080");

      const services = await readServices();
      const index = services.findIndex((entry) => entry.id === id);
      if (index < 0) {
        sendJson(response, 404, { error: "服务不存在" });
        return;
      }
      const previous = services[index];
      const category = serviceCategories.has(requestedCategory) ? requestedCategory : (previous.category || "other");
      const service = {
        ...previous,
        name,
        description: String(input.description || "内网服务").trim().slice(0, 80),
        icon: String(input.icon || "🌐").trim().slice(0, 8),
        category,
        target
      };
      services[index] = service;
      await saveServices(services);
      if (previous.target !== target) await security.removeService(id);
      await audit.record(request, "service_updated", { service: id, targetChanged: previous.target !== target }, { severity: "info" });
      sendJson(response, 200, { service });
    } catch (error) {
      sendJson(response, 400, { error: error.message });
    }
    return;
  }

  if (url.pathname.startsWith("/api/services/") && request.method === "DELETE") {
    if (!requireOrigin(request)) {
      sendJson(response, 403, { error: "Invalid origin" });
      return;
    }

    const id = decodeURIComponent(url.pathname.slice("/api/services/".length));
    if (!/^[a-z0-9][a-z0-9-]{0,31}$/.test(id)) {
      sendJson(response, 400, { error: "无效的服务 ID" });
      return;
    }

    try {
      const services = await readServices();
      const service = services.find((entry) => entry.id === id);
      if (!service) {
        sendJson(response, 404, { error: "服务不存在" });
        return;
      }
      await saveServices(services.filter((entry) => entry.id !== id));
      await security.removeService(id);
      await audit.record(request, "service_deleted", { service: id }, { severity: "warning" });
      sendJson(response, 200, { ok: true });
    } catch (error) {
      sendJson(response, 500, { error: `删除失败：${error.message}` });
    }
    return;
  }

  if (url.pathname === "/api/stun-endpoint") {
    try {
      sendJson(response, 200, await getStunEndpoint());
    } catch (error) {
      sendJson(response, 503, { error: error.message });
    }
    return;
  }

  await serveStatic(url.pathname, response);
}

createServer((request, response) => {
  handle(request, response).catch((error) => {
    // Without this the rejected handler promise becomes an unhandled rejection
    // and Node exits, so any request that threw could take the portal offline.
    const status = Number(error?.statusCode) || 500;
    if (status >= 500) console.error(`Unhandled error for ${request.method} ${request.url}:`, error);
    if (response.headersSent) {
      response.destroy();
      return;
    }
    sendJson(response, status, { error: status === 413 ? "Request body too large" : "Internal server error" });
  });
}).listen(port, host, () => {
  console.log(`Home route portal listening on http://${host}:${port}`);
});

// Last-resort guards: log and keep serving rather than dying silently.
process.on("unhandledRejection", (reason) => console.error("Unhandled rejection:", reason));
process.on("uncaughtException", (error) => console.error("Uncaught exception:", error));
