import * as XLSX from "xlsx";
import type { DB } from "./db.js";
import { audit } from "./db.js";
import {
  evaluateRule, profileTable, statisticalAnomalies, tableScore, timeSeriesAnomalies,
  ROOT_CAUSE, round2, num, type Row, type Rule, type Anomaly,
} from "./engine.js";
import { insertDataset } from "./seed.js";

export interface TableInfo { id: number; datasetId: number; name: string; columns: string[]; rowCount: number; updatedAt: string }

export function listDatasets(db: DB) {
  return (db.prepare("SELECT * FROM datasets ORDER BY id").all() as any[]).map((d) => ({
    id: d.id, name: d.name, source: d.source, createdAt: d.created_at,
    tables: listTables(db, d.id),
  }));
}
export function listTables(db: DB, datasetId: number): TableInfo[] {
  return (db.prepare("SELECT * FROM data_tables WHERE dataset_id=? ORDER BY id").all(datasetId) as any[])
    .map((t) => ({ id: t.id, datasetId: t.dataset_id, name: t.name,
      columns: JSON.parse(t.columns_json), rowCount: t.row_count, updatedAt: t.updated_at }));
}
export function loadRows(db: DB, tableId: number): Row[] {
  return (db.prepare("SELECT row_json FROM data_rows WHERE table_id=? ORDER BY id").all(tableId) as any[])
    .map((r) => JSON.parse(r.row_json));
}
export function loadDatasetRows(db: DB, datasetId: number): Map<string, Row[]> {
  const map = new Map<string, Row[]>();
  for (const t of listTables(db, datasetId)) map.set(t.name, loadRows(db, t.id));
  return map;
}
export function listRules(db: DB, datasetId?: number): Rule[] {
  const rows = (datasetId
    ? db.prepare("SELECT * FROM rules WHERE dataset_id=? ORDER BY id").all(datasetId)
    : db.prepare("SELECT * FROM rules ORDER BY id").all()) as any[];
  return rows.map((r) => ({ id: r.id, datasetId: r.dataset_id, tableName: r.table_name,
    columnName: r.column_name, type: r.type, name: r.name, params: JSON.parse(r.params_json),
    severity: r.severity, enabled: !!r.enabled }));
}

export function dailySeries(rows: Row[], dateCol: string, amountCol: string) {
  const byDay = new Map<string, { revenue: number; orders: number }>();
  for (const r of rows) {
    const day = String(r[dateCol] ?? "").slice(0, 10);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(day)) continue;
    const e = byDay.get(day) ?? { revenue: 0, orders: 0 };
    e.orders++; e.revenue += num(r[amountCol]) ?? 0;
    byDay.set(day, e);
  }
  return [...byDay.entries()].sort().map(([day, v]) => ({ day, revenue: round2(v.revenue), orders: v.orders }));
}

export interface RunSummary {
  runId: number; datasetId: number; score: number; tableScores: Record<string, number>;
  rulesTotal: number; rulesPassed: number; issuesFound: number; anomaliesFound: number;
  trueAnomalies: number; qualityAnomalies: number; durationMs: number;
}

