// Featured preview pages for employer outreach: /feature/<job.id>.html
// One noindex page per active listing. It shows the listing's real board card as it looks now and the
// same card inside the board's real "Featured roles" top section, the Featured benefits, and one $49 Stripe button.
// Cards use the same markup as renderJobCard() in main.js (classes .job / .job-featured, .job-mark,
// .job-badge.is-featured), and the Featured block uses the same .featured-section wrapper as render() in
// main.js, so the site's own CSS styles them exactly like the homepage board.
// The posted-age text depends on the visitor's clock, so the build leaves it empty and a small inline
// script fills it with main.js's relativeTime(); pages therefore only change when the listing changes.
import fs from "node:fs";
import path from "node:path";
import { GA_SNIPPET, JS_VERSION, esc, featureUrlForJob, isFeaturedNow } from "./jobs.mjs";

export const FEATURE_DIR = "feature";
const PLACEHOLDER_ID = "founding-placeholder";

const ICON = (body) =>
  '<svg class="icon" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' + body + "</svg>";
const ICON_PEOPLE = ICON('<path d="M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2"/><circle cx="9" cy="7" r="4"/><path d="M22 21v-2a4 4 0 0 0-3-3.87"/><path d="M16 3.13a4 4 0 0 1 0 7.75"/>');
const ICON_PIN = ICON('<path d="M20 10c0 6-8 12-8 12s-8-6-8-12a8 8 0 0 1 16 0Z"/><circle cx="12" cy="10" r="3"/>');
const ICON_CAL = ICON('<rect width="18" height="18" x="3" y="4" rx="2"/><path d="M16 2v4M8 2v4M3 10h18"/>');
const FAVICON = "data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 32 32'%3E%3Crect width='32' height='32' rx='8' fill='%233b82f6'/%3E%3Ctext x='16' y='21' text-anchor='middle' font-size='14' fill='%23fff' font-family='system-ui' font-weight='700'%3EPA%3C/text%3E%3C/svg%3E";

// Same as companyInitials() in main.js.
export function companyInitials(name) {
  const parts = String(name || "")
    .replace(/[()]/g, " ")
    .split(/\s+/)
    .filter((w) => w && !/^(and|&|the|of|a|an)$/i.test(w));
  if (!parts.length) return "PA";
  if (parts.length === 1) return parts[0].slice(0, 2).toUpperCase();
  return (parts[0][0] + parts[1][0]).toUpperCase();
}

// Same as featuredSnippet() in main.js: the verified blurb, whitespace collapsed, cut at a word boundary.
export function featuredSnippet(j) {
  let text = String(j.blurb || "").replace(/\s+/g, " ").trim();
  if (!text) return "";
  if (text.length > 180) {
    const cut = text.slice(0, 180);
    const sp = cut.lastIndexOf(" ");
    text = (sp > 80 ? cut.slice(0, sp) : cut).replace(/[,;:.\s]+$/, "") + "…";
  }
  return text;
}

