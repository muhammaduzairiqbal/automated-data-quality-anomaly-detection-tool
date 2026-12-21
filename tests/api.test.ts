import { describe, it, expect, beforeAll } from "vitest";
import request from "supertest";
import * as XLSX from "xlsx";
import { openDb } from "../server/db";
import { createApp, schedulerTick } from "../server/app";

const db = openDb(":memory:");
const app = createApp(db);
const b64 = (s: string) => Buffer.from(s, "utf8").toString("base64");

describe("API: sample dataset end to end", () => {
  it("health + datasets seeded", async () => {
    await request(app).get("/api/health").expect(200);
    const res = await request(app).get("/api/datasets").expect(200);
    expect(res.body[0].name).toContain("Retail Operations");
    expect(res.body[0].tables.map((t: any) => t.name)).toEqual(["customers", "products", "orders", "payments"]);
  });
  it("dashboard has measured score, worst table, issues and anomalies", async () => {
    const res = await request(app).get("/api/dashboard?datasetId=1").expect(200);
    expect(res.body.score).toBeGreaterThan(70); expect(res.body.score).toBeLessThan(95);
    expect(res.body.worstTable.name).toBe("customers");
    expect(res.body.openIssues).toBe(20);
    expect(res.body.anomalies.true_anomaly).toBe(7);
    expect(res.body.anomalies.quality_issue).toBe(2);
    expect(res.body.series.length).toBeGreaterThan(20);
    expect(res.body.trend.length).toBeGreaterThan(10);
  });
  it("profiling returns per-column stats", async () => {
    const res = await request(app).get("/api/tables/1/profile").expect(200);
    const email = res.body.columns.find((c: any) => c.column === "email");
    expect(email.nulls).toBe(12); expect(email.inferredType).toBe("email");
    expect(email.pattern).toContain("email pattern");
  });
  it("run checks, rule results, anomalies classified", async () => {
    const run = await request(app).post("/api/runs").send({ datasetId: 1 }).expect(200);
    expect(run.body.rulesTotal).toBe(24); expect(run.body.issuesFound).toBe(20);
    expect(run.body.trueAnomalies).toBe(7);
    const results = await request(app).get(`/api/runs/${run.body.runId}/results`).expect(200);
    expect(results.body).toHaveLength(24);
    const anomalies = await request(app).get("/api/anomalies?datasetId=1").expect(200);
    expect(anomalies.body.some((a: any) => a.classification === "true_anomaly" && a.value === 68500)).toBe(true);
    expect(anomalies.body.some((a: any) => a.classification === "quality_issue" && a.value === 999999)).toBe(true);
  });
  it("issue inbox: acknowledge, quarantine, resolve, export csv+xlsx", async () => {
    const issues = await request(app).get("/api/issues?datasetId=1&status=open").expect(200);
    expect(issues.body.length).toBe(20);
    expect(issues.body[0].rootCause.length).toBeGreaterThan(10);
    const id = issues.body[0].id;
    await request(app).patch(`/api/issues/${id}`).send({ status: "acknowledged" }).expect(200);
    const q = await request(app).post(`/api/issues/${id}/quarantine`).send({}).expect(200);
    expect(q.body.quarantined).toBeGreaterThan(0);
    const quar = await request(app).get("/api/quarantine").expect(200);
    expect(quar.body.length).toBe(q.body.quarantined);
    await request(app).patch(`/api/issues/${id}`).send({ status: "resolved" }).expect(200);
    const csv = await request(app).get("/api/export/issues?datasetId=1&format=csv").expect(200);
    expect(csv.text).toContain("DATA QUALITY ISSUE"); expect(csv.text).toContain("TRUE ANOMALY");
    const xlsx = await request(app).get("/api/export/issues?datasetId=1&format=xlsx")
      .responseType("blob").expect(200);
    const wb = XLSX.read(xlsx.body, { type: "buffer" });
    expect(wb.SheetNames).toContain("Issues and anomalies");
    expect(wb.SheetNames).toContain("Table scores");
  });
  it("rules CRUD + toggle + validation", async () => {
    const created = await request(app).post("/api/rules").send({ datasetId: 1, tableName: "customers",
      columnName: "city", type: "not_null", name: "customers.city is required", params: {},
      severity: "low", enabled: true }).expect(201);
    await request(app).patch(`/api/rules/${created.body.id}`).send({ enabled: false }).expect(200);
    await request(app).delete(`/api/rules/${created.body.id}`).expect(200);
    // hostile: missing column / missing table / bad regex / bad payload
    await request(app).post("/api/rules").send({ datasetId: 1, tableName: "customers",
      columnName: "nope", type: "not_null", name: "bad rule here", params: {} }).expect(400);
    await request(app).post("/api/rules").send({ datasetId: 1, tableName: "ghost",
      columnName: "x", type: "not_null", name: "bad rule here", params: {} }).expect(400);
    await request(app).post("/api/rules").send({ datasetId: 1, tableName: "customers",
      columnName: "email", type: "regex", name: "bad regex rule", params: { pattern: "([x" } }).expect(400);
    await request(app).post("/api/rules").send({ nonsense: true }).expect(400);
  });
  it("schedule enable + scheduler tick runs when due", async () => {
    await request(app).put("/api/schedule").send({ enabled: true, intervalMinutes: 30 }).expect(200);
    const s = await request(app).get("/api/schedule").expect(200);
    expect(s.body.enabled).toBe(true); expect(s.body.intervalMinutes).toBe(30);
    expect(schedulerTick(db, new Date())).toBe(false); // not due yet
    db.prepare("UPDATE schedule SET next_run_at=? WHERE id=1").run(new Date(Date.now() - 1000).toISOString());
    expect(schedulerTick(db, new Date())).toBe(true);
    const runs = await request(app).get("/api/runs?datasetId=1").expect(200);
    expect(runs.body[0].trigger).toBe("scheduled");
    await request(app).put("/api/schedule").send({ enabled: false, intervalMinutes: 30 }).expect(200);
  });
});

