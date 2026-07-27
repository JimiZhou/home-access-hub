import assert from "node:assert/strict";
import { mkdtemp, readFile, readdir, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, describe, it } from "node:test";
import { atomicWriteJson } from "../lib/atomic-write.mjs";
import { appendJsonLine, readJsonLinesTail } from "../lib/log-tail.mjs";

let dir;
before(async () => { dir = await mkdtemp(join(tmpdir(), "hah-test-")); });
after(async () => { await rm(dir, { recursive: true, force: true }); });

describe("atomicWriteJson", () => {
  it("writes readable JSON with restrictive permissions", async () => {
    const path = join(dir, "state.json");
    await atomicWriteJson(path, { hello: "world" });
    assert.deepEqual(JSON.parse(await readFile(path, "utf8")), { hello: "world" });
    assert.equal((await stat(path)).mode & 0o777, 0o600);
  });

  // Regression: plain writeFile truncates first, so interleaved concurrent
  // writers could leave security-state.json corrupt or empty.
  it("serialises concurrent writers and never leaves a partial file", async () => {
    const path = join(dir, "concurrent.json");
    await Promise.all(Array.from({ length: 40 }, (_, index) => atomicWriteJson(path, { index, padding: "x".repeat(2000) })));
    const parsed = JSON.parse(await readFile(path, "utf8"));
    assert.equal(typeof parsed.index, "number");
    assert.equal(parsed.padding.length, 2000);
  });

  it("leaves no temp files behind", async () => {
    const path = join(dir, "clean.json");
    await Promise.all(Array.from({ length: 10 }, (_, index) => atomicWriteJson(path, { index })));
    assert.equal((await readdir(dir)).some((name) => name.includes(".tmp")), false);
  });
});

describe("readJsonLinesTail", () => {
  it("returns an empty array for a missing file", async () => {
    assert.deepEqual(await readJsonLinesTail(join(dir, "missing.jsonl")), []);
  });

  it("parses every record when the file fits in the window", async () => {
    const path = join(dir, "small.jsonl");
    await writeFile(path, [1, 2, 3].map((n) => JSON.stringify({ n })).join("\n") + "\n");
    assert.deepEqual(await readJsonLinesTail(path), [{ n: 1 }, { n: 2 }, { n: 3 }]);
  });

  it("skips malformed lines instead of throwing", async () => {
    const path = join(dir, "malformed.jsonl");
    await writeFile(path, `${JSON.stringify({ n: 1 })}\nnot json\n${JSON.stringify({ n: 2 })}\n`);
    assert.deepEqual(await readJsonLinesTail(path), [{ n: 1 }, { n: 2 }]);
  });

  // The point of the helper: cost must not scale with total log size.
  it("reads only the tail of a large file and drops the partial first line", async () => {
    const path = join(dir, "big.jsonl");
    const records = Array.from({ length: 5000 }, (_, index) => JSON.stringify({ index, padding: "y".repeat(200) }));
    await writeFile(path, `${records.join("\n")}\n`);
    const tail = await readJsonLinesTail(path, 16 * 1024);
    assert.ok(tail.length > 0 && tail.length < 200, `unexpected tail size ${tail.length}`);
    assert.equal(tail.at(-1).index, 4999);
    // Every returned record must be intact, i.e. no truncated leading line.
    assert.ok(tail.every((entry) => entry.padding.length === 200));
  });
});

describe("appendJsonLine", () => {
  it("appends one record per call", async () => {
    const path = join(dir, "append.jsonl");
    for (const n of [1, 2, 3]) await appendJsonLine(path, { n });
    assert.deepEqual(await readJsonLinesTail(path), [{ n: 1 }, { n: 2 }, { n: 3 }]);
  });

  it("rotates to .1 once the size cap is exceeded", async () => {
    const path = join(dir, "rotate.jsonl");
    for (let index = 0; index < 60; index += 1) await appendJsonLine(path, { index, padding: "z".repeat(100) }, { maxBytes: 1024 });
    await stat(`${path}.1`); // throws if rotation never happened
    assert.ok((await stat(path)).size <= 1024 + 200);
  });
});
