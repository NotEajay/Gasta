# GasTa DOE PDF ETL Pipeline

Python ETL that parses Philippine Department of Energy weekly fuel price bulletins (PDF) and loads structured rows into Supabase.

Two jobs for the current week, plus history:

| Job | Command | Purpose |
|-----|---------|---------|
| **Weekly sync** | `python run.py sync-all` | Load the current week so the app always shows the latest price |
| **Pending PDF retry** | `python run.py retry-pending` | Re-try PDFs weekly sync skipped (403); **idle** if none queued |
| **History backfill** | `python run.py backfill` | Load DOE's whole published archive so the app can show price history |

## Automation

DOE data must be ingested **automatically each week**, not by hand.

### Weekly sync — all five macro-regions

```bash
cd etl
source .venv/bin/activate
python run.py sync-all
```

This discovers, downloads, parses, and loads **NCR, North Luzon, South Luzon, Visayas, and Mindanao**. A stored region/week is skipped only when its complete price identities and values match the newly parsed source. Missing entries, changed values, and obsolete rows trigger reconciliation.

Prices are never copied from an older bulletin into a newer week. Missing source coverage remains missing; older observations remain available under their original dates in history. Re-imports upload and verify source rows before removing obsolete rows, scoped to that region and bulletin. A failed upload retains the previously stored rows. Recovering one sub-region preserves its same-week siblings and recomputes regional minima across those areas.

**Core fuels:** every sync checks that **RON 91** and **Diesel Plus** are present. If a week was stored without them (bad parse / older loader), the next ETL run **reloads** that week instead of skipping. A remaining gap fails the run (`FUEL GAP`).

Preview without writing:

```bash
python run.py sync-all --dry-run
```

Single region:

```bash
python run.py sync-region --region north_luzon
python run.py sync-ncr          # NCR only (legacy alias)
```

### History backfill

DOE keeps roughly two years of bulletins on each region page. The backfill walks that archive and loads every week it can parse:

```bash
python run.py backfill                              # all regions, whole archive
python run.py backfill --region visayas             # one region
python run.py backfill --since 2025-01-01           # only from a date onward
python run.py backfill --weeks 26                   # only the last 26 weeks
python run.py backfill --dry-run                    # parse and report, write nothing
```

Weeks already stored are skipped unless you pass `--force`. Downloaded PDFs are cached in `data/bulletins/`, so a repeat run does not re-download.

See what DOE currently publishes for a region without loading anything:

```bash
python run.py list-weeks --region mindanao
python run.py discover-region --region visayas   # latest week only
```

### GitHub Actions (production schedule)

| Workflow | Trigger | What it does |
|----------|---------|--------------|
| `doe-etl-weekly.yml` | **Daily 07:00 PH** (23:00 UTC, and manual) | `sync-all` |
| `doe-etl-pending-retry.yml` | **Daily** 06:00 PH (and manual) | `retry-pending` — only PDFs weekly sync could not download; **idle/green** when empty; **fails/red** while a queued PDF is still 403 |
| `fuel-news-hourly.yml` | Supabase Cron dispatches hourly at :00, with manual runs available | Polls The Philippine Star’s Business RSS feed for fuel-price reports |

### Fuel news import

Apply `supabase/migrations/20261116000000_fuel_news.sql` before enabling the
workflow. It uses the same `SUPABASE_URL` and `SUPABASE_SERVICE_ROLE_KEY`
secrets listed below. Run a read-only live check from `etl/` with:

```bash
python -m src.fuel_news --dry-run
```

The importer reads publisher RSS metadata only: it does not fetch article pages
(including `og:image`), request preview URLs, or store full article bodies. It
stores one optional `fuel_news_articles.parse_result.image_url` when an item
supplies an allowed preview. When no image is available, the app shows a
text-only PHILSTAR watermark on the card. No new migration is needed.

Preview priority is Media RSS thumbnail, Media RSS image content, RSS/Atom image
enclosure, then embedded HTML `<img src>` in eligible feed fields. The HTML scan
has a combined budget of 16,384 characters per item across the description,
summary, and supported content fields. Content fields are scanned for images
only; the excerpt and fuel-fact parsing are unchanged. The Philippine Star’s
Business RSS feed may omit story images, in which case the app shows the fallback.
Image URLs must be absolute HTTPS on `philstar.com` or a subdomain. Query
strings are retained unchanged. Eligible articles still in the feed are
upserted under the same identity on the next successful HTTP 200 poll; an HTTP
304 does not reprocess articles, and older items outside the feed are not
backfilled. Home only shows stories linked to The Philippine Star; previously
imported records from other outlets are not deleted.

