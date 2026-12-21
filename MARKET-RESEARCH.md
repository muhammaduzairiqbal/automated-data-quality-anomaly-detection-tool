# Market Research — Automated Data Quality & Anomaly Detection

Researched December 2026 from public vendor/review sources (URLs at the end). Prices and
product status change often in this category — figures below are what public sources reported
when checked, and are labelled as such.

## The problem

Every business that keeps records (orders, customers, payments) silently accumulates broken
data: missing emails, duplicate rows, orphan foreign keys, negative amounts, stale tables.
Separately, real business events look statistically strange: a campaign day with 4x revenue,
a bulk order, a sales drop during an outage. Tools that only flag "unusual" without saying
*whether the data is broken or the business genuinely did something unusual* create alert
fatigue — people either delete real data or ignore real faults. That distinction
(quality issue vs true anomaly) is the core of this project, matching the internship
report's Week 8 scope.

## Competitors

### Great Expectations (GX Core)
- **What it is:** Free, Apache-2.0 open-source Python library. Declarative "Expectations"
  (not-null, range, set membership…) grouped in Expectation Suites, run via Checkpoints
  against Pandas/Spark/SQL sources; results rendered as HTML "Data Docs"; Slack/Teams/email
  actions.
- **Strengths:** Very expressive, huge expectation library, custom Python logic, shareable docs.
- **Gaps:** Code-first — you write Python and operate the scheduler, results store and
  alerting yourself. No automatic anomaly detection (freshness/volume only through
  expectations you define). The hosted GX Cloud was acquired by FICO and discontinued as a
  public product on 1 June 2026, so there is no self-serve hosted option; stewardship of the
  open-source core passed to Fivetran.
- **Pricing:** $0 licence; real cost is engineering time to run it.

### Soda (Soda Core + Soda Cloud)
- **What it is:** Checks-as-code in SodaCL YAML / data contracts (v4), 50+ built-in checks
  (missing, duplicates, validity/regex, ranges, freshness, referential integrity via custom
  SQL), profiling that suggests checks, and — in the paid Cloud — metric anomaly detection
  that learns baselines, incident workflow and alerting.
- **Strengths:** Readable YAML, strong contract model, published pricing historically.
- **Gaps:** Still YAML/code-first for engineers; anomaly detection and collaboration need the
  paid cloud; open-source tier has no anomaly detection or root-cause analysis. Licence moved
  from Apache-2.0 to Elastic License 2.0 in January 2026 (source-available, not OSI open
  source). Public sources reported Team at $750/month plus usage-based processing units;
  later checks found prices removed in favour of demo/quote.
- **Pricing:** Core free; Cloud free tier (limited datasets), Team reported at $750/month +
  usage, Enterprise custom.

### Monte Carlo (data observability)
- **What it is:** Enterprise observability platform: automated ML monitors for freshness,
  volume, schema and values learned from warehouse metadata/query logs, field-level lineage,
  root-cause grouping, incident routing to Slack/PagerDuty/Jira.
- **Strengths:** Little manual rule-writing; warehouse-wide coverage; lineage/impact analysis.
- **Gaps:** Quote-only annual enterprise contracts (public estimates put typical deployments
  at roughly $25k–$250k/year depending on tables; per-monitor credits). ML thresholds need
  ~7–14 days to mature. Built for large warehouse estates — far beyond a small business,
  a student project, or a single application database. No public prices or self-serve trial.
- **Pricing:** Per-monitor prepaid credits across four tiers, by quote.

### Anomalo
- **What it is:** Unsupervised ML on sampled row values (about 10,000 recent rows per table)
  compared with earlier days, plus metadata table-observability (freshness/volume/schema),
  40+ no-code validation checks, root-cause segment isolation with good/bad row samples.
- **Strengths:** Detects wrong *values* inside tables that still arrive on time; no-code rules;
  can run in the customer VPC.
- **Gaps:** Quote-only annual contracts (one public source reported a median around
  $115,000/year); no public pricing page or self-serve trial; ML checks need roughly two
  weeks of history before alerts settle. Warehouse-centric.
- **Pricing:** By quote/demo only.

### dbt data tests
- **What it is:** Four built-in generic tests declared in YAML next to models — `not_null`,
  `unique`, `accepted_values`, `relationships` (referential integrity) — plus custom SQL
  singular tests and package tests. A test is a query that must return zero failing rows;
  severity (error/warn) is configurable.
