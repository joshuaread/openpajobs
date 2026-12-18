#!/usr/bin/env node
// Check company logo files, then parse every JSON-LD block in jobs/*.html and check Google JobPosting required fields + expiry.
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { extractJsonLd, checkGoogleJobPosting } from "./lib/jobs.mjs";
import { checkLogos } from "./lib/logos.mjs";
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const now = new Date(process.env.BUILD_NOW || Date.now());
let fail = 0, n = 0;
for (const f of fs.readdirSync(path.join(root, "jobs")).filter((f) => f.endsWith(".html")).sort()) {
  let blocks;
  try { blocks = extractJsonLd(fs.readFileSync(path.join(root, "jobs", f), "utf8")); }
  catch (e) { console.log(`FAIL ${f}: invalid JSON ${e.message}`); fail++; continue; }
  if (!blocks.length) { console.log(`--   ${f}: no JSON-LD`); continue; }
  for (const b of blocks) {
    n++;
    const p = checkGoogleJobPosting(b);
    if (new Date(b.validThrough) < now) p.push("expired validThrough");
    console.log(`${p.length ? "FAIL" : "ok  "} ${f}: ${p.join("; ") || `${b.jobLocationType || "onsite"} ${b.employmentType} validThrough=${b.validThrough}`}`);
    if (p.length) fail++;
  }
}
// Company logos: every logo path in data/companies.json and jobs.active.json must be a real, valid image file.
const logoProblems = checkLogos(root);
for (const p of logoProblems) console.log(`FAIL logo ${p}`);
const companiesPath = path.join(root, "data", "companies.json");
const logoCount = fs.existsSync(companiesPath) ? Object.values(JSON.parse(fs.readFileSync(companiesPath, "utf8"))).filter((c) => c && c.logo).length : 0;
console.log(`${logoCount} company logos checked, ${logoProblems.length} failing`);
fail += logoProblems.length;
console.log(`${n} JSON-LD blocks, ${fail} failing`);
process.exit(fail ? 1 : 0);
