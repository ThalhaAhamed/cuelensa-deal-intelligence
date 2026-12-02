// Turn uploaded client documents into plain text for the knowledge base.
import { extractText } from "unpdf";
import mammoth from "mammoth";

const TEXT_EXT = /\.(txt|md|csv|json|html?|eml|xml|tsv)$/i;

/** Visible text of an HTML file in one pass: patterns that backtrack let a crafted file stall every live call. */
function htmlText(html) {
  const parts = [];
  const unclosed = new Set();
  let at = 0;
  while (at < html.length) {
    let open = html.indexOf("<", at);
    // A "<" starts a tag only before a letter, "/", "!" or "?": "latency < 500 requests/s" is text.
    while (open >= 0 && !/[A-Za-z/!?]/.test(html[open + 1] || "")) open = html.indexOf("<", open + 1);
    const close = open < 0 ? -1 : html.indexOf(">", open + 1);
    if (close < 0) break;
    parts.push(html.slice(at, open));
    at = close + 1;
    const block = /^<(script|style)\b/i.exec(html.slice(open, open + 8))?.[1].toLowerCase();
    if (!block || unclosed.has(block)) continue;
    const end = new RegExp(`</${block}\\s*>`, "gi");
    end.lastIndex = at;
    if (end.exec(html)) at = end.lastIndex;
    else unclosed.add(block);
  }
  parts.push(html.slice(at));
  return parts.join(" ");
}

/** @param {string} name file name  @param {Buffer} buf file bytes */
export async function extractDocText(name, buf) {
  if (/\.pdf$/i.test(name)) {
    const { text } = await extractText(new Uint8Array(buf), { mergePages: true });
    return text;
  }
  if (/\.docx$/i.test(name)) {
    const { value } = await mammoth.extractRawText({ buffer: buf });
    return value;
  }
  if (TEXT_EXT.test(name)) {
    const text = buf.toString("utf8");
    return /\.html?$/i.test(name) ? htmlText(text) : text;
  }
  throw new Error(`Unsupported file type: ${name}. Use PDF, DOCX or a text format.`);
}
