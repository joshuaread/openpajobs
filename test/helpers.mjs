
// Shared sandbox helpers for revenue.test.mjs (same layout as build.test.mjs).
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after } from "node:test";
import { fileURLToPath } from "node:url";

export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
export const quiet = () => {};
const sandboxes = [];
after(() => { for (const dir of sandboxes) fs.rmSync(dir, { recursive: true, force: true }); });

export function sandbox() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "opj-rev-"));
  sandboxes.push(dir);
  for (const f of fs.readdirSync(ROOT)) {
    if (["test", "inbox", "node_modules", "_gen", "ref"].includes(f)) continue;
    fs.cpSync(path.join(ROOT, f), path.join(dir, f), { recursive: true });
  }
  fs.mkdirSync(path.join(dir, "inbox"), { recursive: true });
  return dir;
}
export const page = (dir, id) => fs.readFileSync(path.join(dir, "jobs", id + ".html"), "utf8");
export const activeIds = (dir) => JSON.parse(fs.readFileSync(path.join(dir, "jobs.active.json"), "utf8")).map((j) => j.id);
