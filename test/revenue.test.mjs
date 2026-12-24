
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
