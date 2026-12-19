import http from "node:http";
import { readFile, stat } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { execFile } from "node:child_process";
import { promisify } from "node:util";

const root = path.dirname(fileURLToPath(import.meta.url));
const port = Number(process.env.PORT) || 4173;
const host = process.env.HOST || "127.0.0.1";
const USER_AGENT = "ENCORE-Album-Radio/1.1 ( local music discovery app )";
const LIVE_TTL = 30 * 60 * 1000;
const COVER_TTL = 24 * 60 * 60 * 1000;
const execFileAsync = promisify(execFile);

const mimeTypes = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".svg": "image/svg+xml; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".webp": "image/webp",
  ".ico": "image/x-icon",
};

const liveCache = new Map();
const coverCache = new Map();
const imageCache = new Map();

function send(response, status, body, headers = {}) {
  response.writeHead(status, {
    "Content-Type": "text/plain; charset=utf-8",
    "X-Content-Type-Options": "nosniff",
    ...headers,
  });
  response.end(body);
}

function sendJson(response, status, payload, headers = {}) {
  const body = Buffer.from(JSON.stringify(payload));
  response.writeHead(status, {
    "Content-Type": "application/json; charset=utf-8",
    "Content-Length": body.length,
    "X-Content-Type-Options": "nosniff",
    ...headers,
  });
  response.end(body);
}

async function fetchWithTimeout(url, options = {}, timeout = 20000) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeout);
  try {
    return await fetch(url, {
      ...options,
      signal: controller.signal,
      headers: {
        "User-Agent": USER_AGENT,
        Accept: "application/json,text/plain,*/*",
        ...(options.headers || {}),
      },
    });
  } finally {
    clearTimeout(timer);
  }
}

async function fetchJson(url, options = {}, timeout = 20000) {
  const response = await fetchWithTimeout(url, options, timeout);
  if (!response.ok) throw new Error(`Upstream ${response.status}: ${url}`);
  return response.json();
}

function hashId(value) {
  let hash = 2166136261;
  for (let index = 0; index < value.length; index += 1) {
    hash ^= value.charCodeAt(index);
    hash = Math.imul(hash, 16777619);
  }
  return hash >>> 0;
}

function normalize(value) {
  return String(value || "")
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/&/g, " and ")
    .replace(/\b(feat|featuring|ft\.?)\b.*$/i, " ")
    .replace(/\b(deluxe|expanded|special|anniversary|remaster(?:ed)?|edition|version|bonus|explicit|clean|directors? cut)\b/g, " ")
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function artistKey(value) {
  return normalize(value).replace(/^the /, "");
}

function similarity(a, b) {
  if (!a || !b) return 0;
  if (a === b) return 1;
  const aa = new Set(a.split(" "));
  const bb = new Set(b.split(" "));
  let overlap = 0;
  for (const token of aa) if (bb.has(token)) overlap += 1;
  const tokenScore = (2 * overlap) / Math.max(1, aa.size + bb.size);
  const ga = new Set();
  const gb = new Set();
  for (let index = 0; index < a.length - 1; index += 1) ga.add(a.slice(index, index + 2));
  for (let index = 0; index < b.length - 1; index += 1) gb.add(b.slice(index, index + 2));
  let shared = 0;
  for (const pair of ga) if (gb.has(pair)) shared += 1;
  const bigramScore = (2 * shared) / Math.max(1, ga.size + gb.size);
  return tokenScore * 0.55 + bigramScore * 0.45;
}

