import { describe, it, expect } from "vitest";
import {
  profileColumn, evaluateRule, statisticalAnomalies, timeSeriesAnomalies,
  tableScore, inferType, type Rule, type Row,
} from "../server/engine";
import { generateSample, SAMPLE_RULES } from "../server/seed";

const rule = (over: Partial<Rule>): Rule => ({ id: 1, datasetId: 1, tableName: "t",
  columnName: "c", type: "not_null", name: "r", params: {}, severity: "high", enabled: true, ...over });

describe("profiling", () => {
  it("profiles nulls, distinct, mean, pattern and column score", () => {
    const rows = [{ email: "a@example.com" }, { email: "b@example.com" }, { email: null }, { email: "bad" }];
    const p = profileColumn("email", rows);
    expect(p.nulls).toBe(1); expect(p.nullPct).toBe(25); expect(p.distinct).toBe(3);
    expect(p.inferredType).toBe("email"); expect(p.pattern).toContain("2/3");
    expect(p.qualityScore).toBeLessThan(75);
  });
  it("infers number/date/phone/text types", () => {
    expect(inferType([1, 2, 3])).toBe("number");
    expect(inferType(["2026-01-01", "2026-01-02"])).toBe("date");
    expect(inferType(["+92 300 1234567", "+92 321 7654321"])).toBe("phone");
    expect(inferType(["Lahore", "Karachi"])).toBe("text");
    expect(inferType([null, null])).toBe("empty");
  });
  it("handles empty table profiling without crashing", () => {
    const p = profileColumn("x", []);
    expect(p.rows).toBe(0); expect(p.qualityScore).toBe(100);
  });
});

describe("rule evaluation", () => {
  const rows = [{ id: 1, email: "a@example.com", amt: 50 }, { id: 1, email: "bad", amt: -5 },
    { id: 2, email: null, amt: 999999 }];
  const all = new Map<string, Row[]>([["t", rows], ["parent", [{ id: 1 }, { id: 2 }]]]);
  it("not_null, unique, format, range find the bad rows", () => {
    expect(evaluateRule(rule({ columnName: "email" }), rows, all).failed).toBe(1);
    expect(evaluateRule(rule({ type: "unique", columnName: "id" }), rows, all).failed).toBe(2);
    expect(evaluateRule(rule({ type: "format", columnName: "email", params: { format: "email" } }), rows, all).failed).toBe(1);
    expect(evaluateRule(rule({ type: "range", columnName: "amt", params: { min: 0, max: 1000 } }), rows, all).failed).toBe(2);
  });
  it("referential integrity finds orphans", () => {
    const child = [{ pid: 1 }, { pid: 99 }, { pid: null }];
    const r = evaluateRule(rule({ type: "referential", columnName: "pid",
      params: { refTable: "parent", refColumn: "id" } }), child, all);
    expect(r.failed).toBe(1); expect(r.message).toContain("orphan");
  });
  it("accepted values, regex, freshness, row count, threshold", () => {
    expect(evaluateRule(rule({ type: "accepted_values", columnName: "s", params: { values: ["a"] } }),
      [{ s: "a" }, { s: "b" }], all).failed).toBe(1);
    expect(evaluateRule(rule({ type: "regex", columnName: "code", params: { pattern: "^ORD-[0-9]+$" } }),
      [{ code: "ORD-1" }, { code: "X-2" }], all).failed).toBe(1);
    const stale = evaluateRule(rule({ type: "freshness", columnName: "d", params: { maxAgeHours: 48 } }),
      [{ d: "2020-01-01" }], all, new Date("2026-01-01"));
    expect(stale.passed).toBe(false); expect(stale.message).toContain("old");
    expect(evaluateRule(rule({ type: "row_count", columnName: null, params: { min: 10 } }), rows, all).passed).toBe(false);
    expect(evaluateRule(rule({ type: "threshold", columnName: "email",
      params: { aggregate: "null_pct", operator: "<=", limit: 2 } }), rows, all).passed).toBe(false);
  });
  it("hostile: rule on missing column fails clearly, invalid regex fails clearly", () => {
    const r = evaluateRule(rule({ columnName: "nope" }), rows, all);
    expect(r.passed).toBe(false); expect(r.message).toContain("does not exist");
    const bad = evaluateRule(rule({ type: "regex", columnName: "email", params: { pattern: "([invalid" } }), rows, all);
    expect(bad.passed).toBe(false); expect(bad.message).toContain("Invalid regex");
  });
  it("extreme values do not crash range/threshold rules", () => {
    const extreme = [{ amt: 1e308 }, { amt: -1e308 }, { amt: "not-a-number" }, { amt: null }];
    const r = evaluateRule(rule({ type: "range", columnName: "amt", params: { min: 0, max: 100 } }), extreme, all);
    expect(r.failed).toBe(3);
  });
  it("duplicate keys: unique rule counts every duplicated row", () => {
    const dup = [{ id: 7 }, { id: 7 }, { id: 7 }, { id: 8 }];
    expect(evaluateRule(rule({ type: "unique", columnName: "id" }), dup, all).failed).toBe(3);
  });
  it("table score drops with severity-weighted failures and stays in 0..100", () => {
    const ok = tableScore([{ rule: rule({}), result: evaluateRule(rule({}), [{ c: 1 }], all) }]);
    expect(ok).toBe(100);
    const bad = tableScore([{ rule: rule({ severity: "critical" }),
      result: { ruleId: 1, passed: false, checked: 10, failed: 10, failPct: 100, message: "", sampleBad: [] } }]);
    expect(bad).toBeGreaterThanOrEqual(0); expect(bad).toBeLessThan(90);
  });
});

