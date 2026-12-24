
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { buildJsonLd, applicantLocationRequirement, checkGoogleJobPosting, extractJsonLd } from "../scripts/lib/jobs.mjs";
import { sandbox, quiet, ROOT, activeIds, page } from "./helpers.mjs";
import { build } from "../scripts/build.mjs";

// ---------- 1. country-level applicantLocationRequirements ----------
const remoteJob = (applicantRegions) => ({
  id: "remote-x", title: "Remote Public Adjuster", company: "Coastal Claims Services", location: "Remote (United States)",
  type: "Licensed PA", posted: "2026-11-23", validThrough: "2027-01-16", applyUrl: "https://example.com/job",
  description: ["Remote role."], remote: true, ...(applicantRegions ? { applicantRegions } : {}),
});

test("applicantLocationRequirements: country-level values become Country USA, states stay State", () => {
  for (const v of ["US", "USA", "United States", "us", " U.S. "]) {
    assert.deepEqual(applicantLocationRequirement(v), { "@type": "Country", name: "USA" }, v);
  }
  assert.deepEqual(applicantLocationRequirement("TX"), { "@type": "State", name: "Texas" });
  assert.deepEqual(buildJsonLd(remoteJob(["US"])).applicantLocationRequirements, [{ "@type": "Country", name: "USA" }]);
  assert.deepEqual(buildJsonLd(remoteJob(["FL", "TX"])).applicantLocationRequirements,
    [{ "@type": "State", name: "Florida" }, { "@type": "State", name: "Texas" }]);
  // no applicantRegions keeps the existing default
  assert.deepEqual(buildJsonLd(remoteJob()).applicantLocationRequirements, { "@type": "Country", name: "US" });
});

test("validators flag a State named with a country, and every built JobPosting passes", () => {
  const bad = { ...buildJsonLd(remoteJob(["TX"])), applicantLocationRequirements: [{ "@type": "State", name: "US" }] };
  assert.ok(checkGoogleJobPosting(bad).some((p) => /State "US" is a country/.test(p)));
  const badType = { ...buildJsonLd(remoteJob(["TX"])), applicantLocationRequirements: [{ "@type": "Place", name: "Texas" }] };
  assert.ok(checkGoogleJobPosting(badType).some((p) => /bad @type Place/.test(p)));
  assert.deepEqual(checkGoogleJobPosting(buildJsonLd(remoteJob(["US"]))), []);

  const dir = sandbox();
  build({ root: dir, now: new Date(), log: quiet });
  const coastal = extractJsonLd(page(dir, "coastal-claims-cradle-to-grave-adjuster-remote"));
  assert.deepEqual(coastal[0].applicantLocationRequirements, [{ "@type": "Country", name: "USA" }]);
  let checked = 0;
  for (const f of fs.readdirSync(path.join(dir, "jobs")).filter((f) => f.endsWith(".html"))) {
    for (const b of extractJsonLd(fs.readFileSync(path.join(dir, "jobs", f), "utf8"))) {
      checked++;
      assert.deepEqual(checkGoogleJobPosting(b), [], f);
      for (const a of [].concat(b.applicantLocationRequirements || [])) {
        assert.ok(!(a["@type"] === "State" && /^(us|usa|united states)$/i.test(a.name)), f);
      }
    }
  }
  assert.ok(checked > 100, "checked " + checked);
});

