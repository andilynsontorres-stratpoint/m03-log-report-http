#!/usr/bin/env node
/**
 * Deliberately naive counterpart to src/cli.mjs: it reads the whole log into
 * memory before aggregating. Keep it around to reproduce the "what would have
 * broken if we had not streamed" experiment under a small heap cap.
 */
import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { parseArgs } from "node:util";

import { addMalformedLine, addRecord, createTotals, parseLine } from "../src/lib/report.mjs";

const { values } = parseArgs({
  options: {
    file: { type: "string", short: "f" },
  },
});

if (values.file === undefined) {
  console.error("Usage: node scripts/naive-readfile.mjs --file <path>");
  process.exit(2);
}

const file = resolve(process.cwd(), values.file);
const startedAt = performance.now();
const text = await readFile(file, "utf8");
const loadedAt = performance.now();
const totals = createTotals();

for (const line of text.split("\n")) {
  if (line === "") continue;
  const record = parseLine(line);
  if (record === null) addMalformedLine(totals);
  else addRecord(totals, record);
}

const usage = process.memoryUsage();
console.log(
  `naive readFile: ${totals.totalLines.toLocaleString("en-US")} lines, ` +
    `loaded in ${Math.round(loadedAt - startedAt)}ms, ` +
    `parsed in ${Math.round(performance.now() - loadedAt)}ms`,
);
console.log(
  `peak RSS at exit: ${(usage.rss / 1024 / 1024).toFixed(1)} MB · ` +
    `heap used: ${(usage.heapUsed / 1024 / 1024).toFixed(1)} MB`,
);