/** Board card markup, mirroring renderJobCard() in main.js. `featured` forces the Featured look. */
export function renderBoardCard(j, featured) {
  const href = j.id ? "/jobs/" + encodeURIComponent(j.id) + ".html" : j.url || "#";
  const tagList = j.tags || [];
  const tags = tagList
    .filter((t) => !/^founding$/i.test(String(t)))
    .map((t) => '<span class="tag">' + esc(String(t).toUpperCase()) + "</span>")
    .join("");
  const hasFounding = tagList.some((t) => /^founding$/i.test(String(t)));
  const typeHtml = j.type ? '<span class="job-type">' + esc(String(j.type || "").toUpperCase()) + "</span>" : "";
  const badgeHtml = featured
    ? '<span class="job-badge is-featured">Featured</span>'
    : hasFounding
    ? '<span class="job-badge is-founding">Founding</span>'
    : "";
  const markHtml = j.logo
    ? '<div class="job-mark has-logo" aria-hidden="true"><img src="' + esc(j.logo) + '" alt="" /></div>'
    : '<div class="job-mark" aria-hidden="true">' + esc(companyInitials(j.company)) + "</div>";
  const salaryHtml = j.salary
    ? '<div class="job-salary' + (featured ? " job-salary-callout" : "") + '"><span class="job-salary-icon" aria-hidden="true">$</span><span>' + esc(j.salary) + "</span></div>"
    : "";
  const snippet = featured ? featuredSnippet(j) : "";
  const snippetHtml = snippet ? '<p class="job-featured-snippet">' + esc(snippet) + "</p>" : "";
  const applyHref = j.applyUrl || j.url || "";
  // Preview Apply buttons are not counted as apply_click (main.js skips [data-feature-preview]).
  const featuredActions = featured && /^https?:\/\//.test(applyHref)
    ? '<div class="job-featured-actions"><a class="btn btn-primary job-apply-featured" href="' + esc(applyHref) +
      '" target="_blank" rel="noopener noreferrer" data-job-id="' + esc(j.id || "") + '" data-company="' + esc(j.company || "") +
      '">Apply now <span aria-hidden="true">→</span></a></div>'
    : "";
  return (
    '<article class="job' + (featured ? " job-featured" : "") + '">' +
    markHtml +
    '<div class="job-body">' +
    '<h3 class="job-title"><a href="' + esc(href) + '">' + esc(j.title) + "</a></h3>" +
    salaryHtml +
    snippetHtml +
    '<div class="job-sub">' +
    '<span class="job-sub-item">' + ICON_PEOPLE + '<span class="job-company">' + esc(j.company) + "</span></span>" +
    '<span class="job-sub-item">' + ICON_PIN + "<span>" + esc(j.location || "") + "</span></span>" +
    "</div>" +
    "</div>" +
    '<div class="job-tags">' + tags + "</div>" +
    '<div class="job-aside">' +
    badgeHtml +
    typeHtml +
    (j.posted ? '<span class="job-date">' + ICON_CAL + '<span data-posted="' + esc(j.posted) + '"></span></span>' : "") +
    "</div>" +
    featuredActions +
    "</article>"
  );
}

// Page-only layout. Card styling comes from the site stylesheets, never from here.
const PAGE_CSS = `
.fp-main{max-width:var(--max,1080px);margin:0 auto;padding:2rem 1.35rem 3.5rem}
.fp-main h1{font-size:clamp(1.5rem,3.2vw,2.1rem);line-height:1.2;margin:0 0 .5rem}
.fp-lede{margin:0 0 2rem;color:var(--muted,inherit);font-size:1.05rem}
.fp-layout{display:grid;gap:1.75rem;align-items:start}
.fp-compare{display:grid;gap:1.75rem;min-width:0}
.fp-panel h2{font-size:1rem;margin:0 0 .35rem}
.fp-note{margin:0 0 .6rem;font-size:.9rem;color:var(--muted,inherit)}
.fp-note.is-featured{color:var(--ink-secondary,inherit);font-weight:600}
.fp-panel .jobs-group{display:grid;gap:0}
.fp-panel .featured-section{margin-bottom:.75rem}
.fp-all-label{margin:.9rem 0 .3rem}
.fp-above{margin:0 0 .6rem}
.fp-context .job{opacity:.55;filter:saturate(.35)}
.fp-context .job a{pointer-events:none}
.fp-checkout{padding:1.25rem 1.3rem 1.35rem;border:1px solid var(--line);border-radius:var(--radius-lg,14px);background:var(--panel);box-shadow:var(--shadow)}
.fp-price{margin:0 0 .2rem;font-size:1.9rem;font-weight:700;line-height:1.1;color:var(--ink)}
.fp-price-terms{margin:0 0 1rem;font-size:.9rem;color:var(--muted,inherit)}
.fp-checkout h2{font-size:1.05rem;margin:0 0 .5rem}
.fp-checkout ul{margin:0 0 1.15rem;padding-left:1.2rem;font-size:.93rem}
.fp-checkout li{margin:.4rem 0}
.fp-checkout .btn{display:flex;width:100%;font-size:1.05rem;padding:.9rem 1.2rem;text-align:center}
.fp-decline{display:block;margin-top:.85rem;text-align:center;font-size:.95rem;color:var(--muted,inherit);text-decoration:underline}
/* The preview column is narrower than the board, so its cards always use the board's own narrow-screen card layout (board-b.css <=860px). */
.fp-panel .job{grid-template-columns:auto 1fr;grid-template-areas:"mark body" "mark tags" "aside aside";gap:.85rem 1rem;padding:1.25rem 1.2rem}
.fp-panel .job.job-featured{grid-template-areas:"mark body" "mark tags" "aside aside" "actions actions";padding-left:calc(1.2rem + 4px)}
.fp-panel .job-mark{grid-area:mark;align-self:start}
.fp-panel .job-body{grid-area:body}
.fp-panel .job-tags{grid-area:tags;justify-content:flex-start;max-width:none}
.fp-panel .job-aside{grid-area:aside;flex-direction:row;align-items:center;justify-content:space-between;width:100%;min-width:0;margin-top:.25rem;padding-top:.65rem;border-top:1px solid var(--line)}
.fp-panel .job-featured-actions{grid-area:actions}
@media (min-width:960px){.fp-layout{grid-template-columns:minmax(0,1fr) 320px;gap:2rem}.fp-checkout{position:sticky;top:5.25rem}}
`;

