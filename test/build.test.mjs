import { test, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { build } from "../scripts/build.mjs";
import { mergeInbox, mergeRecords, validateRecord, normUrl } from "../scripts/merge-inbox.mjs";
import { buildJsonLd, extractJsonLd, checkGoogleJobPosting, safeJson, resolveValidThrough } from "../scripts/lib/jobs.mjs";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const FIX = path.join(ROOT, "test", "fixtures");
const NOW = new Date("2026-10-12T22:00:00Z");
const quiet = () => {};

// Every sandbox is a full copy of the repo (~2k files); remove them all when the file's tests finish,
// pass or fail, so test runs don't pile up opj-* folders in the OS temp dir.
const sandboxes = [];
after(() => {
  for (const dir of sandboxes) fs.rmSync(dir, { recursive: true, force: true });
});

function sandbox() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "opj-"));
  sandboxes.push(dir);
  for (const f of fs.readdirSync(ROOT)) {
    if (["test", "inbox", "node_modules", "_gen", "ref"].includes(f)) continue;
    fs.cpSync(path.join(ROOT, f), path.join(dir, f), { recursive: true });
  }
  fs.mkdirSync(path.join(dir, "inbox"), { recursive: true });
  // Pin the fixture listings the tests reference so the 30-day default expiry can't age them out of live data.
  const jp = path.join(dir, "jobs.json");
  const pinned = new Set(["rockwall-austin", "coastal-ctg", "metro-claims-rep", "aaa-pa", "statewide-pa"]);
  const all = JSON.parse(fs.readFileSync(jp, "utf8")).map((j) => (pinned.has(j.id) && !j.validThrough ? { ...j, validThrough: "2026-12-31" } : j));
  fs.writeFileSync(jp, JSON.stringify(all, null, 2));
  return dir;
}
const ld = (dir, id) => extractJsonLd(fs.readFileSync(path.join(dir, "jobs", `${id}.html`), "utf8"));

test("JSON-LD has Google fields for onsite and remote jobs", () => {
  const dir = sandbox();
  build({ root: dir, now: NOW, log: quiet });
  const [onsite] = ld(dir, "rockwall-austin");
  assert.equal(onsite["@type"], "JobPosting");
  assert.deepEqual(checkGoogleJobPosting(onsite), []);
  assert.equal(onsite.jobLocation.address.addressLocality, "Austin");
  assert.equal(onsite.jobLocation.address.addressRegion, "TX");
  assert.equal(onsite.jobLocation.address.addressCountry, "US");
  assert.equal(onsite.directApply, false);
  assert.match(onsite.validThrough, /^\d{4}-\d{2}-\d{2}T/);
  assert.match(onsite.description, /^<p>/);
  const [remote] = ld(dir, "coastal-ctg");
  assert.equal(remote.jobLocationType, "TELECOMMUTE");
  assert.equal(remote.applicantLocationRequirements["@type"], "Country");
  assert.equal(remote.employmentType, "CONTRACTOR");
  assert.equal(remote.baseSalary.value.minValue, 80000);
  // jsonld:false records (multi-role pointers) get no JSON-LD
  assert.equal(ld(dir, "aaa-pa").length, 0);
  // no salary in data -> no baseSalary
  const noSal = { id: "n", title: "T", company: "C", location: "Austin, TX", type: "x", posted: "2026-10-01",
    applyUrl: "https://example.com", description: ["d"] };
  assert.equal(buildJsonLd(noSal).baseSalary, undefined);
  // placeholder & no-location jobs get no JSON-LD
  assert.equal(ld(dir, "founding-placeholder").length, 0);
  assert.equal(ld(dir, "statewide-pa").length, 0);
});

test("JSON-LD is </script>-injection safe and round-trips", () => {
  const job = { id: "x", title: "T</script><script>alert(1)</script>", company: "C & D", location: "Austin, TX",
    type: "Full-time", posted: "2026-10-01", validThrough: "2026-12-01", applyUrl: "https://example.com",
    description: ["a </script> b \u2028 c"] };
  const s = safeJson(buildJsonLd(job));
  assert.ok(!s.includes("</script"));
  assert.ok(!s.includes("\u2028"));
  assert.equal(JSON.parse(s).title, job.title);
});

