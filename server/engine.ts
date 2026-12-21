// Pure data-quality engine: profiling, rule evaluation, anomaly detection.
// No I/O here so every function is unit-testable.
export type Row = Record<string, unknown>;
export type Severity = "critical" | "high" | "medium" | "low";
export type RuleType =
  | "not_null" | "unique" | "range" | "format" | "regex"
  | "referential" | "freshness" | "row_count" | "threshold" | "accepted_values";

export interface Rule {
  id: number; datasetId: number; tableName: string; columnName: string | null;
  type: RuleType; name: string; params: Record<string, unknown>;
  severity: Severity; enabled: boolean;
}
export interface RuleResult {
  ruleId: number; passed: boolean; checked: number; failed: number;
  failPct: number; message: string; sampleBad: Row[];
}
export interface ColumnProfile {
  column: string; inferredType: string; rows: number; nulls: number; nullPct: number;
  distinct: number; min: unknown; max: unknown; mean: number | null; median: number | null;
  stddev: number | null; pattern: string; topValues: { value: string; count: number }[];
  qualityScore: number;
}
export interface Anomaly {
  kind: "statistical" | "time_series";
  classification: "true_anomaly" | "quality_issue";
  tableName: string; columnName: string; value: number; expected: string;
  score: number; method: string; explanation: string; rowRef: string;
  severity: Severity;
}

export const isNull = (v: unknown) => v === null || v === undefined || (typeof v === "string" && v.trim() === "");
export const num = (v: unknown): number | null => {
  if (typeof v === "number" && Number.isFinite(v)) return v;
  if (typeof v === "string" && v.trim() !== "" && Number.isFinite(Number(v))) return Number(v);
  return null;
};
export const round2 = (n: number) => Math.round(n * 100) / 100;

export const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;
export const PHONE_RE = /^\+?[0-9][0-9\s-]{7,17}$/;
export const DATE_RE = /^\d{4}-\d{2}-\d{2}([T ]\d{2}:\d{2}(:\d{2})?)?/;

export function inferType(values: unknown[]): string {
  const present = values.filter((v) => !isNull(v));
  if (!present.length) return "empty";
  const frac = (f: (v: unknown) => boolean) => present.filter(f).length / present.length;
  if (frac((v) => num(v) !== null) > 0.9) return "number";
  if (frac((v) => typeof v === "string" && EMAIL_RE.test(v)) > 0.6) return "email";
  if (frac((v) => typeof v === "string" && DATE_RE.test(v)) > 0.8) return "date";
  if (frac((v) => typeof v === "string" && PHONE_RE.test(v)) > 0.6) return "phone";
  if (frac((v) => v === true || v === false || v === "true" || v === "false") > 0.9) return "boolean";
  return "text";
}
export function detectPattern(values: unknown[], type: string): string {
  const present = values.filter((v) => !isNull(v)).map(String);
  if (!present.length) return "no values";
  if (type === "email") {
    const ok = present.filter((v) => EMAIL_RE.test(v)).length;
    return `${ok}/${present.length} match email pattern name@domain.tld`;
  }
  if (type === "phone") {
    const ok = present.filter((v) => PHONE_RE.test(v)).length;
    return `${ok}/${present.length} match phone pattern (+country, digits/spaces/dashes)`;
  }
  if (type === "date") return "ISO date YYYY-MM-DD";
  if (type === "number") {
    const ints = present.filter((v) => /^-?\d+$/.test(v)).length;
    return ints === present.length ? "integers only" : "decimal numbers";
  }
  const prefixes = new Map<string, number>();
  for (const v of present) { const p = v.replace(/\d+/g, "#"); prefixes.set(p, (prefixes.get(p) ?? 0) + 1); }
  const top = [...prefixes.entries()].sort((a, b) => b[1] - a[1])[0];
  return top && top[1] / present.length > 0.6 ? `mostly pattern "${top[0]}"` : "free text, no dominant pattern";
}

