import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { readFile, stat } from "node:fs/promises";
import { extname, join, normalize, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { prepareFromUnknown } from "./prepare.js";

const publicDir = join(fileURLToPath(new URL(".", import.meta.url)), "..", "..", "public");

const mime: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
};

export const MAX_BODY_BYTES = 16384;
export const API_RATE_LIMIT = 60;
export const STATIC_RATE_LIMIT = 300;
const RATE_WINDOW_MS = 60_000;

const SECURITY_HEADERS: Record<string, string> = {
  "content-security-policy":
    "default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' data:; base-uri 'none'; frame-ancestors 'none'; form-action 'self'",
  "x-content-type-options": "nosniff",
  "x-frame-options": "DENY",
  "referrer-policy": "no-referrer",
  "cache-control": "no-store",
  "cross-origin-resource-policy": "same-origin",
};

/** Fixed window limiter keyed by remote address. Local server only. */
export class RateLimiter {
  private hits = new Map<string, { count: number; resetAt: number }>();
  constructor(
    private limit: number,
    private windowMs: number = RATE_WINDOW_MS,
  ) {}
  allow(key: string, now: number = Date.now()): boolean {
    const entry = this.hits.get(key);
    if (!entry || now >= entry.resetAt) {
      this.hits.set(key, { count: 1, resetAt: now + this.windowMs });
      if (this.hits.size > 4096) {
        for (const [k, v] of this.hits) if (now >= v.resetAt) this.hits.delete(k);
      }
      return true;
    }
    entry.count += 1;
    return entry.count <= this.limit;
  }
}

function sendJson(res: ServerResponse, status: number, body: unknown, extra: Record<string, string> = {}): void {
  res.writeHead(status, { ...SECURITY_HEADERS, "content-type": "application/json", ...extra });
  res.end(JSON.stringify(body));
}

function isJsonContentType(value: string | undefined): boolean {
  if (!value) return false;
  const mediaType = value.split(";")[0].trim().toLowerCase();
  return mediaType === "application/json";
}

/**
 * Validation messages from prepare are written for callers. Anything else,
 * including filesystem errors that carry absolute paths, stays server side.
 */
const CALLER_ERROR = /^(A deduction|All four|Amount|Deadline refund|Deduction|Deposit|Dispute|Funding|Invalid XLM|Lease end|Maximum deduction|Rent|Request body|Sequence|Stroops|Unknown field|agreementId|kind must|monthIndex|[a-zA-Z]+PublicKey is not a valid Stellar public key|[a-zA-Z]+ must be a non-empty string)/;

export function createKostBondServer(): Server {
  const apiLimiter = new RateLimiter(API_RATE_LIMIT);
  const staticLimiter = new RateLimiter(STATIC_RATE_LIMIT);
  const server = createServer(async (req: IncomingMessage, res: ServerResponse) => {
    const remote = req.socket.remoteAddress ?? "unknown";
    try {
      const pathname = new URL(req.url ?? "/", "http://localhost").pathname;
      if (pathname === "/api/prepare") {
        if (req.method !== "POST") {
          sendJson(res, 405, { error: "Method not allowed" }, { allow: "POST" });
          return;
        }
        if (!apiLimiter.allow(remote)) {
          sendJson(res, 429, { error: "Too many requests" }, { "retry-after": "60" });
          req.destroy();
          return;
        }
        if (!isJsonContentType(req.headers["content-type"])) {
          sendJson(res, 415, { error: "Content type must be application/json" });
          req.destroy();
          return;
        }
        const declared = Number(req.headers["content-length"] ?? 0);
        if (Number.isFinite(declared) && declared > MAX_BODY_BYTES) {
          sendJson(res, 413, { error: "Request body is too large" });
          req.destroy();
          return;
        }
        const chunks: Buffer[] = [];
        let total = 0;
        for await (const chunk of req) {
          total += (chunk as Buffer).length;
          if (total > MAX_BODY_BYTES) {
            sendJson(res, 413, { error: "Request body is too large" });
            req.destroy();
            return;
          }
          chunks.push(chunk as Buffer);
        }
        let parsed: unknown;
        try {
          parsed = JSON.parse(Buffer.concat(chunks).toString("utf8"));
        } catch {
          sendJson(res, 400, { error: "Request body must be valid JSON" });
          return;
        }
        sendJson(res, 200, prepareFromUnknown(parsed));
        return;
      }
      if (req.method !== "GET" && req.method !== "HEAD") {
        sendJson(res, 405, { error: "Method not allowed" }, { allow: "GET, HEAD" });
        return;
      }
      if (!staticLimiter.allow(remote)) {
        sendJson(res, 429, { error: "Too many requests" }, { "retry-after": "60" });
        return;
      }
      let decoded: string;
      try {
        decoded = pathname === "/" ? "/index.html" : decodeURIComponent(pathname);
      } catch {
        sendJson(res, 400, { error: "Malformed path" });
        return;
      }
      if (decoded.includes("\0")) {
        sendJson(res, 400, { error: "Malformed path" });
        return;
      }
      const filePath = normalize(join(publicDir, decoded));
      if (filePath !== publicDir && !filePath.startsWith(publicDir + sep)) {
        sendJson(res, 403, { error: "Forbidden" });
        return;
      }
      let data: Buffer;
      try {
        const info = await stat(filePath);
        if (!info.isFile()) throw new Error("not a file");
        data = await readFile(filePath);
      } catch {
        sendJson(res, 404, { error: "Not found" });
        return;
      }
      res.writeHead(200, {
        ...SECURITY_HEADERS,
        "content-type": mime[extname(filePath)] ?? "application/octet-stream",
        "content-length": String(data.length),
      });
      res.end(req.method === "HEAD" ? undefined : data);
    } catch (error) {
      const message = error instanceof Error ? error.message : "";
      if (CALLER_ERROR.test(message) && message.length <= 300 && !message.includes("/")) {
        sendJson(res, 400, { error: message });
      } else {
        console.error("request failed", error instanceof Error ? error.name : "unknown");
        sendJson(res, 400, { error: "Request could not be prepared" });
      }
    }
  });
  server.headersTimeout = 10_000;
  server.requestTimeout = 15_000;
  server.keepAliveTimeout = 5_000;
  server.maxRequestsPerSocket = 100;
  return server;
}

const isMain = process.argv[1] !== undefined && resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  const port = Number(process.env.PORT ?? 4173);
  const host = process.env.HOST ?? "127.0.0.1";
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    console.error("PORT must be an integer between 1 and 65535");
    process.exit(1);
  }
  createKostBondServer().listen(port, host, () => {
    console.log(`KostBond local server listening on http://${host}:${port}`);
    console.log("Unsigned transaction preparation only. No signing, no submission.");
  });
}
