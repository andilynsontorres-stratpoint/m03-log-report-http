#!/usr/bin/env node
import { createReadStream } from "node:fs";
import { mkdir, stat, writeFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { performance } from "node:perf_hooks";
import { pipeline } from "node:stream/promises";
import { parseArgs } from "node:util";

import { createLineSplitter } from "./lib/line-stream.mjs";
import {
  addMalformedLine,
  addRecord,
  createTotals,
  finalizeReport,
  parseLine,
} from "./lib/report.mjs";

const USAGE = `Usage: node src/cli.mjs --file <path> [--out <path>] [--top <n>]

Streams a newline-delimited access log and writes an aggregated JSON report.

Options:
  -f, --file <path>   log file to read (required)
  -o, --out <path>    where to write the JSON report (default: report.json)
  -t, --top <n>       how many paths to keep in the report (default: 10)
  -h, --help          show this message

Exit codes: 0 success · 1 runtime failure · 2 usage error`;

class UsageError extends Error {}

function parseCommandLine(argv) {
  let values;
  try {
    ({ values } = parseArgs({
      args: argv,
      allowPositionals: false,
      options: {
        file: { type: "string", short: "f" },
        out: { type: "string", short: "o", default: "report.json" },
        top: { type: "string", short: "t", default: "10" },
        help: { type: "boolean", short: "h", default: false },
      },
    }));
  } catch (error) {
    throw new UsageError(error.message);
  }

  if (values.help) return { help: true };
  if (values.file === undefined) throw new UsageError("--file is required");

  const top = Number(values.top);
  if (!Number.isInteger(top) || top < 1 || top > 1000) {
    throw new UsageError(`--top must be an integer between 1 and 1000, got "${values.top}"`);
  }

  return {
    help: false,
    file: resolve(process.cwd(), values.file),
    out: resolve(process.cwd(), values.out),
    top,
  };
}

const formatBytes = (bytes) => `${(bytes / 1024 / 1024).toFixed(1)} MB`;
const formatCount = (count) => count.toLocaleString("en-US");

async function readLog({ file, top }) {
  let size;
  try {
    ({ size } = await stat(file));
  } catch (error) {
    throw new Error(`cannot read "${file}": ${error.code ?? error.message}`);
  }

  const totals = createTotals();
  let peakRssBytes = 0;
  let peakHeapUsedBytes = 0;
  const sampleMemory = () => {
    const usage = process.memoryUsage();
    peakRssBytes = Math.max(peakRssBytes, usage.rss);
    peakHeapUsedBytes = Math.max(peakHeapUsedBytes, usage.heapUsed);
  };
  sampleMemory();
  const sampler = setInterval(sampleMemory, 25);
  sampler.unref();

  const startedAt = performance.now();
  try {
    await pipeline(
      createReadStream(file, { highWaterMark: 64 * 1024 }),
      createLineSplitter(),
      async function consume(lines) {
        for await (const line of lines) {
          const record = parseLine(line);
          if (record === null) addMalformedLine(totals);
          else addRecord(totals, record);
        }
      },
    );
  } finally {
    clearInterval(sampler);
    sampleMemory();
  }
  const durationMs = performance.now() - startedAt;

  return { totals, durationMs, size, peakRssBytes, peakHeapUsedBytes };
}

function printSummary(report, out) {
  const { source, timing, status, methods, paths, latencyMs } = report;
  console.log(`log-report — ${source.file}`);
  console.log(
    `  ${formatCount(source.lines)} lines (${formatCount(source.valid)} valid, ` +
      `${formatCount(source.malformed)} malformed) in ${(timing.durationMs / 1000).toFixed(2)}s ` +
      `· ${formatCount(timing.linesPerSecond)} lines/s · ${formatBytes(source.bytes)} read`,
  );
  console.log(
    `  status  ${Object.entries(status.byCode)
      .map(([code, count]) => `${code}×${formatCount(count)}`)
      .join("  ")}`,
  );
  console.log(
    `  methods ${Object.entries(methods)
      .map(([method, count]) => `${method}×${formatCount(count)}`)
      .join("  ")}`,
  );
  console.log("  top paths");
  for (const { path, count } of paths.top) {
    console.log(`    ${path.padEnd(20)} ${formatCount(count)}`);
  }
  console.log(`  latency avg ${latencyMs.average}ms · max ${latencyMs.max}ms`);
  console.log(`  peak RSS ${formatBytes(report.memory.peakRssBytes)} · written ${out}`);
}

async function main() {
  const options = parseCommandLine(process.argv.slice(2));
  if (options.help) {
    console.log(USAGE);
    return;
  }

  const { totals, durationMs, size, peakRssBytes, peakHeapUsedBytes } = await readLog(options);
  const report = finalizeReport(totals, {
    file: options.file,
    bytes: size,
    durationMs,
    topN: options.top,
    memory: { peakRssBytes, peakHeapUsedBytes },
  });

  await mkdir(dirname(options.out), { recursive: true });
  await writeFile(options.out, `${JSON.stringify(report, null, 2)}\n`, "utf8");
  printSummary(report, options.out);
}

try {
  await main();
} catch (error) {
  if (error instanceof UsageError) {
    console.error(`log-report: ${error.message}`);
    console.error(USAGE);
    process.exit(2);
  }
  console.error(`log-report: ${error.message}`);
  process.exit(1);
}
