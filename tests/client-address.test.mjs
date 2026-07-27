import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { clientAddress, parseTrustedProxies } from "../lib/client-address.mjs";
import { escapeHtml, escapeJsonForScript } from "../lib/escape.mjs";

const req = (headers, remoteAddress) => ({ headers, socket: { remoteAddress } });

describe("parseTrustedProxies", () => {
  it("defaults to loopback", () => {
    const proxies = parseTrustedProxies(undefined);
    assert.equal(proxies.has("127.0.0.1"), true);
    assert.equal(proxies.has("::1"), true);
  });

  it("parses a list and drops garbage entries", () => {
    const proxies = parseTrustedProxies("10.0.0.1, not-an-ip ,192.168.1.1");
    assert.deepEqual([...proxies].sort(), ["10.0.0.1", "192.168.1.1"]);
  });
});

describe("clientAddress", () => {
  const trusted = parseTrustedProxies("127.0.0.1");

  // Regression: rate limiting keyed on cf-connecting-ip, which a client on the
  // IPv6/STUN routes sets freely, so rotating it defeated the login lockout.
  it("ignores proxy headers from an untrusted peer", () => {
    const request = req({ "cf-connecting-ip": "1.2.3.4", "x-forwarded-for": "5.6.7.8" }, "203.0.113.9");
    assert.equal(clientAddress(request, trusted), "203.0.113.9");
  });

  it("honours proxy headers from a trusted peer", () => {
    assert.equal(clientAddress(req({ "cf-connecting-ip": "1.2.3.4" }, "127.0.0.1"), trusted), "1.2.3.4");
    assert.equal(clientAddress(req({ "x-forwarded-for": "1.2.3.4, 9.9.9.9" }, "127.0.0.1"), trusted), "1.2.3.4");
  });

  it("falls back to the peer when a trusted proxy sends a junk header", () => {
    assert.equal(clientAddress(req({ "cf-connecting-ip": "bogus" }, "127.0.0.1"), trusted), "127.0.0.1");
  });

  it("normalises IPv4-mapped IPv6 peers", () => {
    assert.equal(clientAddress(req({ "cf-connecting-ip": "1.2.3.4" }, "::ffff:127.0.0.1"), trusted), "1.2.3.4");
  });

  it("never returns an empty string", () => {
    assert.equal(clientAddress(req({}, undefined), trusted), "unknown");
  });
});

describe("escapeHtml", () => {
  it("neutralises tag and attribute breakouts", () => {
    assert.equal(escapeHtml('<img src=x onerror="alert(1)">'), "&lt;img src=x onerror=&quot;alert(1)&quot;&gt;");
    assert.equal(escapeHtml("a&b'c"), "a&amp;b&#39;c");
  });
});

describe("escapeJsonForScript", () => {
  it("prevents an early </script> close", () => {
    assert.equal(escapeJsonForScript({ a: "</script>" }).includes("</script>"), false);
  });

  it("escapes U+2028 and U+2029, which are raw line terminators in JS", () => {
    const output = escapeJsonForScript({ a: "x\u2028y\u2029z" });
    assert.equal(output.includes("\u2028"), false);
    assert.equal(output.includes("\u2029"), false);
    assert.deepEqual(JSON.parse(output), { a: "x\u2028y\u2029z" });
  });

  it("still round-trips as JSON", () => {
    const value = { id: "abc", nested: { list: [1, "<b>", null] } };
    assert.deepEqual(JSON.parse(escapeJsonForScript(value)), value);
  });
});