describe("anomaly detection and classification", () => {
  it("valid extreme value = true anomaly; range-breaking extreme = quality issue", () => {
    const rows = Array.from({ length: 200 }, (_, i) => ({ order_id: `ORD-${i}`, amount: 1000 + (i % 50) * 40 }));
    rows.push({ order_id: "ORD-BULK", amount: 68500 });      // valid bulk order
    rows.push({ order_id: "ORD-BROKEN", amount: 999999 });   // breaks range max 100000
    const anomalies = statisticalAnomalies("orders", rows, ["amount"],
      [rule({ tableName: "orders", columnName: "amount", type: "range", params: { min: 1, max: 100000 } })]);
    const bulk = anomalies.find((a) => a.value === 68500);
    const broken = anomalies.find((a) => a.value === 999999);
    expect(bulk?.classification).toBe("true_anomaly");
    expect(bulk?.explanation).toContain("TRUE ANOMALY");
    expect(broken?.classification).toBe("quality_issue");
    expect(broken?.explanation).toContain("DATA QUALITY ISSUE");
  });
  it("time-series spike and drop are true anomalies", () => {
    const series = Array.from({ length: 40 }, (_, i) => ({ day: `2026-01-${String(i + 1).padStart(2, "0")}`,
      value: 100 + (i % 5) * 4 }));
    series[20].value = 5; series[35].value = 400;
    const a = timeSeriesAnomalies("daily revenue (PKR)", series);
    expect(a.length).toBeGreaterThanOrEqual(2);
    expect(a.every((x) => x.classification === "true_anomaly")).toBe(true);
    expect(a.some((x) => x.explanation.includes("spiked"))).toBe(true);
    expect(a.some((x) => x.explanation.includes("dropped"))).toBe(true);
  });
  it("constant column produces no anomalies (zero variance guard)", () => {
    const rows = Array.from({ length: 100 }, () => ({ amount: 500 }));
    expect(statisticalAnomalies("t", rows, ["amount"], [])).toHaveLength(0);
  });
});

describe("sample dataset", () => {
  it("seeds 4 tables with the documented faults and true anomalies", () => {
    const { tables } = generateSample();
    expect(tables.map((t) => t.name)).toEqual(["customers", "products", "orders", "payments"]);
    const orders = tables.find((t) => t.name === "orders")!.rows;
    expect(orders.some((o) => o.amount === 68500)).toBe(true);       // legit bulk order
    expect(tables.find((t) => t.name === "products")!.rows.some((p) => p.price === 999999)).toBe(true);
    expect(SAMPLE_RULES.length).toBe(24);
    expect(new Set(SAMPLE_RULES.map((r) => r.type)).size).toBeGreaterThanOrEqual(8);
  });
  it("generation is deterministic", () => {
    expect(JSON.stringify(generateSample())).toBe(JSON.stringify(generateSample()));
  });
});