function inferGroups(tags) {
  const rules = [
    ["hiphop", /hip.?hop|\brap\b|trap|drill|plugg|cloud rap/i],
    ["metal", /metal|metalcore|deathcore|grindcore|djent|sludge|blackgaze/i],
    ["punk", /punk|hardcore|screamo|emo|crust|powerviolence/i],
    ["jazz", /jazz|bop|blues|swing|big band/i],
    ["classical", /classical|orchestr|symphony|concerto|opera|baroque/i],
    ["soul", /soul|r&b|funk|motown|neo.?soul/i],
    ["country", /country|americana|bluegrass/i],
    ["world", /latin|samba|bossa|reggae|dub|afro|k-pop|j-pop|cantopop|mandopop|city pop/i],
    ["folk", /folk|singer.?songwriter|acoustic/i],
    ["pop", /pop|hyperpop|glitchcore/i],
    ["electronic", /electronic|electronica|techno|house|trance|ambient|drone|idm|glitch|breakcore|drum and bass|jungle|dubstep|digicore|hexd|dariacore|club|deconstructed|jersey/i],
    ["experimental", /experimental|avant|noise|industrial|sound collage/i],
    ["rock", /rock|shoegaze|slowcore|grunge|nu.?gaze|krautrock/i],
  ];
  const groups = [];
  for (const tag of tags || []) {
    for (const [group, pattern] of rules) {
      if (pattern.test(tag) && !groups.includes(group)) groups.push(group);
    }
  }
  return groups.length ? groups : ["other"];
}

const APPLE_GENRES = new Map([
  ["Hip-Hop/Rap", "Hip Hop"],
  ["R&B/Soul", "Contemporary R&B"],
  ["Alternative", "Alternative Rock"],
  ["Singer/Songwriter", "Singer-Songwriter"],
  ["Dance", "Dance-Pop"],
  ["Electronic", "Electronic"],
  ["Pop", "Pop"],
  ["Rock", "Rock"],
  ["Metal", "Heavy Metal"],
  ["Country", "Country"],
  ["Latin", "Latin"],
  ["Jazz", "Jazz"],
  ["Classical", "Classical"],
  ["Soundtrack", "Soundtrack"],
  ["K-Pop", "K-Pop"],
  ["J-Pop", "J-Pop"],
  ["Hard Rock", "Hard Rock"],
  ["Indie Rock", "Indie Rock"],
]);

function cleanAppleGenres(item) {
  return Array.from(
    new Set(
      (item.genres || [])
        .map((genre) => APPLE_GENRES.get(genre.name) || genre.name)
        .filter((name) => name && name !== "Music"),
    ),
  );
}

function aotySearchUrl(artist, title) {
  return `https://www.albumoftheyear.org/search/?${new URLSearchParams({ q: `${artist} ${title}` }).toString()}`;
}

function proxiedCover(url) {
  return `/api/image-proxy?${new URLSearchParams({ url }).toString()}`;
}

async function buildAppleLive(year, generatedAt) {
  const feedUrl = "https://rss.applemarketingtools.com/api/v2/us/music/most-played/100/albums.json";
  const payload = await fetchJson(feedUrl);
  const results = payload?.feed?.results || [];
  return results
    .filter((item) => String(item.releaseDate || "").startsWith(`${year}-`))
    .map((item) => {
      const tags = cleanAppleGenres(item);
      const title = String(item.name || "").trim();
      const artist = String(item.artistName || "").trim();
      return {
        i: 4_000_000 + (hashId(`apple|${artist}|${title}`) % 800_000),
        t: title,
        a: artist,
        y: year,
        s: null,
        r: 0,
        g: tags,
        gr: inferGroups(tags),
        h: false,
        k: null,
        signal: false,
        live: true,
        src: "Apple Music",
        liveAt: generatedAt,
        c: String(item.artworkUrl100 || "").replace(/\/\d+x\d+bb(-\d+)?\.(jpg|png)$/i, "/600x600bb$1.$2"),
        ap: item.url || "",
        cid: Number(item.id) || null,
        u: aotySearchUrl(artist, title),
      };
    });
}

