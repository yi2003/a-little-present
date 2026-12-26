"use strict";

/**
 * A Little Present — digital care package server.
 *
 * Zero-dependency Node server that:
 *   - serves the static site (/, /p/:id, /assets/*, /uploads/*)
 *   - POST /api/packages        -> create a package, returns { id, url }
 *   - GET  /api/packages/:id    -> fetch a package
 *   - POST /api/packages/:id/opened -> mark a package as opened
 *   - POST /api/upload          -> save an uploaded file (JSON base64 body)
 *
 * Packages and uploads live under ./data (git-ignored).
 */

const http = require("http");
const fs = require("fs");
const path = require("path");
const crypto = require("crypto");

const PORT = Number(process.env.PORT || 3010);
const ROOT = __dirname;
const PUBLIC_DIR = path.join(ROOT, "public");
const DATA_DIR = path.join(ROOT, "data");
const PACKAGES_DIR = path.join(DATA_DIR, "packages");
const UPLOADS_DIR = path.join(DATA_DIR, "uploads");

const MIME = {
  ".html": "text/html; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".webp": "image/webp",
  ".gif": "image/gif",
  ".ico": "image/x-icon",
  ".json": "application/json; charset=utf-8",
  ".webm": "audio/webm",
  ".ogg": "audio/ogg",
  ".mp3": "audio/mpeg",
  ".mp4": "video/mp4",
  ".m4a": "audio/mp4",
  ".wav": "audio/wav",
  ".woff2": "font/woff2",
  ".txt": "text/plain; charset=utf-8"
};

const MAX_BODY_BYTES = 28 * 1024 * 1024; // 28MB — covers 5MB photos + voice memos

function ensureDirs() {
  try {
    [PACKAGES_DIR, UPLOADS_DIR].forEach((dir) => {
      if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
    });
  } catch (err) {
    // Read-only filesystem (e.g. serverless hosts): the site still serves;
    // share links are self-contained, so no stored packages are needed.
  }
}

function newId(len) {
  // URL-safe-ish base36 id, e.g. "k3f9x2a"
  const alphabet = "abcdefghijklmnopqrstuvwxyz0123456789";
  const bytes = crypto.randomBytes(len);
  let out = "";
  for (let i = 0; i < len; i++) out += alphabet[bytes[i] % alphabet.length];
  return out;
}

function sendJson(res, status, obj) {
  const body = JSON.stringify(obj);
  res.writeHead(status, {
    "Content-Type": "application/json; charset=utf-8",
    "Content-Length": Buffer.byteLength(body),
    "Cache-Control": "no-store"
  });
  res.end(body);
}

function sendError(res, status, message) {
  sendJson(res, status, { error: message });
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    req.on("data", (c) => {
      size += c.length;
      if (size > MAX_BODY_BYTES) {
        reject(new Error("Payload too large"));
        req.destroy();
        return;
      }
      chunks.push(c);
    });
    req.on("end", () => {
      try {
        resolve(Buffer.concat(chunks));
      } catch (err) {
        reject(err);
      }
    });
    req.on("error", reject);
  });
}

function parseJsonBody(buffer) {
  try {
    return JSON.parse(buffer.toString("utf8"));
  } catch (err) {
    throw new Error("Invalid JSON body");
  }
}

/** Basic shape validation for a package, then persist it. */
function sanitizePackage(body) {
  const title = String(body.title || "").trim().slice(0, 60) || "cutie";
  const from = String(body.from || "").trim().slice(0, 40) || "bestie";
  const message = String(body.message || "").slice(0, 2000);
  const items = Array.isArray(body.items) ? body.items.slice(0, 40) : [];

  const allowedTypes = new Set([
    "note", "photo", "song", "video", "gift", "voice",
    "drawing", "map", "coupon", "news"
  ]);

  const clean = [];
  for (const it of items) {
    if (!it || typeof it !== "object") continue;
    const type = String(it.type || "");
    if (!allowedTypes.has(type)) continue;
    const item = { type };
    if (it.text != null) item.text = String(it.text).slice(0, 4000);
    if (it.caption != null) item.caption = String(it.caption).slice(0, 500);
    if (it.note != null) item.note = String(it.note).slice(0, 1000);
    if (it.title != null) item.title = String(it.title).slice(0, 500);
    if (it.url != null) item.url = String(it.url).slice(0, 2000);
    let fileUrl = it.fileUrl || it.file_url;
    if (typeof fileUrl === "string" && /^\/uploads\/[A-Za-z0-9._-]+$/.test(fileUrl)) {
      item.fileUrl = fileUrl;
    }
    clean.push(item);
  }

  if (clean.length === 0) throw new Error("Add at least one item before generating a link.");

  const pkg = {
    id: newId(8),
    title,
    from,
    message,
    items: clean,
    anonymous: !!body.anonymous,
    createdAt: new Date().toISOString(),
    openedAt: null
  };
  return pkg;
}

