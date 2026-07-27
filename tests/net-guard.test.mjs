import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { isPrivateIPv4, privateTarget, sharePath } from "../lib/net-guard.mjs";

describe("isPrivateIPv4", () => {
  it("accepts RFC1918, loopback and link-local literals", () => {
    for (const address of ["10.0.0.1", "10.255.255.254", "172.16.0.1", "172.31.255.254", "192.168.1.10", "127.0.0.1", "169.254.1.1"]) {
      assert.equal(isPrivateIPv4(address), true, address);
    }
  });

  it("rejects public literals", () => {
    for (const address of ["8.8.8.8", "1.1.1.1", "172.15.0.1", "172.32.0.1", "192.169.1.1", "11.0.0.1"]) {
      assert.equal(isPrivateIPv4(address), false, address);
    }
  });

  // Regression: the original check was `host.startsWith("10.")` against a
  // hostname, so any name with a private-looking prefix resolved wherever the
  // attacker pointed it.
  it("rejects hostnames that merely look like private addresses", () => {
    for (const host of ["10.evil-attacker.com", "192.168.attacker.example", "172.16.evil.net", "127.0.0.1.evil.com", "10.0.0.1.nip.io"]) {
      assert.equal(isPrivateIPv4(host), false, host);
    }
  });

  it("rejects malformed input", () => {
    for (const value of ["", null, undefined, "10", "10.0.0", "10.0.0.256", "010.0.0.1", "::1", "10.0.0.1:80"]) {
      assert.equal(isPrivateIPv4(value), false, String(value));
    }
  });
});

describe("privateTarget", () => {
  it("returns the origin for private literals", () => {
    assert.equal(privateTarget("http://192.168.1.10:8080/"), "http://192.168.1.10:8080");
    assert.equal(privateTarget("https://10.0.0.5/"), "https://10.0.0.5");
    assert.equal(privateTarget("http://localhost:3000/"), "http://localhost:3000");
  });

  // The SSRF that motivated lib/net-guard.mjs: these all passed before.
  it("rejects attacker-controlled hostnames with private-looking prefixes", () => {
    for (const target of ["http://10.evil-attacker.com/", "http://192.168.attacker.example/", "http://172.16.evil.net/"]) {
      assert.equal(privateTarget(target), null, target);
    }
  });

  it("rejects public hosts, odd schemes, credentials and any path", () => {
    for (const target of [
      "http://8.8.8.8/",
      "file:///etc/passwd",
      "gopher://10.0.0.1/",
      "http://user:pass@10.0.0.1/",
      "http://10.0.0.1/admin",
      "http://10.0.0.1/?a=1",
      "http://10.0.0.1/#x",
      "not-a-url",
      ""
    ]) {
      assert.equal(privateTarget(target), null, target);
    }
  });
});

describe("sharePath", () => {
  it("keeps the path, query and fragment", () => {
    assert.equal(sharePath("https://nas.example.com/sharing/abc?x=1#y"), "/sharing/abc?x=1#y");
    assert.equal(sharePath("/sharing/abc"), "/sharing/abc");
  });

  it("strips the host from a protocol-relative input", () => {
    // Resolved against the placeholder base, so only the path survives.
    assert.equal(sharePath("//evil.example.com/path"), "/path");
  });

  // redirectPath ends up in a Location header, where a leading // is
  // protocol-relative and would send the visitor off-site.
  it("refuses a resulting path that is itself protocol-relative", () => {
    assert.equal(sharePath("https://nas.local//evil.example.com/x"), null);
  });

  it("refuses paths beyond the length cap", () => {
    assert.equal(sharePath(`/${"a".repeat(5000)}`), null);
  });
});
