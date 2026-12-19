import { readFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const query = process.argv.slice(2).join(" ").trim().toLowerCase();
if (!query) {
  console.error('Usage: node scripts/find-album.mjs "artist or album"');
  process.exit(1);
}
const source = await readFile(path.join(root, "data.js"), "utf8");
const start = source.indexOf("[", source.indexOf("window.AOTY_ALBUMS"));
const albums = JSON.parse(source.slice(start, source.lastIndexOf("]") + 1));
const matches = albums
  .filter((album) => `${album.a} ${album.t}`.toLowerCase().includes(query))
  .sort((a, b) => a.a.localeCompare(b.a, "en") || a.y - b.y)
  .slice(0, 50);

if (!matches.length) {
  console.log(`No album matched: ${query}`);
  process.exit(0);
}
for (const album of matches) {
  const sourceTag = album.sig || (album.live ? "LIVE" : album.signal ? "SIGNAL+" : album.k ? "AOTY" : "STATIC");
  console.log(`${album.i}\t${album.y}\t${sourceTag}\t${album.a} — ${album.t}\t${album.c || "(network cover)"}`);
}