test("expired listings leave the board and sitemap; real jobs keep a noindex closed stub, the placeholder page is removed", () => {
  const dir = sandbox();
  const r = build({ root: dir, now: NOW, log: quiet });
  assert.ok(r.droppedExpired.includes("fapia-board"));
  assert.ok(r.closedPages.includes("fapia-board"));
  assert.match(fs.readFileSync(path.join(dir, "jobs", "fapia-board.html"), "utf8"), /<h1>This position has closed<\/h1>/);
  const sm = fs.readFileSync(path.join(dir, "sitemap.xml"), "utf8");
  assert.ok(!sm.includes("fapia-board"));
  assert.ok(sm.includes("<loc>https://openpajobs.com/about.html</loc>"));
  assert.ok(!JSON.parse(fs.readFileSync(path.join(dir, "jobs.active.json"))).some((j) => j.id === "fapia-board"));
  // far future: everything defaulted expires
  const r2 = build({ root: dir, now: new Date("2027-06-01T00:00:00Z"), log: quiet });
  assert.equal(r2.active, 0);
  // the internal founding placeholder is not a job: once expired, its page is removed, not turned into a closed stub
  assert.ok(r2.droppedExpired.includes("founding-placeholder"));
  assert.ok(!r2.closedPages.includes("founding-placeholder"));
  assert.ok(!fs.existsSync(path.join(dir, "jobs", "founding-placeholder.html")));
});

test("build is deterministic", () => {
  const dir = sandbox();
  build({ root: dir, now: NOW, log: quiet });
  const snap = () => ["sitemap.xml", "index.html", "jobs.active.json", "jobs/coastal-ctg.html"].map((f) => fs.readFileSync(path.join(dir, f), "utf8"));
  const a = snap();
  build({ root: dir, now: NOW, log: quiet });
  assert.deepEqual(snap(), a);
});

test("merge: adds new, skips same id, flags likely duplicate, rejects malformed, moves files", () => {
  const dir = sandbox();
  for (const f of fs.readdirSync(FIX)) fs.copyFileSync(path.join(FIX, f), path.join(dir, "inbox", f));
  fs.writeFileSync(path.join(dir, "inbox", "2026-10-13.json"), "{ not json");
  const { summary } = mergeInbox({ root: dir, now: NOW, log: quiet });
  const [d1, d2, bad] = summary;
  assert.deepEqual(d1.added, ["fake-acme-licensed-pa-tampa", "fake-remote-ctg"]);
  assert.deepEqual(d1.duplicates.map((d) => d.id), ["coastal-ctg"]);
  assert.deepEqual(d2.added, ["fake-acme-licensed-pa-tampa-2"]);
  assert.equal(d2.likelyDuplicates[0].matches, "fake-acme-licensed-pa-tampa");
  assert.equal(d2.rejected.length, 4);
  const reasons = d2.rejected.map((r) => r.reasons.join(";")).join("\n");
  for (const s of ["id must be", "title required", "posted must be", "applyUrl", "sourceUrl", "description", "validThrough must", "already in the past", "not an object", "employmentType"])
    assert.ok(reasons.includes(s), s);
  assert.ok(bad.fileError);
  assert.ok(fs.existsSync(path.join(dir, "inbox", "processed", "2026-10-11.json")));
  assert.ok(fs.existsSync(path.join(dir, "inbox", "rejected", "2026-10-13.json")));
  assert.ok(!fs.existsSync(path.join(dir, "inbox", "2026-10-11.json")));
  const jobs = JSON.parse(fs.readFileSync(path.join(dir, "jobs.json")));
  assert.equal(jobs.filter((j) => j.id === "coastal-ctg").length, 1);
  assert.equal(jobs.find((j) => j.id === "coastal-ctg").company, "Coastal Claims Services");
  // built pages for merged jobs, valid JSON-LD, sourceUrl attribution visible
  const [x] = ld(dir, "fake-acme-licensed-pa-tampa");
  assert.deepEqual(checkGoogleJobPosting(x), []);
  assert.equal(x.employmentType, "FULL_TIME");
  assert.equal(x.validThrough, "2026-12-10T23:59:59Z");
  const html = fs.readFileSync(path.join(dir, "jobs", "fake-acme-licensed-pa-tampa.html"), "utf8");
  assert.ok(html.includes("https://example.com/fake/source/1"));
  assert.equal((html.match(/<\/script>/g) || []).length, (html.match(/<script/g) || []).length);
  // re-running with no inbox files is a no-op on jobs.json
  const before = fs.readFileSync(path.join(dir, "jobs.json"), "utf8");
  mergeInbox({ root: dir, now: NOW, log: quiet });
  assert.equal(fs.readFileSync(path.join(dir, "jobs.json"), "utf8"), before);
});