export function profileColumn(column: string, rows: Row[]): ColumnProfile {
  const values = rows.map((r) => r[column]);
  const present = values.filter((v) => !isNull(v));
  const nulls = values.length - present.length;
  const type = inferType(values);
  const nums = present.map(num).filter((n): n is number => n !== null);
  let mean: number | null = null, median: number | null = null, stddev: number | null = null;
  let min: unknown = null, max: unknown = null;
  if (nums.length && nums.length >= present.length * 0.8) {
    mean = round2(nums.reduce((a, b) => a + b, 0) / nums.length);
    const s = [...nums].sort((a, b) => a - b);
    median = s[Math.floor(s.length / 2)];
    const variance = nums.reduce((a, b) => a + (b - (mean as number)) ** 2, 0) / nums.length;
    stddev = round2(Math.sqrt(variance));
    min = s[0]; max = s[s.length - 1];
  } else if (present.length) {
    const strs = present.map(String).sort();
    min = strs[0]; max = strs[strs.length - 1];
  }
  const counts = new Map<string, number>();
  for (const v of present) counts.set(String(v), (counts.get(String(v)) ?? 0) + 1);
  const topValues = [...counts.entries()].sort((a, b) => b[1] - a[1]).slice(0, 5)
    .map(([value, count]) => ({ value, count }));
  const nullPct = rows.length ? round2((nulls / rows.length) * 100) : 0;
  // Column score: completeness is the base; format conformance refines it.
  let score = 100 - nullPct;
  if (type === "email") score -= (present.filter((v) => !EMAIL_RE.test(String(v))).length / Math.max(1, rows.length)) * 100;
  if (type === "phone") score -= (present.filter((v) => !PHONE_RE.test(String(v))).length / Math.max(1, rows.length)) * 100;
  return {
    column, inferredType: type, rows: rows.length, nulls, nullPct,
    distinct: counts.size, min, max, mean, median, stddev,
    pattern: detectPattern(values, type), topValues,
    qualityScore: Math.max(0, Math.min(100, round2(score))),
  };
}
export function profileTable(rows: Row[], columns: string[]): ColumnProfile[] {
  return columns.map((c) => profileColumn(c, rows));
}

const SEV_WEIGHT: Record<Severity, number> = { critical: 2.2, high: 1.6, medium: 1.0, low: 0.5 };
/** Table score: 100 minus severity-weighted failing share of each failed rule (capped per rule). */
export function tableScore(results: { rule: Rule; result: RuleResult }[]): number {
  let penalty = 0;
  for (const { rule, result } of results) {
    if (result.passed) continue;
    penalty += Math.min(14, result.failPct * SEV_WEIGHT[rule.severity] * 0.55 + 1.2);
  }
  return Math.max(0, Math.min(100, round2(100 - penalty)));
}

