const HTML_ESCAPES = { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" };
const SCRIPT_ESCAPES = { "<": "\\u003c", ">": "\\u003e", "&": "\\u0026", "\u2028": "\\u2028", "\u2029": "\\u2029" };

/** Escape a value for interpolation into HTML text or an attribute. */
export function escapeHtml(value) {
  return String(value ?? "").replace(/[&<>"']/g, (character) => HTML_ESCAPES[character]);
}

/**
 * Serialise a value for embedding inside an inline `<script>` block.
 *
 * `JSON.stringify` alone is not safe here: a `</script>` sequence in any string
 * field closes the block early, and U+2028/U+2029 are literal line terminators
 * in JavaScript source even though JSON permits them raw.
 */
export function escapeJsonForScript(value) {
  return JSON.stringify(value).replace(/[<>&\u2028\u2029]/g, (character) => SCRIPT_ESCAPES[character]);
}