export function runChecks(db: DB, datasetId: number, trigger = "manual"): RunSummary {
  const started = Date.now();
  const tables = listTables(db, datasetId);
  if (!tables.length) throw new Error("Dataset has no tables");
  const allRows = loadDatasetRows(db, datasetId);
  const rules = listRules(db, datasetId).filter((r) => r.enabled);
  const evaluated = rules.map((rule) => ({
    rule, result: evaluateRule(rule, allRows.get(rule.tableName) ?? [], allRows),
  }));
  const tableScores: Record<string, number> = {};
  for (const t of tables) {
    tableScores[t.name] = tableScore(evaluated.filter((e) => e.rule.tableName === t.name));
  }
  const totalRows = tables.reduce((a, t) => a + t.rowCount, 0) || 1;
  const score = round2(tables.reduce((a, t) => a + tableScores[t.name] * t.rowCount, 0) / totalRows);

  // Anomalies: statistical per numeric column + time-series on orders-like table.
  const anomalies: Anomaly[] = [];
  for (const t of tables) {
    anomalies.push(...statisticalAnomalies(t.name, allRows.get(t.name) ?? [], t.columns, rules));
  }
  const ordersTable = tables.find((t) => t.columns.includes("order_date") && t.columns.includes("amount"));
  let series: ReturnType<typeof dailySeries> = [];
  if (ordersTable) {
    series = dailySeries(allRows.get(ordersTable.name) ?? [], "order_date", "amount");
    anomalies.push(...timeSeriesAnomalies("daily revenue (PKR)", series.map((s) => ({ day: s.day, value: s.revenue }))));
    anomalies.push(...timeSeriesAnomalies("daily order count", series.map((s) => ({ day: s.day, value: s.orders }))));
  }
  const durationMs = Date.now() - started;
  const now = new Date().toISOString();
  const failed = evaluated.filter((e) => !e.result.passed);

  const tx = db.transaction(() => {
    const run = db.prepare(`INSERT INTO runs(dataset_id, trigger, started_at, duration_ms, score,
      rules_total, rules_passed, issues_found, anomalies_found) VALUES(?,?,?,?,?,?,?,?,?)`)
      .run(datasetId, trigger, now, durationMs, score, rules.length,
        evaluated.length - failed.length, failed.length, anomalies.length);
    const runId = Number(run.lastInsertRowid);
    const insResult = db.prepare(`INSERT INTO rule_results(run_id, rule_id, passed, checked, failed, fail_pct, message, sample_json)
      VALUES(?,?,?,?,?,?,?,?)`);
    for (const e of evaluated) {
      insResult.run(runId, e.rule.id, e.result.passed ? 1 : 0, e.result.checked, e.result.failed,
        e.result.failPct, e.result.message, JSON.stringify(e.result.sampleBad));
    }
    // Fresh issue inbox per run: keep resolved history, replace open/acknowledged from older runs.
    db.prepare("DELETE FROM issues WHERE dataset_id=? AND status!='resolved'").run(datasetId);
    const insIssue = db.prepare(`INSERT INTO issues(run_id, dataset_id, rule_id, kind, table_name, column_name,
      title, detail, severity, status, root_cause, fix_suggestion, affected_rows, sample_json, created_at, updated_at)
      VALUES(?,?,?,?,?,?,?,?,?,'open',?,?,?,?,?,?)`);
    for (const e of failed) {
      const rc = ROOT_CAUSE[e.rule.type];
      insIssue.run(runId, datasetId, e.rule.id, "quality", e.rule.tableName, e.rule.columnName,
        e.rule.name, e.result.message, e.rule.severity, rc.hint, rc.fix,
        e.result.failed, JSON.stringify(e.result.sampleBad), now, now);
    }
    db.prepare("DELETE FROM anomalies WHERE dataset_id=?").run(datasetId);
    const insAnomaly = db.prepare(`INSERT INTO anomalies(run_id, dataset_id, kind, classification, table_name,
      column_name, value, expected, score, method, explanation, row_ref, severity, created_at)
      VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?)`);
    for (const a of anomalies) {
      insAnomaly.run(runId, datasetId, a.kind, a.classification, a.tableName, a.columnName, a.value,
        a.expected, a.score, a.method, a.explanation, a.rowRef, a.severity, now);
    }
    const insScore = db.prepare("INSERT INTO score_history(dataset_id, table_name, score, recorded_at) VALUES(?,?,?,?)");
    insScore.run(datasetId, null, score, now);
    for (const [name, s] of Object.entries(tableScores)) insScore.run(datasetId, name, s, now);
    return runId;
  });
  const runId = tx();
  audit(db, "run_checks", `Run #${runId} (${trigger}) score ${score}, ${failed.length} issues, ${anomalies.length} anomalies`);
  return { runId, datasetId, score, tableScores, rulesTotal: rules.length,
    rulesPassed: evaluated.length - failed.length, issuesFound: failed.length,
    anomaliesFound: anomalies.length,
    trueAnomalies: anomalies.filter((a) => a.classification === "true_anomaly").length,
    qualityAnomalies: anomalies.filter((a) => a.classification === "quality_issue").length,
    durationMs };
}

export function latestRun(db: DB, datasetId: number) {
  return db.prepare("SELECT * FROM runs WHERE dataset_id=? ORDER BY id DESC LIMIT 1").get(datasetId) as any;
}

