#!/usr/bin/env node
/**
 * Deterministic synthetic access-log generator.
 *
 * The lab's input is "roughly 100 MB of newline-delimited log records". The
 * trainer's file is not part of this repository, so the generator is: same
 * seed in, same bytes out, on any machine. Data is written under data/ and is
 * git-ignored.
 */
import { once } from "node:events";
import { createWriteStream } from "node:fs";
import { mkdir } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { parseArgs } from "node:util";

const USAGE = `Usage: node scripts/generate-log.mjs [--mb <size>] [--seed <n>] [--out <path>]

Options:
  --mb <size>    target size in megabytes (default: 100)
  --seed <n>     integer seed; same seed produces the same file (default: 42)
  --out <path>   output path (default: data/access.log)`;

const { values } = parseArgs({
  options: {
    mb: { type: "string", default: "100" },
    seed: { type: "string", default: "42" },
    out: { type: "string", default: "data/access.log" },
    help: { type: "boolean", short: "h", default: false },
  },
});

if (values.help) {
  console.log(USAGE);
  process.exit(0);
}

const targetMb = Number(values.mb);
const seed = Number(values.seed);
if (!Number.isFinite(targetMb) || targetMb <= 0) {
  console.error(`generate-log: --mb must be a positive number, got "${values.mb}"`);
  process.exit(2);
}
if (!Number.isInteger(seed)) {
  console.error(`generate-log: --seed must be an integer, got "${values.seed}"`);
  process.exit(2);
}

// mulberry32: small, fast, deterministic, good enough for synthetic data.
function createRandom(initialSeed) {
  let state = initialSeed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const random = createRandom(seed);
const pick = (entries) => {
  let roll = random() * 100;
  for (const [value, weight] of entries) {
    roll -= weight;
    if (roll <= 0) return value;
  }
  return entries[0][0];
};

const STATUS_WEIGHTS = [
  [200, 82],
  [201, 5],
  [304, 4],
  [400, 3],
  [401, 2],
  [404, 3],
  [500, 1],
];
const FIXED_PATHS = [
  ["/health", 6],
  ["/tasks", 20],
  ["/tasks/search", 4],
  ["/users/me", 5],
];

function createRecord(timestamp) {
  const roll = random();
  let method = "GET";
  let path;
  if (roll < 0.04) {
    path = pick(FIXED_PATHS);
    method = "POST";
  } else if (roll < 0.07) {
    path = `/tasks/${1 + Math.floor(random() * 500)}`;
    method = "DELETE";
  } else if (roll < 0.09) {
    path = `/tasks/${1 + Math.floor(random() * 500)}`;
    method = "PUT";
  } else if (roll < 0.5) {
    path = pick(FIXED_PATHS);
  } else if (roll < 0.8) {
    path = `/tasks/${1 + Math.floor(random() * 500)}`;
  } else {
    path = `/users/${1 + Math.floor(random() * 200)}`;
  }

  const status = pick(STATUS_WEIGHTS);
  const durationMs = Math.max(1, Math.round(Math.exp(random() * 5)));
  return `${new Date(timestamp).toISOString()} ${method} ${path} ${status} ${durationMs}`;
}

const out = resolve(process.cwd(), values.out);
await mkdir(dirname(out), { recursive: true });
const stream = createWriteStream(out, { highWaterMark: 1024 * 1024 });

const targetBytes = Math.round(targetMb * 1024 * 1024);
let bytes = 0;
let lines = 0;
let batch = [];
let batchBytes = 0;
let timestamp = Date.UTC(2026, 10, 30, 0, 0, 0);
const startedAt = performance.now();

const flushBatch = async () => {
  if (batch.length === 0) return;
  if (!stream.write(batch.join(""))) await once(stream, "drain");
  bytes += batchBytes;
  lines += batch.length;
  batch = [];
  batchBytes = 0;
};

while (bytes + batchBytes < targetBytes) {
  timestamp += 1 + Math.floor(random() * 40);
  const line = `${createRecord(timestamp)}\n`;
  batch.push(line);
  batchBytes += Buffer.byteLength(line);
  if (batch.length >= 1000) await flushBatch();
}
await flushBatch();
stream.end();
await once(stream, "finish");

const elapsedMs = performance.now() - startedAt;
console.log(
  `generate-log: wrote ${out}\n` +
    `  ${lines.toLocaleString("en-US")} lines · ${bytes.toLocaleString("en-US")} bytes ` +
    `(${(bytes / 1024 / 1024).toFixed(2)} MB) · seed ${seed} · ${Math.round(elapsedMs)}ms`,
);
