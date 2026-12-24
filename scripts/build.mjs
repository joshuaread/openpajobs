#!/usr/bin/env node
// Open PA Jobs static build: jobs.json -> jobs/*.html (+JobPosting JSON-LD), jobs.active.json,
// index.html crawlable fallback list, sitemap.xml (with lastmod), build-report.json.
// Usage: node scripts/build.mjs [--root DIR] [--now 2026-10-12T00:00:00Z]
// No npm deps. Deterministic for a given (jobs.json, --now, data/lastmod.json).
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { fileURLToPath } from "node:url";
import {
  SITE, GA_SNIPPET, esc, isExpired, resolveValidThrough, renderJobPage, buildJsonLd, jsonLdSkipReason,
  missingRequired, extractJsonLd, checkGoogleJobPosting, isFeaturedNow, featuredProblems,
  loadCompanies, withCompanyLogo,
} from "./lib/jobs.mjs";
import { writeStatePages, injectStateLinks, groupByState } from "./lib/states.mjs";
import { loadSponsors, sponsorProblems, injectSponsors, injectSponsorPage, sponsorStats, PAGE_SLOTS } from "./lib/sponsors.mjs";
import { writeFeaturePreviews } from "./lib/feature-preview.mjs";

const NOINDEX_IDS = new Set(["founding-placeholder"]);