const MB_LIVE_QUERY =
  'firstreleasedate:[2026-01-01 TO 2026-12-31] AND primarytype:album AND ' +
  '(tag:shoegaze OR tag:hyperpop OR tag:"art pop" OR tag:"experimental hip hop" OR ' +
  'tag:ambient OR tag:electronic OR tag:"experimental rock" OR tag:slowcore OR tag:digicore OR tag:"cloud rap") ' +
  "AND NOT secondarytype:live AND NOT secondarytype:compilation";

const MB_META_TAGS = /^(seen live|owned|favorite|favourites?|musicline\.de|laut\.de|to listen|wishlist|check out|awesome|good|great|love|spotify|last\.fm)$/i;

async function fetchMusicBrainzPage(year, offset, attempt = 0) {
  const query = MB_LIVE_QUERY.replaceAll("2026", String(year));
  const url = `https://musicbrainz.org/ws/2/release-group/?${new URLSearchParams({
    query,
    fmt: "json",
    limit: "100",
    offset: String(offset),
  }).toString()}`;
  try {
    // curl.exe uses the host's system proxy/TLS stack and is markedly more
    // reliable for MusicBrainz than Node's direct HTTP client on some networks.
    const { stdout } = await execFileAsync(
      "curl",
      [
        "-fsSL",
        "--compressed",
        "--max-time",
        "28",
        "-A",
        "EncoreAlbumRadio/1.0 ( encore@example.com )",
        url,
      ],
      { encoding: "utf8", maxBuffer: 24 * 1024 * 1024, windowsHide: true },
    );
    return JSON.parse(stdout);
  } catch (error) {
    if (attempt < 2) {
      await new Promise((resolve) => setTimeout(resolve, 1600 * (attempt + 1)));
      return fetchMusicBrainzPage(year, offset, attempt + 1);
    }
    throw new Error(`MusicBrainz request failed: ${error.message}`);
  }
}

async function buildMusicBrainzLive(year, generatedAt) {
  const pages = [];
  pages.push(await fetchMusicBrainzPage(year, 0));
  await new Promise((resolve) => setTimeout(resolve, 1100));
  try {
    pages.push(await fetchMusicBrainzPage(year, 100));
  } catch {
    // One page is still a useful live layer if the second page is throttled.
  }
  const output = [];
  for (const page of pages) {
    for (const group of page["release-groups"] || []) {
      const date = String(group["first-release-date"] || "");
      if (!date.startsWith(`${year}-`)) continue;
      const secondary = (group["secondary-types"] || []).map((value) => value.toLowerCase());
      if (secondary.some((value) => ["live", "compilation", "dj-mix", "interview", "audiobook", "spokenword"].includes(value))) continue;
      const title = String(group.title || "").trim();
      const artist = (group["artist-credit"] || [])
        .map((credit, index, credits) => `${credit.name || credit.artist?.name || ""}${index < credits.length - 1 ? credit.joinphrase || " & " : ""}`)
        .join("")
        .trim();
      if (!title || !artist) continue;
      const tags = Array.from(
        new Set(
          (group.tags || [])
            .sort((a, b) => (b.count || 0) - (a.count || 0))
            .map((tag) => String(tag.name || "").trim())
            .filter((tag) => tag && !MB_META_TAGS.test(tag) && !/\.(de|com|net|org)$/i.test(tag))
            .slice(0, 7),
        ),
      );
      if (!tags.length) tags.push("Experimental");
      const coverUrl = `https://coverartarchive.org/release-group/${group.id}/front-500`;
      output.push({
        i: 4_000_000 + (hashId(`mb|${artist}|${title}|${group.id}`) % 800_000),
        t: title,
        a: artist,
        y: year,
        s: null,
        r: 0,
        g: tags,
        gr: inferGroups(tags),
        h: false,
        k: null,
        signal: false,
        live: true,
        src: "MusicBrainz",
        liveAt: `${date}T00:00:00.000Z`,
        c: proxiedCover(coverUrl),
        u: aotySearchUrl(artist, title),
        mbid: group.id,
      });
    }
  }
  return output;
}

