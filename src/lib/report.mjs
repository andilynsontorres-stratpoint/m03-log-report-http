/**
 * Aggregation for access-log lines shaped like:
 *
 *   2026-12-01T08:00:00.100Z GET /tasks/7 200 12
 *
 * The module is pure: it holds the counters and the parsing rule, and knows
 * nothing about files, streams or stdout. That keeps the CLI testable with a
 * fixture and makes "did we stream it?" a property of the CLI, not the maths.
 */

export const LINE_PATTERN = /^(\d{4}-\d{2}-\d{2}T\S+) ([A-Z]+) (\S+) (\d{3}) (\d+)$/;

export function parseLine(line) {
  const match = LINE_PATTERN.exec(line);
  if (match === null) return null;
  const [, timestamp, method, path, status, durationMs] = match;
  return {
    timestamp,
    method,
    path,
    status: Number(status),
    durationMs: Number(durationMs),
  };
}

export function createTotals() {
  return {
    totalLines: 0,
    malformedLines: 0,
    statusCounts: new Map(),
    methodCounts: new Map(),
    pathCounts: new Map(),
    durationTotalMs: 0,
    durationMaxMs: 0,
    firstTimestamp: null,
    lastTimestamp: null,
  };
}

export function addRecord(totals, record) {
  totals.totalLines += 1;
  totals.statusCounts.set(record.status, (totals.statusCounts.get(record.status) ?? 0) + 1);
  totals.methodCounts.set(record.method, (totals.methodCounts.get(record.method) ?? 0) + 1);
  totals.pathCounts.set(record.path, (totals.pathCounts.get(record.path) ?? 0) + 1);
  totals.durationTotalMs += record.durationMs;
  totals.durationMaxMs = Math.max(totals.durationMaxMs, record.durationMs);
  if (totals.firstTimestamp === null || record.timestamp < totals.firstTimestamp) {
    totals.firstTimestamp = record.timestamp;
  }
  if (totals.lastTimestamp === null || record.timestamp > totals.lastTimestamp) {
    totals.lastTimestamp = record.timestamp;
  }
}

export function addMalformedLine(totals) {
  totals.totalLines += 1;
  totals.malformedLines += 1;
}

const toSortedObject = (map, compareKeys) =>
  Object.fromEntries([...map.entries()].sort(([a], [b]) => compareKeys(a, b)));

export function finalizeReport(totals, { file, bytes, durationMs, topN, memory }) {
  const validLines = totals.totalLines - totals.malformedLines;
  const statusByCode = toSortedObject(totals.statusCounts, (a, b) => a - b);
  const statusByClass = {};
  for (const [code, count] of Object.entries(statusByCode)) {
    const key = `${String(code)[0]}xx`;
    statusByClass[key] = (statusByClass[key] ?? 0) + count;
  }

  const topPaths = [...totals.pathCounts.entries()]
    .sort(([pathA, countA], [pathB, countB]) => countB - countA || pathA.localeCompare(pathB))
    .slice(0, topN)
    .map(([path, count]) => ({ path, count }));

  const seconds = durationMs / 1000;
  return {
    generatedAt: new Date().toISOString(),
    source: {
      file,
      bytes,
      lines: totals.totalLines,
      malformed: totals.malformedLines,
      valid: validLines,
    },
    timing: {
      durationMs: Math.round(durationMs),
      linesPerSecond: seconds > 0 ? Math.round(validLines / seconds) : 0,
    },
    methods: toSortedObject(totals.methodCounts, (a, b) => a.localeCompare(b)),
    status: {
      byCode: statusByCode,
      byClass: Object.fromEntries(
        Object.entries(statusByClass).sort(([a], [b]) => a.localeCompare(b)),
      ),
    },
    paths: {
      unique: totals.pathCounts.size,
      top: topPaths,
    },
    latencyMs: {
      total: totals.durationTotalMs,
      average: validLines > 0 ? Number((totals.durationTotalMs / validLines).toFixed(2)) : 0,
      max: totals.durationMaxMs,
    },
    timeRange: {
      from: totals.firstTimestamp,
      to: totals.lastTimestamp,
    },
    memory: {
      peakRssBytes: memory.peakRssBytes,
      peakHeapUsedBytes: memory.peakHeapUsedBytes,
    },
  };
}
