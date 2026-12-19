import { spawn } from "node:child_process";
import { createServer } from "node:net";
import { cp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const dist = path.join(root, "dist");
const coverDir = path.join(dist, "covers");
const snapshotYear = new Date().getFullYear();
const startedAt = Date.now();

function assertInside(parent, child) {
  const parentPath = path.resolve(parent);
  const childPath = path.resolve(child);
  if (childPath !== parentPath && !childPath.startsWith(`${parentPath}${path.sep}`)) {
    throw new Error(`Refusing to touch path outside ${parentPath}: ${childPath}`);
  }
}

function normalize(value) {
  return String(value || "")
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/&/g, " and ")
    .replace(/\b(feat|featuring|ft\.?)\b.*$/i, " ")
    .replace(/\b(deluxe|expanded|special|anniversary|remaster(?:ed)?|edition|version|bonus|explicit|clean|directors? cut|ep|lp|mixtape)\b/g, " ")
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function artistKey(value) {
  return normalize(value).replace(/^the /, "");
}

function albumKey(artist, title) {
  return `${artistKey(artist)}|${normalize(title)}`;
}

function parseAlbums(source) {
  const start = source.indexOf("[");
  const end = source.lastIndexOf("]");
  if (start < 0 || end < start) throw new Error("Cannot parse data.js");
  return JSON.parse(source.slice(start, end + 1));
}

async function freePort() {
  return new Promise((resolve, reject) => {
    const server = createServer();
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const address = server.address();
      const port = typeof address === "object" && address ? address.port : 0;
      server.close(() => resolve(port));
    });
  });
}

async function waitForServer(baseUrl, timeout = 15000) {
  const deadline = Date.now() + timeout;
  while (Date.now() < deadline) {
    try {
      const response = await fetch(`${baseUrl}/`);
      if (response.ok) return;
    } catch {
      // Server is still starting.
    }
    await new Promise((resolve) => setTimeout(resolve, 250));
  }
  throw new Error("Local server did not start in time");
}

async function fetchLive(baseUrl) {
  const response = await fetch(`${baseUrl}/api/live?year=${snapshotYear}`, {
    headers: { Accept: "application/json" },
  });
  if (!response.ok) throw new Error(`LIVE snapshot failed with HTTP ${response.status}`);
  const payload = await response.json();
  if (!Array.isArray(payload.albums) || !payload.albums.length) throw new Error("LIVE snapshot is empty");
  return payload;
}

function mergeTags(first = [], second = []) {
  const output = [];
  const seen = new Set();
  for (const raw of [...first, ...second]) {
    const tag = String(raw || "").trim();
    const key = normalize(tag);
    if (tag && key && !seen.has(key)) {
      seen.add(key);
      output.push(tag);
    }
  }
  return output;
}

function extensionFor(contentType, url) {
  const type = String(contentType || "").toLowerCase();
  if (type.includes("png")) return "png";
  if (type.includes("webp")) return "webp";
  if (type.includes("jpeg") || type.includes("jpg")) return "jpg";
  const match = String(url).match(/\.(jpe?g|png|webp)(?:\?|$)/i);
  return match ? match[1].toLowerCase().replace("jpeg", "jpg") : "jpg";
}

async function downloadCover(album, baseUrl) {
  const attempts = [];
  if (album.c) attempts.push(album.c.startsWith("/") ? `${baseUrl}${album.c}` : album.c);
  attempts.push(`${baseUrl}/api/topsters-cover?${new URLSearchParams({ artist: album.a, title: album.t })}`);
  for (const url of attempts) {
    try {
      const response = await fetch(url, {
        headers: { "User-Agent": "ENCORE-Static-Snapshot/1.0" },
      });
      if (!response.ok) continue;
      const type = response.headers.get("content-type") || "";
      if (!type.startsWith("image/")) continue;
      const bytes = Buffer.from(await response.arrayBuffer());
      if (bytes.length < 1000 || bytes.length > 15 * 1024 * 1024) continue;
      const extension = extensionFor(type, url);
      const filename = `live-${album.i}.${extension}`;
      await writeFile(path.join(coverDir, filename), bytes);
      return `./covers/${filename}`;
    } catch {
      // Try the next cover source.
    }
  }
  return "";
}

async function mapLimit(items, limit, worker) {
  const results = new Array(items.length);
  let cursor = 0;
  async function run() {
    while (cursor < items.length) {
      const index = cursor;
      cursor += 1;
      results[index] = await worker(items[index], index);
    }
  }
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, run));
  return results;
}

