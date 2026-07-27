import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { cp, mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { after, before, describe, it } from "node:test";

const repoRoot = join(dirname(fileURLToPath(import.meta.url)), "..");
let sandbox;

// The server resolves its state files relative to its own location, so it runs
// from a throwaway copy rather than scribbling in the repository.
before(async () => {
  sandbox = await mkdtemp(join(tmpdir(), "hah-server-"));
  for (const entry of ["server.mjs", "security-store.mjs", "audit.mjs", "game-manager.mjs", "lib", "public"]) {
    await cp(join(repoRoot, entry), join(sandbox, entry), { recursive: true });
  }
  await symlink(join(repoRoot, "node_modules"), join(sandbox, "node_modules"));
  await writeFile(join(sandbox, "services.json"), "[]\n");
});
after(async () => { await rm(sandbox, { recursive: true, force: true }); });

const VALID_AUTH = {
  AUTH_PASSWORD_SALT: "a".repeat(32),
  AUTH_PASSWORD_HASH: "b".repeat(64),
  AUTH_TOTP_SECRET: "JBSWY3DPEHPK3PXP",
  AUTH_SESSION_SECRET: "c".repeat(64)
};

function startServer(env, port) {
  const child = spawn(process.execPath, [join(sandbox, "server.mjs")], {
    env: { ...process.env, HOST: "127.0.0.1", PORT: String(port), ROOT_DOMAIN: "example.com", ...env },
    stdio: ["ignore", "pipe", "pipe"]
  });
  let output = "";
  child.stdout.on("data", (chunk) => { output += chunk; });
  child.stderr.on("data", (chunk) => { output += chunk; });
  const ready = new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`server did not start:\n${output}`)), 10000);
    const check = setInterval(async () => {
      try {
        await fetch(`http://127.0.0.1:${port}/healthz`);
        clearInterval(check);
        clearTimeout(timer);
        resolve();
      } catch {
        if (child.exitCode !== null) {
          clearInterval(check);
          clearTimeout(timer);
          reject(new Error(`server exited with ${child.exitCode}:\n${output}`));
        }
      }
    }, 100);
  });
  // Tests that assert the server refuses to start never await `ready`. Mark it
  // handled so its rejection does not surface as an unhandled rejection.
  ready.catch(() => {});
  return {
    child,
    ready,
    output: () => output,
    exited: new Promise((resolve) => child.once("exit", (code) => resolve(code)))
  };
}

describe("startup validation", () => {
  // Regression: an empty or placeholder session secret still produced a valid
  // HMAC, so anyone could forge the home_session cookie.
  it("refuses to start when secrets are still the GENERATE_ME placeholder", async () => {
    const server = startServer({ ...VALID_AUTH, AUTH_SESSION_SECRET: "GENERATE_ME" }, 18201);
    assert.notEqual(await server.exited, 0);
    assert.match(server.output(), /Refusing to start/);
    assert.match(server.output(), /AUTH_SESSION_SECRET/);
  });

  it("refuses to start when a secret is missing entirely", async () => {
    const server = startServer({ ...VALID_AUTH, AUTH_PASSWORD_HASH: "" }, 18202);
    assert.notEqual(await server.exited, 0);
    assert.match(server.output(), /AUTH_PASSWORD_HASH/);
  });

  it("starts once every secret is set", async () => {
    const server = startServer(VALID_AUTH, 18203);
    await server.ready;
    server.child.kill();
  });
});

describe("authentication defaults", () => {
  // Regression: AUTH_ENABLED was compared against the exact string "true", so
  // a typo or an unset variable silently disabled every admin endpoint.
  it("requires a session when AUTH_ENABLED is unset", async () => {
    const server = startServer(VALID_AUTH, 18204);
    await server.ready;
    try {
      const response = await fetch("http://127.0.0.1:18204/api/services", { redirect: "manual" });
      assert.equal(response.status, 303);
      assert.equal(response.headers.get("location"), "/login");
    } finally {
      server.child.kill();
    }
  });

  it("requires a session when AUTH_ENABLED is a typo rather than a boolean", async () => {
    const server = startServer({ ...VALID_AUTH, AUTH_ENABLED: "ture" }, 18205);
    await server.ready;
    try {
      const response = await fetch("http://127.0.0.1:18205/api/services", { redirect: "manual" });
      assert.equal(response.status, 303);
    } finally {
      server.child.kill();
    }
  });

  it("honours an explicit AUTH_ENABLED=false and says so loudly", async () => {
    const server = startServer({ AUTH_ENABLED: "false" }, 18206);
    await server.ready;
    try {
      const response = await fetch("http://127.0.0.1:18206/api/services");
      assert.equal(response.status, 200);
      assert.match(server.output(), /WARNING: AUTH_ENABLED=false/);
    } finally {
      server.child.kill();
    }
  });

  // A fresh checkout has no services.json, and every catalogue endpoint used to
  // throw on the missing file.
  it("serves an empty catalogue when services.json does not exist", async () => {
    await rm(join(sandbox, "services.json"), { force: true });
    const server = startServer({ AUTH_ENABLED: "false" }, 18211);
    await server.ready;
    try {
      const response = await fetch("http://127.0.0.1:18211/api/services");
      assert.equal(response.status, 200);
      assert.deepEqual(await response.json(), { services: [] });
      assert.equal(server.child.exitCode, null);
    } finally {
      server.child.kill();
      await writeFile(join(sandbox, "services.json"), "[]\n");
    }
  });
});

