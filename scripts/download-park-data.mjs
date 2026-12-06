#!/usr/bin/env node

/**
 * Downloads park data JSON files from Firebase Storage into public/data/,
 * where the deploy serves them as its fallback copy.
 * Runs before every `npm run deploy` and `npm run ship` (fresh copies), and
 * with --if-missing before `npm run dev` and `npm run build`, so a fresh
 * checkout has them. They aren't in git (.gitignore): they're built from
 * ThemeParks.wiki's feed, whose terms don't allow publishing it as data, and
 * the repo is public (dland-wishes docs/roadmap.md › 4f item 7).
 * Run manually to refresh without deploying: node scripts/download-park-data.mjs
 */

import { writeFileSync, mkdirSync, existsSync } from "fs";
import { dirname, join } from "path";
import { fileURLToPath } from "url";

const __dirname = dirname(fileURLToPath(import.meta.url));
const OUT_DIR = join(__dirname, "..", "public", "data");

const BASE_URL =
  "https://storage.googleapis.com/my-tour-guide-backend.firebasestorage.app/data";

const FILES = ["rides.json", "shows.json", "restaurants.json", "shops.json", "places.json", "landConfig.json", "waitTimeStats.json", "rideReliabilityStats.json", "ridePaths.json", "weather/forecast.json", "weather/normals.json"];

async function main() {
  if (process.argv.includes("--if-missing")) {
    const missing = FILES.filter((f) => !existsSync(join(OUT_DIR, f)));
    if (!missing.length) return;
    console.log(`Park data missing (${missing.join(", ")}); downloading.`);
  }
  mkdirSync(OUT_DIR, { recursive: true });

  const failures = [];

  for (const file of FILES) {
    // Cache-busting query param — these files are served with a
    // Cache-Control: max-age=3600 header, and storage.googleapis.com's
    // edge caches independently per node, so a deploy running soon after
    // a file regenerates (e.g. right after the nightly wait-time stats
    // Cloud Function runs) can otherwise silently fetch a stale cached
    // copy and ship it, even though the source object is already updated.
    const url = `${BASE_URL}/${file}?t=${Date.now()}`;
    process.stdout.write(`Downloading ${file}...`);
    const res = await fetch(url);
    if (!res.ok) {
      console.error(` FAILED (${res.status})`);
      failures.push(file);
      continue;
    }
    const text = await res.text();
    mkdirSync(dirname(join(OUT_DIR, file)), { recursive: true });
    writeFileSync(join(OUT_DIR, file), text);
    console.log(` OK (${(text.length / 1024).toFixed(1)} KB)`);
  }

  if (failures.length > 0) {
    // Leave the previously-downloaded files in place (not deleted above) so a
    // transient failure doesn't wipe out good data — but still fail the
    // deploy so a stale/partial dataset never ships silently.
    console.error(`\n${failures.length} file(s) failed to download: ${failures.join(", ")}`);
    process.exit(1);
  }

  console.log("Done.");
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