// ---------- 2. Featured upsell after a successful post-a-job submit ----------
test("main.js: post-submit success on post.html offers the $49 Featured link (tracked as featured_click); JS_VERSION bumped everywhere", () => {
  const js = fs.readFileSync(path.join(ROOT, "main.js"), "utf8");
  assert.match(js, /statusEl\.id === "post-status"/);
  assert.match(js, /var FEATURE_URL = "https:\/\/buy\.stripe\.com\/7sY4gA1gg3X70W24PLd3i02";/);
  assert.ok(js.includes("Got it — check your inbox soon. Want this job pinned to the top of the board?"));
  // the existing delegated click handler records featured_click for any buy.stripe.com link
  assert.match(js, /href\.indexOf\(FEATURE_HOST\) === 0\) \{\s*track\("featured_click"/);
  const jobsLib = fs.readFileSync(path.join(ROOT, "scripts", "lib", "jobs.mjs"), "utf8");
  const v = jobsLib.match(/JS_VERSION = "([^"]+)"/)[1];
  assert.notEqual(v, "20261217a");
  const files = [
    ...fs.readdirSync(ROOT).filter((f) => f.endsWith(".html")),
    ...fs.readdirSync(path.join(ROOT, "locations")).map((f) => "locations/" + f),
    ...fs.readdirSync(path.join(ROOT, "jobs")).filter((f) => f.endsWith(".html")).map((f) => "jobs/" + f),
  ];
  for (const f of files) {
    const h = fs.readFileSync(path.join(ROOT, f), "utf8");
    for (const m of h.matchAll(/main\.js\?v=([^"]+)"/g)) assert.equal(m[1], v, f);
  }
  assert.ok(fs.readFileSync(path.join(ROOT, "post.html"), "utf8").includes("main.js?v=" + v + '"'));
});

// ---------- 3. expired listings stay as noindex closed stubs ----------
test("expired listings render noindex closed stubs with links to open roles, never in the sitemap or feed", () => {
  const dir = sandbox();
  const r = build({ root: dir, now: new Date(), log: quiet });
  assert.ok(r.closedPages.includes("metro-4457368009-nationwide"));
  const h = page(dir, "metro-4457368009-nationwide");
  assert.match(h, /<meta name="robots" content="noindex, follow" \/>/);
  assert.match(h, /<h1>This position has closed<\/h1>/);
  assert.equal(extractJsonLd(h).length, 0);
  assert.doesNotMatch(h, /JobPosting/);
  assert.doesNotMatch(h, /http-equiv="refresh"/);
  const active = new Set(activeIds(dir));
  const links = [...h.matchAll(/href="\/jobs\/([^"/]+)\.html"/g)].map((m) => m[1]);
  assert.ok(links.length > 0, "links to open roles at the firm");
  for (const id of links) assert.ok(active.has(id), id + " is active");
  assert.match(h, /href="\/jobs\/remote\/"/);
  assert.match(h, /href="\/#jobs"/);
  const sm = fs.readFileSync(path.join(dir, "sitemap.xml"), "utf8");
  const feed = new Set(activeIds(dir));
  for (const id of r.closedPages) {
    assert.ok(!sm.includes("/jobs/" + id + ".html<"), id + " not in sitemap");
    assert.ok(!feed.has(id), id + " not in feed");
    const stub = page(dir, id);
    assert.match(stub, /noindex, follow/, id);
    assert.equal(extractJsonLd(stub).length, 0, id);
    for (const m of stub.matchAll(/href="(\/[^"]*)"/g)) {
      const u = m[1].split("#")[0];
      const fp = u.endsWith("/") ? path.join(dir, u, "index.html") : path.join(dir, u);
      assert.ok(fs.existsSync(fp), id + " links to missing " + u);
    }
  }
  // redirect stubs are unchanged
  assert.match(page(dir, "rockwall-austin"), /http-equiv="refresh"/);
  // active listing pages keep their JobPosting
  assert.equal(extractJsonLd(page(dir, "coastal-claims-cradle-to-grave-adjuster-remote"))[0]["@type"], "JobPosting");
  // idempotent
  const snap = () => r.closedPages.map((id) => page(dir, id)).join("\n") + sm;
  const a = snap();
  build({ root: dir, now: new Date(), log: quiet });
  assert.equal(snap(), a);
});

// ---------- 4. Featured preview pages for employer outreach (/feature/<id>.html) ----------
test("feature previews: one noindex page per active listing with both cards, exact Stripe link, none in sitemap, stale pages removed", () => {
  const dir = sandbox();
  const r = build({ root: dir, now: new Date(), log: quiet });
  const ids = activeIds(dir);
  const files = fs.readdirSync(path.join(dir, "feature")).filter((f) => f.endsWith(".html")).sort();
  assert.equal(r.featurePreviews, ids.length);
  assert.deepEqual(files, ids.map((id) => id + ".html").sort());
  const sm = fs.readFileSync(path.join(dir, "sitemap.xml"), "utf8");
  assert.doesNotMatch(sm, /\/feature\//);
  const feed = JSON.parse(fs.readFileSync(path.join(dir, "jobs.active.json"), "utf8"));
  for (const j of feed) {
    const h = fs.readFileSync(path.join(dir, "feature", j.id + ".html"), "utf8");
    assert.match(h, /<meta name="robots" content="noindex, nofollow" \/>/, j.id);
    assert.equal(extractJsonLd(h).length, 0, j.id);
    assert.doesNotMatch(h, /JobPosting/, j.id);
    assert.ok(h.includes(`href="https://buy.stripe.com/7sY4gA1gg3X70W24PLd3i02?client_reference_id=${j.id}"`), j.id + " stripe link");
    assert.ok(h.includes(`data-job-id="${j.id}"`), j.id);
    assert.ok(h.includes(`href="/jobs/${j.id}.html">No thanks, keep my free listing</a>`), j.id);
    // real board card markup: one regular card and one card with the board's Featured class + badge
    assert.equal((h.match(/<article class="job">/g) || []).length, j.featured === true ? 0 : 1, j.id);
    assert.ok((h.match(/<article class="job job-featured">/g) || []).length >= 1, j.id);
    assert.ok(h.includes('<span class="job-badge is-featured">Featured</span>'), j.id);
    if (j.logo) assert.ok(h.includes(`<img src="${j.logo}" alt="" />`), j.id + " logo");
    assert.doesNotMatch(h, /<form/i, j.id);
  }
  // the 4 outreach listings
  for (const id of ["swift-public-adjusters-licensed-pa-sales-denver-co", "shoreline-pa-producing-public-adjuster-florida",
    "crestview-pa-public-adjusters-ny-nj-pa-tx-fl", "gavnat-sales-public-adjuster-colorado"]) {
    assert.ok(ids.includes(id), id + " active");
    assert.ok(fs.existsSync(path.join(dir, "feature", id + ".html")), id);
  }
  // stale preview for a listing that is no longer active is removed on the next build
  fs.writeFileSync(path.join(dir, "feature", "metro-4457368009-nationwide.html"), "stale");
  fs.writeFileSync(path.join(dir, "feature", "gone-listing.html"), "stale");
  const r2 = build({ root: dir, now: new Date(), log: quiet });
  assert.ok(!fs.existsSync(path.join(dir, "feature", "metro-4457368009-nationwide.html")));
  assert.ok(!fs.existsSync(path.join(dir, "feature", "gone-listing.html")));
  assert.ok(r2.removedPages.includes("feature/gone-listing.html"));
  assert.equal(fs.readdirSync(path.join(dir, "feature")).length, ids.length);
  // idempotent
  const snap = () => fs.readdirSync(path.join(dir, "feature")).sort().map((f) => f + fs.readFileSync(path.join(dir, "feature", f), "utf8")).join("\n");
  const a = snap();
  build({ root: dir, now: new Date(), log: quiet });
  assert.equal(snap(), a);
});

test("feature preview card markup matches main.js renderJobCard classes", () => {
  const js = fs.readFileSync(path.join(ROOT, "main.js"), "utf8");
  for (const s of [`'<article class="job' +`, '(featured ? " job-featured" : "")', '<span class="job-badge is-featured">Featured</span>',
    '<div class="job-mark has-logo" aria-hidden="true"><img src="', '<span class="job-company">', '<div class="job-aside">']) {
    assert.ok(js.includes(s), "main.js has " + s);
  }
});

// ---------- 5. Featured roles top section and tinted Featured cards (Josh, Dec 24, 2026) ----------
const FEATURED_SECTION_OPEN =
  '<section class="featured-section" aria-labelledby="featured-roles-title"><div class="featured-section-head">' +
  '<h2 class="featured-section-title" id="featured-roles-title">Featured roles</h2><span class="featured-section-pin">Pinned at the top</span></div><div class="jobs-group">';

test("main.js: Featured listings render inside the Featured roles top section; the section only exists when a Featured listing does", () => {
  const js = fs.readFileSync(path.join(ROOT, "main.js"), "utf8");
  assert.ok(js.includes("'<section class=\"featured-section\" aria-labelledby=\"featured-roles-title\">' +"));
  assert.ok(js.includes("'<h2 class=\"featured-section-title\" id=\"featured-roles-title\">Featured roles</h2>' +"));
  assert.ok(js.includes("'<span class=\"featured-section-pin\">Pinned at the top</span>' +"));
  // section is emitted only inside `if (featured.length)`, and the regular list gets its own heading below it
  assert.match(js, /if \(featured\.length\) \{\s*(\/\/[^\n]*\n\s*)?html \+=\s*'<section class="featured-section"/);
  assert.match(js, /if \(rest\.length\) \{\s*if \(featured\.length\) \{\s*html \+= '<p class="jobs-label jobs-label-all">All open roles<\/p>';/);
  assert.doesNotMatch(js, /<p class="jobs-label">Featured<\/p>/);
  assert.ok(js.includes('(featured ? " job-featured" : "")'));
});

test("polish.css (loaded last) gives Featured cards a distinct tinted background and accent border in light and dark mode", () => {
  const css = fs.readFileSync(path.join(ROOT, "polish.css"), "utf8");
  const rule = css.match(/\.job\.job-featured,\s*\.job\.job-featured:hover \{([^}]*)\}/);
  assert.ok(rule, "featured card rule");
  assert.match(rule[1], /background: var\(--feat-card-bg\)/);
  assert.match(rule[1], /border-color: var\(--feat-card-border\)/);
  for (const v of ["--feat-card-bg", "--feat-card-border", "--feat-section-bg", "--feat-badge-bg"]) {
    assert.equal((css.match(new RegExp(v + ":", "g")) || []).length, 2, v + " defined for light and dark");
  }
  assert.match(css, /\.featured-section \{[^}]*background: var\(--feat-section-bg\)/);
  assert.match(css, /\.job-badge\.is-featured \{[^}]*background: var\(--feat-badge-bg\)/);
  assert.doesNotMatch(css.slice(css.indexOf("Featured roles: own tinted section")), /!important/);
  // root cause stays documented: board-b.css re-declares the .job border shorthand after styles.css
  assert.match(fs.readFileSync(path.join(ROOT, "board-b.css"), "utf8"), /\.job \{[^}]*border: 1px solid var\(--line\)/);
});

test("every page loads the bumped polish.css and main.js versions", () => {
  const v = fs.readFileSync(path.join(ROOT, "scripts", "lib", "jobs.mjs"), "utf8").match(/JS_VERSION = "([^"]+)"/)[1];
  const files = [
    ...fs.readdirSync(ROOT).filter((f) => f.endsWith(".html")),
    ...fs.readdirSync(path.join(ROOT, "locations")).filter((f) => f.endsWith(".html")).map((f) => "locations/" + f),
    ...fs.readdirSync(path.join(ROOT, "jobs")).filter((f) => f.endsWith(".html")).map((f) => "jobs/" + f),
    ...fs.readdirSync(path.join(ROOT, "feature")).filter((f) => f.endsWith(".html")).map((f) => "feature/" + f),
  ];
  let checked = 0;
  for (const f of files) {
    const h = fs.readFileSync(path.join(ROOT, f), "utf8");
    for (const m of h.matchAll(/polish\.css\?v=([^"]+)"/g)) { assert.equal(m[1], "20261224c", f); checked++; }
    for (const m of h.matchAll(/main\.js\?v=([^"]+)"/g)) assert.equal(m[1], v, f);
  }
  assert.ok(checked > 300, "checked " + checked);
});

test("feature previews: Featured block uses the board's real Featured roles section, tinted card and regular-count cue", () => {
  const feed = JSON.parse(fs.readFileSync(path.join(ROOT, "jobs.active.json"), "utf8"));
  const featuredNow = feed.filter((j) => j.featured === true).length;
  for (const j of feed) {
    const h = fs.readFileSync(path.join(ROOT, "feature", j.id + ".html"), "utf8");
    const block = h.slice(h.indexOf('aria-labelledby="fp-featured"'), h.indexOf('class="fp-gets"'));
    assert.ok(block.includes(FEATURED_SECTION_OPEN + '<article class="job job-featured">'), j.id);
    assert.ok(block.includes('<p class="jobs-label jobs-label-all fp-all-label">All open roles</p>'), j.id);
    const regular = feed.length - featuredNow - (j.featured === true ? 0 : 1);
    assert.ok(block.includes(`Sits above all ${regular} regular listings on the board.`), j.id);
    const nowBlock = h.slice(h.indexOf('aria-labelledby="fp-now"'), h.indexOf('aria-labelledby="fp-featured"'));
    if (j.featured !== true) assert.doesNotMatch(nowBlock, /featured-section/, j.id);
    assert.match(h, /<meta name="robots" content="noindex, nofollow" \/>/, j.id);
    assert.ok(h.includes(`href="https://buy.stripe.com/7sY4gA1gg3X70W24PLd3i02?client_reference_id=${j.id}"`), j.id);
  }
  // the preview's section markup is the same string main.js builds
  const js = fs.readFileSync(path.join(ROOT, "main.js"), "utf8");
  const lib = fs.readFileSync(path.join(ROOT, "scripts", "lib", "feature-preview.mjs"), "utf8");
  for (const s of ['<section class="featured-section" aria-labelledby="featured-roles-title">', '<div class="featured-section-head">',
    '<h2 class="featured-section-title" id="featured-roles-title">Featured roles</h2>', '<span class="featured-section-pin">Pinned at the top</span>']) {
    assert.ok(js.includes("'" + s + "'"), "main.js " + s);
    assert.ok(lib.includes("'" + s + "'"), "feature-preview " + s);
  }
});