async function buildLiveCatalog(year) {
  const generatedAt = new Date().toISOString();
  const [appleResult, brainzResult] = await Promise.allSettled([
    buildAppleLive(year, generatedAt),
    buildMusicBrainzLive(year, generatedAt),
  ]);
  const combined = [];
  const byKey = new Map();
  const sources = [];
  if (appleResult.status === "fulfilled") {
    sources.push({ name: "Apple Music", count: appleResult.value.length });
    for (const album of appleResult.value) {
      const key = `${artistKey(album.a)}|${normalize(album.t)}`;
      byKey.set(key, album);
      combined.push(album);
    }
  }
  if (brainzResult.status === "fulfilled") {
    let added = 0;
    for (const album of brainzResult.value) {
      const key = `${artistKey(album.a)}|${normalize(album.t)}`;
      const existing = byKey.get(key);
      if (existing) {
        existing.g = Array.from(new Set([...(existing.g || []), ...(album.g || [])]));
        existing.gr = inferGroups(existing.g);
        continue;
      }
      byKey.set(key, album);
      combined.push(album);
      added += 1;
    }
    sources.push({ name: "MusicBrainz", count: added });
  }
  if (!combined.length) throw new Error("No live sources were available");

  // Keep ids unique even if two upstream records hash to the same bucket.
  const ids = new Set();
  for (const album of combined) {
    let id = album.i;
    while (ids.has(id)) id += 1;
    album.i = id;
    ids.add(id);
  }
  return { year, generatedAt, expiresAt: new Date(Date.now() + LIVE_TTL).toISOString(), sources, albums: combined };
}

async function getLiveCatalog(year) {
  const cached = liveCache.get(year);
  if (cached?.data && cached.expires > Date.now()) return cached.data;
  if (cached?.promise) return cached.promise;
  const promise = buildLiveCatalog(year)
    .then((data) => {
      liveCache.set(year, { data, expires: Date.now() + LIVE_TTL });
      return data;
    })
    .catch((error) => {
      liveCache.delete(year);
      throw error;
    });
  liveCache.set(year, { promise, expires: 0 });
  return promise;
}

function chooseTopstersCover(artist, title, results) {
  const targetTitle = normalize(title);
  const targetArtist = artistKey(artist);
  let best = null;
  let bestScore = 0;
  for (const item of results || []) {
    const images = item.image || [];
    const imageUrl = [...images].reverse().find((entry) => entry["#text"])?.["#text"];
    if (!imageUrl) continue;
    const titleScore = similarity(targetTitle, normalize(item.name));
    const artistScore = similarity(targetArtist, artistKey(item.artist));
    const score = titleScore * 0.65 + artistScore * 0.35;
    const accepted = (titleScore >= 0.76 && artistScore >= 0.46) || (titleScore >= 0.94 && artistScore >= 0.28);
    if (accepted && score > bestScore) {
      best = imageUrl;
      bestScore = score;
    }
  }
  return best;
}

async function fetchProxiedImage(imageUrl) {
  const proxyUrl = `https://api.topsters.org/api/proxy?${new URLSearchParams({ url: imageUrl }).toString()}`;
  const response = await fetchWithTimeout(proxyUrl, {}, 25000);
  if (!response.ok) throw new Error(`Image proxy returned ${response.status}`);
  const type = response.headers.get("content-type") || "image/jpeg";
  if (!type.startsWith("image/")) throw new Error("Image proxy returned a non-image response");
  const data = Buffer.from(await response.arrayBuffer());
  if (data.length > 8 * 1024 * 1024) throw new Error("Cover image is too large");
  return { data, type };
}

