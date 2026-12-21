import Database from "better-sqlite3";
import { mkdirSync } from "node:fs";
import { dirname } from "node:path";

export type DB = InstanceType<typeof Database>;

export function openDb(path = process.env.DATABASE_PATH || "./data/veridata.db"): DB {
  if (path !== ":memory:") mkdirSync(dirname(path), { recursive: true });
  const db = new Database(path);
  db.pragma("journal_mode = WAL");
  db.pragma("foreign_keys = ON");
  db.exec(`
  CREATE TABLE IF NOT EXISTS datasets(
    id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT NOT NULL, source TEXT NOT NULL,
    created_at TEXT NOT NULL);
  CREATE TABLE IF NOT EXISTS data_tables(
    id INTEGER PRIMARY KEY AUTOINCREMENT, dataset_id INTEGER NOT NULL REFERENCES datasets(id),
    name TEXT NOT NULL, columns_json TEXT NOT NULL, row_count INTEGER NOT NULL,
    updated_at TEXT NOT NULL, UNIQUE(dataset_id, name));
  CREATE TABLE IF NOT EXISTS data_rows(
    id INTEGER PRIMARY KEY AUTOINCREMENT, table_id INTEGER NOT NULL REFERENCES data_tables(id),
    row_json TEXT NOT NULL);
  CREATE INDEX IF NOT EXISTS idx_rows_table ON data_rows(table_id);
  CREATE TABLE IF NOT EXISTS rules(
    id INTEGER PRIMARY KEY AUTOINCREMENT, dataset_id INTEGER NOT NULL, table_name TEXT NOT NULL,
    column_name TEXT, type TEXT NOT NULL, name TEXT NOT NULL, params_json TEXT NOT NULL,
    severity TEXT NOT NULL, enabled INTEGER NOT NULL DEFAULT 1, created_at TEXT NOT NULL);
  CREATE TABLE IF NOT EXISTS runs(
    id INTEGER PRIMARY KEY AUTOINCREMENT, dataset_id INTEGER NOT NULL, trigger TEXT NOT NULL,
    started_at TEXT NOT NULL, duration_ms INTEGER NOT NULL, score REAL NOT NULL,
    rules_total INTEGER NOT NULL, rules_passed INTEGER NOT NULL,
    issues_found INTEGER NOT NULL, anomalies_found INTEGER NOT NULL);
  CREATE TABLE IF NOT EXISTS rule_results(
    id INTEGER PRIMARY KEY AUTOINCREMENT, run_id INTEGER NOT NULL REFERENCES runs(id),
    rule_id INTEGER NOT NULL, passed INTEGER NOT NULL, checked INTEGER NOT NULL,
    failed INTEGER NOT NULL, fail_pct REAL NOT NULL, message TEXT NOT NULL, sample_json TEXT NOT NULL);
  CREATE TABLE IF NOT EXISTS issues(
    id INTEGER PRIMARY KEY AUTOINCREMENT, run_id INTEGER, dataset_id INTEGER NOT NULL,
    rule_id INTEGER, kind TEXT NOT NULL, table_name TEXT NOT NULL, column_name TEXT,
    title TEXT NOT NULL, detail TEXT NOT NULL, severity TEXT NOT NULL,
    status TEXT NOT NULL DEFAULT 'open', root_cause TEXT NOT NULL, fix_suggestion TEXT NOT NULL,
    affected_rows INTEGER NOT NULL, sample_json TEXT NOT NULL,
    created_at TEXT NOT NULL, updated_at TEXT NOT NULL);
  CREATE TABLE IF NOT EXISTS anomalies(
    id INTEGER PRIMARY KEY AUTOINCREMENT, run_id INTEGER, dataset_id INTEGER NOT NULL,
    kind TEXT NOT NULL, classification TEXT NOT NULL, table_name TEXT NOT NULL,
    column_name TEXT NOT NULL, value REAL NOT NULL, expected TEXT NOT NULL,
    score REAL NOT NULL, method TEXT NOT NULL, explanation TEXT NOT NULL,
    row_ref TEXT NOT NULL, severity TEXT NOT NULL, created_at TEXT NOT NULL);
  CREATE TABLE IF NOT EXISTS score_history(
    id INTEGER PRIMARY KEY AUTOINCREMENT, dataset_id INTEGER NOT NULL, table_name TEXT,
    score REAL NOT NULL, recorded_at TEXT NOT NULL);
  CREATE TABLE IF NOT EXISTS quarantine(
    id INTEGER PRIMARY KEY AUTOINCREMENT, issue_id INTEGER NOT NULL, table_name TEXT NOT NULL,
    row_json TEXT NOT NULL, quarantined_at TEXT NOT NULL);
  CREATE TABLE IF NOT EXISTS schedule(
    id INTEGER PRIMARY KEY CHECK(id=1), enabled INTEGER NOT NULL DEFAULT 0,
    interval_minutes INTEGER NOT NULL DEFAULT 60, last_run_at TEXT, next_run_at TEXT);
  CREATE TABLE IF NOT EXISTS audit_log(
    id INTEGER PRIMARY KEY AUTOINCREMENT, action TEXT NOT NULL, detail TEXT NOT NULL,
    created_at TEXT NOT NULL);
  INSERT OR IGNORE INTO schedule(id) VALUES(1);
  `);
  return db;
}

export function audit(db: DB, action: string, detail: string) {
  db.prepare("INSERT INTO audit_log(action, detail, created_at) VALUES(?,?,?)")
    .run(action, detail, new Date().toISOString());
}
