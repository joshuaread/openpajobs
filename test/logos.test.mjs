import { test, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { build } from "../scripts/build.mjs";
import { firmSite, loadCompanies } from "../scripts/lib/jobs.mjs";
import { logoProblem, checkLogos } from "../scripts/lib/logos.mjs";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const NOW = new Date("2026-12-18T15:00:00Z");
const quiet = () => {};
const sandboxes = [];
after(() => { for (const dir of sandboxes) fs.rmSync(dir, { recursive: true, force: true }); });

function sandbox() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "opj-logos-"));
  sandboxes.push(dir);
  for (const f of fs.readdirSync(ROOT)) {
    if (["test", "inbox", "node_modules", "_gen", "ref", ".git"].includes(f)) continue;
    fs.cpSync(path.join(ROOT, f), path.join(dir, f), { recursive: true });
  }
  return dir;
}
const readJson = (p) => JSON.parse(fs.readFileSync(p, "utf8"));

test("data/companies.json: schema, and every logo file exists and is a valid image", () => {
  const companies = readJson(path.join(ROOT, "data", "companies.json"));
  const names = Object.keys(companies);
  assert.ok(names.length >= 44, `expected at least 44 companies, got ${names.length}`);
  for (const [name, c] of Object.entries(companies)) {
    assert.equal(typeof c, "object", name);
    assert.ok("domain" in c, `${name}: domain`);
    assert.match(c.checked || "", /^\d{4}-\d{2}-\d{2}$/, `${name}: checked date`);
    if (c.logo !== undefined) {
      assert.match(c.logo, /^\/logos\/companies\/[a-z0-9-]+\.(png|svg|webp|jpe?g)$/, `${name}: logo path`);
      assert.equal(logoProblem(ROOT, c.logo), null, `${name}: ${c.logo}`);
    }
  }
  assert.deepEqual(checkLogos(ROOT), []);
});

test("logoProblem rejects missing, empty, mislabeled, and out-of-folder files", () => {
  const dir = sandbox();
  assert.equal(logoProblem(dir, "/logos/companies/does-not-exist.png"), "file missing");
  fs.writeFileSync(path.join(dir, "logos", "companies", "empty.png"), "");
  assert.equal(logoProblem(dir, "/logos/companies/empty.png"), "empty file");
  fs.writeFileSync(path.join(dir, "logos", "companies", "fake.png"), "<html>not an image</html>");
  assert.equal(logoProblem(dir, "/logos/companies/fake.png"), "not a PNG");
  assert.equal(logoProblem(dir, "/logos/metro.svg"), "not a /logos/companies/ path");
  assert.equal(logoProblem(dir, "/logos/companies/../metro.svg"), "path escapes logos/companies");
});

test("firmSite: Cohen -> bestpublicadjusters.com, Tutwiler -> publicadjuster.com, jobs.gusto.com excluded", () => {
  const active = readJson(path.join(ROOT, "jobs.active.json"));
  const host = (c) => {
    const sites = active.filter((j) => j.company === c).map(firmSite);
    return sites.map((s) => (s ? new URL(s).hostname.replace(/^www\./, "") : null));
  };
  const cohen = host("Cohen & Associates Public Adjusters");
  assert.ok(cohen.length && cohen.every((h) => h === "bestpublicadjusters.com"), JSON.stringify(cohen));
  const tut = host("Tutwiler & Associates Public Adjusters");
  assert.ok(tut.length && tut.every((h) => h === "publicadjuster.com"), JSON.stringify(tut));
  assert.equal(firmSite({ applyUrl: "https://jobs.gusto.com/postings/x" }), null);
  assert.equal(firmSite({ sourceUrl: "https://jobs.gusto.com/postings/x", applyUrl: "https://swiftpublicadjusters.com/careers" }), "https://swiftpublicadjusters.com/");
  assert.equal(firmSite({ applyUrl: "https://job-boards.greenhouse.io/x/jobs/1" }), null);
});

test("build fills job.logo from data/companies.json; explicit logo wins; unknown company keeps initials", () => {
  const dir = sandbox();
  const companies = loadCompanies(dir);
  const jp = path.join(dir, "jobs.json");
  const jobs = readJson(jp);
  const known = jobs.find((j) => j.company === "True View Commercial");
  assert.ok(known, "True View Commercial listing present");
  const explicit = jobs.find((j) => j.id === "swift-public-adjusters-licensed-pa-sales-denver-co");
  explicit.logo = "/logos/companies/true-view-commercial.png";
  const template = { ...known };
  delete template.logo;
  jobs.push({ ...template, id: "unknown-firm-test-listing", company: "Unknown Firm Test Co" });
  fs.writeFileSync(jp, JSON.stringify(jobs, null, 2));
  build({ root: dir, now: NOW, log: quiet });
  const feed = readJson(path.join(dir, "jobs.active.json"));
  for (const j of feed.filter((j) => j.company === "True View Commercial")) assert.equal(j.logo, companies["True View Commercial"].logo);
  assert.equal(feed.find((j) => j.id === explicit.id).logo, "/logos/companies/true-view-commercial.png");
  const unk = feed.find((j) => j.id === "unknown-firm-test-listing");
  assert.ok(unk, "unknown listing active");
  assert.equal(unk.logo, undefined);
  const tvPage = fs.readFileSync(path.join(dir, "jobs", `${known.id}.html`), "utf8");
  assert.ok(tvPage.includes(`class="job-company-logo" src="${companies["True View Commercial"].logo}"`));
  const unkPage = fs.readFileSync(path.join(dir, "jobs", "unknown-firm-test-listing.html"), "utf8");
  assert.ok(!unkPage.includes("job-company-logo"));
  // a firm whose entry has no logo falls back to initials
  const c2 = readJson(path.join(dir, "data", "companies.json"));
  delete c2["Crestview Public Adjusters"].logo;
  fs.writeFileSync(path.join(dir, "data", "companies.json"), JSON.stringify(c2, null, 2));
  build({ root: dir, now: NOW, log: quiet });
  for (const j of readJson(path.join(dir, "jobs.active.json")).filter((j) => j.company === "Crestview Public Adjusters")) assert.equal(j.logo, undefined);
});

test("validate fails when a referenced logo file is missing", () => {
  const dir = sandbox();
  fs.rmSync(path.join(dir, "logos", "companies", "swift-public-adjusters.png"));
  const r = spawnSync(process.execPath, [path.join(dir, "scripts", "validate.mjs")], { encoding: "utf8" });
  assert.equal(r.status, 1);
  assert.match(r.stdout, /FAIL logo .*swift-public-adjusters\.png: file missing/);
});

test("fetch-logos --missing is a no-op when every active company has an entry", () => {
  const dir = sandbox();
  const before = fs.readFileSync(path.join(dir, "data", "companies.json"), "utf8");
  const r = spawnSync(process.execPath, [path.join(dir, "scripts", "fetch-logos.mjs"), "--missing"], { encoding: "utf8" });
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /nothing to do/);
  assert.equal(fs.readFileSync(path.join(dir, "data", "companies.json"), "utf8"), before);
});
