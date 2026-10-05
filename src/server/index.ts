// Local web server: static pages from web/, the JSON API from api.ts, and run
// media with HTTP Range support (video seeking). Binds to 127.0.0.1 only.
import fs from "node:fs";
import fsp from "node:fs/promises";
import http from "node:http";
import path from "node:path";
import { ZodError } from "zod";
import { REPO_ROOT } from "../util/env.js";
import * as api from "./api.js";

const WEB_DIR = path.join(REPO_ROOT, "web");
const TYPES: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".svg": "image/svg+xml",
  ".webp": "image/webp",
  ".mp4": "video/mp4",
  ".webm": "video/webm",
  ".mp3": "audio/mpeg",
  ".vtt": "text/vtt",
};

function sendJson(res: http.ServerResponse, status: number, data: unknown) {
  res.writeHead(status, { "Content-Type": "application/json", "Cache-Control": "no-store" });
  res.end(JSON.stringify(data));
}

async function readBody(req: http.IncomingMessage, limit = 30 * 1024 * 1024): Promise<unknown> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const c of req) {
    size += (c as Buffer).length;
    if (size > limit) throw new api.ApiError(413, "request body too large");
    chunks.push(c as Buffer);
  }
  const text = Buffer.concat(chunks).toString();
  return text ? JSON.parse(text) : {};
}

async function sendFile(req: http.IncomingMessage, res: http.ServerResponse, file: string) {
  const st = await fsp.stat(file).catch(() => null);
  if (!st?.isFile()) return sendJson(res, 404, { error: "not found" });
  const type = TYPES[path.extname(file).toLowerCase()] ?? "application/octet-stream";
  const range = req.headers.range?.match(/^bytes=(\d*)-(\d*)$/);
  if (range) {
    const start = range[1] ? Number(range[1]) : 0;
    const end = range[2] ? Math.min(Number(range[2]), st.size - 1) : st.size - 1;
    if (start > end || start >= st.size) {
      res.writeHead(416, { "Content-Range": `bytes */${st.size}` });
      return res.end();
    }
    res.writeHead(206, { "Content-Type": type, "Content-Range": `bytes ${start}-${end}/${st.size}`, "Accept-Ranges": "bytes", "Content-Length": end - start + 1, "Cache-Control": "no-store" });
    fs.createReadStream(file, { start, end }).pipe(res);
    return;
  }
  res.writeHead(200, { "Content-Type": type, "Content-Length": st.size, "Accept-Ranges": "bytes", "Cache-Control": "no-store" });
  fs.createReadStream(file).pipe(res);
}

export function checkRequest(req: { method?: string; headers: http.IncomingHttpHeaders }): { status: number; error: string } | null {
  const host = req.headers.host ?? "";
  if (!/^(127\.0\.0\.1|localhost)(:\d+)?$/.test(host)) return { status: 403, error: "forbidden host" };
  if (req.method !== "GET" && req.method !== "HEAD") {
    const origin = req.headers.origin;
    if (origin && origin !== `http://${host}`) return { status: 403, error: "forbidden origin" };
    if (!/^application\/json\b/.test(req.headers["content-type"] ?? "")) return { status: 415, error: "application/json required" };
  }
  return null;
}

type Handler = (m: RegExpMatchArray, req: http.IncomingMessage) => Promise<unknown>;
const routes: [string, RegExp, Handler][] = [
  ["GET", /^\/api\/runs$/, () => api.listRuns()],
  ["POST", /^\/api\/runs$/, async (_m, req) => api.createRun(await readBody(req))],
  ["GET", /^\/api\/runs\/([^/]+)$/, (m) => api.getRun(m[1])],
  ["GET", /^\/api\/runs\/([^/]+)\/log$/, (m) => api.getLog(m[1])],
  ["POST", /^\/api\/runs\/([^/]+)\/resume$/, (m) => api.resume(m[1])],
  ["GET", /^\/api\/runs\/([^/]+)\/review\/([a-z-]+)$/, (m) => api.getReview(m[1], m[2])],
  ["POST", /^\/api\/runs\/([^/]+)\/review\/([a-z-]+)\/approve$/, async (m, req) => api.approve(m[1], m[2], await readBody(req))],
  ["POST", /^\/api\/runs\/([^/]+)\/review\/([a-z-]+)\/edit$/, async (m, req) => api.edit(m[1], m[2], await readBody(req))],
  ["POST", /^\/api\/runs\/([^/]+)\/feedback$/, async (m, req) => api.feedback(m[1], await readBody(req))],
  ["POST", /^\/api\/runs\/([^/]+)\/assets$/, async (m, req) => api.uploadAsset(m[1], await readBody(req))],
  ["POST", /^\/api\/runs\/([^/]+)\/stop-deployment$/, (m) => api.stopDeployment(m[1])],
];

export function createServer() {
  return http.createServer(async (req, res) => {
    const url = new URL(req.url ?? "/", "http://localhost");
    // Only this machine's browser, on this site: a Host check stops DNS
    // rebinding, and POSTs need a same-origin JSON request, which other
    // websites cannot send without a CORS preflight that this server never allows.
    const reject = checkRequest(req);
    if (reject) return sendJson(res, reject.status, { error: reject.error });
    try {
      for (const [method, re, handler] of routes) {
        const m = url.pathname.match(re);
        if (m && req.method === method) return sendJson(res, 200, await handler(m, req));
      }
      const media = url.pathname.match(/^\/media\/([^/]+)\/(.+)$/);
      if (media && req.method === "GET") return await sendFile(req, res, api.mediaPath(media[1], decodeURIComponent(media[2])));
      if (url.pathname.startsWith("/api/")) return sendJson(res, 404, { error: "not found" });
      // Static pages.
      const rel = url.pathname === "/" ? "index.html" : decodeURIComponent(url.pathname.slice(1));
      const file = path.resolve(WEB_DIR, rel);
      if (!file.startsWith(WEB_DIR + path.sep)) return sendJson(res, 403, { error: "forbidden" });
      return await sendFile(req, res, file);
    } catch (e) {
      if (e instanceof api.ApiError) return sendJson(res, e.status, { error: e.message });
      if (e instanceof ZodError) return sendJson(res, 400, { error: e.issues.map((i) => `${i.path.join(".")}: ${i.message}`).join("; ") });
      if (e instanceof SyntaxError) return sendJson(res, 400, { error: "invalid JSON" });
      console.error(e);
      return sendJson(res, 500, { error: e instanceof Error ? e.message : String(e) });
    }
  });
}

export function serve(port = 4317) {
  const server = createServer();
  server.on("error", (e: NodeJS.ErrnoException) => {
    console.error(e.code === "EADDRINUSE" ? `Port ${port} is already in use (is another DemoPilot server running?)` : e);
    process.exit(1);
  });
  server.listen(port, "127.0.0.1", () => console.log(`DemoPilot is running at http://127.0.0.1:${port}/`));
  // Libraries used by the pipeline install their own signal handlers, which
  // otherwise keep the process alive after Ctrl-C or kill. A running pipeline
  // stops here; its state is saved per step and it can be resumed from the page.
  for (const sig of ["SIGINT", "SIGTERM"] as const) {
    process.on(sig, () => {
      console.log(`Received ${sig}, stopping.`);
      server.close();
      process.exit(0);
    });
  }
  return server;
}
