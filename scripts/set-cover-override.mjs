import { copyFile, mkdir, readFile, rm, stat, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import vm from "node:vm";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const manualDir = path.join(root, "covers", "manual");
const overridesFile = path.join(root, "cover-overrides.js");
const dataFile = path.join(root, "data.js");
const [rawId, sourcePath] = process.argv.slice(2);
const albumId = Number(rawId);

function fail(message) {
  console.error(message);
  process.exit(1);
}

async function loadOverrides() {
  try {
    const context = { window: {} };
    vm.runInNewContext(await readFile(overridesFile, "utf8"), context, { timeout: 1000 });
    return context.window.ENCORE_COVER_OVERRIDES || {};
  } catch {
    return {};
  }
}

async function albumExists(id) {
  const source = await readFile(dataFile, "utf8");
  const start = source.indexOf("[", source.indexOf("window.AOTY_ALBUMS"));
  const end = source.lastIndexOf("]");
  const albums = JSON.parse(source.slice(start, end + 1));
  return albums.some((album) => Number(album.i) === id);
}

async function saveOverrides(overrides) {
  const sorted = Object.fromEntries(
    Object.entries(overrides).sort(([a], [b]) => Number(a) - Number(b)),
  );
  const body = `/* Developer-maintained album cover corrections.\n * Use scripts/set-cover-override.mjs instead of editing this file by hand.\n */\nwindow.ENCORE_COVER_OVERRIDES = ${JSON.stringify(sorted, null, 2)};\n`;
  await writeFile(overridesFile, body, "utf8");
}

async function main() {
  if (!Number.isInteger(albumId) || albumId <= 0 || !sourcePath) {
    fail("Usage:\n  node scripts/set-cover-override.mjs <albumId> <imagePath>\n  node scripts/set-cover-override.mjs <albumId> --remove");
  }
  if (!(await albumExists(albumId))) fail(`Album id ${albumId} was not found in data.js`);

  const overrides = await loadOverrides();
  const oldRelative = overrides[albumId];
  const oldAbsolute = oldRelative ? path.resolve(root, oldRelative) : "";

  if (sourcePath === "--remove") {
    delete overrides[albumId];
    if (oldAbsolute.startsWith(`${manualDir}${path.sep}`)) await rm(oldAbsolute, { force: true });
    await saveOverrides(overrides);
    console.log(`Removed manual cover override for album ${albumId}.`);
    return;
  }

  const sourceAbsolute = path.resolve(process.cwd(), sourcePath);
  let info;
  try {
    info = await stat(sourceAbsolute);
  } catch {
    fail(`Image not found: ${sourceAbsolute}`);
  }
  if (!info.isFile()) fail("The cover path must point to an image file.");
  if (info.size > 8 * 1024 * 1024) fail("Cover image is larger than 8 MB.");
  const extension = path.extname(sourceAbsolute).toLowerCase();
  const allowed = [".jpg", ".jpeg", ".png", ".webp", ".avif"];
  if (!allowed.includes(extension)) fail(`Unsupported cover extension: ${extension}`);

  await mkdir(manualDir, { recursive: true });
  const finalExtension = extension === ".jpeg" ? ".jpg" : extension;
  const filename = `${albumId}${finalExtension}`;
  const destination = path.join(manualDir, filename);
  await copyFile(sourceAbsolute, destination);
  if (oldAbsolute && oldAbsolute !== destination && oldAbsolute.startsWith(`${manualDir}${path.sep}`)) {
    await rm(oldAbsolute, { force: true });
  }
  overrides[albumId] = `./covers/manual/${filename}`;
  await saveOverrides(overrides);
  console.log(`Cover override installed for album ${albumId}: ./covers/manual/${filename}`);
  console.log("Next: npm run build:static, then upload the new dist ZIP to Cloudflare.");
}

main().catch((error) => fail(error.stack || String(error)));