export function evaluateRule(rule: Rule, rows: Row[], allTables: Map<string, Row[]>, now = new Date()): RuleResult {
  const col = rule.columnName ?? "";
  const p = rule.params;
  const bad: Row[] = [];
  let checked = rows.length;
  let message = "";
  const hasColumn = !col || rows.length === 0 || col in rows[0] || rows.some((r) => col in r);
  if (col && !hasColumn) {
    return { ruleId: rule.id, passed: false, checked: 0, failed: 0, failPct: 100,
      message: `Column "${col}" does not exist in ${rule.tableName} — rule cannot run. Fix the rule or the schema.`, sampleBad: [] };
  }
  switch (rule.type) {
    case "not_null": {
      for (const r of rows) if (isNull(r[col])) bad.push(r);
      message = `${bad.length} of ${rows.length} rows have empty ${col}`;
      break;
    }
    case "unique": {
      const seen = new Map<string, number>();
      for (const r of rows) { if (isNull(r[col])) continue; const k = String(r[col]); seen.set(k, (seen.get(k) ?? 0) + 1); }
      const dupKeys = new Set([...seen.entries()].filter(([, c]) => c > 1).map(([k]) => k));
      for (const r of rows) if (!isNull(r[col]) && dupKeys.has(String(r[col]))) bad.push(r);
      message = `${dupKeys.size} duplicated ${col} value(s) across ${bad.length} rows`;
      break;
    }
    case "range": {
      const min = typeof p.min === "number" ? p.min : -Infinity;
      const max = typeof p.max === "number" ? p.max : Infinity;
      for (const r of rows) { const n = num(r[col]); if (!isNull(r[col]) && (n === null || n < min || n > max)) bad.push(r); }
      message = `${bad.length} rows with ${col} outside [${p.min ?? "-∞"}, ${p.max ?? "∞"}]`;
      break;
    }
    case "format": {
      const re = p.format === "phone" ? PHONE_RE : EMAIL_RE;
      for (const r of rows) if (!isNull(r[col]) && !re.test(String(r[col]))) bad.push(r);
      message = `${bad.length} rows with invalid ${p.format ?? "email"} format in ${col}`;
      break;
    }
    case "regex": {
      let re: RegExp;
      try { re = new RegExp(String(p.pattern ?? "")); }
      catch { return { ruleId: rule.id, passed: false, checked: 0, failed: 0, failPct: 100,
        message: `Invalid regex pattern "${String(p.pattern)}" — rule cannot run.`, sampleBad: [] }; }
      for (const r of rows) if (!isNull(r[col]) && !re.test(String(r[col]))) bad.push(r);
      message = `${bad.length} rows not matching /${String(p.pattern)}/ in ${col}`;
      break;
    }
    case "accepted_values": {
      const allowed = new Set((Array.isArray(p.values) ? p.values : []).map(String));
      for (const r of rows) if (!isNull(r[col]) && !allowed.has(String(r[col]))) bad.push(r);
      message = `${bad.length} rows with ${col} outside accepted values {${[...allowed].join(", ")}}`;
      break;
    }
    case "referential": {
      const parent = allTables.get(String(p.refTable ?? "")) ?? [];
      const parentKeys = new Set(parent.map((r) => String(r[String(p.refColumn ?? "")])));
      for (const r of rows) if (!isNull(r[col]) && !parentKeys.has(String(r[col]))) bad.push(r);
      message = `${bad.length} orphan rows: ${col} not found in ${String(p.refTable)}.${String(p.refColumn)}`;
      break;
    }
    case "freshness": {
      const maxAgeH = typeof p.maxAgeHours === "number" ? p.maxAgeHours : 48;
      let latest: number | null = null;
      for (const r of rows) { const t = Date.parse(String(r[col])); if (Number.isFinite(t)) latest = Math.max(latest ?? 0, t); }
      checked = 1;
      if (latest === null) { bad.push(...rows.slice(0, 1)); message = `No parseable dates in ${col} — freshness unknown`; }
      else {
        const ageH = (now.getTime() - latest) / 3_600_000;
        if (ageH > maxAgeH) { bad.push({ [col]: new Date(latest).toISOString() }); }
        message = `Latest ${col} is ${round2(ageH)}h old (limit ${maxAgeH}h)`;
      }
      break;
    }
    case "row_count": {
      const min = typeof p.min === "number" ? p.min : 0;
      const max = typeof p.max === "number" ? p.max : Infinity;
      checked = 1;
      if (rows.length < min || rows.length > max) bad.push({ row_count: rows.length });
      message = `${rule.tableName} has ${rows.length} rows (expected ${min}–${p.max ?? "∞"})`;
      break;
    }
    case "threshold": {
      // Custom threshold: aggregate (avg/sum/max/null_pct) compared with a limit.
      const agg = String(p.aggregate ?? "avg");
      const op = String(p.operator ?? "<=");
      const limit = typeof p.limit === "number" ? p.limit : 0;
      const nums = rows.map((r) => num(r[col])).filter((n): n is number => n !== null);
      let value = 0;
      if (agg === "avg") value = nums.length ? nums.reduce((a, b) => a + b, 0) / nums.length : 0;
      else if (agg === "sum") value = nums.reduce((a, b) => a + b, 0);
      else if (agg === "max") value = nums.length ? Math.max(...nums) : 0;
      else if (agg === "null_pct") value = rows.length ? (rows.filter((r) => isNull(r[col])).length / rows.length) * 100 : 0;
      const ok = op === "<=" ? value <= limit : op === ">=" ? value >= limit : op === "<" ? value < limit : value > limit;
      checked = 1;
      if (!ok) bad.push({ [agg]: round2(value) });
      message = `${agg}(${col}) = ${round2(value)} (must be ${op} ${limit})`;
      break;
    }
  }
  const failed = bad.length;
  const failPct = checked ? round2((failed / checked) * 100) : 0;
  return { ruleId: rule.id, passed: failed === 0, checked, failed, failPct, message, sampleBad: bad.slice(0, 8) };
}

