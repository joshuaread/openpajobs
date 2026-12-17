# Open PA Jobs

Niche U.S. public adjuster job board — https://openpajobs.com

## Build (Google for Jobs)
No npm deps (Node 20+).

- `node scripts/build.mjs [--now ISO]` — `jobs.json` → `jobs/*.html` (with JobPosting JSON-LD), `jobs.active.json`
  (what the board fetches; expired jobs excluded), `index.html` noscript job links, `sitemap.xml` with lastmod,
  `build-report.json`. Expired jobs (validThrough past; default posted+60d) are dropped and their pages deleted.
- `node scripts/merge-inbox.mjs` — merges `inbox/YYYY-MM-DD.json` into `jobs.json`, moves files to
  `inbox/processed/` (+ `.report.json`), then builds. Never pushes.
- `node scripts/validate.mjs` — checks every generated JSON-LD block.
- `node --test test/`

`jobs.json` optional fields used by the build: `validThrough`, `sourceUrl`, `employmentType`
(FULL_TIME/PART_TIME/CONTRACTOR/TEMPORARY/INTERN/PER_DIEM/OTHER), `addressLocality`, `addressRegion`, `remote`,
`applicantRegions`, `companyUrl`, `updated`, `jsonld:false`, `featured`, `featured_until` (see below).

## Paid Featured listings
Optional fields on a `jobs.json` record:

| field | type | meaning |
|---|---|---|
| `featured` | boolean | `true` opts the listing in to Featured placement |
| `featured_until` | ISO date `YYYY-MM-DD` (or full ISO datetime) | last day of the featured window; a date runs through the end of that day, UTC |

A listing is Featured **only when `featured` is `true` AND `featured_until` is on or after today (UTC)**. A missing or
invalid `featured_until` fails closed (not featured; the build reports it in `build-report.json` → `featuredProblems`).
Featured listings get a "Featured" badge and are pinned to the top of the board (homepage list, "Featured" filter) and
first in the `index.html` noscript list. Featuring does not change the JobPosting JSON-LD.

To fulfil a $49 / 30-day purchase (Stripe payment link, linked from `post.html`, `pricing.html`, `for-employers.html`, and
every listing page), set e.g. `"featured": true, "featured_until": "2026-11-22"` (purchase date + 30 days) on the record
in `jobs.json`, run `node scripts/build.mjs`, and commit. No other edit is needed to end it:

- **Homepage board:** `main.js` evaluates `featured_until` in the browser against the current time, so a listing drops back
  into the normal list as soon as its day ends (UTC), with no rebuild.
- **Static HTML** (badge on `jobs/*.html`, noscript ordering) is evaluated at build time. The site is static (GitHub Pages),
  so a scheduled rebuild is needed for those to update: `.github/workflows/rebuild.yml` runs daily (00:05 and 11:17 UTC).
  The job-page badge also hides itself client-side once expired, so it is never shown stale to browsers with JS.
- The Stripe button URL/label live in `scripts/lib/jobs.mjs` (`FEATURE_URL`, `FEATURE_LABEL`) and as plain HTML in the
  three static pages.

**Retiring a job:** set its `validThrough` to a past time; the build drops it from the board, feed and sitemap and deletes
its page. If it was replaced by another listing, also set `redirectTo: "<active job id>"`; the build then keeps the old
URL as a noindex meta-refresh stub pointing to the replacement (GitHub Pages has no server-side redirects).

**`scripts/build.mjs` is the generator for job pages, the index fallback list, and sitemap.xml.** The old
`_gen/regen_jobs_ctj.py` is retired and deleted; `_gen/` is local scratch and is not published.

## Sponsor slots (`sponsors.json`)
Founding sponsor spots, sold by email (hello@openpajobs.com, subject "Sponsor Open PA Jobs"); no Stripe link.
`scripts/build.mjs` fills them from `sponsors.json` via `scripts/lib/sponsors.mjs`:

- `site` ($99/mo): homepage line (`<!--SPONSOR:site-home:…-->` in `index.html`) + the footer of every page
  (`site-footer`; the build inserts the marker before `.footer-bottom` on any page that lacks it, and job/state pages get it from the template).
- `pages.<key>` ($49/mo): a box under the lede. Keys: `become-a-public-adjuster`, `remote` (remote.html + /jobs/remote/),
  `florida` (locations/fl.html + /jobs/florida/), `texas` (locations/tx.html + /jobs/texas/). Markers: `<!--SPONSOR:page-<key>:START/END-->`.
- `null` = unsold: shows "Your company here: founding sponsor spot, $99/mo" (or $49/mo) linking to `/sponsor.html`.