function chooseDeezerCover(artist, title, results) {
  const targetTitle = normalize(title);
  const targetArtist = artistKey(artist);
  let best = null;
  let bestScore = 0;
  for (const item of results || []) {
    const imageUrl = item.cover_xl || item.cover_big || item.cover_medium;
    if (!imageUrl) continue;
    const titleScore = similarity(targetTitle, normalize(item.title));
    const artistScore = similarity(targetArtist, artistKey(item.artist?.name));
    const kindBonus = item.record_type === "album" ? 0.04 : 0;
    const score = titleScore * 0.64 + artistScore * 0.36 + kindBonus;
    const accepted = (titleScore >= 0.78 && artistScore >= 0.48) || (titleScore >= 0.95 && artistScore >= 0.3);
    if (accepted && score > bestScore) {
      best = imageUrl;
      bestScore = score;
    }
  }
  return best;
}

async function findDeezerCover(artist, title) {
  const deezerUrl = `https://api.deezer.com/search/album?${new URLSearchParams({
    q: `${artist} ${title}`,
    limit: "15",
  }).toString()}`;
  const proxyUrl = `https://api.topsters.org/api/proxy?${new URLSearchParams({ url: deezerUrl }).toString()}`;
  const payload = await fetchJson(proxyUrl, {}, 22000);
  return chooseDeezerCover(artist, title, payload?.data || []);
}

async function getTopstersCover(artist, title) {
  const key = `${artistKey(artist)}|${normalize(title)}`;
  const cached = coverCache.get(key);
  if (cached && cached.expires > Date.now()) return cached;
  let image = null;
  try {
    const searchUrl = `https://api.topsters.org/api/lastfm/search/${encodeURIComponent(`${artist} ${title}`)}`;
    const results = await fetchJson(searchUrl, {}, 18000);
    const imageUrl = chooseTopstersCover(artist, title, results?.results?.albummatches?.album || []);
    if (imageUrl) image = await fetchProxiedImage(imageUrl);
  } catch {
    image = null;
  }
  if (!image) {
    // Deezer fills many underground / non-Last.fm gaps. Its API is reached
    // through the same Topsters proxy because direct access is unreliable on
    // some networks.
    try {
      const deezerImage = await findDeezerCover(artist, title);
      if (deezerImage) image = await fetchProxiedImage(deezerImage);
    } catch {
      image = null;
    }
  }
  if (!image) throw new Error("No matching cover on Topsters/Last.fm or Deezer");
  const value = { ...image, expires: Date.now() + COVER_TTL };
  coverCache.set(key, value);
  return value;
}

function allowedImageProxyUrl(value) {
  try {
    const parsed = new URL(value);
    if (parsed.protocol !== "https:") return false;
    return ["coverartarchive.org", "lastfm-img.freetls.fastly.net", "lastfm.freetls.fastly.net"].includes(parsed.hostname);
  } catch {
    return false;
  }
}

async function getProxiedImage(url) {
  if (!allowedImageProxyUrl(url)) throw new Error("Unsupported image host");
  const cached = imageCache.get(url);
  if (cached && cached.expires > Date.now()) return cached;
  const proxyUrl = `https://api.topsters.org/api/proxy?${new URLSearchParams({ url }).toString()}`;
  const response = await fetchWithTimeout(proxyUrl, {}, 30000);
  if (!response.ok) throw new Error(`Image proxy returned ${response.status}`);
  const type = response.headers.get("content-type") || "image/jpeg";
  if (!type.startsWith("image/")) throw new Error("Image proxy returned non-image data");
  const data = Buffer.from(await response.arrayBuffer());
  if (data.length > 10 * 1024 * 1024) throw new Error("Image is too large");
  const value = { data, type, expires: Date.now() + COVER_TTL };
  imageCache.set(url, value);
  return value;
}