// Mirrors relativeTime() in main.js.
/** The board's "Featured roles" top section, mirroring render() in main.js. */
export function renderFeaturedSection(cardsHtml) {
  return (
    '<section class="featured-section" aria-labelledby="featured-roles-title">' +
    '<div class="featured-section-head">' +
    '<h2 class="featured-section-title" id="featured-roles-title">Featured roles</h2>' +
    '<span class="featured-section-pin">Pinned at the top</span>' +
    "</div>" +
    '<div class="jobs-group">' + cardsHtml + "</div>" +
    "</section>"
  );
}

const AGE_SCRIPT = `(function(){function rt(iso){if(!iso)return "";var p=new Date(iso+(String(iso).length<=10?"T12:00:00":""));if(isNaN(p.getTime()))return "";var d=Date.now()-p.getTime();if(d<0)d=0;var n=Math.floor(d/86400000);if(n===0)return "Today";if(n===1)return "1d ago";if(n<30)return n+"d ago";var m=Math.floor(n/30);if(m<12)return m+"mo ago";return Math.floor(m/12)+"y ago";}document.querySelectorAll("[data-posted]").forEach(function(el){el.textContent=rt(el.getAttribute("data-posted"));});})();`;

/**
 * Real regular listings shown dimmed under "All open roles" in the preview: active listings that are not
 * the previewed job and not Featured now, in the board's default order (newest posted first, then id).
 */
export function contextListings(job, jobs, now = new Date(), count = 3) {
  return jobs
    .filter((j) => j.id !== job.id && j.id !== PLACEHOLDER_ID && !isFeaturedNow(j, now))
    .sort((a, b) => (b.posted || "").localeCompare(a.posted || "") || a.id.localeCompare(b.id))
    .slice(0, count);
}

