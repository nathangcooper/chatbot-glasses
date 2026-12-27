// Builds the static site into dist/: the pages, and their scripts bundled with the Anthropic SDK.
import { cp, readFile, rm, writeFile } from "node:fs/promises";
import { build } from "esbuild";

const API_URL = process.env.API_URL || "https://api.anthropic.com";
// Where server.js runs. Used once per person, to pass their key from phone to glasses.
const PAIR_URL = process.env.PAIR_URL || "https://chatbot-glasses-setup.onrender.com";
const CONTACT = (process.env.CONTACT || "").trim();

// GitHub Pages can't send this as a header, so each page carries it.
const CSP = [
  "default-src 'self'",
  `connect-src 'self' ${new URL(PAIR_URL).origin} ${new URL(API_URL).origin}`,
  "object-src 'none'",
  "base-uri 'none'",
  "form-action 'none'",
].join("; ");
const escapeHtml = (s) => s.replace(/[&<>"]/g, (c) => `&#${c.charCodeAt(0)};`);
const contact = CONTACT ? `<h2>Contact</h2>\n<p>${escapeHtml(CONTACT)}</p>` : "";

await rm("dist", { recursive: true, force: true });
await cp("static", "dist", { recursive: true });
for (const page of ["index", "setup", "privacy"]) {
  const html = await readFile(`dist/${page}.html`, "utf8");
  await writeFile(
    `dist/${page}.html`,
    html
      .replace("<!-- csp -->", () => `<meta http-equiv="Content-Security-Policy" content="${CSP}">`)
      .replace("<!-- contact -->", () => contact),
  );
}
await build({
  entryPoints: ["src/app.js", "src/setup.js"],
  outdir: "dist",
  bundle: true,
  splitting: true,
  format: "esm",
  platform: "browser",
  target: "es2022",
  minify: true,
  define: { API_URL: JSON.stringify(API_URL), PAIR_URL: JSON.stringify(PAIR_URL) },
});
