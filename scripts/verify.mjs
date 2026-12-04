#!/usr/bin/env node
/**
 * Proof, not inspection: node:assert only, no test framework.
 *
 * The CLI is exercised as a real child process (so exit codes and parseArgs
 * are covered).  */
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { mkdtemp, readFile, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";


const execFileAsync = promisify(execFile);
const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const FIXTURE = join(ROOT, "fixtures/sample.log");
const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

let passed = 0;
async function check(name, fn) {
  await fn();
  passed += 1;
  console.log(`✓ ${name}`);
}

async function runCli(args) {
  try {
    const { stdout, stderr } = await execFileAsync(process.execPath, [join(ROOT, "src/cli.mjs"), ...args], {
      cwd: ROOT,
    });
    return { code: 0, stdout, stderr };
  } catch (error) {
    return { code: error.code, stdout: error.stdout ?? "", stderr: error.stderr ?? "" };
  }
}

const work = await mkdtemp(join(tmpdir(), "m03-verify-"));

try {
  console.log("CLI — log-report");

  const reportPath = join(work, "report.json");
  const run = await runCli(["--file", "fixtures/sample.log", "--out", reportPath, "--top", "3"]);
  await check("exits 0 and prints a summary", () => {
    assert.equal(run.code, 0, run.stderr);
    assert.match(run.stdout, /12 lines \(11 valid, 1 malformed\)/);
    assert.match(run.stdout, /report\.json|m03-verify-[^/]+[\\/]report\.json/);
  });

  const report = JSON.parse(await readFile(reportPath, "utf8"));
  await check("counts the final newline-less line and skips the malformed one", async () => {
    assert.equal(report.source.lines, 12);
    assert.equal(report.source.malformed, 1);
    assert.equal(report.source.valid, 11);
    assert.equal(report.source.bytes, (await stat(FIXTURE)).size);
  });

  await check("aggregates methods, statuses and status classes", () => {
    assert.deepEqual(report.methods, { DELETE: 1, GET: 8, POST: 1, PUT: 1 });
    assert.deepEqual(report.status.byCode, {
      200: 4,
      201: 1,
      304: 1,
      400: 1,
      401: 1,
      404: 2,
      500: 1,
    });
    assert.deepEqual(report.status.byClass, { "2xx": 5, "3xx": 1, "4xx": 4, "5xx": 1 });
  });

  await check("strips CRLF and reports unique paths with a stable top-N order", () => {
    assert.equal(report.paths.unique, 7);
    assert.deepEqual(report.paths.top, [
      { path: "/tasks", count: 4 },
      { path: "/health", count: 2 },
      { path: "/tasks/3", count: 1 },
    ]);
    assert.ok(!report.paths.top.some((entry) => entry.path.includes("\r")));
  });

  await check("aggregates latency and the observed time range", () => {
    assert.equal(report.latencyMs.total, 46);
    assert.equal(report.latencyMs.max, 12);
    assert.equal(report.latencyMs.average, 4.18);
    assert.deepEqual(report.timeRange, {
      from: "2026-12-01T08:00:00.000Z",
      to: "2026-12-01T08:00:01.000Z",
    });
  });

  await check("--help exits 0 and documents usage", async () => {
    const help = await runCli(["--help"]);
    assert.equal(help.code, 0);
    assert.match(help.stdout, /Usage: node src\/cli\.mjs/);
  });

  await check("missing --file is a usage error (exit 2)", async () => {
    const result = await runCli([]);
    assert.equal(result.code, 2);
    assert.match(result.stderr, /--file is required/);
  });

  await check("unknown flag is a usage error (exit 2)", async () => {
    const result = await runCli(["--file", "fixtures/sample.log", "--nope"]);
    assert.equal(result.code, 2);
  });

  await check("bad --top is a usage error (exit 2)", async () => {
    const result = await runCli(["--file", "fixtures/sample.log", "--top", "0"]);
    assert.equal(result.code, 2);
    assert.match(result.stderr, /--top must be an integer/);
  });

  await check("missing file is a runtime error (exit 1), not a crash", async () => {
    const result = await runCli(["--file", "fixtures/does-not-exist.log"]);
    assert.equal(result.code, 1);
    assert.match(result.stderr, /cannot read .*ENOENT/);
  });

  await rm(work, { recursive: true, force: true });
  console.log(`\nAll ${passed} CLI self-checks passed.`);
} catch (error) {
  await rm(work, { recursive: true, force: true });
  console.error(`\n✗ verification failed after ${passed} passing checks`);
  throw error;
}
