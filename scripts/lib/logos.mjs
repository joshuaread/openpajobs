// Company logo file checks shared by scripts/validate.mjs and the tests.
// A logo is valid when it is a non-empty file whose bytes match its extension:
// PNG, JPEG, WebP, or SVG (an <svg> root, no <script>).
import fs from "node:fs";
import path from "node:path";

export const LOGO_DIR = "/logos/companies/";

/** null when valid, otherwise the reason. SRC is a site path such as /logos/companies/acme.png. */
export function logoProblem(root, src) {
  if (typeof src !== "string" || !src.startsWith(LOGO_DIR)) return "not a /logos/companies/ path";
  if (src.includes("..")) return "path escapes logos/companies";
  const fp = path.join(root, src);
  if (!fs.existsSync(fp)) return "file missing";
  const b = fs.readFileSync(fp);
  if (!b.length) return "empty file";
  const ext = path.extname(src).toLowerCase();
  const png = b.length > 24 && b.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]));
  const jpg = b.length > 4 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff;
  const webp = b.length > 12 && b.toString("latin1", 0, 4) === "RIFF" && b.toString("latin1", 8, 12) === "WEBP";
  const svg = /<svg[\s>]/i.test(b.subarray(0, 2048).toString("utf8"));
  if (ext === ".png") return png ? null : "not a PNG";
  if (ext === ".jpg" || ext === ".jpeg") return jpg ? null : "not a JPEG";
  if (ext === ".webp") return webp ? null : "not a WebP";
  if (ext === ".svg") {
    if (!svg) return "not an SVG";
    if (/<script[\s>]/i.test(b.toString("utf8"))) return "SVG contains <script>";
    return null;
  }
  return "unsupported extension " + (ext || "(none)");
}

/** Problems across data/companies.json and jobs.active.json: ["<where>: <src>: <reason>", ...]. */
export function checkLogos(root) {
  const out = [];
  const cp = path.join(root, "data", "companies.json");
  if (fs.existsSync(cp)) {
    let companies;
    try { companies = JSON.parse(fs.readFileSync(cp, "utf8")); }
    catch (e) { return ["data/companies.json: invalid JSON " + e.message]; }
    for (const [name, c] of Object.entries(companies)) {
      if (!c || typeof c !== "object") { out.push("data/companies.json " + name + ": not an object"); continue; }
      if (c.logo === undefined || c.logo === null) continue; // no clean logo: initials badge
      const p = logoProblem(root, c.logo);
      if (p) out.push("data/companies.json " + name + ": " + c.logo + ": " + p);
    }
  }
  const ap = path.join(root, "jobs.active.json");
  if (fs.existsSync(ap)) {
    for (const j of JSON.parse(fs.readFileSync(ap, "utf8"))) {
      if (!j.logo || /^https?:/.test(j.logo)) continue; // older seed listings may hotlink; only local files are checked
      const p = logoProblem(root, j.logo);
      if (p) out.push("jobs.active.json " + j.id + ": " + j.logo + ": " + p);
    }
  }
  return out;
}
