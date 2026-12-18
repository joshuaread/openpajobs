#!/usr/bin/env node
// OPJ-7: fetch logos for active companies that have no entry in data/companies.json.
// Run on the box before `npm run build` (daily finder):  node scripts/fetch-logos.mjs --missing
// No-op (exit 0) when every active company already has an entry.
// For each missing company: domain from data/companies.json or firmSite(); candidates from the homepage
// (apple-touch-icon, icons, header <img> with "logo", JSON-LD logo), then /favicon.ico and Google S2.
// Rejects unreadable files, images under 64px, blank gray/black/white images, and default CMS icons
// (Wix pfavico, WordPress w-logo). Picks the first passing candidate by priority, normalizes it with
// scripts/lib/logo_image.py (Pillow) to a <=256px PNG (clean vector SVG kept), writes
// logos/companies/<slug>.<ext>, records the entry, and saves a contact sheet for visual review.
// A company with no passing candidate gets an entry without `logo` (initials badge) so it is not retried daily.
// Options: --root DIR, --sheet PATH (default /workspace/openpajobs/logo-prototype/new-logos-sheet.png), --dry-run
import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { isExpired, firmSite, loadCompanies } from "./lib/jobs.mjs";

const args = process.argv.slice(2);
const opt = (name, dflt) => { const i = args.indexOf(name); return i >= 0 && args[i + 1] ? args[i + 1] : dflt; };
const root = path.resolve(opt("--root", path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..")));
const sheetPath = opt("--sheet", "/workspace/openpajobs/logo-prototype/new-logos-sheet.png");
const dryRun = args.includes("--dry-run");
const PY = path.join(path.dirname(fileURLToPath(import.meta.url)), "lib", "logo_image.py");
const UA = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124 Safari/537.36";
const DEFAULT_ICON = /(static\.parastorage\.com\/client\/pfavico|wp-includes\/images\/w-logo|\/w-logo-blue)/i;
const THIRD_PARTY = /napia|bbb|better business|affiliation|member|chamber|google|facebook|yelp|award|certified|partner|sponsor|badge|iicrc|trustindex/i;
const PRIORITY = { "apple-touch-icon": 0, icon: 1, "header-img": 2, "jsonld-logo": 3, "ats-logo": 4, "favicon.ico": 5, "google-s2": 6 };

export function companySlug(name) {
  return String(name).toLowerCase().replace(/&/g, " and ").normalize("NFKD").replace(/[\u0300-\u036f]/g, "")
    .replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "");
}

function curl(url, out) {
  const r = spawnSync("curl", ["-sL", "-A", UA, "--max-time", "25", "-o", out, "-w", "%{http_code} %{url_effective}", url], { encoding: "utf8" });
  const [code, ...rest] = (r.stdout || "").split(" ");
  return { status: Number(code) || 0, finalUrl: rest.join(" ") || url, ok: r.status === 0 && Number(code) >= 200 && Number(code) < 300 && fs.existsSync(out) && fs.statSync(out).size > 0 };
}

function py(argv) {
  const r = spawnSync("python3", [PY, ...argv], { encoding: "utf8" });
  if (r.status !== 0) throw new Error(`logo_image.py ${argv[0]} failed: ${r.stderr}`);
  return JSON.parse(r.stdout);
}

const attr = (tag, name) => {
  const m = tag.match(new RegExp(`\\s${name}\\s*=\\s*("([^"]*)"|'([^']*)'|([^\\s>]+))`, "i"));
  return m ? (m[2] ?? m[3] ?? m[4] ?? "") : "";
};

function abs(base, href) {
  try { const u = new URL(href.replace(/&amp;/g, "&"), base); return /^https?:$/.test(u.protocol) ? u.href : null; } catch { return null; }
}

export function candidatesFromHtml(html, base) {
  const out = [];
  for (const m of html.matchAll(/<link\b[^>]*>/gi)) {
    const rel = attr(m[0], "rel").toLowerCase(), href = attr(m[0], "href");
    if (!rel.includes("icon") || rel.includes("mask-icon") || !href || href.startsWith("data:")) continue;
    const u = abs(base, href); if (!u) continue;
    const sizes = attr(m[0], "sizes");
    out.push({ kind: rel.includes("apple-touch") ? "apple-touch-icon" : "icon", url: u, declared: parseInt(sizes, 10) || 0 });
  }
  for (const m of html.matchAll(/<(?:img|source)\b[^>]*>/gi)) {
    let src = attr(m[0], "src");
    if (!src || src.startsWith("data:")) src = attr(m[0], "data-src") || attr(m[0], "data-lazy-src");
    if (!src || src.startsWith("data:")) continue;
    const blob = [src, attr(m[0], "alt"), attr(m[0], "class"), attr(m[0], "id")].join(" ");
    if (!/logo/i.test(blob) || THIRD_PARTY.test(blob)) continue;
    const u = abs(base, src); if (u) out.push({ kind: "header-img", url: u, declared: 0 });
  }
  for (const m of html.matchAll(/<script\b[^>]*application\/ld\+json[^>]*>([\s\S]*?)<\/script>/gi)) {
    for (const l of m[1].matchAll(/"logo"\s*:\s*(?:\{[^{}]*?"(?:url|contentUrl)"\s*:\s*"([^"]+)"|"([^"]+)")/g)) {
      const raw = (l[1] || l[2]).replace(/\\\//g, "/");
      const u = abs(base, raw); if (u && !u.includes("google.com/s2")) out.push({ kind: "jsonld-logo", url: u, declared: 0 });
    }
  }
  return out;
}

function main() {
  const jobs = JSON.parse(fs.readFileSync(path.join(root, "jobs.json"), "utf8"));
  const now = new Date();
  const active = jobs.filter((j) => !isExpired(j, now));
  const companies = loadCompanies(root);
  // company -> its active listings; the domain is the first firm site any of them points to
  // (one listing may carry companyUrl while another of the same firm only links an ATS).
  const byCompany = new Map();
  for (const j of active) { if (!byCompany.has(j.company)) byCompany.set(j.company, []); byCompany.get(j.company).push(j); }
  const missing = [...byCompany.keys()].filter((c) => !(c in companies)).sort();
  if (!missing.length) {
    console.log(`fetch-logos: ${byCompany.size} active companies, all have entries in data/companies.json; nothing to do.`);
    return 0;
  }
  const pyCheck = spawnSync("python3", ["-c", "import PIL"], { encoding: "utf8" });
  if (pyCheck.status !== 0) { console.error("fetch-logos: python3 with Pillow is required on this machine"); return 1; }

  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "opj-logos-"));
  const today = now.toISOString().slice(0, 10);
  const summary = [], sheetItems = [];
  for (const company of missing) {
    const site = byCompany.get(company).map(firmSite).find(Boolean) || null;
    const slug = companySlug(company);
    const entry = { domain: null, checked: today };
    let cands = [];
    if (site) {
      const domain = new URL(site).hostname.replace(/^www\./, "");
      entry.domain = domain;
      const homeFile = path.join(tmp, `${slug}.html`);
      const home = curl(site, homeFile);
      if (home.ok) cands = candidatesFromHtml(fs.readFileSync(homeFile, "utf8"), home.finalUrl);
      cands.push({ kind: "favicon.ico", url: new URL("/favicon.ico", site).href, declared: 0 });
      cands.push({ kind: "google-s2", url: `https://www.google.com/s2/favicons?domain=${domain}&sz=256`, declared: 0 });
    }
    const addAtsLogos = () => {
const boards = new Set();
for (const j of byCompany.get(company)) for (const u of [j.applyUrl, j.sourceUrl]) {
  const m = String(u || "").match(/^https:\/\/(?:job-boards|boards)\.greenhouse\.io\/([^/?#]+)/i);
  if (m) boards.add(`https://job-boards.greenhouse.io/${m[1]}`);
}
for (const b of boards) {
  const bf = path.join(tmp, `${slug}-ats.html`);
  if (!curl(b, bf).ok) continue;
  for (const m of fs.readFileSync(bf, "utf8").matchAll(/https:\/\/[^"'\s]*recruiting\.cdn\.greenhouse\.io\/[^"'\s]*logos\/[^"'\s]*/gi))
    cands.push({ kind: "ats-logo", url: m[0].replace(/&amp;/g, "&"), declared: 0 });
}
    };
    if (!site) {
      entry.note = "no firm domain found; logo taken from the ATS board if present";
      addAtsLogos();
    }
    const seen = new Set();
    cands = cands.filter((c) => !seen.has(c.url) && seen.add(c.url));
    cands.sort((a, b) => PRIORITY[a.kind] - PRIORITY[b.kind] || b.declared - a.declared);
    const rejected = [];
    let chosen = null;
    for (const [i, c] of cands.entries()) {
      if (DEFAULT_ICON.test(c.url)) { rejected.push(`${c.kind}: default CMS icon`); continue; }
      const f = path.join(tmp, `${slug}-${i}`);
      const dl = curl(c.url, f);
      if (!dl.ok) { rejected.push(`${c.kind}: HTTP ${dl.status}`); continue; }
      const a = py(["analyze", f]);
      if (!a.ok) { rejected.push(`${c.kind}: ${a.reason}`); continue; }
      chosen = { ...c, file: f, w: a.w, h: a.h }; break;
    }
    if (!chosen && site) {
      // Firm site unreachable or without a usable icon: try the employer's logo on its Greenhouse board.
      const before = cands.length;
      addAtsLogos();
      for (const [i, c] of cands.slice(before).entries()) {
        const f = path.join(tmp, `${slug}-ats-${i}`);
        const dl = curl(c.url, f);
        if (!dl.ok) { rejected.push(`ats-logo: HTTP ${dl.status}`); continue; }
        const a = py(["analyze", f]);
        if (!a.ok) { rejected.push(`ats-logo: ${a.reason}`); continue; }
        chosen = { ...c, kind: "ats-logo", file: f, w: a.w, h: a.h }; break;
      }
    }
    if (!chosen) {
      entry.note = `no clean logo found (${rejected.join("; ")})`.slice(0, 400);
      companies[company] = entry; summary.push(`${company} (${entry.domain || "no domain"}): no clean logo -> initials`); continue;
    }
    const dir = path.join(root, "logos", "companies");
    fs.mkdirSync(dir, { recursive: true });
    const n = py(["normalize", chosen.file, path.join(dir, `${slug}.png`)]);
    const rel = "/logos/companies/" + path.basename(n.file);
    entry.logo = rel; entry.source = chosen.url;
    if (n.tile) entry.tile = n.tile;
    companies[company] = entry;
    sheetItems.push(`${slug}=${n.file}`);
    summary.push(`${company} (${entry.domain || "no domain"}): ${rel} from ${chosen.kind} ${chosen.w}x${chosen.h}${n.tile ? ` on ${n.tile} tile` : ""}`);
  }
  if (!dryRun) {
    const sorted = Object.fromEntries(Object.entries(companies).sort(([a], [b]) => a.localeCompare(b)));
    fs.writeFileSync(path.join(root, "data", "companies.json"), JSON.stringify(sorted, null, 2) + "\n");
    if (sheetItems.length) {
      fs.mkdirSync(path.dirname(sheetPath), { recursive: true });
      py(["sheet", sheetPath, ...sheetItems]);
    }
  }
  fs.rmSync(tmp, { recursive: true, force: true });
  console.log(`fetch-logos: ${missing.length} new compan${missing.length === 1 ? "y" : "ies"}${dryRun ? " (dry run, nothing written)" : ""}`);
  for (const s of summary) console.log("  " + s);
  if (sheetItems.length && !dryRun) console.log(`contact sheet for visual review: ${sheetPath}`);
  console.log("Review new logos visually before committing; delete `logo` from an entry to fall back to initials.");
  return 0;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) process.exit(main());