test("validateRecord accepts a good record", () => {
  const good = JSON.parse(fs.readFileSync(path.join(FIX, "2026-10-11.json")))[0];
  assert.deepEqual(validateRecord(good, NOW), []);
});

test("retired listings with redirectTo keep a noindex redirect stub to the active replacement", () => {
  const dir = sandbox();
  const p = path.join(dir, "jobs.json");
  const jobs = JSON.parse(fs.readFileSync(p, "utf8"));
  jobs.find((j) => j.id === "fapia-board").redirectTo = "rockwall-austin";
  fs.writeFileSync(p, JSON.stringify(jobs));
  const r = build({ root: dir, now: NOW, log: quiet });
  assert.equal(r.redirects["fapia-board"], "rockwall-austin");
  const html = fs.readFileSync(path.join(dir, "jobs", "fapia-board.html"), "utf8");
  assert.match(html, /http-equiv="refresh" content="0; url=\/jobs\/rockwall-austin\.html"/);
  assert.match(html, /name="robots" content="noindex/);
  assert.equal(extractJsonLd(html).length, 0);
  assert.ok(!fs.readFileSync(path.join(dir, "sitemap.xml"), "utf8").includes("fapia-board"));
  assert.ok(!JSON.parse(fs.readFileSync(path.join(dir, "jobs.active.json"))).some((j) => j.id === "fapia-board"));
});

// ---------- paid Featured listings ----------
const FEATURE_URL = "https://buy.stripe.com/7sY4gA1gg3X70W24PLd3i02";
const FEATURE_LABEL = "Feature your listing — $49 for 30 days";

function featuredSandbox(overrides) {
  const dir = sandbox();
  const p = path.join(dir, "jobs.json");
  const jobs = JSON.parse(fs.readFileSync(p, "utf8"));
  for (const [id, o] of Object.entries(overrides)) Object.assign(jobs.find((j) => j.id === id), o);
  fs.writeFileSync(p, JSON.stringify(jobs, null, 2));
  return dir;
}
const page = (dir, id) => fs.readFileSync(path.join(dir, "jobs", `${id}.html`), "utf8");
const idxOrder = (dir) =>
  [...fs.readFileSync(path.join(dir, "index.html"), "utf8").matchAll(/<li><a href="\/jobs\/([^"]+)\.html"/g)].map((m) => m[1]);

test("featured_until is inclusive of its day; expired or undated featured is not featured", () => {
  const dir = featuredSandbox({
    "rockwall-austin": { featured: true, featured_until: "2026-10-12" }, // today (NOW is 2026-10-12 22:00Z)
    "coastal-ctg": { featured: true, featured_until: "2026-10-11" }, // yesterday
    "avalo-pa-1099": { featured: true }, // no end date -> fail closed
    "aaa-pa": { featured: false, featured_until: "2027-01-01" }, // not opted in
  });
  const report = build({ root: dir, now: NOW, log: quiet });
  assert.deepEqual(report.featuredNow, ["rockwall-austin"]);
  assert.ok(report.featuredProblems["avalo-pa-1099"]);
  assert.match(page(dir, "rockwall-austin"), /class="job-badge is-featured job-page-featured"/);
  for (const id of ["coastal-ctg", "avalo-pa-1099", "aaa-pa"]) assert.doesNotMatch(page(dir, id), /is-featured/);
  assert.equal(idxOrder(dir)[0], "rockwall-austin");
});

test("a featured listing drops off after featured_until with no data edit (only a rebuild)", () => {
  const dir = featuredSandbox({ "rockwall-austin": { featured: true, featured_until: "2026-10-12" } });
  build({ root: dir, now: NOW, log: quiet });
  assert.match(page(dir, "rockwall-austin"), /is-featured/);
  assert.equal(idxOrder(dir)[0], "rockwall-austin");
  build({ root: dir, now: new Date("2026-10-13T00:00:01Z"), log: quiet });
  assert.doesNotMatch(page(dir, "rockwall-austin"), /is-featured/);
  assert.notEqual(idxOrder(dir)[0], "rockwall-austin");
});

test("every listing page has the Feature button (new tab); JSON-LD stays valid and identical for featured jobs", () => {
  const dir = featuredSandbox({});
  build({ root: dir, now: NOW, log: quiet });
  const plainLd = ld(dir, "rockwall-austin");
  const dir2 = featuredSandbox({ "rockwall-austin": { featured: true, featured_until: "2026-11-12" } });
  build({ root: dir2, now: NOW, log: quiet });
  assert.deepEqual(ld(dir2, "rockwall-austin"), plainLd);
  assert.deepEqual(checkGoogleJobPosting(ld(dir2, "rockwall-austin")[0]), []);
  for (const f of fs.readdirSync(path.join(dir2, "jobs")).filter((f) => f.endsWith(".html"))) {
    const h = fs.readFileSync(path.join(dir2, "jobs", f), "utf8");
    if (h.includes('http-equiv="refresh"') || h.includes("<h1>This position has closed</h1>")) continue; // redirect / closed stubs are not listings
    const id = f.replace(/\.html$/, "");
    assert.ok(h.includes(`href="${FEATURE_URL}?client_reference_id=${id}" target="_blank" rel="noopener noreferrer">${FEATURE_LABEL}</a>`), f);
    assert.doesNotMatch(h, /coming later|may come later/i, f);
  }
});

test("Featured link: listing id goes to Stripe as client_reference_id; ids Stripe would reject fall back to the plain link", async () => {
  const { featureUrlForJob } = await import("../scripts/lib/jobs.mjs");
  assert.equal(featureUrlForJob("coastal-ctg"), `${FEATURE_URL}?client_reference_id=coastal-ctg`);
  assert.equal(featureUrlForJob("A_b-9"), `${FEATURE_URL}?client_reference_id=A_b-9`);
  for (const bad of ["a b", "a&b", "a=b", "x".repeat(201), "", null]) assert.equal(featureUrlForJob(bad), FEATURE_URL, String(bad));
  const dir = featuredSandbox({});
  build({ root: dir, now: NOW, log: quiet });
  const active = JSON.parse(fs.readFileSync(path.join(dir, "jobs.active.json"), "utf8"));
  for (const j of active) {
    assert.match(j.id, /^[A-Za-z0-9_-]{1,200}$/, j.id);
    assert.ok(page(dir, j.id).includes(`client_reference_id=${j.id}"`), j.id);
  }
  // A second build (the daily rebuild) keeps the parameterized links.
  build({ root: dir, now: NOW, log: quiet });
  assert.ok(page(dir, "coastal-ctg").includes(`href="${FEATURE_URL}?client_reference_id=coastal-ctg"`));
  for (const f of ["post.html", "pricing.html", "for-employers.html"]) {
    assert.ok(!fs.readFileSync(path.join(dir, f), "utf8").includes("client_reference_id"), f);
  }
});

test("post/pricing/for-employers carry the button and no 'coming later' copy", () => {
  for (const f of ["post.html", "pricing.html", "for-employers.html"]) {
    const h = fs.readFileSync(path.join(ROOT, f), "utf8");
    assert.ok(h.includes(`href="${FEATURE_URL}" target="_blank" rel="noopener noreferrer">${FEATURE_LABEL}</a>`), f);
    assert.doesNotMatch(h, /coming later|may come later|come next|featuring TBD/i, f);
  }
});

test("featured fields are validated on inbox records", () => {
  const base = { id: "x", title: "T", company: "C", location: "Austin, TX", type: "Licensed PA", posted: "2026-10-01",
    applyUrl: "https://example.com", sourceUrl: "https://example.com", validThrough: "2026-12-01", description: ["d"] };
  assert.deepEqual(validateRecord({ ...base, featured: true, featured_until: "2026-11-01" }, NOW), []);
  assert.ok(validateRecord({ ...base, featured: "yes" }, NOW).length);
  assert.ok(validateRecord({ ...base, featured: true, featured_until: "11/01/2026" }, NOW).length);
  assert.ok(validateRecord({ ...base, featured: true }, NOW).length);
});

test("GA4: every page head loads gtag.js async; job pages carry event params; static pages carry no job params", () => {
  const dir = sandbox();
  build({ root: dir, now: NOW, log: quiet });
  const GA = /<head>[\s\S]*<script async src="https:\/\/www\.googletagmanager\.com\/gtag\/js\?id=G-RJ2FD6L55V"><\/script>[\s\S]*<\/head>/;
  const pages = [
    ...fs.readdirSync(dir).filter((f) => f.endsWith(".html")),
    ...fs.readdirSync(path.join(dir, "locations")).map((f) => `locations/${f}`),
    ...fs.readdirSync(path.join(dir, "jobs")).filter((f) => f.endsWith(".html")).map((f) => `jobs/${f}`),
  ];
  for (const f of pages) {
    const html = fs.readFileSync(path.join(dir, f), "utf8");
    assert.match(html, GA, f);
    assert.equal(html.split("gtag/js?id=").length - 1, 1, `${f}: exactly one gtag include`);
  }
  const jobHtml = fs.readFileSync(path.join(dir, "jobs", "coastal-ctg.html"), "utf8");
  assert.match(jobHtml, /<section class="job-page" data-job-id="coastal-ctg" data-company="[^"]+" data-state="[A-Z]*" data-remote="true" data-featured="(true|false)">/);
  const austin = fs.readFileSync(path.join(dir, "jobs", "rockwall-austin.html"), "utf8");
  assert.match(austin, /data-state="TX" data-remote="false"/);
});

test("thanks-featured.html exists, is noindex, fires featured_purchase and stays out of the sitemap", () => {
  const html = fs.readFileSync(path.join(ROOT, "thanks-featured.html"), "utf8");
  assert.match(html, /data-ga-event="featured_purchase"/);
  assert.match(html, /name="robots" content="noindex/);
  assert.match(html, /gtag\/js\?id=G-RJ2FD6L55V/);
  assert.ok(!fs.readFileSync(path.join(ROOT, "sitemap.xml"), "utf8").includes("thanks-featured"));
  assert.match(fs.readFileSync(path.join(ROOT, "privacy.html"), "utf8"), /Google Analytics/);
});

test("main.js: featured_purchase fires only with a Stripe session_id, once per session id; bare visits fire featured_thanks_view", () => {
  const js = fs.readFileSync(path.join(ROOT, "main.js"), "utf8");
  assert.match(js, /get\("session_id"\)/);
  assert.match(js, /\/\^cs_\[A-Za-z0-9_\]\+\$\/\.test\(csid\)/);
  assert.match(js, /track\("featured_thanks_view"\)/);
  assert.doesNotMatch(js, /sessionStorage\.getItem\("opj-featured-purchase"\)/);
});

test("validThrough defaults to posted + 30 days when the record has none", () => {
  assert.equal(resolveValidThrough({ posted: "2026-10-01" }).value, "2026-10-31T23:59:59Z");
});

test("sponsor slots: unsold by default, filled from sponsors.json, windows and bad entries fail closed", () => {
  const dir = sandbox();
  build({ root: dir, now: NOW, log: quiet });
  const read = (rel) => fs.readFileSync(path.join(dir, rel), "utf8");
  for (const rel of ["index.html", "become-a-public-adjuster.html", "remote.html", "locations/fl.html", "locations/tx.html", "jobs/rockwall-austin.html"]) {
    assert.match(read(rel), /data-sponsor-slot="site_footer"[\s\S]*?href="\/sponsor\.html">Your company here: founding sponsor spot, \$99\/mo/, rel);
  }
  // Homepage sponsor slot shows the ClaimHive house ad while unsold (Josh, Dec 16, 2026); footer slot unchanged.
  assert.match(read("index.html"), /<!--SPONSOR:site-home:START--><a class="ch-ad ch-banner" href="https:\/\/claimhive\.app\/\?utm_source=openpajobs&amp;utm_medium=header-ad"/);
  assert.doesNotMatch(read("index.html"), /data-sponsor-slot="site_home"/);
  assert.doesNotMatch(read("jobs/rockwall-austin.html"), /ch-banner/);
  assert.match(read("remote.html"), /data-sponsor-slot="page_remote"[\s\S]*?\$49\/mo/);
  assert.match(read("sponsor.html"), /<!--STAT:listings-->\d+<!--\/STAT-->/);
  assert.match(read("sitemap.xml"), /openpajobs\.com\/sponsor\.html/);
  // sponsor.html says what is in the homepage slot today (ClaimHive house ad while the site slot is unsold).
  assert.match(read("sponsor.html"), /<!--SITE-SLOT-NOTE:START--><p>The founding site sponsor spot is open\. Until a sponsor buys it, the homepage slot shows an ad for ClaimHive/);

  fs.writeFileSync(path.join(dir, "sponsors.json"), JSON.stringify({
    site: { name: "Acme Estimating", url: "https://acme.example/", logo: "/logos/acme.png", start: "2026-10-01", end: null },
    pages: {
      "become-a-public-adjuster": { name: "Future Co", url: "https://future.example/", start: "2026-11-01", end: null },
      remote: { name: "Old Co", url: "https://old.example/", start: "2026-09-01", end: "2026-10-01" },
      florida: { name: "Bad Co", url: "http://bad.example/", start: "nope" },
    },
  }));
  const r = build({ root: dir, now: NOW, log: quiet });
  const idx = read("index.html");
  assert.match(idx, /<a class="sponsor-link" href="https:\/\/acme\.example\/" rel="sponsored noopener" target="_blank" data-sponsor="Acme Estimating">/);
  assert.match(idx, /class="sponsor-open" href="\/sponsor\.html" hidden>/);
  assert.match(idx, /data-sponsor-slot="site_home"/); // a live site sponsor replaces the ClaimHive ad
  assert.doesNotMatch(idx, /ch-banner/);
  assert.match(read("jobs/rockwall-austin.html"), /data-sponsor="Acme Estimating"/);
  assert.match(read("become-a-public-adjuster.html"), /data-sponsor-start="2026-11-01" aria-label="Sponsor"><span class="sponsor-label">[^<]*<\/span><span class="sponsor-body" hidden>/);
  assert.doesNotMatch(read("remote.html"), /Old Co/);
  assert.doesNotMatch(read("locations/fl.html"), /Bad Co/);
  assert.ok(r.sponsorProblems.florida.length);
  assert.match(read("sponsor.html"), /Taken \(Acme Estimating\)/);
  assert.match(read("sponsor.html"), /The founding site sponsor spot is taken by Acme Estimating\./);
  assert.doesNotMatch(read("sponsor.html"), /shows an ad for ClaimHive/);
  // Second build keeps the note (daily rebuild does not wipe it).
  build({ root: dir, now: NOW, log: quiet });
  assert.match(read("sponsor.html"), /taken by Acme Estimating/);
});

test("home Location filter: options from active listings (Remote first, states A–Z, counts) and job locs in the feed", () => {
  const dir = sandbox();
  build({ root: dir, now: NOW, log: quiet });
  const idx = fs.readFileSync(path.join(dir, "index.html"), "utf8");
  assert.match(idx, /<label class="sr-only" for="filter-loc">Location<\/label><select id="filter-loc" class="filter-chip"><option value="">All locations<\/option><!--LOCS:START-->/);
  const opts = [...idx.match(/<!--LOCS:START-->([\s\S]*?)<!--LOCS:END-->/)[1].matchAll(/<option value="([^"]+)">([^<]+) \((\d+)\)<\/option>/g)];
  assert.ok(opts.length > 1);
  assert.equal(opts[0][1], "remote");
  const names = opts.slice(1).map((o) => o[2]);
  assert.deepEqual(names, [...names].sort((a, b) => a.localeCompare(b)));
  const feed = JSON.parse(fs.readFileSync(path.join(dir, "jobs.active.json"), "utf8"));
  for (const [, value, , count] of opts) assert.equal(feed.filter((j) => (j.locs || []).includes(value)).length, Number(count), value);
  assert.ok(feed.find((j) => j.id === "rockwall-austin").locs.includes("TX"));
  // idempotent: a second build doesn't duplicate the select
  build({ root: dir, now: NOW, log: quiet });
  assert.equal((fs.readFileSync(path.join(dir, "index.html"), "utf8").match(/id="filter-loc"/g) || []).length, 1);
});

test("merge: same posting URL + company + city + title under a new id is skipped; shared careers URLs are not", () => {
  const base = (o) => ({ company: "Acme PA", type: "Licensed PA", posted: "2026-10-10", validThrough: "2026-12-31",
    description: ["x"], applyUrl: o.sourceUrl, ...o });
  const existing = [
    base({ id: "acme-pa-tampa", title: "Licensed Public Adjuster – Tampa", location: "Tampa, FL (hybrid)", sourceUrl: "https://acme.bamboohr.com/careers/27" }),
    base({ id: "acme-pa-dallas", title: "Licensed Public Adjuster", location: "Dallas, TX", sourceUrl: "https://acme.com/careers" }),
  ];
  const incoming = [
    // same job, new id, tracking param, reworded title/location -> skip
    base({ id: "acme-tampa-new", title: "Licensed Public Adjuster - Tampa, FL", location: "Tampa, FL", sourceUrl: "https://www.acme.bamboohr.com/careers/27/?utm_source=x&source=li" }),
    // shared generic careers URL, different city -> add
    base({ id: "acme-pa-austin", title: "Licensed Public Adjuster", location: "Austin, TX", sourceUrl: "https://acme.com/careers" }),
    // shared careers URL, same city, different role -> add
    base({ id: "acme-estimator-dallas", title: "Estimator", location: "Dallas, TX", sourceUrl: "https://acme.com/careers" }),
    // same company + city, different URL -> add but flag
    base({ id: "acme-tampa-contact", title: "Licensed Public Adjuster — Tampa, FL", location: "Tampa, FL", sourceUrl: "https://acme.com/contact/" }),
  ];
  const r = mergeRecords(existing, incoming, NOW);
  assert.deepEqual(r.urlDuplicates.map((d) => [d.id, d.matches]), [["acme-tampa-new", "acme-pa-tampa"]]);
  assert.deepEqual(r.added, ["acme-pa-austin", "acme-estimator-dallas", "acme-tampa-contact"]);
  assert.ok(r.likelyDuplicates.some((d) => d.id === "acme-tampa-contact" && d.matches === "acme-pa-tampa"));
  assert.equal(normUrl("https://x.com/jobs?id=5&utm_campaign=a"), "x.com/jobs?id=5");
});