export function renderFeaturePreview(job, now = new Date(), regularCount = null, context = []) {
  const id = job.id;
  const nowFeatured = isFeaturedNow(job, now);
  const aboveText = Number.isInteger(regularCount) && regularCount > 0
    ? `Sits above all ${regularCount} regular listings on the board.`
    : "Sits above every regular listing on the board.";
  const title = `Preview Featured listing for ${job.company}`;
  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  ${GA_SNIPPET}
  <title>${esc(title)} — Open PA Jobs</title>
  <meta name="robots" content="noindex, nofollow" />
  <link rel="icon" href="${FAVICON}" />
  <script>
    (function () {
      try {
        var saved = localStorage.getItem("openpajobs-theme");
        var theme = saved === "dark" ? "dark" : "light";
        document.documentElement.setAttribute("data-theme", theme);
      } catch (e) {
        document.documentElement.setAttribute("data-theme", "light");
      }
    })();
  </script>
  <link rel="preconnect" href="https://fonts.googleapis.com" />
  <link rel="preconnect" href="https://fonts.gstatic.com" crossorigin />
  <link href="https://fonts.googleapis.com/css2?family=Inter:wght@400;500;600;700&amp;display=swap" rel="stylesheet" />
  <link rel="stylesheet" href="/styles.css?v=20260926m" />
  <link rel="stylesheet" href="/board.css?v=20260926m" />
  <link rel="stylesheet" href="/polish.css?v=20261224f" />
  <style>${PAGE_CSS}</style>
</head>
<body>
  <header class="nav">
    <div class="nav-inner">
      <a class="logo" href="/">Open <span>PA</span> Jobs</a>
      <nav class="nav-links" aria-label="Primary">
        <a href="/#jobs">Jobs</a>
        <a href="/for-employers.html">For employers</a>
      </nav>
      <div class="nav-actions">
        <button type="button" class="theme-toggle" id="theme-toggle" aria-label="Switch to dark mode">
          <svg class="icon-sun" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
            <circle cx="12" cy="12" r="4" />
            <path d="M12 2v2M12 20v2M4.93 4.93l1.41 1.41M17.66 17.66l1.41 1.41M2 12h2M20 12h2M4.93 19.07l1.41-1.41M17.66 6.34l1.41-1.41" />
          </svg>
          <svg class="icon-moon" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
            <path d="M21 12.79A9 9 0 1 1 11.21 3 7 7 0 0 0 21 12.79z" />
          </svg>
        </button>
      </div>
    </div>
  </header>
  <main class="fp-main" data-feature-preview data-job-id="${esc(id)}" data-company="${esc(job.company)}">
    <h1>${esc(title)}</h1>
    <p class="fp-lede">${esc(job.title)}. See how your listing looks on Open PA Jobs today, and how it would look Featured.</p>
    <div class="fp-layout">
    <div class="fp-compare">
      <section class="fp-panel" aria-labelledby="fp-now">
        <h2 id="fp-now">Your listing right now</h2>
        <p class="fp-note">${nowFeatured ? "Currently Featured, pinned at the top of Open PA Jobs." : "Shown with the regular listings on the board."}</p>
        ${nowFeatured ? renderFeaturedSection(renderBoardCard(job, true)) : `<div class="jobs-group">${renderBoardCard(job, false)}</div>`}
      </section>
      <section class="fp-panel" aria-labelledby="fp-featured">
        <h2 id="fp-featured">Your listing as Featured</h2>
        <p class="fp-note is-featured">Its own Featured roles section at the top of Open PA Jobs, with a direct Apply now button.</p>
        ${renderFeaturedSection(renderBoardCard(job, true))}
        <p class="jobs-label jobs-label-all fp-all-label">All open roles</p>
        <p class="fp-note fp-above">${esc(aboveText)}</p>
        ${context.length ? `<div class="jobs-group fp-context" inert>${context.map((c) => renderBoardCard(c, false)).join("")}</div>` : ""}
      </section>
    </div>
    <aside class="fp-checkout" aria-labelledby="fp-gets-h">
      <p class="fp-price">$49</p>
      <p class="fp-price-terms">One-time · 30 days</p>
      <h2 id="fp-gets-h">Here's what you get</h2>
      <ul>
        <li>Your own dark, highlighted Featured roles section pinned at the top of Open PA Jobs for 30 days, with a direct Apply now button.</li>
        <li>One-time $49 payment. No subscription; your listing drops back to a regular free listing automatically after 30 days.</li>
        <li>Full refund within 7 days if your listing gets zero apply clicks.</li>
      </ul>
      <a class="btn btn-primary" id="fp-buy" href="${esc(featureUrlForJob(id))}">Feature this listing — $49</a>
      <a class="fp-decline" href="/jobs/${esc(id)}.html">No thanks, keep my free listing</a>
    </aside>
    </div>
  </main>
  <script>${AGE_SCRIPT}</script>
  <script src="/config.js?v=20260926m"></script>
  <script src="/main.js?v=${JS_VERSION}"></script>
</body>
</html>
`;
}

/**
 * Write /feature/<id>.html for every active real listing and delete preview pages whose listing is
 * no longer active, so an expired job never keeps a page selling a Featured upgrade.
 */
export function writeFeaturePreviews(root, active, now = new Date()) {
  const dir = path.join(root, FEATURE_DIR);
  fs.mkdirSync(dir, { recursive: true });
  const jobs = active.filter((j) => j.id !== PLACEHOLDER_ID);
  const keep = new Set(jobs.map((j) => `${j.id}.html`));
  const removed = [];
  for (const f of fs.readdirSync(dir).sort()) {
    if (f.endsWith(".html") && !keep.has(f)) { fs.unlinkSync(path.join(dir, f)); removed.push(`${FEATURE_DIR}/${f}`); }
  }
  const featuredActive = jobs.filter((j) => isFeaturedNow(j, now)).length;
  for (const j of jobs) {
    const fp = path.join(dir, `${j.id}.html`);
    // Regular listings below the Featured section: every other active listing that is not Featured now.
    const regularCount = jobs.length - featuredActive - (isFeaturedNow(j, now) ? 0 : 1);
    const html = renderFeaturePreview(j, now, regularCount, contextListings(j, jobs, now));
    if (!fs.existsSync(fp) || fs.readFileSync(fp, "utf8") !== html) fs.writeFileSync(fp, html);
  }
  return { written: jobs.length, removed };
}