- **Strengths:** Free, simple, lives with the transformation code, catches the classic four
  faults on day one.
- **Gaps:** Only those four built-ins; no profiling UI, no anomaly detection, no quality
  score/trend, no issue inbox/quarantine, no freshness/volume learning (packages like
  Elementary add some). Assumes a dbt + warehouse setup and SQL/YAML skills.
- **Pricing:** $0 (open source) plus your warehouse/compute.

## Gaps this project targets

| Gap in existing tools | Who feels it | VeriData's answer |
|---|---|---|
| Code/YAML-first (GX, Soda, dbt) | Non-engineers, small teams, students | Visual rule builder + voice/chat assistant; every task also manual |
| Enterprise quote-only pricing (Monte Carlo, Anomalo; Soda Cloud $750/mo+) | Small businesses, single-app databases | Single-node, self-hosted, free; SQLite, no warehouse needed |
| Rules *or* ML anomalies, rarely explained together | Anyone triaging alerts | Explicit classification: DATA QUALITY ISSUE (broken) vs TRUE ANOMALY (valid but unusual), with a plain-language explanation per finding |
| No simple health number for management | Owners/managers | Quality score per column/table/dataset with trend history |
| Failed checks are log lines, not work items | Whoever must fix the data | Issue inbox: severity, status, root-cause hint, fix suggestion, sample bad rows, quarantine, CSV/Excel export |
| Weeks of ML warm-up | New/small datasets | Deterministic statistics (z-score, IQR, rolling band) that work on day one and can be explained in a viva |

## What we included, and why

- **Built-in sample dataset** (customers/products/orders/payments) with deliberately seeded
  faults and true anomalies, so the tool demonstrates value immediately without a warehouse
  connection — the opposite of the enterprise onboarding model. Upload (CSV/Excel/JSON) is
  optional, with profiling on arrival.
- **Profiling** (nulls, distinct, min/max/mean/median, type inference, pattern/format
  detection, top values, column score) — borrowed from Soda/GX profiling, shown visually.
- **10 rule types** covering the dbt four (not-null, unique, accepted values, relationships)
  plus range, email/phone format, regex, freshness, row-count and custom aggregate
  thresholds (Soda/GX territory), with severity and enable/disable.
- **Anomaly detection** in the Monte Carlo/Anomalo spirit but explainable: z-score + IQR on
  numeric columns, rolling 14-day mean ±3σ band on daily revenue/orders, and the
  quality-vs-true classification neither camp surfaces clearly to small users.
- **Scheduled checks + run history + score trend** (observability basics), **issue inbox
  with quarantine and exports** (incident workflow, simplified), and a **floating
  voice/chat assistant** for non-technical users — no competitor above offers voice control.

## Honest limits vs competitors

VeriData is single-node and dataset-sized (SQLite, ≤20,000 rows/table on upload): it does not
connect to Snowflake/BigQuery, has no lineage, no ML-learned baselines, no Slack/PagerDuty
routing and no multi-user RBAC. GX/Soda are far more expressive in code; Monte Carlo/Anomalo
operate at warehouse scale. VeriData's niche is the gap underneath them: one application or
small business that needs understandable checks and anomaly explanations today, for free.

## Sources

- Great Expectations / GX Core features, licence and GX Cloud discontinuation:
  https://codewithsql.com/sql-tools/great-expectations
  https://www.dataobservability.ai/vs/soda-vs-great-expectations
  https://www.dataobservability.ai/great-expectations-pricing
- Soda checks, contracts, anomaly detection, licence change and pricing reports:
  https://toolsfordata.com/tools/soda-cloud/
  https://codewithsql.com/sql-tools/soda
  https://7wdata.be/tool/soda-core/
  https://www.dataobservability.ai/soda-data-quality-pricing
- Monte Carlo monitors, lineage, credit pricing and contract estimates:
  https://codewithsql.com/sql-tools/monte-carlo
  https://7wdata.be/tool/monte-carlo/
  https://www.beri.net/article/monte-carlo-vs-anomalo-vs-bigeye-data-observability-pricing-dbt-tests-2026
- Anomalo unsupervised ML sampling, no-code checks, quote-only pricing:
  https://panoply.io/tools/anomalo/
  https://codewithsql.com/sql-tools/anomalo
  https://codewithsql.com/compare/anomalo-vs-monte-carlo
- dbt generic data tests (official docs):
  https://docs.getdbt.com/reference/resource-properties/data-tests
