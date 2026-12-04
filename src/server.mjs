#!/usr/bin/env node
import { createServer } from "node:http";

import { createLogger, loadConfig } from "./config.mjs";
import { createHandler } from "./handler.mjs";

let config;
try {
  config = loadConfig();
} catch (error) {
  // Fail fast: never start with a half-valid configuration.
  console.error(error.message);
  process.exit(1);
}

const log = createLogger(config.logLevel);
const server = createServer(createHandler());

// Bounded waits so a slow or silent client cannot hold a socket forever.
server.requestTimeout = 10_000;
server.headersTimeout = 12_000;

let shuttingDown = false;
function shutdown(signal) {
  if (shuttingDown) return;
  shuttingDown = true;
  log("info", `${signal} received — closing listener`);

  const forced = setTimeout(() => {
    log("error", "forced shutdown after 5s");
    process.exit(1);
  }, 5_000);
  forced.unref();

  server.close((error) => {
    if (error) {
      log("error", `close failed: ${error.message}`);
      process.exit(1);
    }
    log("info", "server closed");
    process.exit(0);
  });
  server.closeIdleConnections();
}

process.on("SIGINT", () => shutdown("SIGINT"));
process.on("SIGTERM", () => shutdown("SIGTERM"));

server.on("error", (error) => {
  log("error", `server error: ${error.message}`);
  process.exit(1);
});

server.listen(config.port, () => {
  const address = server.address();
  const port = typeof address === "object" && address !== null ? address.port : config.port;
  log("info", `listening on http://127.0.0.1:${port} (LOG_LEVEL=${config.logLevel})`);
});