function savePackage(pkg) {
  ensureDirs();
  const file = path.join(PACKAGES_DIR, pkg.id + ".json");
  fs.writeFileSync(file, JSON.stringify(pkg));
}

function loadPackage(id) {
  const file = path.join(PACKAGES_DIR, id + ".json");
  if (!/^[A-Za-z0-9_-]+$/.test(id) || !fs.existsSync(file)) return null;
  try {
    return JSON.parse(fs.readFileSync(file, "utf8"));
  } catch (err) {
    return null;
  }
}

function handleUpload(body) {
  ensureDirs();
  const filename = String(body.filename || "file").replace(/[^A-Za-z0-9._-]/g, "_");
  const data = String(body.data || "");
  if (!data) throw new Error("Missing file data");
  const base64 = data.indexOf(",") !== -1 ? data.slice(data.indexOf(",") + 1) : data;
  const buf = Buffer.from(base64, "base64");
  if (!buf.length) throw new Error("Empty file");
  if (buf.length > 24 * 1024 * 1024) throw new Error("File too large");

  let ext = path.extname(filename).toLowerCase();
  if (!ext || ext === ".") ext = ".bin";
  if (!MIME[ext]) ext = ".bin";
  const name = newId(12) + ext;
  fs.writeFileSync(path.join(UPLOADS_DIR, name), buf);
  return { fileUrl: "/uploads/" + name };
}

function serveFile(res, filePath, status) {
  fs.readFile(filePath, (err, data) => {
    if (err) {
      res.writeHead(404, { "Content-Type": "text/plain; charset=utf-8" });
      res.end("Not found");
      return;
    }
    const ext = path.extname(filePath).toLowerCase();
    res.writeHead(status || 200, {
      "Content-Type": MIME[ext] || "application/octet-stream",
      "Content-Length": data.length
    });
    res.end(data);
  });
}

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, "http://localhost:" + PORT);
  const pathname = decodeURIComponent(url.pathname);
  const method = req.method;

  // ---- API ----
  if (pathname === "/api/packages" && method === "POST") {
    try {
      const body = parseJsonBody(await readBody(req));
      const pkg = sanitizePackage(body);
      savePackage(pkg);
      sendJson(res, 200, {
        id: pkg.id,
        url: "/p/" + pkg.id,
        title: pkg.title,
        from: pkg.from
      });
    } catch (err) {
      sendError(res, 400, err.message || "Could not create package");
    }
    return;
  }

  let m = pathname.match(/^\/api\/packages\/([A-Za-z0-9_-]+)$/);
  if (m && method === "GET") {
    const pkg = loadPackage(m[1]);
    if (!pkg) return sendError(res, 404, "Package not found");
    return sendJson(res, 200, pkg);
  }

  m = pathname.match(/^\/api\/packages\/([A-Za-z0-9_-]+)\/opened$/);
  if (m && method === "POST") {
    const pkg = loadPackage(m[1]);
    if (!pkg) return sendError(res, 404, "Package not found");
    if (!pkg.openedAt) {
      pkg.openedAt = new Date().toISOString();
      savePackage(pkg);
    }
    return sendJson(res, 200, { ok: true, openedAt: pkg.openedAt });
  }

  if (pathname === "/api/upload" && method === "POST") {
    try {
      const body = parseJsonBody(await readBody(req));
      const result = handleUpload(body);
      sendJson(res, 200, result);
    } catch (err) {
      sendError(res, 400, err.message || "Upload failed");
    }
    return;
  }

  // ---- Static ----
  if (method !== "GET" && method !== "HEAD") {
    return sendError(res, 405, "Method not allowed");
  }

  // SPA route: any /p/:id path serves the app shell; the client renders the recipient view.
  if (pathname === "/" ) {
    return serveFile(res, path.join(PUBLIC_DIR, "index.html"));
  }
  if (/^\/p\/[A-Za-z0-9_-]+$/.test(pathname)) {
    return serveFile(res, path.join(PUBLIC_DIR, "index.html"));
  }
  if (pathname.startsWith("/uploads/")) {
    const name = path.basename(pathname);
    return serveFile(res, path.join(UPLOADS_DIR, name));
  }
  if (pathname.startsWith("/api/")) {
    return sendError(res, 404, "Not found");
  }

  // Generic static file from the public dir (styles.css, app.js, assets/…)
  const safe = path.normalize(path.join(PUBLIC_DIR, pathname));
  if (!safe.startsWith(PUBLIC_DIR)) {
    return sendError(res, 400, "Bad path");
  }
  if (fs.existsSync(safe) && fs.statSync(safe).isFile()) {
    return serveFile(res, safe);
  }

  sendError(res, 404, "Not found");
});

ensureDirs();
server.listen(PORT, () => {
  console.log("A Little Present is running at http://localhost:" + PORT);
  console.log("  builder:   http://localhost:" + PORT + "/");
  console.log("  packages & uploads are stored in ./data");
});
