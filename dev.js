// Runs both parts on this computer: the site on 8788, as GitHub Pages serves it, and the setup service on 8789.
import http from "node:http";
import { readFile } from "node:fs/promises";
import { extname } from "node:path";

process.env.PAIR_URL ||= "http://localhost:8789";
await import("./build.js");
await import("./server.js");

const TYPES = { ".html": "text/html", ".js": "text/javascript", ".css": "text/css", ".png": "image/png", ".json": "application/json" };
http
  .createServer(async (req, res) => {
    const { pathname } = new URL(req.url, "http://localhost"); // also removes any ../
    const name = pathname === "/" ? "/index.html" : extname(pathname) ? pathname : `${pathname}.html`;
    try {
      const body = await readFile(new URL(`./dist${name}`, import.meta.url));
      res.writeHead(200, { "content-type": TYPES[extname(name)], "cache-control": "no-cache" });
      res.end(body);
    } catch {
      res.writeHead(404).end("Not found");
    }
  })
  .listen(8788, "127.0.0.1", () => console.log("Chatbot: http://localhost:8788"));