describe("API: uploads (hostile inputs)", () => {
  it("uploads CSV and profiles it", async () => {
    const csv = "id,email,amount\n1,a@example.com,100\n2,bad,200\n3,,300\n";
    const res = await request(app).post("/api/datasets/upload")
      .send({ name: "My CSV", filename: "sales.csv", contentBase64: b64(csv) }).expect(201);
    expect(res.body.tables[0].rows).toBe(3);
  });
  it("uploads Excel with multiple sheets as tables", async () => {
    const wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet([{ id: 1, name: "Ali" }]), "people");
    XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet([{ id: 9, total: 5 }]), "orders2");
    const buf = XLSX.write(wb, { type: "buffer", bookType: "xlsx" }) as Buffer;
    const res = await request(app).post("/api/datasets/upload")
      .send({ name: "Book", filename: "book.xlsx", contentBase64: buf.toString("base64") }).expect(201);
    expect(res.body.tables.map((t: any) => t.name)).toEqual(["people", "orders2"]);
  });
  it("uploads JSON array and JSON table map", async () => {
    await request(app).post("/api/datasets/upload")
      .send({ name: "J", filename: "j.json", contentBase64: b64(JSON.stringify([{ a: 1 }, { a: 2 }])) }).expect(201);
    await request(app).post("/api/datasets/upload")
      .send({ name: "J2", filename: "j2.json", contentBase64: b64(JSON.stringify({ t1: [{ a: 1 }] })) }).expect(201);
  });
  it("rejects malformed JSON, empty file, empty dataset, wrong type", async () => {
    await request(app).post("/api/datasets/upload")
      .send({ name: "x", filename: "x.json", contentBase64: b64("{not json") }).expect(400);
    await request(app).post("/api/datasets/upload")
      .send({ name: "x", filename: "x.csv", contentBase64: b64("only,header\n") }).expect(400);
    await request(app).post("/api/datasets/upload")
      .send({ name: "x", filename: "x.json", contentBase64: b64("[]") }).expect(400);
    await request(app).post("/api/datasets/upload")
      .send({ name: "x", filename: "x.exe", contentBase64: b64("MZ") }).expect(400);
    await request(app).post("/api/datasets/upload")
      .send({ name: "x", filename: "x.json", contentBase64: b64(JSON.stringify([1, 2, 3])) }).expect(400);
  });
  it("history returns trend and audit", async () => {
    const res = await request(app).get("/api/history?datasetId=1").expect(200);
    expect(res.body.trend.length).toBeGreaterThan(10);
    expect(res.body.audit.length).toBeGreaterThan(0);
  });
});
