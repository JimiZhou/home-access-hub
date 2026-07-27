import { rename, writeFile } from "node:fs/promises";

const queues = new Map();

/**
 * Write JSON state durably.
 *
 * Two problems with a plain `writeFile` on a state file:
 *   1. It truncates first, so a crash mid-write leaves a corrupt/empty file —
 *      for `security-state.json` that means losing every passkey and share.
 *   2. Concurrent requests interleave and the last writer silently wins with a
 *      snapshot taken before the other's mutation.
 *
 * Writing to a temp file and `rename()`-ing over the target makes the swap
 * atomic on POSIX, and serialising per path removes the interleaving.
 */
export function atomicWriteJson(path, value, { mode = 0o600 } = {}) {
  const body = `${JSON.stringify(value, null, 2)}\n`;
  const previous = queues.get(path) || Promise.resolve();
  const next = previous
    .catch(() => {})
    .then(async () => {
      const temporary = `${path}.${process.pid}.tmp`;
      await writeFile(temporary, body, { mode });
      await rename(temporary, path);
    });
  queues.set(path, next);
  // Drop the queue entry once it drains so the map does not grow with paths.
  next.catch(() => {}).finally(() => {
    if (queues.get(path) === next) queues.delete(path);
  });
  return next;
}
