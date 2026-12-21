import express from "express";
import { z } from "zod";
import { existsSync } from "node:fs";
import { join } from "node:path";
import type { DB } from "./db.js";
import { audit } from "./db.js";
import { seedIfEmpty } from "./seed.js";
import {
  listDatasets, listTables, loadRows, listRules, runChecks, dashboard,
  uploadDataset, issuesList, anomaliesList, exportIssues, profile,
} from "./service.js";
import { handleAssistant } from "./assistant.js";

const id = z.coerce.number().int().positive();
const ruleSchema = z.object({
  datasetId: id, tableName: z.string().min(1).max(80),
  columnName: z.string().max(80).nullable().optional(),
  type: z.enum(["not_null", "unique", "range", "format", "regex", "referential",
    "freshness", "row_count", "threshold", "accepted_values"]),
  name: z.string().min(3).max(160),
  params: z.record(z.unknown()).default({}),
  severity: z.enum(["critical", "high", "medium", "low"]).default("medium"),
  enabled: z.boolean().default(true),
});

export function createApp(db: DB) {
  seedIfEmpty(db);
  // First run so dashboard/issues/anomalies are populated on first open.
  const first = db.prepare("SELECT id FROM datasets ORDER BY id LIMIT 1").get() as any;
  if (first && !(db.prepare("SELECT COUNT(*) c FROM runs").get() as any).c) {
    runChecks(db, first.id, "initial");
  }
  const app = express();
  app.use(express.json({ limit: `${Number(process.env.MAX_UPLOAD_MB || 5) * 2}mb` }));

  const wrap = (fn: (req: express.Request, res: express.Response) => unknown) =>
    (req: express.Request, res: express.Response) => {
      try { fn(req, res); }
      catch (e) {
        if (e instanceof z.ZodError)
          return res.status(400).json({ error: e.issues.map((i) => `${i.path.join(".")}: ${i.message}`).join("; ") });
        res.status(400).json({ error: e instanceof Error ? e.message : "Request failed" });
      }
    };
  const datasetId = (req: express.Request) =>
    id.parse((req.query.datasetId as string) || (req.body?.datasetId) || first?.id);

  app.get("/api/health", (_req, res) => res.json({ ok: true, app: "VeriData" }));
  app.get("/api/datasets", wrap((_req, res) => res.json(listDatasets(db))));
  app.post("/api/datasets/upload", wrap((req, res) => {
    const body = z.object({ name: z.string().max(120).default(""),
      filename: z.string().min(1).max(200), contentBase64: z.string().min(1) }).parse(req.body);
    const maxBytes = Number(process.env.MAX_UPLOAD_MB || 5) * 1024 * 1024;
    if (Buffer.byteLength(body.contentBase64, "base64") > maxBytes)
      throw new Error(`File too large — limit is ${process.env.MAX_UPLOAD_MB || 5} MB`);
    res.status(201).json(uploadDataset(db, body.name, body.filename, body.contentBase64));
  }));
  app.get("/api/dashboard", wrap((req, res) => res.json(dashboard(db, datasetId(req)))));
  app.get("/api/tables/:tableId/profile", wrap((req, res) =>
    res.json(profile(db, id.parse(req.params.tableId)))));
  app.get("/api/tables/:tableId/rows", wrap((req, res) => {
    const rows = loadRows(db, id.parse(req.params.tableId));
    res.json({ total: rows.length, rows: rows.slice(0, Math.min(100, Number(req.query.limit || 25))) });
  }));

  app.get("/api/rules", wrap((req, res) => res.json(listRules(db, datasetId(req)))));
  app.post("/api/rules", wrap((req, res) => {
    const body = ruleSchema.parse(req.body);
    const tables = listTables(db, body.datasetId);
    const table = tables.find((t) => t.name === body.tableName);
    if (!table) throw new Error(`Table "${body.tableName}" does not exist in this dataset`);
    if (body.columnName && !table.columns.includes(body.columnName))
      throw new Error(`Column "${body.columnName}" does not exist in ${body.tableName}. Columns: ${table.columns.join(", ")}`);
    if (body.type === "regex") { try { new RegExp(String(body.params.pattern ?? "")); }
      catch { throw new Error("Invalid regex pattern"); } }
    const info = db.prepare(`INSERT INTO rules(dataset_id, table_name, column_name, type, name, params_json, severity, enabled, created_at)
      VALUES(?,?,?,?,?,?,?,?,?)`).run(body.datasetId, body.tableName, body.columnName ?? null, body.type,
      body.name, JSON.stringify(body.params), body.severity, body.enabled ? 1 : 0, new Date().toISOString());
    audit(db, "rule_created", body.name);
    res.status(201).json({ id: Number(info.lastInsertRowid) });
  }));
  app.patch("/api/rules/:ruleId", wrap((req, res) => {
    const body = z.object({ enabled: z.boolean().optional(),
      severity: z.enum(["critical", "high", "medium", "low"]).optional() }).parse(req.body);
    const rule = db.prepare("SELECT * FROM rules WHERE id=?").get(id.parse(req.params.ruleId)) as any;
    if (!rule) return res.status(404).json({ error: "Rule not found" });
    db.prepare("UPDATE rules SET enabled=?, severity=? WHERE id=?")
      .run(body.enabled === undefined ? rule.enabled : body.enabled ? 1 : 0,
        body.severity ?? rule.severity, rule.id);
    res.json({ ok: true });
  }));
  app.delete("/api/rules/:ruleId", wrap((req, res) => {
    db.prepare("DELETE FROM rules WHERE id=?").run(id.parse(req.params.ruleId));
    res.json({ ok: true });
  }));

  app.post("/api/runs", wrap((req, res) => res.json(runChecks(db, datasetId(req), "manual"))));
  app.get("/api/runs", wrap((req, res) => {
    const runs = db.prepare("SELECT * FROM runs WHERE dataset_id=? ORDER BY id DESC LIMIT 30")
      .all(datasetId(req)) as any[];
    res.json(runs.map((r) => ({ id: r.id, trigger: r.trigger, startedAt: r.started_at,
      durationMs: r.duration_ms, score: r.score, rulesTotal: r.rules_total,
      rulesPassed: r.rules_passed, issuesFound: r.issues_found, anomaliesFound: r.anomalies_found })));
  }));
  app.get("/api/runs/:runId/results", wrap((req, res) => {
    const rows = db.prepare(`SELECT rr.*, r.name rule_name, r.table_name, r.column_name, r.type, r.severity
      FROM rule_results rr JOIN rules r ON r.id=rr.rule_id WHERE rr.run_id=? ORDER BY rr.passed, r.table_name`)
      .all(id.parse(req.params.runId)) as any[];
    res.json(rows.map((r) => ({ rule: r.rule_name, table: r.table_name, column: r.column_name,
      type: r.type, severity: r.severity, passed: !!r.passed, checked: r.checked,
      failed: r.failed, failPct: r.fail_pct, message: r.message, sample: JSON.parse(r.sample_json) })));
  }));

  app.get("/api/anomalies", wrap((req, res) => res.json(anomaliesList(db, datasetId(req)))));
  app.get("/api/issues", wrap((req, res) =>
    res.json(issuesList(db, datasetId(req), (req.query.status as string) || undefined))));
  app.patch("/api/issues/:issueId", wrap((req, res) => {
    const body = z.object({ status: z.enum(["open", "acknowledged", "resolved"]) }).parse(req.body);
    const info = db.prepare("UPDATE issues SET status=?, updated_at=? WHERE id=?")
      .run(body.status, new Date().toISOString(), id.parse(req.params.issueId));
    if (!info.changes) return res.status(404).json({ error: "Issue not found" });
    audit(db, "issue_status", `Issue ${req.params.issueId} -> ${body.status}`);
    res.json({ ok: true });
  }));
  app.post("/api/issues/:issueId/quarantine", wrap((req, res) => {
    const issue = db.prepare("SELECT * FROM issues WHERE id=?").get(id.parse(req.params.issueId)) as any;
    if (!issue) return res.status(404).json({ error: "Issue not found" });
    const sample: unknown[] = JSON.parse(issue.sample_json);
    if (!sample.length) throw new Error("This issue has no sample bad rows to quarantine");
    const ins = db.prepare("INSERT INTO quarantine(issue_id, table_name, row_json, quarantined_at) VALUES(?,?,?,?)");
    const now = new Date().toISOString();
    for (const row of sample) ins.run(issue.id, issue.table_name, JSON.stringify(row), now);
    db.prepare("UPDATE issues SET status='acknowledged', updated_at=? WHERE id=?").run(now, issue.id);
    audit(db, "quarantine", `${sample.length} bad rows from ${issue.table_name} quarantined (issue ${issue.id})`);
    res.json({ quarantined: sample.length, table: issue.table_name });
  }));
  app.get("/api/quarantine", wrap((_req, res) => {
    const rows = db.prepare("SELECT * FROM quarantine ORDER BY id DESC LIMIT 100").all() as any[];
    res.json(rows.map((r) => ({ id: r.id, issueId: r.issue_id, table: r.table_name,
      row: JSON.parse(r.row_json), at: r.quarantined_at })));
  }));

  app.get("/api/schedule", wrap((_req, res) => {
    const s = db.prepare("SELECT * FROM schedule WHERE id=1").get() as any;
    res.json({ enabled: !!s.enabled, intervalMinutes: s.interval_minutes,
      lastRunAt: s.last_run_at, nextRunAt: s.next_run_at });
  }));
  app.put("/api/schedule", wrap((req, res) => {
    const body = z.object({ enabled: z.boolean(),
      intervalMinutes: z.number().int().min(1).max(10080) }).parse(req.body);
    const next = body.enabled ? new Date(Date.now() + body.intervalMinutes * 60000).toISOString() : null;
    db.prepare("UPDATE schedule SET enabled=?, interval_minutes=?, next_run_at=? WHERE id=1")
      .run(body.enabled ? 1 : 0, body.intervalMinutes, next);
    audit(db, "schedule", body.enabled ? `Checks every ${body.intervalMinutes} minutes` : "Schedule disabled");
    res.json({ ok: true, nextRunAt: next });
  }));

  app.get("/api/history", wrap((req, res) => {
    const ds = datasetId(req);
    const trend = (db.prepare(`SELECT score, recorded_at, table_name FROM score_history
      WHERE dataset_id=? ORDER BY id DESC LIMIT 120`).all(ds) as any[]).reverse();
    const auditRows = db.prepare("SELECT * FROM audit_log ORDER BY id DESC LIMIT 40").all() as any[];
    res.json({
      trend: trend.filter((t) => !t.table_name).map((t) => ({ score: t.score, at: t.recorded_at })),
      tableTrend: trend.filter((t) => t.table_name).map((t) => ({ table: t.table_name, score: t.score, at: t.recorded_at })),
      audit: auditRows.map((a) => ({ action: a.action, detail: a.detail, at: a.created_at })),
    });
  }));

  app.get("/api/export/issues", wrap((req, res) => {
    const format = req.query.format === "xlsx" ? "xlsx" : "csv";
    const buf = exportIssues(db, datasetId(req), format);
    res.setHeader("Content-Type", format === "xlsx"
      ? "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" : "text/csv");
    res.setHeader("Content-Disposition", `attachment; filename="veridata-issues.${format}"`);
    res.send(buf);
  }));

  app.post("/api/assistant", wrap((req, res) => {
    const body = z.object({ message: z.string().min(1).max(500),
      datasetId: id.optional(), confirm: z.string().max(40).optional() }).parse(req.body);
    res.json(handleAssistant(db, body.datasetId ?? first.id, body.message, body.confirm));
  }));

  const dist = join(process.cwd(), "dist");
  if (existsSync(dist)) {
    app.use(express.static(dist));
    app.get("*", (req, res, next) => {
      if (req.path.startsWith("/api/")) return next();
      res.sendFile(join(dist, "index.html"));
    });
  }
  return app;
}

/** Scheduler tick: runs checks for every dataset when due. Returns true if it ran. */
export function schedulerTick(db: DB, now = new Date()): boolean {
  const s = db.prepare("SELECT * FROM schedule WHERE id=1").get() as any;
  if (!s?.enabled || !s.next_run_at || new Date(s.next_run_at) > now) return false;
  const datasets = db.prepare("SELECT id FROM datasets").all() as any[];
  for (const d of datasets) runChecks(db, d.id, "scheduled");
  const next = new Date(now.getTime() + s.interval_minutes * 60000).toISOString();
  db.prepare("UPDATE schedule SET last_run_at=?, next_run_at=? WHERE id=1").run(now.toISOString(), next);
  return true;
}
