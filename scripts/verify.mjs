#!/usr/bin/env node
/**
 * Proof, not inspection: node:assert only, no test framework.
 *
 * CLI is exercised as a real child process. Server is exercised through a
 * real http.Server on an ephemeral port, hit with the global fetch.
 */
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { mkdtemp, readFile, rm, stat } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";

import { createHandler } from "../src/handler.mjs";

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
    const { stdout, stderr } = await execFileAsync(process.execPath, [join(ROOT, "src/cli.mjs"), ...args], { cwd: ROOT });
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
    assert.deepEqual(report.status.byCode, { 200: 4, 201: 1, 304: 1, 400: 1, 401: 1, 404: 2, 500: 1 });
    assert.deepEqual(report.status.byClass, { "2xx": 5, "3xx": 1, "4xx": 4, "5xx": 1 });
  });

  await check("strips CRLF and reports unique paths with a stable top-N order", () => {
    assert.equal(report.paths.unique, 7);
    assert.deepEqual(report.paths.top, [
      { path: "/tasks", count: 4 },
      { path: "/health", count: 2 },
      { path: "/tasks/3", count: 1 },
    ]);
  });

  await check("aggregates latency and the observed time range", () => {
    assert.equal(report.latencyMs.total, 46);
    assert.equal(report.latencyMs.max, 12);
    assert.equal(report.latencyMs.average, 4.18);
    assert.deepEqual(report.timeRange, { from: "2026-12-01T08:00:00.000Z", to: "2026-12-01T08:00:01.000Z" });
  });

  await check("--help exits 0 and documents usage", async () => { const help = await runCli(["--help"]); assert.equal(help.code, 0); assert.match(help.stdout, /Usage: node src\/cli\.mjs/); });
  await check("missing --file is a usage error (exit 2)", async () => { const r = await runCli([]); assert.equal(r.code, 2); assert.match(r.stderr, /--file is required/); });
  await check("unknown flag is a usage error (exit 2)", async () => { const r = await runCli(["--file", "fixtures/sample.log", "--nope"]); assert.equal(r.code, 2); });
  await check("bad --top is a usage error (exit 2)", async () => { const r = await runCli(["--file", "fixtures/sample.log", "--top", "0"]); assert.equal(r.code, 2); });
  await check("missing file is a runtime error (exit 1), not a crash", async () => { const r = await runCli(["--file", "fixtures/does-not-exist.log"]); assert.equal(r.code, 1); assert.match(r.stderr, /cannot read .*ENOENT/); });

  console.log("\nHTTP — bare node:http server");
  const server = createServer(createHandler());
  server.requestTimeout = 10_000; server.headersTimeout = 12_000;
  await new Promise((done) => server.listen(0, "127.0.0.1", done));
  const base = `http://127.0.0.1:${server.address().port}`;
  const request = async (path, init) => { const res = await fetch(`${base}${path}`, init); const text = await res.text(); return { status: res.status, headers: res.headers, body: text === "" ? null : JSON.parse(text) }; };

  try {
    await check("GET /health returns 200 JSON with a generated request id", async () => { const r = await request("/health"); assert.equal(r.status, 200); assert.match(r.headers.get("content-type"), /^application\/json/); assert.equal(r.headers.get("cache-control"), "no-store"); assert.match(r.headers.get("x-request-id"), UUID_PATTERN); assert.equal(r.body.status, "ok"); });
    await check("GET /tasks starts with the two seeded tasks", async () => { const r = await request("/tasks"); assert.equal(r.status, 200); assert.equal(r.body.count, 2); assert.equal(r.body.data.length, 2); });
    await check("POST /tasks creates a task, trims the title and ignores extra fields", async () => { const r = await request("/tasks", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ title: "  Ship M03  ", done: true, id: "hijack" }) }); assert.equal(r.status, 201); assert.match(r.body.data.id, UUID_PATTERN); assert.equal(r.body.data.title, "Ship M03"); assert.equal(r.body.data.done, false); });
    await check("GET /tasks reflects the created task", async () => { const r = await request("/tasks"); assert.equal(r.body.count, 3); });
    await check("a safe inbound x-request-id is echoed", async () => { const r = await request("/health", { headers: { "x-request-id": "smoke-test-1" } }); assert.equal(r.headers.get("x-request-id"), "smoke-test-1"); });
    await check("an unsafe inbound x-request-id is replaced", async () => { const r = await request("/health", { headers: { "x-request-id": "bad id with spaces" } }); assert.notEqual(r.headers.get("x-request-id"), "bad id with spaces"); assert.match(r.headers.get("x-request-id"), UUID_PATTERN); });
    await check("unknown path is 404 with the one error shape", async () => { const r = await request("/nope"); assert.equal(r.status, 404); assert.deepEqual(Object.keys(r.body), ["error"]); assert.deepEqual(Object.keys(r.body.error).sort(), ["code", "message"]); assert.equal(r.body.error.code, "NOT_FOUND"); });
    await check("wrong method is 405 with an Allow header", async () => { const r = await request("/health", { method: "POST" }); assert.equal(r.status, 405); assert.equal(r.headers.get("allow"), "GET"); assert.equal(r.body.error.code, "METHOD_NOT_ALLOWED"); });
    await check("invalid JSON is 400 BAD_JSON", async () => { const r = await request("/tasks", { method: "POST", headers: { "content-type": "application/json" }, body: "{" }); assert.equal(r.status, 400); assert.equal(r.body.error.code, "BAD_JSON"); });
    await check("a JSON array is rejected as a body (400 BAD_JSON)", async () => { const r = await request("/tasks", { method: "POST", headers: { "content-type": "application/json" }, body: "[]" }); assert.equal(r.status, 400); assert.equal(r.body.error.code, "BAD_JSON"); });
    await check("an empty body is 400 BAD_JSON", async () => { const r = await request("/tasks", { method: "POST", headers: { "content-type": "application/json" } }); assert.equal(r.status, 400); assert.equal(r.body.error.code, "BAD_JSON"); });
    await check("a non-JSON content type is 415", async () => { const r = await request("/tasks", { method: "POST", headers: { "content-type": "text/plain" }, body: "title=hi" }); assert.equal(r.status, 415); assert.equal(r.body.error.code, "UNSUPPORTED_MEDIA_TYPE"); });
    await check("an oversize body is 413 and the connection still answers", async () => { const r = await request("/tasks", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ title: "x".repeat(20 * 1024) }) }); assert.equal(r.status, 413); assert.equal(r.body.error.code, "BODY_TOO_LARGE"); });
    await check("a missing title is a 400 validation error", async () => { const r = await request("/tasks", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ done: true }) }); assert.equal(r.status, 400); assert.equal(r.body.error.code, "VALIDATION_ERROR"); });
    await check("a 121-character title is a 400 validation error", async () => { const r = await request("/tasks", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ title: "y".repeat(121) }) }); assert.equal(r.status, 400); assert.equal(r.body.error.code, "VALIDATION_ERROR"); });
    await check("a trailing slash still routes (/tasks/)", async () => { const r = await request("/tasks/"); assert.equal(r.status, 200); assert.equal(r.body.count, 3); });
  } finally {
    await new Promise((done) => server.close(done));
  }

  await rm(work, { recursive: true, force: true });
  console.log(`\nAll ${passed} M03 self-checks passed.`);
} catch (error) {
  await rm(work, { recursive: true, force: true });
  console.error(`\n✗ verification failed after ${passed} passing checks`);
  throw error;
}