async function handleApi(request, response, requestUrl) {
  const { pathname, searchParams } = requestUrl;
  if (pathname === "/api/live") {
    const requestedYear = Number(searchParams.get("year"));
    const year = Number.isInteger(requestedYear) && requestedYear >= 2020 && requestedYear <= new Date().getFullYear()
      ? requestedYear
      : new Date().getFullYear();
    try {
      const payload = await getLiveCatalog(year);
      sendJson(response, 200, payload, { "Cache-Control": "public, max-age=300, stale-while-revalidate=600" });
    } catch (error) {
      console.error("LIVE ERROR", error.message);
      sendJson(response, 503, { error: "Live sources are temporarily unavailable" }, { "Cache-Control": "no-store" });
    }
    return true;
  }

  if (pathname === "/api/topsters-cover") {
    const artist = (searchParams.get("artist") || "").trim();
    const title = (searchParams.get("title") || "").trim();
    if (!artist || !title || artist.length > 120 || title.length > 160) {
      sendJson(response, 400, { error: "artist and title are required" });
      return true;
    }
    try {
      const cover = await getTopstersCover(artist, title);
      response.writeHead(200, {
        "Content-Type": cover.type,
        "Content-Length": cover.data.length,
        "Cache-Control": "public, max-age=86400, immutable",
        "X-Content-Type-Options": "nosniff",
      });
      response.end(request.method === "HEAD" ? undefined : cover.data);
    } catch (error) {
      sendJson(response, 404, { error: error.message }, { "Cache-Control": "no-store" });
    }
    return true;
  }

  if (pathname === "/api/image-proxy") {
    const url = searchParams.get("url") || "";
    try {
      const image = await getProxiedImage(url);
      response.writeHead(200, {
        "Content-Type": image.type,
        "Content-Length": image.data.length,
        "Cache-Control": "public, max-age=43200, immutable",
        "X-Content-Type-Options": "nosniff",
      });
      response.end(request.method === "HEAD" ? undefined : image.data);
    } catch (error) {
      sendJson(response, 404, { error: error.message }, { "Cache-Control": "no-store" });
    }
    return true;
  }
  return false;
}

const server = http.createServer(async (request, response) => {
  try {
    if (!["GET", "HEAD"].includes(request.method || "GET")) {
      send(response, 405, "Method Not Allowed", { Allow: "GET, HEAD" });
      return;
    }

    const requestUrl = new URL(request.url || "/", "http://localhost");
    if (requestUrl.pathname.startsWith("/api/")) {
      const handled = await handleApi(request, response, requestUrl);
      if (!handled) sendJson(response, 404, { error: "Unknown API endpoint" });
      return;
    }

    let pathname;
    try {
      pathname = decodeURIComponent(requestUrl.pathname);
    } catch {
      send(response, 400, "Bad Request");
      return;
    }

    const relativePath = pathname === "/" ? "index.html" : pathname.replace(/^\/+/, "");
    const absolutePath = path.resolve(root, relativePath);
    const rootPrefix = `${path.resolve(root)}${path.sep}`;
    if (absolutePath !== path.resolve(root) && !absolutePath.startsWith(rootPrefix)) {
      send(response, 403, "Forbidden");
      return;
    }

    let filePath = absolutePath;
    try {
      const info = await stat(filePath);
      if (info.isDirectory()) filePath = path.join(filePath, "index.html");
    } catch {
      send(response, 404, "Not Found");
      return;
    }

    const body = await readFile(filePath);
    const extension = path.extname(filePath).toLowerCase();
    response.writeHead(200, {
      "Content-Type": mimeTypes[extension] || "application/octet-stream",
      "Content-Length": body.length,
      "Cache-Control": extension === ".html" || extension === ".js" || extension === ".css"
        ? "no-cache"
        : "public, max-age=86400",
      "X-Content-Type-Options": "nosniff",
    });
    response.end(request.method === "HEAD" ? undefined : body);
  } catch (error) {
    console.error(error);
    if (!response.headersSent) send(response, 500, "Internal Server Error");
    else response.end();
  }
});

server.listen(port, host, () => {
  console.log(`ENCORE is running at http://${host}:${port}`);
});