export function dashboard(db: DB, datasetId: number) {
  const tables = listTables(db, datasetId);
  const run = latestRun(db, datasetId);
  const results = run ? (db.prepare(`SELECT rr.*, r.table_name, r.name rule_name, r.severity, r.type
    FROM rule_results rr JOIN rules r ON r.id=rr.rule_id WHERE rr.run_id=?`).all(run.id) as any[]) : [];
  const tableScores: Record<string, number> = {};
  for (const t of tables) {
    const latest = db.prepare(`SELECT score FROM score_history WHERE dataset_id=? AND table_name=?
      ORDER BY id DESC LIMIT 1`).get(datasetId, t.name) as any;
    tableScores[t.name] = latest ? latest.score : 100;
  }
  const issues = db.prepare(`SELECT severity, COUNT(*) c FROM issues WHERE dataset_id=? AND status='open'
    GROUP BY severity`).all(datasetId) as any[];
  const anomalyCounts = db.prepare(`SELECT classification, COUNT(*) c FROM anomalies
    WHERE dataset_id=? GROUP BY classification`).all(datasetId) as any[];
  const trend = (db.prepare(`SELECT score, recorded_at FROM score_history
    WHERE dataset_id=? AND table_name IS NULL ORDER BY id DESC LIMIT 30`).all(datasetId) as any[]).reverse();
  const ordersTable = tables.find((t) => t.columns.includes("order_date") && t.columns.includes("amount"));
  const series = ordersTable ? dailySeries(loadRows(db, ordersTable.id), "order_date", "amount") : [];
  const worst = Object.entries(tableScores).sort((a, b) => a[1] - b[1])[0];
  return {
    datasetId, score: run ? run.score : null, lastRunAt: run?.started_at ?? null,
    rulesTotal: run?.rules_total ?? 0, rulesPassed: run?.rules_passed ?? 0,
    tableScores, worstTable: worst ? { name: worst[0], score: worst[1] } : null,
    tables: tables.map((t) => ({ ...t, score: tableScores[t.name] })),
    openIssuesBySeverity: Object.fromEntries(issues.map((i) => [i.severity, i.c])),
    openIssues: issues.reduce((a, i) => a + i.c, 0),
    anomalies: Object.fromEntries(anomalyCounts.map((a) => [a.classification, a.c])),
    trend: trend.map((t) => ({ score: t.score, at: t.recorded_at })),
    series: series.slice(-30),
    failedRules: results.filter((r) => !r.passed).map((r) => ({
      rule: r.rule_name, table: r.table_name, severity: r.severity, message: r.message, failed: r.failed })),
  };
}

export function parseUpload(filename: string, base64: string): { name: string; rows: Row[] }[] {
  const buf = Buffer.from(base64, "base64");
  if (!buf.length) throw new Error("Uploaded file is empty");
  const lower = filename.toLowerCase();
  let tables: { name: string; rows: Row[] }[] = [];
  if (lower.endsWith(".json")) {
    let parsed: unknown;
    try { parsed = JSON.parse(buf.toString("utf8")); }
    catch { throw new Error("Malformed JSON file — could not parse it"); }
    if (Array.isArray(parsed)) tables = [{ name: "uploaded", rows: parsed as Row[] }];
    else if (parsed && typeof parsed === "object") {
      tables = Object.entries(parsed as Record<string, unknown>)
        .filter(([, v]) => Array.isArray(v))
        .map(([name, v]) => ({ name, rows: v as Row[] }));
    }
    if (!tables.length) throw new Error("JSON must be an array of row objects, or an object of table name to row arrays");
  } else if (/\.(csv|xlsx|xls)$/.test(lower)) {
    let wb: XLSX.WorkBook;
    try { wb = XLSX.read(buf, { type: "buffer" }); }
    catch { throw new Error("Could not read that file — it may be corrupt or not a real CSV/Excel file"); }
    tables = wb.SheetNames.map((sheet) => ({
      name: sheet.replace(/[^\w-]/g, "_").slice(0, 40) || "uploaded",
      rows: XLSX.utils.sheet_to_json<Row>(wb.Sheets[sheet], { defval: null }),
    })).filter((t) => t.rows.length);
    if (!tables.length) throw new Error("No data rows found in that file (empty dataset)");
  } else {
    throw new Error("Unsupported file type — upload CSV, Excel (.xlsx) or JSON");
  }
  for (const t of tables) {
    if (!t.rows.length) throw new Error(`Table "${t.name}" is empty`);
    if (t.rows.length > 20000) throw new Error(`Table "${t.name}" has ${t.rows.length} rows — limit is 20,000 per table`);
    if (t.rows.some((r) => !r || typeof r !== "object" || Array.isArray(r)))
      throw new Error(`Table "${t.name}" contains rows that are not objects`);
    const cols = new Set(t.rows.flatMap((r) => Object.keys(r)));
    if (!cols.size) throw new Error(`Table "${t.name}" has no columns`);
    if (cols.size > 60) throw new Error(`Table "${t.name}" has ${cols.size} columns — limit is 60`);
    // Normalise: every row gets every column (missing -> null) so profiling/rules are consistent.
    for (const r of t.rows) for (const c of cols) if (!(c in r)) r[c] = null;
  }
  return tables;
}