async function main() {
  assertInside(root, dist);
  const port = await freePort();
  const baseUrl = `http://127.0.0.1:${port}`;
  console.log("1/5 starting local LIVE builder…");
  const server = spawn(process.execPath, ["server.mjs"], {
    cwd: root,
    env: { ...process.env, PORT: String(port), HOST: "127.0.0.1" },
    stdio: ["ignore", "pipe", "pipe"],
    windowsHide: true,
  });
  let serverError = "";
  server.stderr.on("data", (chunk) => {
    serverError += chunk.toString();
  });

  try {
    await waitForServer(baseUrl);
    console.log("2/5 fetching current-year LIVE snapshot…");
    const livePayload = await fetchLive(baseUrl);

    await rm(dist, { recursive: true, force: true });
    await mkdir(coverDir, { recursive: true });
    for (const file of ["index.html", "styles.css", "app.js", "texture.svg", "favicon.svg", "data.js", "cover-overrides.js", "DATA-NOTICE.md"]) {
      await cp(path.join(root, file), path.join(dist, file));
    }
    await cp(path.join(root, "covers"), coverDir, { recursive: true });

    const staticAlbums = parseAlbums(await readFile(path.join(root, "data.js"), "utf8"));
    const albums = structuredClone(staticAlbums);
    const byKey = new Map(albums.map((album) => [albumKey(album.a, album.t), album]));
    const coverJobs = [];
    let added = 0;
    let upgraded = 0;

    for (const incoming of livePayload.albums) {
      const key = albumKey(incoming.a, incoming.t);
      const year = Number(incoming.y) || snapshotYear;
      const tags = mergeTags(incoming.g);
      const existing = byKey.get(key);
      if (existing) {
        existing.live = true;
        existing.y = year;
        existing.src = incoming.src || existing.src || "Live";
        existing.liveAt = incoming.liveAt || livePayload.generatedAt;
        existing.g = mergeTags(existing.g, tags);
        existing.gr = Array.from(new Set([...(existing.gr || []), ...(incoming.gr || [])]));
        if (!existing.ap && incoming.ap) existing.ap = incoming.ap;
        if (!existing.cid && incoming.cid) existing.cid = Number(incoming.cid);
        if (!existing.n && incoming.n) existing.n = Number(incoming.n);
        upgraded += 1;
        continue;
      }

      const album = {
        i: Number(incoming.i),
        t: String(incoming.t),
        a: String(incoming.a),
        y: year,
        s: null,
        r: 0,
        g: tags,
        gr: Array.from(new Set(incoming.gr?.length ? incoming.gr : ["other"])),
        h: false,
        k: null,
        signal: false,
        live: true,
        src: incoming.src || "Live",
        liveAt: incoming.liveAt || livePayload.generatedAt,
        u: incoming.u,
      };
      if (incoming.ap) album.ap = incoming.ap;
      if (incoming.cid) album.cid = Number(incoming.cid);
      if (incoming.n) album.n = Number(incoming.n);
      if (incoming.c) coverJobs.push({ album, sourceCover: incoming.c });
      albums.push(album);
      byKey.set(key, album);
      added += 1;
    }

    console.log(`3/5 localizing ${coverJobs.length} LIVE covers (${added} new, ${upgraded} merged)…`);
    let localized = 0;
    await mapLimit(coverJobs, 8, async ({ album, sourceCover }) => {
      album.c = sourceCover;
      const localCover = await downloadCover(album, baseUrl);
      if (localCover) {
        album.c = localCover;
        localized += 1;
      } else {
        delete album.c;
      }
    });

    const snapshot = {
      generatedAt: livePayload.generatedAt || new Date().toISOString(),
      year: snapshotYear,
      liveCount: albums.filter((album) => album.live).length,
      liveCoversLocalized: localized,
      liveSources: livePayload.sources || [],
      total: albums.length,
    };
    const dataSource =
      `window.ENCORE_SNAPSHOT=${JSON.stringify(snapshot)};\n` +
      `window.AOTY_ALBUMS=${JSON.stringify(albums)};\n`;
    await writeFile(path.join(dist, "data.js"), dataSource, "utf8");
    await writeFile(path.join(dist, "static-mode.js"), "window.ENCORE_STATIC=true;\n", "utf8");

    const sourceHtml = await readFile(path.join(dist, "index.html"), "utf8");
    const staticHtml = sourceHtml.replace(
      '<script defer src="./data.js"></script>',
      '<script defer src="./static-mode.js"></script>\n    <script defer src="./data.js"></script>',
    );
    await writeFile(path.join(dist, "index.html"), staticHtml, "utf8");

    const notice = `ENCORE 静态快照
================

快照生成时间：${snapshot.generatedAt}
当前年份：${snapshot.year}
总唱片数：${snapshot.total}
其中 LIVE：${snapshot.liveCount}
LIVE 本地封面：${snapshot.liveCoversLocalized}

本目录是无 API Key、无服务端的静态版本，可直接部署到 GitHub Pages / Cloudflare Pages / Vercel。
不再包含 /api/live、Topsters 代理等服务端能力；实时数据已烘焙在这次快照中。

数据与版权：
- MusicBrainz 元数据、Apple RSS、AOTY 公开快照仅用于个人非盈利工具。
- 封面版权归艺人、厂牌及原权利人；如权利人要求，请删除对应文件。
- 不得把本目录的数据或封面作为自有数据库出售、授权或批量再分发。
- AOTY、Apple、MusicBrainz、Topsters、Last.fm、Deezer 与本项目无隶属关系。
`;
    await writeFile(path.join(dist, "DATA-NOTICE.txt"), notice, "utf8");
    await writeFile(
      path.join(dist, ".nojekyll"),
      "",
      "utf8",
    );

    console.log(`4/5 static files written to ${path.relative(root, dist)}`);
    console.log(
      `5/5 done in ${((Date.now() - startedAt) / 1000).toFixed(1)}s — ${albums.length} albums, ${localized} localized LIVE covers`,
    );
    await writeFile(path.join(dist, "snapshot.json"), JSON.stringify(snapshot, null, 2), "utf8");
  } finally {
    server.kill();
    if (serverError) console.error(serverError.trim());
  }
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
