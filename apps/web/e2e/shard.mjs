// Splits the spec files into balanced shards by their measured run time (e2e/timings.json, seconds per file).
// Playwright's own --shard cuts the alphabetical file list by test count, which piles the long Map files into one
// shard. Every *.spec.ts lands in exactly one shard; a file missing from timings.json counts as DEFAULT_SECONDS.
//   node e2e/shard.mjs 3/10      prints shard 3's spec files, one per line
//   node e2e/shard.mjs --plan 10 prints every shard with its estimated seconds
import { readdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const HERE = dirname(fileURLToPath(import.meta.url));
const DEFAULT_SECONDS = 20;

export function plan(total) {
  const timings = JSON.parse(readFileSync(join(HERE, "timings.json"), "utf8"));
  const files = readdirSync(HERE).filter((f) => f.endsWith(".spec.ts"));
  const shards = Array.from({ length: total }, () => ({ seconds: 0, files: [] }));
  files
    .map((f) => [f, timings[f] ?? DEFAULT_SECONDS])
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
    .forEach(([f, s]) => {
      const lightest = shards.reduce((min, x) => (x.seconds < min.seconds ? x : min));
      lightest.seconds += s;
      lightest.files.push(f);
    });
  return shards;
}

const [arg, n] = process.argv.slice(2);
if (arg === "--plan") {
  plan(Number(n)).forEach((s, i) => console.log(`${i + 1}: ${s.seconds.toFixed(0)}s ${s.files.join(" ")}`));
} else {
  const [current, total] = (arg ?? "").split("/").map(Number);
  if (!(total >= 1 && current >= 1 && current <= total)) {
    console.error(`usage: node e2e/shard.mjs <current>/<total>, got "${arg}"`);
    process.exit(2);
  }
  const files = plan(total)[current - 1].files;
  if (files.length) console.log(files.join("\n"));
}
