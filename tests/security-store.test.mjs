import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, describe, it } from "node:test";
import { SecurityStore } from "../security-store.mjs";

let dir;
const makeStore = () => new SecurityStore({ path: join(dir, `state-${Math.random().toString(16).slice(2)}.json`), rpID: "home.example.com", origin: "https://home.example.com", aliasSuffixes: ["example.com"] });

before(async () => { dir = await mkdtemp(join(tmpdir(), "hah-store-")); });
after(async () => { await rm(dir, { recursive: true, force: true }); });

describe("share codes", () => {
  it("generates 8-digit codes", async () => {
    const store = makeStore();
    await store.init();
    for (let index = 0; index < 20; index += 1) {
      const { code } = await store.createShare({ serviceId: "nas", target: "http://10.0.0.1", path: "/x" });
      assert.match(code, /^\d{8}$/);
    }
  });

  // Regression: codes came from Math.random(), which is not a CSPRNG and is
  // predictable from observed output. This checks the distribution is at least
  // not degenerate; the real fix is the switch to crypto.randomInt.
  it("does not repeat across many draws", async () => {
    const store = makeStore();
    await store.init();
    const codes = new Set();
    for (let index = 0; index < 60; index += 1) {
      const { code } = await store.createShare({ serviceId: "nas", target: "http://10.0.0.1", path: "/x" });
      codes.add(code);
    }
    assert.equal(codes.size, 60);
  });

  it("accepts an explicit code and verifies it", async () => {
    const store = makeStore();
    await store.init();
    const { id } = await store.createShare({ serviceId: "nas", target: "http://10.0.0.1", path: "/x", code: "12345678" });
    await assert.rejects(() => store.unlockShare(id, "87654321"), /验证码不正确/);
    const opened = await store.unlockShare(id, "12345678");
    assert.equal(opened.launchTokens.length, 3);
  });

  it("refuses to unlock past maxSessions", async () => {
    const store = makeStore();
    await store.init();
    const { id } = await store.createShare({ serviceId: "nas", target: "http://10.0.0.1", path: "/x", code: "12345678", maxSessions: 1 });
    await store.unlockShare(id, "12345678");
    await assert.rejects(() => store.unlockShare(id, "12345678"), /可用次数已耗尽/);
  });
});

describe("aliasFromHost", () => {
  it("strips the configured suffix and the port", () => {
    const store = makeStore();
    assert.equal(store.aliasFromHost("habc123.example.com:8443"), "habc123");
    assert.equal(store.aliasFromHost("HABC123.EXAMPLE.COM"), "habc123");
  });

  it("returns empty for a host outside the configured suffixes", () => {
    const store = makeStore();
    assert.equal(store.aliasFromHost("habc123.evil.com"), "");
  });
});

describe("launch tokens", () => {
  it("are single-use", async () => {
    const store = makeStore();
    await store.init();
    const { alias, launchTokens } = await store.createAlias({ serviceId: "nas", target: "http://10.0.0.1" });
    const host = `${alias}.example.com`;
    const opened = await store.consumeLaunch(host, launchTokens[0]);
    assert.ok(opened.accessToken);
    await assert.rejects(() => store.consumeLaunch(host, launchTokens[0]), /令牌无效或已使用/);
  });

  it("gate authorize() on the issued access token", async () => {
    const store = makeStore();
    await store.init();
    const { alias, launchTokens } = await store.createAlias({ serviceId: "nas", target: "http://10.0.0.1" });
    const host = `${alias}.example.com`;
    const { accessToken } = await store.consumeLaunch(host, launchTokens[0]);
    assert.equal(await store.authorize(host, "wrong-token"), null);
    assert.equal((await store.authorize(host, accessToken)).serviceId, "nas");
  });
});

describe("cleanup", () => {
  // Regression: only aliases were pruned, so shares accumulated forever.
  it("drops shares that are long past expiry", async () => {
    const store = makeStore();
    await store.init();
    const { id } = await store.createShare({ serviceId: "nas", target: "http://10.0.0.1", path: "/x", code: "12345678" });
    store.state.shares[0].expiresAt = Date.now() - 30 * 24 * 3600000;
    await store.cleanup();
    assert.equal(store.state.shares.find((share) => share.id === id), undefined);
  });

  it("keeps recently expired shares so the UI can still list them", async () => {
    const store = makeStore();
    await store.init();
    const { id } = await store.createShare({ serviceId: "nas", target: "http://10.0.0.1", path: "/x", code: "12345678" });
    store.state.shares[0].expiresAt = Date.now() - 1000;
    await store.cleanup();
    assert.ok(store.state.shares.find((share) => share.id === id));
  });
});