**To add a sponsor:** replace `null` with
`{"name": "Acme", "url": "https://acme.com/?utm_source=openpajobs", "logo": "/logos/sponsors/acme.png", "tagline": "optional one line", "start": "2026-11-01", "end": null}`
(`end` = last day, UTC, or `null`), put the logo file in the repo, run `node scripts/build.mjs`, and commit **all** changed files
(the daily workflow only commits `jobs/`, `index.html`, sitemap and data, so root pages must be committed by hand). Links get
`rel="sponsored noopener"` and fire GA4 `sponsor_click`. `main.js` re-checks `start`/`end` in the browser, so a slot turns on/off on
the right day even before the next commit. Bad entries fail closed (unsold) and are listed in `build-report.json` → `sponsorProblems`.
`sponsor.html` counts (`<!--STAT:…-->`, slot table) are filled at build time from `jobs.active.json`; listing/firm counts are refreshed
client-side from the live feed.

## Analytics (Google Analytics 4)
GA4 (`G-RJ2FD6L55V`) is loaded `async` in the `<head>` of every page: job pages and redirect stubs via `GA_SNIPPET` in
`scripts/lib/jobs.mjs` (used by `scripts/build.mjs`), static pages as plain HTML (`scripts/seo_pass.py` injects it too).
Events are sent from `main.js` through `gtag("event", …)` (no-op if gtag is blocked):

| event | fires when | params |
|---|---|---|
| `listing_view` | a job detail page loads | `job_id`, `company`, `state`, `remote`, `featured` |
| `apply_click` | click on the outbound Apply button / "Source listing" link | job params + `link_location` |
| `sponsor_click` | click on a sold sponsor link | `slot` (`site_home`, `site_footer`, `page_<key>`), `sponsor` |
| `sponsor_cta_click` | click on an unsold "Your company here" link | `slot` |
| `featured_click` | click on any "Feature your listing" (Stripe) button | job params on listing pages; none elsewhere |
| `post_job_submit` | Web3Forms accepts the post-a-job form | `company` (firm), `state`/`remote` parsed from the location field |
| `alert_signup` | Web3Forms accepts the alerts form | none (no email or state is sent to GA) |
| `featured_purchase` | `thanks-featured.html` loads with a Stripe checkout `?session_id=cs_...` (once per session id) | `value` 49, `currency` USD, `transaction_id` |
| `featured_thanks_view` | `thanks-featured.html` loads without a Stripe `session_id` (bare visit or reload) | none |

Job pages carry the params as `data-job-id/-company/-state/-remote/-featured` on `<section class="job-page">`
(state/remote come from `parseLocation`; `featured` is also re-checked client-side against the badge's expiry).
Cards on the board link straight to the detail page, so a card "view" is the `listing_view` of the page it opens.

**Manual step in Stripe:** `featured_purchase` only fires if the Featured payment link redirects to
`https://openpajobs.com/thanks-featured.html` after payment (Stripe Dashboard → Payment Links → the $49 link → After payment →
"Don't show confirmation page" → redirect to that URL). Since Dec 17, 2026 it counts as a purchase only if that redirect URL also carries `session_id={CHECKOUT_SESSION_ID}`; without it, the visit is counted as `featured_thanks_view`. The page is `noindex` and not in the sitemap. In GA4, mark the
events you care about as key events and register the params (`job_id`, `company`, `state`, `remote`, `featured`) as custom
dimensions to report on them. Disclosure lives in `privacy.html`.

## Daily merge (box cron → PR) and scheduled rebuild
- `.github/workflows/rebuild.yml` runs `node scripts/build.mjs` daily at 00:05 and 11:17 UTC from committed `jobs.json` and
  commits only if output changed (drops expired jobs). It never reads `inbox/`.
- Box cron (documented, not installed yet), 06:23 America/Chicago:
  ```
  23 6 * * * cd /path/to/openpajobs-clone && node scripts/merge-inbox.mjs && node scripts/validate.mjs && node --test test/ && ./scripts/publish-pr.sh >> ~/opj-merge.log 2>&1
  ```
- PR publish step (to be written as `scripts/publish-pr.sh`; needs a fine-grained token scoped to this repo, contents + pull requests):
  ```
  git switch -c inbox/$(date +%F) && git add jobs.json jobs.active.json jobs index.html sitemap.xml data build-report.json
  git commit -m "jobs: inbox merge $(date +%F)" && git push -u origin HEAD && gh pr create --fill --base main
  ```
  `inbox/` stays on the box (gitignored).

## SEO scripts (Week 1 pass) — interaction with the build
- `scripts/seo_pass.py` is a one-time, manual script. **Do not re-run it.** It rewrites the
  `<!-- BEGIN JOBPOSTING JSON-LD -->` block with its own older JSON-LD: hard-coded employmentType, no validThrough, and it
  would re-add markup to aaa-pa and statewide-pa. `scripts/build.mjs` now produces the canonical, og:*, twitter:* and Plausible tags for job pages itself.
- `.github/workflows/seo-apply-once.yml` runs only by manual dispatch and only on the branch `seo/week1-technical-pass`.
  It never runs on push to main and doesn't touch files that build.mjs or rebuild.yml write.
