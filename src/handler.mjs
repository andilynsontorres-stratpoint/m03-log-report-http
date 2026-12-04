/**
 * Framework-free request handling.
 *
 * Everything a framework would normally give you is here by hand, on purpose:
 * routing, method matching, body reading, size limits, content-type checks,
 * JSON errors, status codes and a request id.
 */
import { randomUUID } from "node:crypto";

import { createTaskStore, seedTasks } from "./store.mjs";

const MAX_BODY_BYTES = 16 * 1024;
const MAX_TITLE_LENGTH = 120;
const REQUEST_ID_PATTERN = /^[A-Za-z0-9._-]{1,64}$/;

class HttpError extends Error {
  constructor(status, code, message) {
    super(message);
    this.name = "HttpError";
    this.status = status;
    this.code = code;
  }
}

function sendJson(res, status, body) {
  const payload = JSON.stringify(body);
  res.statusCode = status;
  res.setHeader("content-type", "application/json; charset=utf-8");
  res.setHeader("content-length", Buffer.byteLength(payload));
  res.end(payload);
}

function resolveRequestId(req) {
  const inbound = req.headers["x-request-id"];
  return typeof inbound === "string" && REQUEST_ID_PATTERN.test(inbound) ? inbound : randomUUID();
}

function normalizePath(pathname) {
  return pathname.length > 1 && pathname.endsWith("/") ? pathname.slice(0, -1) : pathname;
}

async function readJsonObject(req) {
  const contentType = String(req.headers["content-type"] ?? "").toLowerCase();
  if (!contentType.startsWith("application/json")) {
    throw new HttpError(415, "UNSUPPORTED_MEDIA_TYPE", "Content-Type must be application/json");
  }

  const chunks = [];
  let bytes = 0;
  let oversize = false;
  for await (const chunk of req) {
    bytes += chunk.length;
    if (bytes > MAX_BODY_BYTES) {
      // Keep draining so the client can finish writing, but stop storing:
      // memory stays bounded even when the payload is not.
      oversize = true;
      continue;
    }
    chunks.push(chunk);
  }

  if (oversize) {
    throw new HttpError(413, "BODY_TOO_LARGE", `Request body exceeds ${MAX_BODY_BYTES} bytes`);
  }
  if (bytes === 0) {
    throw new HttpError(400, "BAD_JSON", "Request body is empty");
  }

  let parsed;
  try {
    parsed = JSON.parse(Buffer.concat(chunks).toString("utf8"));
  } catch {
    throw new HttpError(400, "BAD_JSON", "Request body is not valid JSON");
  }
  if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new HttpError(400, "BAD_JSON", "Request body must be a JSON object");
  }
  return parsed;
}

const ROUTES = [
  {
    method: "GET",
    path: "/health",
    handle: () => ({
      status: 200,
      body: {
        status: "ok",
        service: "m03-task-server",
        uptimeSeconds: Math.round(process.uptime()),
        timestamp: new Date().toISOString(),
      },
    }),
  },
  {
    method: "GET",
    path: "/tasks",
    handle: ({ store }) => ({
      status: 200,
      body: { data: store.list(), count: store.size() },
    }),
  },
  {
    method: "POST",
    path: "/tasks",
    handle: async ({ req, store }) => {
      const body = await readJsonObject(req);
      if (typeof body.title !== "string") {
        throw new HttpError(400, "VALIDATION_ERROR", "title is required and must be a string");
      }
      const title = body.title.trim();
      if (title.length === 0 || title.length > MAX_TITLE_LENGTH) {
        throw new HttpError(
          400,
          "VALIDATION_ERROR",
          `title must be between 1 and ${MAX_TITLE_LENGTH} characters`,
        );
      }
      return { status: 201, body: { data: store.create({ title }) } };
    },
  },
];

export function createHandler({ store = createTaskStore(seedTasks()) } = {}) {
  return async function handler(req, res) {
    const requestId = resolveRequestId(req);
    res.setHeader("x-request-id", requestId);
    res.setHeader("cache-control", "no-store");

    try {
      const { pathname } = new URL(req.url ?? "/", "http://localhost");
      const path = normalizePath(pathname);
      const route = ROUTES.find((candidate) => candidate.path === path && candidate.method === req.method);

      if (route === undefined) {
        const allowed = [...new Set(ROUTES.filter((candidate) => candidate.path === path).map((candidate) => candidate.method))];
        req.resume();
        if (allowed.length > 0) {
          res.setHeader("allow", allowed.join(", "));
          throw new HttpError(405, "METHOD_NOT_ALLOWED", `${req.method} is not allowed on ${path}`);
        }
        throw new HttpError(404, "NOT_FOUND", `No route for ${req.method} ${path}`);
      }

      const { status, body, headers = {} } = await route.handle({ req, store });
      for (const [name, value] of Object.entries(headers)) res.setHeader(name, value);
      sendJson(res, status, body);
    } catch (error) {
      if (res.headersSent) {
        res.destroy();
        return;
      }
      const known = error instanceof HttpError;
      if (!known) {
        // No stack goes to the client; the server log keeps the cause.
        console.error(`[error] ${requestId} ${error.stack ?? error.message}`);
      }
      sendJson(res, known ? error.status : 500, {
        error: {
          code: known ? error.code : "INTERNAL_ERROR",
          message: known ? error.message : "Internal server error",
        },
      });
    }
  };
}

export { MAX_BODY_BYTES };
