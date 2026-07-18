import { pbkdf2Sync, randomBytes } from "node:crypto";
import { access, chmod, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("..", import.meta.url));
const args = Object.fromEntries(process.argv.slice(2).flatMap((value, index, all) => value.startsWith("--") ? [[value.slice(2), all[index + 1]]] : []));
const password = process.env.ADMIN_PASSWORD;
if (!password || password.length < 12) throw new Error("Set ADMIN_PASSWORD to a password of at least 12 characters before running init");
for (const name of ["domain", "portal-ip", "lan-prefix"]) if (!args[name]) throw new Error(`Missing --${name}`);

const domain = args.domain.toLowerCase();
const portalIp = args["portal-ip"];
const lanPrefix = args["lan-prefix"];
const randomHex = (bytes) => randomBytes(bytes).toString("hex");
const base32 = (buffer) => {
  const alphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";
  let bits = "";
  for (const byte of buffer) bits += byte.toString(2).padStart(8, "0");
  let result = "";
  for (let index = 0; index < bits.length; index += 5) result += alphabet[Number.parseInt(bits.slice(index, index + 5).padEnd(5, "0"), 2)];
  return result;
};
const salt = randomHex(16);
const totp = base32(randomBytes(20));
const replacements = {
  "example.com": domain,
  "192.168.1.20": portalIp,
  "192.168.1": lanPrefix,
  AUTH_PASSWORD_SALT: salt,
  AUTH_PASSWORD_HASH: pbkdf2Sync(password, salt, 210000, 32, "sha256").toString("hex"),
  AUTH_TOTP_SECRET: totp,
  AUTH_SESSION_SECRET: randomHex(32),
  HOME_GATEWAY_SECRET: randomHex(32)
};

let env = await readFile(join(root, ".env.example"), "utf8");
env = env.replaceAll("example.com", domain).replaceAll("192.168.1.20", portalIp).replaceAll("192.168.1", lanPrefix);
for (const name of ["AUTH_PASSWORD_SALT", "AUTH_PASSWORD_HASH", "AUTH_TOTP_SECRET", "AUTH_SESSION_SECRET", "HOME_GATEWAY_SECRET"]) {
  env = env.replace(new RegExp(`^${name}=.*$`, "m"), `${name}=${replacements[name]}`);
}
const envPath = join(root, ".env");
try { await access(envPath); throw new Error(".env already exists; remove it explicitly before reinitializing"); } catch (error) { if (error.message.startsWith(".env already")) throw error; }
await writeFile(envPath, env, { mode: 0o600 });
await chmod(envPath, 0o600);
const services = (await readFile(join(root, "config/services.example.json"), "utf8")).replaceAll("example.com", domain).replaceAll("192.168.1", lanPrefix);
await writeFile(join(root, "services.json"), services, { mode: 0o600 });
for (const [name, content] of [["security-state.json", '{"credentials":[],"aliases":[],"shares":[]}\n'], ["game-sessions.json", "[]\n"], ["webhook-config.json", '{"enabled":false,"url":""}\n']]) await writeFile(join(root, name), content, { mode: 0o600 });
await import("./render-config.mjs");
const issuer = encodeURIComponent(process.env.BRAND_NAME || "Home Access Hub");
console.log(`TOTP URI (store it now): otpauth://totp/${issuer}:owner?secret=${totp}&issuer=${issuer}`);
console.log("Initialization complete. Fill Cloudflare and Lucky values in .env, then run npm run doctor.");