A feed item without a safe, explicit per-liter amount remains an attributed
unstructured news item rather than receiving an inferred adjustment. Manual
trigger: **Actions → Fuel News Import → Run workflow**.

DOE bulletin weeks start Tuesday. The weekly-bulletin workflow checks at 07:00 PH daily, so late-published weeks are discovered without waiting another week. Unchanged existing prices are skipped. The separate daily pending-retry workflow recovers queued PDFs; manual runs remain available.

**One-time setup**

1. Apply the database prerequisite below.
2. Add repo secrets (GitHub → Settings → Secrets and variables → Actions):

| Secret | Value |
|--------|--------|
| `SUPABASE_URL` | Supabase project URL |
| `SUPABASE_SERVICE_ROLE_KEY` | service_role key from Supabase dashboard |

3. Load history locally once if needed: `python run.py backfill` (from `etl/`).

After that the weekly workflow keeps the current week up to date on its own. Manual trigger: **Actions → DOE Weekly ETL → Run workflow**.

---

## Discovery

Each macro-region has a retail pump prices archive page:

```
https://doe.gov.ph/data-and-prices/liquid-fuels/retail-pump-prices/{region}-pump-prices
```

That page links every bulletin PDF for the region. **Two link families are present and
both are read:**

| Family | Shape | Status |
|--------|-------|--------|
| Legacy CMS | `prod-cms.doe.gov.ph/documents/d/guest/<slug>` | Still rendered, but **frozen at 2026-08-25** |
| Current media API | `<cdn>/api/media/file/<url-encoded filename>?prefix=dev%2Fmedia` | Serves all current weeks |

When the same bulletin appears under both, the media link wins. The new family is
matched on the `/api/media/file/` **path marker rather than the CDN hostname**, so a
future CDN change fails the tests instead of silently reverting to stale data.

> **Regression fixture:** `tests/fixtures/doe_ncr_pump_prices_2026-09-28.html` is a
> sanitized capture of the current page. `test_discover_media.py` asserts discovery
> finds the newest weeks from it. **If DOE changes its hosting again, update that
> fixture first** — the failure mode this guards against is silent, not loud.

### Staleness guard

A run **fails (exit 1)** when the newest bulletin a region has is more than
`MAX_BULLETIN_AGE_DAYS` (7) days past its **estimated DOE post date**. See
`src/freshness.py`.

Age is measured from `week_start + 7` (the following Tuesday, when DOE typically
posts that Tue–Mon week), not from the week-start Tuesday itself — so a Sep 22
bulletin posted on Sep 29 is 1 day old on Sep 30.

This exists because a run could otherwise be "successful" while serving a month-old
bulletin: discovery found an old week, that week was already stored, so the result was
`skipped` and nothing counted as a failure. A stale week is reported even when it was
skipped.

**Why 7 days since post:** Equivalent to the old 14-day threshold from week start
(`post = week_start + 7`). That still absorbs DOE posting a week late without
masking a real multi-week outage.

### Regional availability

Not every region is published at all times. DOE serves its `"Page Not Found"` body —
**with HTTP 200**, so status codes cannot detect it — for a region it is not currently
publishing. It also serves that body *intermittently* for pages that are actually up
(observed for Visayas on 2026-09-28, alternating roughly one request in two), so a
single 404 proves nothing: the page is retried `DOE_PAGE_UNAVAILABLE_ATTEMPTS` times
before a region is declared unavailable.

Three conditions are kept strictly apart:

| Condition | Meaning | Effect on the run |
|-----------|---------|-------------------|
| `CURRENT` | A fresh bulletin was found or already stored | healthy |
| `STALE` | A real bulletin exists but is too old | **failure** |
| `ERROR` | Download/parse/load failed | **failure** |
| `UPSTREAM UNAVAILABLE` | DOE is not serving this region at all | **warning** |

Rules that follow from that:

- **No synthetic data is ever created.** An unavailable region loads nothing and its
  old rows are left untouched — they simply are not reported as current.
- **Unavailable is never inferred from age.** An old-but-real bulletin stays `STALE`
  and still fails the run.