export const ROOT_CAUSE: Record<RuleType, { hint: string; fix: string }> = {
  not_null: { hint: "Source form/API stopped sending this field, or an optional field became required downstream.",
    fix: "Backfill from source, add a NOT NULL / required check at ingestion, and quarantine rows missing the field." },
  unique: { hint: "The same record was loaded twice (retry/replay) or a join multiplied rows.",
    fix: "Deduplicate on the key keeping the latest row, and add an idempotency key at ingestion." },
  range: { hint: "Unit mismatch (cents vs rupees), sign error, or a test/placeholder value leaked into production data.",
    fix: "Confirm the unit with the source team, clamp/reject out-of-range values at ingestion, quarantine the bad rows." },
  format: { hint: "Free-text entry without validation, or a format change in the source system.",
    fix: "Validate format at capture, normalise existing values, and contact owners of unfixable records." },
  regex: { hint: "Identifier format changed upstream or values were typed by hand.",
    fix: "Align the pattern with the source system and validate on entry." },
  accepted_values: { hint: "A new status/category was introduced upstream but downstream lists were not updated (or typos).",
    fix: "Confirm the new value with the business; either add it to the accepted list or map it to an existing value." },
  referential: { hint: "Child rows arrived before/without their parent, or the parent load failed or was filtered.",
    fix: "Reload the missing parents, add a foreign-key check in the pipeline, quarantine orphans until parents exist." },
  freshness: { hint: "The upstream job is late, failed, or the source stopped updating.",
    fix: "Check the upstream pipeline schedule/logs and alert owners when data is older than the limit." },
  row_count: { hint: "A partial load, an over-filtered extract, or an unexpected bulk import.",
    fix: "Compare with source counts, re-run the load, and alert on volume drops." },
  threshold: { hint: "The aggregate drifted past the agreed business threshold.",
    fix: "Inspect the largest contributors and confirm with the business whether this is real or a data fault." },
};

