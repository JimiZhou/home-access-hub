import { appendFile, open, rename, stat } from "node:fs/promises";

const DEFAULT_TAIL_BYTES = 256 * 1024;
const DEFAULT_MAX_BYTES = 8 * 1024 * 1024;

/**
 * Read the trailing `maxBytes` of a JSON-lines file and parse what is there.
 *
 * The previous helper slurped the whole file on every `/api/stats` request and
 * then kept the last 30 entries, so cost grew without bound as logs did.
 * Reading a fixed window from the end keeps the request cost constant.
 *
 * The first line of the window is dropped when the window does not start at
 * byte 0, because it is almost certainly a partial record.
 */
export async function readJsonLinesTail(path, maxBytes = DEFAULT_TAIL_BYTES) {
  let handle;
  try {
    handle = await open(path, "r");
  } catch (error) {
    if (error.code === "ENOENT") return [];
    throw error;
  }
  try {
    const { size } = await handle.stat();
    const start = Math.max(0, size - maxBytes);
    const length = size - start;
    if (length <= 0) return [];
    const buffer = Buffer.alloc(length);
    await handle.read(buffer, 0, length, start);
    const lines = buffer.toString("utf8").split("\n").filter(Boolean);
    if (start > 0) lines.shift();
    return lines.flatMap((line) => {
      try {
        return [JSON.parse(line)];
      } catch {
        return [];
      }
    });
  } finally {
    await handle.close();
  }
}

/**
 * Append one JSON-lines record, rotating the file to `<path>.1` once it grows
 * past `maxBytes`. Keeps a single generation — enough to survive a rotation
 * without letting disk usage grow forever.
 */
export async function appendJsonLine(path, entry, { mode = 0o600, maxBytes = DEFAULT_MAX_BYTES } = {}) {
  try {
    const { size } = await stat(path);
    if (size >= maxBytes) await rename(path, `${path}.1`);
  } catch (error) {
    if (error.code !== "ENOENT") throw error;
  }
  await appendFile(path, `${JSON.stringify(entry)}\n`, { mode });
}
