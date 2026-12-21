import { describe, it, expect } from "vitest";
import request from "supertest";
import { parseIntent } from "../shared/assistant";
import { openDb } from "../server/db";
import { createApp } from "../server/app";

describe("assistant intent parser", () => {
  it("parses every task type", () => {
    expect(parseIntent("What is the quality score?").kind).toBe("quality_score");
    expect(parseIntent("Which is the worst table?").kind).toBe("worst_table");
    expect(parseIntent("Run the checks").kind).toBe("run_checks");
    expect(parseIntent("Any anomalies today?").kind).toBe("anomalies");
    expect(parseIntent("Explain the top issue").kind).toBe("explain_issue");
    expect(parseIntent("Schedule checks every 30 minutes")).toEqual({ kind: "schedule", minutes: 30 });
    expect(parseIntent("Schedule every 2 hours")).toEqual({ kind: "schedule", minutes: 120 });
    expect(parseIntent("Export the report as Excel")).toEqual({ kind: "export", format: "xlsx" });
    expect(parseIntent("Open anomalies")).toEqual({ kind: "navigate", screen: "anomalies" });
    expect(parseIntent("help").kind).toBe("help");
  });
  it("parses simple rule creation", () => {
    expect(parseIntent("Create rule not null on customers.email"))
      .toEqual({ kind: "create_rule", ruleType: "not_null", table: "customers", column: "email" });
    expect(parseIntent("create rule unique on orders order_id"))
      .toEqual({ kind: "create_rule", ruleType: "unique", table: "orders", column: "order_id" });
  });
  it("off-topic is refused", () => {
    expect(parseIntent("Tell me a joke").kind).toBe("off_topic");
    expect(parseIntent("Who won the cricket match?").kind).toBe("off_topic");
  });
});

describe("assistant API execution", () => {
  const app = createApp(openDb(":memory:"));
  const ask = (message: string, confirm?: string) =>
    request(app).post("/api/assistant").send({ message, datasetId: 1, confirm });
  it("answers score and worst table with real numbers", async () => {
    const score = await ask("What is the quality score?").expect(200);
    expect(score.body.reply).toMatch(/quality score is [\d.]+\/100/);
    const worst = await ask("Worst table").expect(200);
    expect(worst.body.reply).toContain("customers");
  });
  it("run checks asks for confirmation, cancel works, yes runs", async () => {
    const askRun = await ask("Run the checks").expect(200);
    expect(askRun.body.needsConfirmation).toBe("run_checks");
    expect(askRun.body.reply).toContain("Say yes or no");
    const cancel = await ask("no", "run_checks").expect(200);
    expect(cancel.body.reply).toContain("cancelled");
    const yes = await ask("yes", "run_checks").expect(200);
    expect(yes.body.reply).toContain("Checks done");
    expect(yes.body.screen).toBe("checks");
  });
  it("anomalies, explain, create rule, schedule, export, navigate, off-topic", async () => {
    expect((await ask("Anomalies today")).body.reply).toContain("TRUE anomalies");
    expect((await ask("Explain the top issue")).body.reply).toContain("root cause");
    const created = await ask("Create rule not null on customers.city").expect(200);
    expect(created.body.reply).toContain("Rule created");
    const badRule = await ask("Create rule not null on customers.nope").expect(200);
    expect(badRule.body.reply).toContain("no column");
    expect((await ask("Schedule checks every 45 minutes")).body.reply).toContain("every 45 minutes");
    const exp = await ask("Export report as CSV").expect(200);
    expect(exp.body.download.url).toContain("format=csv");
    expect((await ask("Open profiling")).body.screen).toBe("profiling");
    expect((await ask("Tell me a joke")).body.reply).toContain("I only do tasks inside VeriData");
  });
});
