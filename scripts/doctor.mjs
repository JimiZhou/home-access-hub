import { execFileSync } from "node:child_process";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("..", import.meta.url));
const failures = [];
const checks = [];
const checkCommand = (command, args = ["--version"]) => {
  try { execFileSync(command, args, { stdio: "ignore" }); checks.push(`${command}: ok`); } catch { failures.push(`${command}: not available`); }
};
checkCommand("node");
checkCommand("docker");
try {
  const env = await readFile(join(root, ".env"), "utf8");
  for (const name of ["ROOT_DOMAIN", "HOST", "PORTAL_LAN_URL", "AUTH_PASSWORD_HASH", "AUTH_TOTP_SECRET", "HOME_GATEWAY_SECRET", "CF_API_TOKEN", "CF_ZONE_ID"]) {
    const value = env.match(new RegExp(`^${name}=(.*)$`, "m"))?.[1] || "";
    if (!value || value === "GENERATE_ME") failures.push(`${name}: missing`); else checks.push(`${name}: configured`);
  }
} catch { failures.push(".env: missing; run npm run init first"); }
try { JSON.parse(await readFile(join(root, "services.json"), "utf8")); checks.push("services.json: valid"); } catch { failures.push("services.json: missing or invalid"); }
for (const line of checks) console.log(`✓ ${line}`);
for (const line of failures) console.error(`✗ ${line}`);
if (failures.length) process.exit(1);
