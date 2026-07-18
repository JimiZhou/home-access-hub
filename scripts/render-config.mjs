import { chmod, mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("..", import.meta.url));

function parseEnv(text) {
  return Object.fromEntries(text.split(/\r?\n/).filter((line) => line && !line.startsWith("#") && line.includes("=")).map((line) => {
    const index = line.indexOf("=");
    return [line.slice(0, index), line.slice(index + 1).replace(/^['"]|['"]$/g, "")];
  }));
}

const env = parseEnv(await readFile(join(root, ".env"), "utf8"));
const required = ["ROOT_DOMAIN", "DIRECT6_BASE", "DIRECT4_BASE", "ALLOWED_ORIGIN", "PORTAL_LAN_URL", "HOME_GATEWAY_SECRET"];
for (const name of required) if (!env[name] || env[name] === "GENERATE_ME") throw new Error(`Missing ${name} in .env`);

const values = {
  ...env,
  ROOT_DOMAIN_REGEX: env.ROOT_DOMAIN.replace(/\./g, "\\."),
  DIRECT6_BASE_REGEX: env.DIRECT6_BASE.replace(/\./g, "\\."),
  DIRECT4_BASE_REGEX: env.DIRECT4_BASE.replace(/\./g, "\\.")
};
let nginx = await readFile(join(root, "gateway/nginx/nginx.conf.template"), "utf8");
nginx = nginx.replace(/\{\{([A-Z0-9_]+)\}\}/g, (_, name) => {
  if (!(name in values)) throw new Error(`No value for template variable ${name}`);
  return values[name];
});
const nginxPath = join(root, "gateway/nginx/nginx.conf");
await mkdir(dirname(nginxPath), { recursive: true });
await writeFile(nginxPath, nginx, { mode: 0o600 });
await chmod(nginxPath, 0o600);

const serviceTemplate = await readFile(join(root, "deploy/home-access-hub.service.template"), "utf8");
await writeFile(join(root, "deploy/home-access-hub.service"), serviceTemplate.replaceAll("{{REPO_DIR}}", root), { mode: 0o644 });
console.log("Rendered gateway/nginx/nginx.conf and deploy/home-access-hub.service");