- **Unavailable is not a blanket catch-all.** If *every* region is unavailable the run
  fails: no usable data source must never look healthy. Likewise a reachable region
  that is stale or broken fails regardless of how many other regions are unavailable.
- **A reachable page with zero bulletin links is NOT unavailable.** The source is up,
  so an empty archive is a genuine finding and keeps failing loudly.
- **Recovery is automatic.** When DOE serves the page again, normal discovery and
  freshness checks resume on the next run. No per-region exemption list exists, and no
  code change is required.
- The overall schedule can therefore succeed with partial regional availability.

Detection is anchored to the `<title>` element rather than a body substring, because
every valid DOE page embeds `"404 — Page Not Found"` and `NEXT_HTTP_ERROR_FALLBACK;404`
inside its Next.js hydration payload.

### Freshness timestamp

The `doe_etl_state` timestamp shown in the app ("Latest DOE fetch") is advanced only
when **every region that DOE is actually serving** came back current. It means *latest
successful DOE data refresh*, not *all regions are current* — a region DOE is not
publishing contributes no data and so cannot make the stored dataset stale.

Fetching that page is a plain HTTP request — no headless browser is involved.

NCR is also probed directly at its predictable slug `ncr-price-monitoring-MMDDYYYY-pdf`, because the archive page sometimes lags a week or two behind files that are already live on the CMS.

### Slug naming

DOE has renamed these files repeatedly. `src/slug_dates.py` recognises every naming family observed since December 2024, for example:

```
ncr-price-monitoring-08182026-pdf                     → 2026-08-18
ncr-price-monitoring-for-june-30-july-6-2026-pdf      → 2026-06-30
petro_ncr_2024-dec-3-9-pdf                            → 2024-12-03
nluz_regiii_dec-31-jan-06_2025-pdf                    → 2024-12-31
33-lfro-price-monitoring-august-18-24-2026-pdf        → 2026-08-18
vfo-price-monitoring-072826_with-lgu-and-field-pdf    → 2026-07-28
region-iv-a-calabarzon-20-pdf                         → undatable
```

A slug date is only a hint used for grouping and for skipping weeks already loaded. **The authoritative week is the one stated inside the PDF.** Some South Luzon files are numbered rather than dated, so the backfill parses every PDF and groups the results by the week each bulletin states in its own header.

`tests/test_slug_dates.py` pins this behaviour against real DOE filenames — run `pytest` after any DOE rename.

---

## Regional bulletin formats (DOE)

| Macro-region | Current PDF structure | Notes |
|--------------|----------------------|-------|
| **NCR** | Single PDF; city/area rows; 9 brand columns | Also date-probed on the CMS |
| **North Luzon** | Single combined CAR + Reg I–III PDF (2026); **four** separate sub-region PDFs in 2025 | The region DOE most often publishes as scans, so the sync regularly falls back a week or two |
| **South Luzon** | **Three** PDFs per week (CALABARZON, MIMAROPA, BICOL); **five** province PDFs in 2025 | Merged → min price per brand/fuel |
| **Visayas** | Regions 6–8 & NIR; price **ranges** like `81.70-87.60` | Range → lower bound |
| **Mindanao** | Multi–sub-region PDF (~18 pp) | Uses `NONE` instead of `#N/A` |

### How a price is matched to a brand

Because the column layout changes by region and by year, prices are matched to brands by **horizontal position**, not by counting values along a line:

1. The row naming the most brands is the table header; each header cell becomes a column anchor at its x position.
2. Every number in a row is assigned to the nearest anchor.
3. Anchors that are not brands (`AREA`, `PRODUCT`, `INDEPENDENT`, `OVERALL RANGE`, `COMMON PRICE`) are dropped.

This is required because DOE prints a **low–high pair per brand** and omits brands that do not operate in an area, so the *n*-th number on a line is not the *n*-th brand. An NCR diesel row, for instance, carries 21 numbers across 9 brands plus three region-wide columns.

Rows are also bounded to the table's price area. Below its table, an NCR bulletin repeats the fuel names in a "prevailing retail prices" summary whose columns are region-wide figures; those rows sit right of the product column and are ignored.

The per-region column order in `constants.py` is only a fallback for bulletins whose header cannot be read at all, and a bulletin parsed that way is flagged in `column_source` and carries a warning.

### Unusable bulletins

DOE occasionally publishes a week as page scans. Two cases are detected:

| Case | Detection |
|------|-----------|
| Image-only PDF | No text layer at all |
| Scan with a corrupt OCR text layer | Unmapped glyphs (`(cid:NN)`), or numbers with more than two decimals (`87.488` for a single `87.48` cell) |

**Automatic OCR fallback:** every page is checked, including image-only pages
inside a PDF whose first pages already have text. When either case is detected, the ETL runs
`ocrmypdf` + Tesseract to build a sidecar `*.ocr.pdf`, then parses that file.
Usable existing text is preserved; corrupt text is replaced. Scanned tables are deskewed and their headers/grid columns are read separately so small prices are not assigned using another page's layout. Continuation pages reuse a header only when their physical column boundaries match. OpenCV is installed through `requirements.txt`. Disable OCR with `GASTA_ETL_DISABLE_OCR=1`.

South Luzon week headings accept DOE's attributed list tags, retain all sibling PDFs, and keep the nearest archive year even when its heading is more than 4 KB away. A discovered bulletin older than the stored latest week fails instead of advancing the refresh timestamp. `--force` reloads validated sources; it does not bypass source validation. Scheduled weekly/retry jobs run the regression suite before ingestion.

Local prerequisites (same as GitHub Actions):

```bash
# Debian/Ubuntu
sudo apt-get install -y tesseract-ocr ghostscript
# macOS
brew install tesseract ghostscript

pip install -r requirements.txt   # includes ocrmypdf
```

If OCR is unavailable or still cannot recover usable text, the weekly sync steps
back through previous weeks until one parses, so a region still shows its most
recent *readable* prices instead of inventing numbers. The backfill lists these
separately from real failures.

---

## Manual commands (debugging)

### Parse only

```bash
python run.py parse data/bulletins/ncr-sample.pdf --region ncr
python run.py parse data/bulletins/samples/south-luzon-*.pdf --region south_luzon
python run.py parse data/bulletins/samples/visayas-080426.pdf --region visayas --week 2026-08-04
```

### Download

```bash
python run.py download-ncr --week 2026-04-28 --out-dir data/bulletins
python run.py download-region --region mindanao --out-dir data/bulletins
```

### Load a local PDF

```bash
python run.py load data/bulletins/ncr-2026-04-28.pdf --region ncr
```

---

## Setup

```bash
cd etl
python3 -m venv .venv
source .venv/bin/activate
pip install -r requirements.txt
cp .env.example .env
```

Edit `etl/.env` with `SUPABASE_URL` and `SUPABASE_SERVICE_ROLE_KEY` (server-side only).

### Database prerequisite

The loader needs the price-history migration. Run these in the Supabase SQL editor once, in order:

1. `supabase/apply_all.sql` — base schema (skip if the project is already set up)
2. `supabase/migrations/20240812000007_bulletin_history.sql` — adds `fuel_price_bulletins.source_urls`, the `region_bulletin_weeks` view, and removes the dev sample bulletins

Until the second one is applied, every load fails with a message naming it, and the app's price screen has no week list to read.

Run the tests with the dev extras:

```bash
pip install -r requirements-dev.txt
pytest
```

---

## Parser notes

- Prices are matched to brands by column position, so low–high pairs and absent brands are handled correctly
- Stores the **minimum** price per company/fuel across the areas and sub-regions in the bulletin
- Bulletin date = **week start** from the PDF header, falling back to the CMS filename slug
- Sub-region PDFs sharing a week are merged into one macro-region row set
- Bulletins whose text layer is missing or garbled are **OCR'd automatically**
  (ocrmypdf + Tesseract) into a sidecar `*.ocr.pdf`, then parsed. If OCR is
  unavailable or still fails, the week is refused rather than half-loaded.

## Output tables

| Table | Content |
|-------|---------|
| `fuel_price_bulletins` | One row per weekly bulletin date (shared across regions); `source_urls` records the source PDF per region |
| `fuel_prices` | Price/L by region, company, fuel type |
| `oil_companies` | Auto-created when new companies appear (e.g. Clean Fuel, My Gas) |
| `region_bulletin_weeks` (view) | One row per region + week that has prices — what the app's history list reads |

## Roadmap

- [x] NCR automated sync (`sync-ncr`)
- [x] GitHub Actions daily checks of weekly DOE publications
- [x] North Luzon / South Luzon / Visayas / Mindanao download + sync
- [x] Historical backfill for trend charts (`backfill`)
- [x] Slug-date regression tests