describe("request error handling", () => {
  // Regression: a throw inside the async handler became an unhandled rejection
  // and Node exited. A >8KB pre-auth POST to /login was enough to kill the
  // portal, so this is the unauthenticated denial-of-service check.
  it("survives an oversized pre-auth login body", async () => {
    const server = startServer(VALID_AUTH, 18207);
    await server.ready;
    try {
      const response = await fetch("http://127.0.0.1:18207/login", {
        method: "POST",
        headers: { "Content-Type": "application/x-www-form-urlencoded" },
        body: `password=${"a".repeat(20000)}`
      }).catch(() => null);
      assert.equal(response?.status, 413, "oversized body should be rejected with 413");

      // The important part: the process is still serving.
      const health = await fetch("http://127.0.0.1:18207/healthz");
      assert.equal(health.status, 200);
      assert.equal(server.child.exitCode, null, "server must not have exited");
    } finally {
      server.child.kill();
    }
  });

  it("sets hardening headers on responses", async () => {
    const server = startServer(VALID_AUTH, 18208);
    await server.ready;
    try {
      const response = await fetch("http://127.0.0.1:18208/healthz");
      assert.equal(response.headers.get("x-content-type-options"), "nosniff");
      assert.equal(response.headers.get("x-frame-options"), "DENY");
      assert.equal(response.headers.get("referrer-policy"), "no-referrer");

      const login = await fetch("http://127.0.0.1:18208/login");
      assert.match(login.headers.get("content-security-policy") || "", /frame-ancestors 'none'/);
    } finally {
      server.child.kill();
    }
  });

  // Regression: this endpoint published the live STUN IPv4 port to anyone.
  it("does not expose the STUN endpoint without a valid share id", async () => {
    const server = startServer(VALID_AUTH, 18209);
    await server.ready;
    try {
      const response = await fetch("http://127.0.0.1:18209/api/public-share/stun");
      assert.equal(response.status, 404);
      const guessed = await fetch("http://127.0.0.1:18209/api/public-share/stun?share=nope");
      assert.equal(guessed.status, 404);
    } finally {
      server.child.kill();
    }
  });

  it("keeps runtime configuration behind the session gate", async () => {
    const server = startServer(VALID_AUTH, 18210);
    await server.ready;
    try {
      const response = await fetch("http://127.0.0.1:18210/api/runtime-config", { redirect: "manual" });
      assert.equal(response.status, 303);
    } finally {
      server.child.kill();
    }
  });

  // A share was already consumed when the follow-up DoH lookup timed out. The
  // endpoint then returned an error, so users lost a session without receiving
  // any usable URL. STUN is optional and must fall back to Tunnel here.
  it("unlocks a share with a Tunnel fallback when STUN DNS is unavailable", async () => {
    await writeFile(join(sandbox, "services.json"), `${JSON.stringify([{
      id: "nas",
      name: "NAS",
      description: "test",
      icon: "🗄️",
      category: "storage",
      target: "http://192.168.1.10:5000"
    }])}\n`);
    const server = startServer({ AUTH_ENABLED: "false", DOH_URL: "http://127.0.0.1:1/dns-query" }, 18212);
    await server.ready;
    try {
      const createResponse = await fetch("http://127.0.0.1:18212/api/shares", {
        method: "POST",
        headers: { Origin: "https://home.example.com", "Content-Type": "application/json" },
        body: JSON.stringify({ service: "nas", url: "/sharing/test", code: "12345678", maxSessions: 1 })
      });
      assert.equal(createResponse.status, 201);
      const created = await createResponse.json();
      const unlockResponse = await fetch("http://127.0.0.1:18212/api/public-share/unlock", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ id: created.share.id, code: "12345678" })
      });
      assert.equal(unlockResponse.status, 200);
      const unlocked = await unlockResponse.json();
      assert.equal(new URL(unlocked.urls.stun).hostname.endsWith(".direct4.home.example.com"), false);
      assert.equal(new URL(unlocked.urls.stun).hostname.endsWith(".example.com"), true);
      assert.ok(unlocked.urls.ipv6);
      assert.ok(unlocked.urls.tunnel);
    } finally {
      server.child.kill();
      await writeFile(join(sandbox, "services.json"), "[]\n");
    }
  });
});