/** Statistical anomalies on numeric columns (z-score + IQR), classified quality vs true. */
export function statisticalAnomalies(tableName: string, rows: Row[], columns: string[],
  rangeRules: Rule[]): Anomaly[] {
  const out: Anomaly[] = [];
  for (const col of columns) {
    const entries = rows.map((r, i) => ({ i, n: num(r[col]), row: r })).filter((e) => e.n !== null) as
      { i: number; n: number; row: Row }[];
    if (entries.length < 30) continue;
    const vals = entries.map((e) => e.n);
    const mean = vals.reduce((a, b) => a + b, 0) / vals.length;
    const sd = Math.sqrt(vals.reduce((a, b) => a + (b - mean) ** 2, 0) / vals.length);
    if (!sd) continue;
    const sorted = [...vals].sort((a, b) => a - b);
    const q1 = sorted[Math.floor(sorted.length * 0.25)], q3 = sorted[Math.floor(sorted.length * 0.75)];
    const iqr = q3 - q1, lo = q1 - 3 * iqr, hi = q3 + 3 * iqr;
    const range = rangeRules.find((r) => r.tableName === tableName && r.columnName === col && r.type === "range");
    const rMin = range && typeof range.params.min === "number" ? range.params.min : null;
    const rMax = range && typeof range.params.max === "number" ? range.params.max : null;
    const flagged = entries.filter((e) => Math.abs((e.n - mean) / sd) >= 3.5 || e.n < lo || e.n > hi)
      .sort((a, b) => Math.abs(b.n - mean) - Math.abs(a.n - mean)).slice(0, 6);
    for (const e of flagged) {
      const z = (e.n - mean) / sd;
      const breaksRange = (rMin !== null && e.n < rMin) || (rMax !== null && e.n > rMax);
      const negativeMoney = e.n < 0 && /amount|price|total|revenue|cost/i.test(col);
      const isQuality = breaksRange || negativeMoney;
      const idKey = Object.keys(e.row).find((k) => /_id$|^id$/i.test(k));
      out.push({
        kind: "statistical",
        classification: isQuality ? "quality_issue" : "true_anomaly",
        tableName, columnName: col, value: e.n,
        expected: `mean ${round2(mean)}, typical range ${round2(Math.max(lo, mean - 3 * sd))} to ${round2(Math.min(hi, mean + 3 * sd))}`,
        score: round2(Math.abs(z)), method: `z-score ${round2(z)} + IQR fence [${round2(lo)}, ${round2(hi)}]`,
        explanation: isQuality
          ? `DATA QUALITY ISSUE: ${col}=${e.n} is not just unusual, it breaks the valid range${range ? ` [${rMin ?? "-∞"}, ${rMax ?? "∞"}]` : ""}${negativeMoney ? " (negative money value)" : ""}. The data itself is broken — fix or quarantine this row.`
          : `TRUE ANOMALY: ${col}=${e.n} is valid data (passes format/range rules) but ${round2(Math.abs(z))} standard deviations from the mean. Likely a real business event (bulk order, big customer) — verify with the business, do not delete.`,
        rowRef: idKey ? `${idKey}=${String(e.row[idKey])}` : `row ${e.i + 1}`,
        severity: Math.abs(z) >= 6 ? "high" : "medium",
      });
    }
  }
  return out;
}

/** Time-series anomalies: daily metric vs rolling expected band (prior 14 days, mean ± 2.5σ). */
export function timeSeriesAnomalies(metric: string, series: { day: string; value: number }[]): Anomaly[] {
  const out: Anomaly[] = [];
  for (let i = 14; i < series.length; i++) {
    const prior = series.slice(i - 14, i).map((s) => s.value);
    const mean = prior.reduce((a, b) => a + b, 0) / prior.length;
    const sd = Math.sqrt(prior.reduce((a, b) => a + (b - mean) ** 2, 0) / prior.length) || 1;
    const { day, value } = series[i];
    const z = (value - mean) / sd;
    if (Math.abs(z) >= 3.0) {
      const spike = z > 0;
      out.push({
        kind: "time_series", classification: "true_anomaly",
        tableName: "orders", columnName: metric, value,
        expected: `${round2(mean - 3 * sd)} to ${round2(mean + 3 * sd)} (14-day mean ${round2(mean)})`,
        score: round2(Math.abs(z)), method: `rolling 14-day mean ±3σ band, z=${round2(z)}`,
        explanation: `TRUE ANOMALY: daily ${metric} ${spike ? "spiked" : "dropped"} to ${value} on ${day}, outside the expected band. The underlying rows are valid, so this is a business signal (${spike ? "campaign, bulk buying, payday" : "outage, holiday, stock-out"}) — investigate the cause, not the data pipeline first.`,
        rowRef: day, severity: Math.abs(z) >= 4 ? "high" : "medium",
      });
    }
  }
  return out;
}