export function renderRedirectPage(job, target) {
  const href = `/jobs/${target.id}.html`;
  const abs = `${SITE}${href}`;
  const label = `${target.title} at ${target.company}`;
  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  ${GA_SNIPPET}
  <title>This listing has moved — Open PA Jobs</title>
  <meta name="robots" content="noindex, follow" />
  <link rel="canonical" href="${esc(abs)}" />
  <meta http-equiv="refresh" content="0; url=${esc(href)}" />
  <script>location.replace(${JSON.stringify(href)});</script>
</head>
<body>
  <p>This listing (${esc(job.title)}, ${esc(job.company)}) has been replaced by
  <a href="${esc(href)}">${esc(label)}</a>.</p>
  <p><a href="/#jobs">Browse all public adjuster jobs</a></p>
</body>
</html>
`;
}

/**
 * Expired listing kept at its URL as a noindex "closed" stub instead of a 404, so visitors and
 * Google for Jobs clicks land on open roles. No JobPosting JSON-LD (Google accepts removing the
 * markup as a way to expire a job) and never in the sitemap or board feed.
 * Links: other open roles at the same firm, the state / remote pages the job belonged to, all jobs.
 */
export function renderClosedPage(job, active, stateSlugs) {
  const firm = active
    .filter((j) => j.company === job.company && j.id !== "founding-placeholder")
    .sort((a, b) => (b.posted || "").localeCompare(a.posted || "") || a.id.localeCompare(b.id));
  const shown = firm.slice(0, 10);
  const groups = groupByState([job]).filter((g) => stateSlugs.has(g.slug));
  const list = (items) => "<ul>\n" + items.map((x) => "    <li>" + x + "</li>").join("\n") + "\n  </ul>";
  const parts = [];
  if (shown.length) {
    parts.push("  <p>Open roles at " + esc(job.company) + ":</p>");
    parts.push("  " + list(shown.map((j) => '<a href="/jobs/' + esc(j.id) + '.html">' + esc(j.title) + "</a> — " + esc(j.location))));
    if (firm.length > shown.length) parts.push('  <p>More roles are on the <a href="/#jobs">job board</a>.</p>');
  }
  if (groups.length) {
    parts.push("  <p>" + groups.map((g) => '<a href="/jobs/' + esc(g.slug) + '/">' + (g.abbr ? esc(g.name) + " public adjuster jobs" : "Remote public adjuster jobs") + "</a>").join(" · ") + "</p>");
  }
  parts.push('  <p><a href="/#jobs">Browse all public adjuster jobs</a></p>');
  return '<!DOCTYPE html>\n<html lang="en">\n<head>\n  <meta charset="utf-8" />\n  <meta name="viewport" content="width=device-width, initial-scale=1" />\n  ' + GA_SNIPPET + '\n  <title>This position has closed — Open PA Jobs</title>\n  <meta name="robots" content="noindex, follow" />\n</head>\n<body>\n  <h1>This position has closed</h1>\n  <p>This listing is no longer on Open PA Jobs: ' + esc(job.title) + " at " + esc(job.company) + ".</p>\n" + parts.join("\n") + "\n</body>\n</html>\n";
}

/** Location filter options for the home board: Remote first, then states A–Z, each with its active-listing count. */
export function locationOptions(groups) {
  const remote = groups.filter((g) => !g.abbr), states = groups.filter((g) => g.abbr).sort((a, b) => a.name.localeCompare(b.name));
  return [...remote.map((g) => ({ value: "remote", label: "Remote", count: g.jobs.length })),
    ...states.map((g) => ({ value: g.abbr, label: g.name, count: g.jobs.length }))];
}
const LOC_SELECT = '<label class="sr-only" for="filter-loc">Location</label><select id="filter-loc" class="filter-chip"><option value="">All locations</option><!--LOCS:START--><!--LOCS:END--></select>';
/** Fill <!--LOCS:START-->…<!--LOCS:END--> in index.html (adds the select after the Type filter if missing). */
export function injectLocationFilter(html, groups) {
  if (!html.includes("<!--LOCS:START-->")) {
    const m = html.match(/<select id="filter-type"[\s\S]*?<\/select>/);
    if (!m) return html;
    html = html.replace(m[0], m[0] + LOC_SELECT);
  }
  const opts = locationOptions(groups).map((o) => `<option value="${esc(o.value)}">${esc(o.label)} (${o.count})</option>`).join("");
  return html.replace(/<!--LOCS:START-->[\s\S]*?<!--LOCS:END-->/, `<!--LOCS:START-->${opts}<!--LOCS:END-->`);
}

export function build({ root, now = new Date(), log = console.log } = {}) {
  root = root || path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
  const today = now.toISOString().slice(0, 10);
  const jobs = JSON.parse(fs.readFileSync(path.join(root, "jobs.json"), "utf8"));
  const active = [], expired = [];
  for (const j of jobs) (isExpired(j, now) ? expired : active).push(j);
  // Company logos: fill `logo` from data/companies.json (an explicit listing `logo` wins). jobs.json is not rewritten.
  const companies = loadCompanies(root);
  for (let i = 0; i < active.length; i++) active[i] = withCompanyLogo(active[i], companies);

  const report = {
    buildDate: today,
    total: jobs.length, active: active.length, droppedExpired: expired.map((j) => j.id),
    jsonLdEmitted: [], jsonLdSkipped: {}, defaultedValidThrough: [], missingFields: {}, validation: {},
    removedPages: [], featuredNow: [], featuredProblems: {}, sponsorProblems: {},
  };
  // --- sponsor slots (sponsors.json) ---
  const sponsors = loadSponsors(root);
  for (const [k, sp] of [["site", sponsors.site], ...Object.entries(sponsors.pages)]) {
    const p = sponsorProblems(sp);
    if (p.length) report.sponsorProblems[k] = p;
  }
  const withSponsors = (html) => injectSponsors(html, sponsors, now);
  for (const j of jobs) {
    const vt = resolveValidThrough(j);
    if (vt?.defaulted) report.defaultedValidThrough.push({ id: j.id, validThrough: vt.value, rule: "posted + 60 days" });
    const miss = missingRequired(j);
    if (!j.validThrough) miss.push("validThrough (not in data; defaulted)");
    if (miss.length) report.missingFields[j.id] = miss;
  }

  for (const j of active) {
    if (isFeaturedNow(j, now)) report.featuredNow.push(j.id);
    const fp = featuredProblems(j);
    if (fp.length) report.featuredProblems[j.id] = fp;
  }

  // --- job pages ---
  const jobsDir = path.join(root, "jobs");
  fs.mkdirSync(jobsDir, { recursive: true });
  const keep = new Set(active.map((j) => `${j.id}.html`));
  // Retired listings with `redirectTo` (id of an active job) keep their URL as a noindex redirect stub,
  // so old links land on the replacement posting instead of a 404. Never in the sitemap or board feed.
  const activeById = new Map(active.map((j) => [j.id, j]));
  const redirects = expired.filter((j) => j.redirectTo && activeById.has(j.redirectTo));
  for (const j of expired) if (j.redirectTo && !activeById.has(j.redirectTo)) log(`redirect: ${j.id} -> ${j.redirectTo} skipped (target not active); closed stub instead`);
  for (const j of redirects) keep.add(`${j.id}.html`);
  report.redirects = Object.fromEntries(redirects.map((j) => [j.id, j.redirectTo]));
  // Other expired real listings keep their URL as a noindex closed stub (see renderClosedPage).
  // The internal founding placeholder is not a job, so its page is still removed.
  const redirectIds = new Set(redirects.map((j) => j.id));
  const closed = expired.filter((j) => !redirectIds.has(j.id) && j.id !== "founding-placeholder");
  for (const j of closed) keep.add(`${j.id}.html`);
  report.closedPages = closed.map((j) => j.id);
  for (const f of fs.readdirSync(jobsDir).sort()) {
    if (f.endsWith(".html") && !keep.has(f)) { fs.unlinkSync(path.join(jobsDir, f)); report.removedPages.push(`jobs/${f}`); }
  }
  for (const j of active) {
    const html = withSponsors(renderJobPage(j, active, now));
    fs.writeFileSync(path.join(jobsDir, `${j.id}.html`), html);
    const blocks = extractJsonLd(html); // re-parse what we actually wrote
    if (blocks.length) {
      report.jsonLdEmitted.push(j.id);
      const probs = blocks.flatMap(checkGoogleJobPosting);
      report.validation[j.id] = probs.length ? probs : "ok";
    } else report.jsonLdSkipped[j.id] = jsonLdSkipReason(j);
  }

  for (const j of redirects) fs.writeFileSync(path.join(jobsDir, `${j.id}.html`), renderRedirectPage(j, activeById.get(j.redirectTo)));

  const stateGroups = writeStatePages(root, active, withSponsors);
  const stateSlugs = new Set(stateGroups.map((g) => g.slug));
  for (const j of closed) fs.writeFileSync(path.join(jobsDir, `${j.id}.html`), renderClosedPage(j, active, stateSlugs));

  // --- state landing pages + state links in every static page footer and the home page ---
  const stats = sponsorStats(active, stateGroups);
  report.sponsorStats = stats;
  report.statePages = stateGroups.map((g) => ({ url: `/jobs/${g.slug}/`, listings: g.jobs.length }));

  // --- Featured preview pages for employer outreach: /feature/<id>.html, noindex, never in the sitemap ---
  const previews = writeFeaturePreviews(root, active, now);
  report.featurePreviews = previews.written;
  report.removedPages.push(...previews.removed);

  // --- public feed for the client-side board (expired jobs never reach the browser) ---
  // Each job gets `locs` (state abbrs and/or "remote", same grouping as the state pages) for the home Location filter.
  const locsById = new Map();
  for (const g of stateGroups) for (const j of g.jobs) {
    if (!locsById.has(j.id)) locsById.set(j.id, []);
    locsById.get(j.id).push(g.abbr || "remote");
  }
  const feed = active.map((j) => (locsById.has(j.id) ? { ...j, locs: locsById.get(j.id) } : j));
  fs.writeFileSync(path.join(root, "jobs.active.json"), JSON.stringify(feed, null, 2) + "\n");
  report.locationOptions = locationOptions(stateGroups).map((o) => `${o.value}:${o.count}`);
  const staticPages = [...fs.readdirSync(root).filter((f) => f.endsWith(".html")),
    ...(fs.existsSync(path.join(root, "locations")) ? fs.readdirSync(path.join(root, "locations")).filter((f) => f.endsWith(".html")).map((f) => `locations/${f}`) : [])];
  for (const rel of staticPages) {
    const fp = path.join(root, rel), cur = fs.readFileSync(fp, "utf8");
    let next = withSponsors(injectStateLinks(cur, stateGroups));
    if (rel === "sponsor.html") next = injectSponsorPage(next, stats, sponsors, now, today);
    if (next !== cur) fs.writeFileSync(fp, next);
  }
  for (const [k, v] of Object.entries(PAGE_SLOTS)) for (const rel of v.pages) {
    const fp = path.join(root, rel);
    if (fs.existsSync(fp) && !fs.readFileSync(fp, "utf8").includes(`<!--SPONSOR:page-${k}:START-->`)) log(`sponsor: ${rel} has no page-${k} slot marker`);
  }

  // --- index.html crawlable fallback (noscript, so the visible board is unchanged) ---
  const idxPath = path.join(root, "index.html");
  let idx = fs.readFileSync(idxPath, "utf8");
  const featuredIds = new Set(report.featuredNow);
  const sorted = [...active].sort((a, b) =>
    (featuredIds.has(b.id) - featuredIds.has(a.id)) || (b.posted || "").localeCompare(a.posted || "") || a.id.localeCompare(b.id));
  const list =
    "<!--JOBS:START--><noscript><ul class=\"jobs-static\">" +
    sorted.map((j) => `<li><a href="/jobs/${esc(j.id)}.html">${esc(j.title)}</a> — ${esc(j.company)} · ${esc(j.location)}${featuredIds.has(j.id) ? " · Featured" : ""}</li>`).join("") +
    "</ul></noscript><!--JOBS:END-->";
  idx = injectLocationFilter(idx, stateGroups);
  if (idx.includes("<!--JOBS:START-->")) idx = idx.replace(/<!--JOBS:START-->[\s\S]*?<!--JOBS:END-->/, list);
  else idx = idx.replace('<div class="jobs" id="job-list" aria-live="polite"></div>', `<div class="jobs" id="job-list" aria-live="polite">${list}</div>`);
  fs.writeFileSync(idxPath, idx);

  // --- sitemap ---
  const smPath = path.join(root, "sitemap.xml");
  const old = fs.existsSync(smPath) ? fs.readFileSync(smPath, "utf8") : "";
  const oldLocs = [...old.matchAll(/<loc>([^<]+)<\/loc>/g)].map((m) => m[1]);
  const staticLocs = oldLocs.filter((u) => !u.startsWith(`${SITE}/jobs/`));
  // Make sure every root page and /locations/ page is listed (except noindex / utility pages).
  for (const rel of staticPages) {
    const loc = rel === "index.html" ? `${SITE}/` : `${SITE}/${rel}`;
    const html = fs.readFileSync(path.join(root, rel), "utf8");
    if (!staticLocs.includes(loc) && !/<meta name="robots" content="noindex/i.test(html)) staticLocs.push(loc);
  }
  // lastmod for non-job pages: content hash manifest; date only moves when the file changes.
  const lmPath = path.join(root, "data", "lastmod.json");
  const lm = fs.existsSync(lmPath) ? JSON.parse(fs.readFileSync(lmPath, "utf8")) : {};
  const nextLm = {};
  const entries = [];
  for (const loc of staticLocs) {
    let rel = loc.slice(SITE.length + 1) || "index.html";
    const fp = path.join(root, rel);
    if (!fs.existsSync(fp)) { log(`sitemap: dropping ${loc} (file missing)`); continue; }
    const hash = crypto.createHash("sha256").update(fs.readFileSync(fp)).digest("hex");
    const date = lm[rel]?.hash === hash ? lm[rel].lastmod : today;
    nextLm[rel] = { hash, lastmod: date };
    entries.push([loc, date]);
  }
  for (const g of stateGroups) {
    const d = g.jobs.map((j) => (j.updated && j.updated > j.posted ? j.updated : j.posted)).sort().pop() || today;
    entries.push([`${SITE}/jobs/${g.slug}/`, d]);
  }
  for (const j of active) {
    if (NOINDEX_IDS.has(j.id)) continue; // noindex pages don't belong in the sitemap
    entries.push([`${SITE}/jobs/${j.id}.html`, j.updated && j.updated > j.posted ? j.updated : j.posted]);
  }
  fs.mkdirSync(path.dirname(lmPath), { recursive: true });
  fs.writeFileSync(lmPath, JSON.stringify(nextLm, null, 2) + "\n");
  const xml =
    '<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n' +
    entries.map(([u, d]) => `  <url>\n    <loc>${esc(u)}</loc>\n    <lastmod>${d}</lastmod>\n  </url>\n`).join("") +
    "</urlset>\n";
  fs.writeFileSync(smPath, xml);
  report.sitemapUrls = entries.length;

  fs.writeFileSync(path.join(root, "build-report.json"), JSON.stringify(report, null, 2) + "\n");
  const bad = Object.entries(report.validation).filter(([, v]) => v !== "ok");
  log(`build ${today}: total=${report.total} active=${report.active} jsonld=${report.jsonLdEmitted.length} ` +
      `skipped=${Object.keys(report.jsonLdSkipped).length} expired=${expired.length} removed=${report.removedPages.length} sitemap=${entries.length}`);
  if (bad.length) throw new Error("JSON-LD validation failed: " + JSON.stringify(bad));
  return report;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const a = process.argv.slice(2);
  const get = (k) => (a.includes(k) ? a[a.indexOf(k) + 1] : undefined);
  const now = get("--now") || process.env.BUILD_NOW;
  build({ root: get("--root"), now: now ? new Date(now) : new Date() });
}