export function uploadDataset(db: DB, name: string, filename: string, base64: string) {
  const tables = parseUpload(filename, base64);
  const datasetId = insertDataset(db, name || filename, `upload: ${filename}`, tables);
  audit(db, "upload", `Dataset "${name}" uploaded from ${filename}: ${tables.map((t) => `${t.name}(${t.rows.length})`).join(", ")}`);
  return { datasetId, tables: tables.map((t) => ({ name: t.name, rows: t.rows.length })) };
}

export function issuesList(db: DB, datasetId: number, status?: string) {
  const rows = (status
    ? db.prepare("SELECT * FROM issues WHERE dataset_id=? AND status=? ORDER BY id").all(datasetId, status)
    : db.prepare("SELECT * FROM issues WHERE dataset_id=? ORDER BY id").all(datasetId)) as any[];
  const order: Record<string, number> = { critical: 0, high: 1, medium: 2, low: 3 };
  return rows.map((i) => ({ id: i.id, kind: i.kind, tableName: i.table_name, columnName: i.column_name,
    title: i.title, detail: i.detail, severity: i.severity, status: i.status,
    rootCause: i.root_cause, fixSuggestion: i.fix_suggestion, affectedRows: i.affected_rows,
    sample: JSON.parse(i.sample_json), createdAt: i.created_at }))
    .sort((a, b) => order[a.severity] - order[b.severity]);
}

export function anomaliesList(db: DB, datasetId: number) {
  return (db.prepare("SELECT * FROM anomalies WHERE dataset_id=? ORDER BY score DESC").all(datasetId) as any[])
    .map((a) => ({ id: a.id, kind: a.kind, classification: a.classification, tableName: a.table_name,
      columnName: a.column_name, value: a.value, expected: a.expected, score: a.score,
      method: a.method, explanation: a.explanation, rowRef: a.row_ref, severity: a.severity,
      createdAt: a.created_at }));
}

export function exportIssues(db: DB, datasetId: number, format: "csv" | "xlsx"): Buffer {
  const issues = issuesList(db, datasetId);
  const anomalies = anomaliesList(db, datasetId);
  const issueRows = issues.map((i) => ({ type: "DATA QUALITY ISSUE", severity: i.severity, status: i.status,
    table: i.tableName, column: i.columnName ?? "", title: i.title, detail: i.detail,
    affected_rows: i.affectedRows, root_cause: i.rootCause, fix: i.fixSuggestion }));
  const anomalyRows = anomalies.map((a) => ({ type: a.classification === "true_anomaly" ? "TRUE ANOMALY" : "QUALITY ANOMALY",
    severity: a.severity, status: "", table: a.tableName, column: a.columnName,
    title: `${a.columnName} = ${a.value} (${a.rowRef})`, detail: a.explanation,
    affected_rows: 1, root_cause: a.method, fix: a.classification === "true_anomaly"
      ? "Verify with the business — valid but unusual" : "Fix or quarantine the broken row" }));
  const rows = [...issueRows, ...anomalyRows];
  if (!rows.length) rows.push({ type: "NONE", severity: "", status: "", table: "", column: "",
    title: "No issues or anomalies", detail: "", affected_rows: 0, root_cause: "", fix: "" });
  const ws = XLSX.utils.json_to_sheet(rows);
  if (format === "csv") return Buffer.from(XLSX.utils.sheet_to_csv(ws), "utf8");
  const wb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(wb, ws, "Issues and anomalies");
  const dash = dashboard(db, datasetId);
  XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(
    Object.entries(dash.tableScores).map(([table, score]) => ({ table, quality_score: score }))), "Table scores");
  return XLSX.write(wb, { type: "buffer", bookType: "xlsx" }) as Buffer;
}

export function profile(db: DB, tableId: number) {
  const t = db.prepare("SELECT * FROM data_tables WHERE id=?").get(tableId) as any;
  if (!t) throw new Error("Table not found");
  const rows = loadRows(db, tableId);
  const columns: string[] = JSON.parse(t.columns_json);
  return { table: t.name, datasetId: t.dataset_id, rows: rows.length,
    columns: profileTable(rows, columns), sampleRows: rows.slice(0, 8) };
}
