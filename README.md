# VeriData — Automated Data Quality & Anomaly Detection Tool

Internship Project 6 (Week 8: data-quality checks + anomaly detection, distinguishing
quality issues from true anomalies).

VeriData profiles your tables, runs visual quality rules, scores data health per
column/table/dataset, detects statistical and time-series anomalies, and — most
importantly — **explains whether a finding is broken data (fix/quarantine it) or a true
business anomaly (investigate the cause, do not delete it)**. A floating voice/chat
assistant can do every task; manual screens always work too.

## Market research summary

Full research in [MARKET-RESEARCH.md](MARKET-RESEARCH.md). In short: Great Expectations and
Soda are powerful but code/YAML-first (GX Cloud was discontinued as a public product in
June 2026; Soda's anomaly detection sits in a paid cloud reported at $750/month+); Monte
Carlo and Anomalo are quote-only enterprise observability platforms (typical contracts in
the tens of thousands of dollars per year, ML warm-up of ~2 weeks); dbt ships four built-in
tests (`not_null`, `unique`, `accepted_values`, `relationships`) with no profiling UI,
anomaly detection, scoring or issue workflow. VeriData targets the gap underneath them:
a free, single-node, visual tool for one application/small business that separates
**data quality issues** from **true anomalies** in plain language, on day one.

## Screens (8, left sidebar)

1. **Dashboard** — quality score ring, open issues by severity, true vs broken-data
   anomaly counts, worst table, per-table score bars, score trend, 30-day revenue chart
   with spike/drop marked, failed rules.
2. **Datasets** — built-in sample dataset (main), optional CSV/Excel/JSON upload
   (each Excel sheet becomes a table; malformed/empty files rejected with clear errors).
3. **Profiling** — per column: rows, nulls + %, distinct, min/max, mean/median/stddev,
   inferred type (number/email/phone/date/text), pattern/format detection, top values,
   column quality score, sample rows.
4. **Rules** — visual rule builder (10 types: not-null, unique/duplicates, range,
   email/phone format, regex, accepted values, referential integrity between tables,
   freshness, row-count, custom aggregate threshold), severity, enable/disable, delete.
5. **Quality Checks / Runs** — run now (measured duration), scheduled automatic checks
   (interval), rule-by-rule pass/fail results, run history.
6. **Anomalies** — statistical (z-score + IQR) and time-series (rolling 14-day band)
   anomalies, each classified **DATA QUALITY ISSUE** vs **TRUE ANOMALY** with explanation,
   expected range and anomaly score; filter by classification.
7. **Issues / Inbox** — every failed rule as a work item: severity, status
   (open/acknowledged/resolved), likely root cause, fix suggestion, sample bad rows,
   quarantine bad rows, export issue report CSV/Excel.
8. **History / Reports** — score trend, run history, quarantined rows, audit trail,
   Excel/CSV report download (Excel includes table scores).

## Measured results on the built-in sample

Sample: `customers` 245 rows, `products` 80, `orders` 946 (60 days), `payments` 749 —
with deliberately seeded faults (missing/invalid emails and phones, duplicate keys,
orphan orders/payments, negative/extreme amounts, invalid statuses/methods/categories,
stale products table) and true anomalies (campaign revenue spike, outage drop, one legit
Rs 68,500 bulk order).

- **Overall quality score: 86.76/100** (customers 64.92 — worst, products 76.63,
  orders 89.34, payments 91.73); **4 of 24 rules pass, 20 quality issues**
  (5 critical, 8 high, 7 medium).
- **9 anomalies: 7 true anomalies, 2 broken-data anomalies.** Examples: bulk order
  `orders.amount = 68,500` (10.19σ, valid → true anomaly); daily revenue spike
  Rs 404,567 and drop to Rs 6,937 (outside the 14-day ±3σ band → true anomalies);
  `products.price = 999,999` and `customers.loyalty_points = 999,999` (break valid ranges
  → data quality issues).
- A full check run over all 4 tables/24 rules takes **~10–15 ms** locally.
- Score trend: first 13 points are seeded demo history (labelled in the UI); every real
  run appends its measured score.

## Architecture / methodology

```
React 18 + TypeScript + Vite (8 screens, SVG charts, floating assistant)
        │  JSON API (Zod-validated)
Express + TypeScript ── engine.ts (pure: profiling, rules, scoring, anomalies)
        │               service.ts (runs, uploads via SheetJS, exports, scheduler)
SQLite (better-sqlite3): datasets, tables/rows, rules, runs, rule results,
issues, anomalies, score history, quarantine, schedule, audit log
```

- **Quality score** = 100 − Σ severity-weighted failing share of each failed rule
  (capped per rule); dataset score is the row-weighted average of table scores.
  Column score starts from completeness, refined by format conformance.
- **Statistical anomalies:** per numeric column, |z| ≥ 3.5 or outside the 3×IQR fence.
  **Classification:** if the value also breaks a valid-range rule (or is negative money)
  it is a *data quality issue*; if it passes all rules it is a *true anomaly*.
- **Time-series anomalies:** daily revenue and order count vs rolling prior-14-day
  mean ± 3σ band; valid rows, so these are true (business) anomalies.
- **Scheduler:** a 30-second tick runs checks for all datasets when the configured
  interval is due. **Uploads:** SheetJS parses CSV/XLSX; JSON arrays or
  `{table: [rows]}` maps; limits 5 MB, 20,000 rows and 60 columns per table.

## Assistant examples

Floating 🎙 button on every screen — spoken (browser speech recognition, best in Chrome)
or typed, with spoken replies (toggleable). It refuses off-topic requests.

- "What is the quality score?" · "Which is the worst table?"
- "Run the checks" → asks *"Say yes or no"* before running
- "Anomalies today" · "Explain the top issue"
- "Create rule not null on customers.email"
- "Schedule checks every 30 minutes" · "Export the report as Excel"
- "Open profiling" (navigation)

## Tech stack (exact)

React 18.3, TypeScript 5, Vite 6, Express 4, Zod 3, better-sqlite3 12 (SQLite),
SheetJS (`xlsx`) 0.18 for upload/export, Vitest 2 + Supertest 7, GitHub Actions CI,
Dockerfile + docker-compose. Node ≥ 20.

## Run it

```bash
npm install
npm run dev        # API on :4000, web on :5173 (proxied)
# or production:
npm run build && npm start   # app + API on http://localhost:4000
npm test           # 33 tests
npm run seed       # (re)seed sample data and run checks, prints summary
docker compose up --build    # containerised, data in a named volume
```

Environment: `PORT` (4000), `DATABASE_PATH` (`./data/veridata.db`), `MAX_UPLOAD_MB` (5).
See `.env.example`.

## Tests

33 Vitest tests (engine, API, assistant), including hostile cases: malformed JSON upload,
empty dataset/file, unsupported file type, rule on a missing column/table, invalid regex,
extreme values (±1e308), duplicate keys, zero-variance columns, scheduler due/not-due,
quarantine + CSV/Excel export contents, assistant confirmation/cancel/off-topic.
Browser audit (headless Chrome): 18/18 checks across all 8 screens, assistant flows and
mobile viewport, 0 console errors.

## Honest limits

- Single-node, dataset-sized: SQLite storage, ≤20,000 rows/table on upload; no
  Snowflake/BigQuery/warehouse connectors, no lineage, no Slack/PagerDuty routing,
  no multi-user accounts/RBAC.
- Anomaly detection is explainable statistics (z-score/IQR/rolling band), not learned ML
  baselines like Monte Carlo/Anomalo — it works on day one but does not learn seasonality
  beyond the 14-day band, and borderline outliers need human judgement.
- Quarantine copies sample bad rows aside for review; it does not delete or repair source
  rows — fixes belong in the source system.
- Voice input depends on the browser's speech recognition (Chrome + microphone
  permission); typed chat always works.
- Sample data is synthetic and deterministic; seeded faults/anomalies are deliberate so
  every feature can be demonstrated and verified.

## License

MIT — see [LICENSE](LICENSE).
