// Excerpts from dsh-Go SDK at 3ceb5a9. See LICENSE.dsh-go-sdk.
export const isPlainObject = (v) => typeof v === "object" && v !== null && !Array.isArray(v)
  && (Object.getPrototypeOf(v) === Object.prototype || Object.getPrototypeOf(v) === null);
export const utf8Bytes = (s) => Buffer.byteLength(s, "utf8");
export const chars = (s) => [...s].length;
export const truncateChars = (s, n) => [...s].slice(0, n).join("");

/** Single-line display text: control characters and line breaks become spaces, runs collapse. */
export function cleanLine(s) {
  return s.replace(/[\u0000-\u001f\u007f-\u009f\u2028\u2029]+/g, " ").replace(/\s+/g, " ").trim();
}
