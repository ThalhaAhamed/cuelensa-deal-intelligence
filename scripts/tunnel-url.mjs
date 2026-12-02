// Finds the quick-tunnel address in cloudflared's output. Output arrives in chunks, not lines, so an address can be
// split between two of them: keep the end of what was seen and look again with the next chunk.
const ADDRESS = /https:\/\/[a-z0-9-]+\.trycloudflare\.com/;

export function createUrlFinder() {
  let tail = "";
  return (chunk) => {
    const text = tail + chunk;
    tail = text.slice(-120); // longer than any address
    return text.match(ADDRESS)?.[0] ?? null;
  };
}
