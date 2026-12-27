// The setup service: passes an encrypted API key from phone to glasses.
// The app itself is a static site, and sends questions straight to Claude.
import http from "node:http";
import { randomBytes, randomInt } from "node:crypto";

const HOST = process.env.HOST || "127.0.0.1";
const PORT = Number(process.env.PORT || 8789);
const SITE = process.env.SITE || "http://localhost:8788"; // the only site browsers let use this

// --- Pairing. Held in memory only, and gone after ten minutes or one pick-up.

const LIFE = 10 * 60_000;
const MAX_PAIRS = 5000;
const MAX_EACH = 20; // waiting codes per network, as people can share one
const LETTERS = "ABCDEFGHJKMNPQRSTUVWXYZ23456789"; // none that look alike
const pairs = new Map(); // code → { publicKey, token, expires, sealed, from }

// Render is behind Cloudflare, which sets this header itself, so callers can't fake it there.
// One IPv6 customer has a whole /64, the first four groups.
function network(req) {
  const ip = req.headers["cf-connecting-ip"] || req.socket.remoteAddress || "";
  return ip.includes(":") && !ip.includes(".") ? ip.split(":").slice(0, 4).join(":") : ip;
}

function dropOldPairs() {
  for (const [code, pair] of pairs) {
    if (pair.expires > Date.now() && pairs.size <= MAX_PAIRS) break; // oldest come first
    pairs.delete(code);
  }
}
setInterval(dropOldPairs, 60_000).unref();

function findPair(code) {
  dropOldPairs();
  return pairs.get(code);
}
function newCode() {
  for (;;) {
    const code = Array.from({ length: 6 }, () => LETTERS[randomInt(LETTERS.length)]).join("");
    if (!pairs.has(code)) return code;
  }
}

const isBase64 = (s, max) => typeof s === "string" && s.length <= max && /^[A-Za-z0-9+/]+={0,2}$/.test(s);

async function readJson(req) {
  let body = "";
  for await (const chunk of req) {
    body += chunk;
    if (body.length > 4000) return null;
  }
  try {
    const value = JSON.parse(body);
    return value && typeof value === "object" ? value : null;
  } catch {
    return null;
  }
}

function sendJson(res, status, value) {
  res.writeHead(status, { "content-type": "application/json", "cache-control": "no-store" });
  res.end(JSON.stringify(value));
}

async function pairing(req, res, path) {
  if (path === "/api/pair" && req.method === "POST") {
    const publicKey = (await readJson(req))?.publicKey;
    if (!isBase64(publicKey, 200)) return sendJson(res, 400, { error: "Bad request" });
    dropOldPairs();
    const from = network(req);
    if ([...pairs.values()].filter((p) => p.from === from).length >= MAX_EACH) {
      return sendJson(res, 429, { error: "Too many codes" });
    }
    const code = newCode();
    const token = randomBytes(24).toString("base64url");
    pairs.set(code, { publicKey, token, expires: Date.now() + LIFE, sealed: null, from });
    return sendJson(res, 200, { code, token });
  }

  const [, code, action] = path.match(/^\/api\/pair\/([A-Z0-9]{6})(\/key)?$/) ?? [];
  const pair = code && findPair(code);
  if (!pair) return sendJson(res, 404, { error: "Not found" });

  // The glasses, asking whether the key has arrived.
  if (action && req.method === "GET") {
    if (req.headers.authorization !== `Bearer ${pair.token}`) return sendJson(res, 403, { error: "Not allowed" });
    if (pair.sealed) pairs.delete(code);
    return sendJson(res, 200, { sealed: pair.sealed });
  }
  // The phone, first asking how to encrypt the key and then sending it.
  if (!action && pair.sealed) return sendJson(res, 409, { error: "Already used" });
  if (!action && req.method === "GET") return sendJson(res, 200, { publicKey: pair.publicKey });
  if (!action && req.method === "POST") {
    const { publicKey, iv, data } = (await readJson(req)) ?? {};
    if (!isBase64(publicKey, 200) || !isBase64(iv, 40) || !isBase64(data, 1000)) {
      return sendJson(res, 400, { error: "Bad request" });
    }
    if (pair.sealed) return sendJson(res, 409, { error: "Already used" });
    pair.sealed = { publicKey, iv, data };
    return sendJson(res, 200, { ok: true });
  }
  return sendJson(res, 405, { error: "Not allowed" });
}

const server = http.createServer(async (req, res) => {
  try {
    res.setHeader("x-content-type-options", "nosniff");
    res.setHeader("access-control-allow-origin", SITE);
    const path = req.url.split("?")[0];
    if (req.method === "OPTIONS") {
      res.writeHead(204, {
        "access-control-allow-headers": "authorization, content-type",
        "access-control-allow-methods": "GET, POST",
        "access-control-max-age": "600",
      });
      return res.end();
    }
    if (path === "/") return sendJson(res, 200, { ok: true });
    await pairing(req, res, path);
  } catch (error) {
    console.error(error);
    if (!res.headersSent) sendJson(res, 500, { error: "Something went wrong on the server." });
    else res.end();
  }
});
server.listen(PORT, HOST, () => console.log(`Setup service: http://localhost:${PORT}, for ${SITE}`));
