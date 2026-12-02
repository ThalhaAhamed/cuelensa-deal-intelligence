// Small text helpers shared by the Live Cue engine.

const STOP = new Set(("a an and are as at be been but by can could did do does for from had has have how i if in into is it its " +
  "just like me my of on or our so than that the their them then there these they this those to up us was we were what when " +
  "where which who will with would you your about also any got get really very okay yeah yes").split(" "));

/** Lowercase, straighten apostrophes and drop punctuation so quotes survive transcription differences. */
export const normalize = (text) => String(text || "").normalize("NFC").toLowerCase().replace(/[’‘]/g, "'")
  .replace(/[^\p{L}\p{M}\p{N}$€£₹%' ]+/gu, " ").replace(/\s+/g, " ").trim();

const stem = (word) => word.length > 5 ? word.replace(/(?:ations?|ings?|ed|es|s)$/, "") : word.length > 3 ? word.replace(/s$/, "") : word;

/** Meaningful word stems, in order. */
export const tokens = (text) => normalize(text).split(" ")
  .filter((word) => word.length > 1 && !STOP.has(word)).map(stem);

export function similarity(a, b) {
  const x = new Set(tokens(a));
  const y = new Set(tokens(b));
  if (!x.size || !y.size) return 0;
  let shared = 0;
  for (const word of x) if (y.has(word)) shared++;
  return shared / (x.size + y.size - shared);
}

/** Share of the words in `part` that also appear in `whole`. */
export function containment(part, whole) {
  const x = new Set(tokens(part));
  if (!x.size) return 0;
  const y = new Set(tokens(whole));
  let shared = 0;
  for (const word of x) if (y.has(word)) shared++;
  return shared / x.size;
}

export const wordCount = (text) => String(text || "").split(/\s+/).filter(Boolean).length;

export const clip = (text, max) => {
  const value = String(text || "").replace(/\s+/g, " ").trim();
  if (value.length <= max) return value;
  const cut = value.lastIndexOf(" ", max - 1);
  return `${value.slice(0, cut > max * 0.5 ? cut : max - 1).replace(/[,;:]$/, "")}…`;
};

export const slug = (text) => tokens(text).slice(0, 4).join("-") || "general";
