import type { DB } from "./db.js";
import { audit } from "./db.js";
import { parseIntent, OFF_TOPIC_REPLY, HELP_REPLY } from "../shared/assistant.js";
import { dashboard, runChecks, anomaliesList, issuesList, listTables } from "./service.js";

export interface AssistantReply {
  reply: string; screen?: string; needsConfirmation?: string;
  download?: { url: string; filename: string }; refreshed?: boolean;
}

export function handleAssistant(db: DB, datasetId: number, message: string,
  confirm?: string): AssistantReply {
  const s = message.toLowerCase().trim();
  // Confirmation flow: the client sends back the pending action token.
  if (confirm === "run_checks" && /^(yes|yeah|confirm|do it|run it|ok)\b/.test(s)) {
    const r = runChecks(db, datasetId, "assistant");
    return { reply: `Checks done. Quality score ${r.score}/100 — ${r.rulesPassed} of ${r.rulesTotal} rules passed, ${r.issuesFound} quality issues and ${r.anomaliesFound} anomalies (${r.trueAnomalies} true anomalies, ${r.qualityAnomalies} broken-data anomalies). Worst table: ${Object.entries(r.tableScores).sort((a, b) => a[1] - b[1])[0][0]}.`,
      screen: "checks", refreshed: true };
  }
  if (confirm && /^(no|cancel|stop|don't|dont)\b/.test(s)) {
    return { reply: "Okay, cancelled — nothing was run." };
  }

  const intent = parseIntent(message);
  const dash = dashboard(db, datasetId);
  switch (intent.kind) {
    case "help": return { reply: HELP_REPLY };
    case "off_topic": return { reply: OFF_TOPIC_REPLY };
    case "quality_score":
      return { reply: `Overall quality score is ${dash.score}/100. ${dash.rulesPassed} of ${dash.rulesTotal} rules passed, ${dash.openIssues} open issues. Table scores: ${Object.entries(dash.tableScores).map(([t, v]) => `${t} ${v}`).join(", ")}.`,
        screen: "dashboard" };
    case "worst_table":
      return { reply: dash.worstTable
        ? `The worst table is ${dash.worstTable.name} at ${dash.worstTable.score}/100. Its failed rules and bad rows are in the Issues inbox.`
        : "No tables yet.", screen: "issues" };
    case "run_checks":
      return { reply: "Run all enabled quality checks and anomaly detection now? Say yes or no.",
        needsConfirmation: "run_checks" };
    case "anomalies": {
      const list = anomaliesList(db, datasetId);
      const trueA = list.filter((a) => a.classification === "true_anomaly");
      const qualA = list.filter((a) => a.classification === "quality_issue");
      const top = trueA[0];
      return { reply: list.length
        ? `Found ${list.length} anomalies: ${trueA.length} TRUE anomalies (valid but unusual business values) and ${qualA.length} broken-data anomalies (quality issues). ${top ? `Biggest true anomaly: ${top.tableName}.${top.columnName} = ${top.value} (${top.rowRef}), ${top.score} standard deviations out.` : ""}`
        : "No anomalies found in the last run. Run the checks to scan again.",
        screen: "anomalies" };
    }
    case "explain_issue": {
      const issues = issuesList(db, datasetId, "open");
      if (!issues.length) return { reply: "No open issues — the data passed every enabled rule.", screen: "issues" };
      const top = issues[0];
      return { reply: `Top issue (${top.severity}): ${top.title}. ${top.detail}. Likely root cause: ${top.rootCause} Fix: ${top.fixSuggestion}`,
        screen: "issues" };
    }
    case "create_rule": {
      const tables = listTables(db, datasetId);
      const table = tables.find((t) => t.name === intent.table);
      if (!table) return { reply: `I could not find a table called "${intent.table}". Tables are: ${tables.map((t) => t.name).join(", ")}.` };
      if (!table.columns.includes(intent.column))
        return { reply: `Table ${intent.table} has no column "${intent.column}". Columns: ${table.columns.join(", ")}.` };
      const params = intent.ruleType === "format"
        ? { format: intent.column.includes("phone") ? "phone" : "email" }
        : intent.ruleType === "range" ? { min: 0, max: 100000 } : {};
      const name = `${intent.table}.${intent.column} ${intent.ruleType.replace("_", " ")} (assistant)`;
      db.prepare(`INSERT INTO rules(dataset_id, table_name, column_name, type, name, params_json, severity, enabled, created_at)
        VALUES(?,?,?,?,?,?,?,1,?)`).run(datasetId, intent.table, intent.column, intent.ruleType,
        name, JSON.stringify(params), "medium", new Date().toISOString());
      audit(db, "rule_created", `Assistant created rule ${name}`);
      return { reply: `Rule created: "${name}". Run the checks to see its result.`, screen: "rules", refreshed: true };
    }
    case "schedule": {
      const next = new Date(Date.now() + intent.minutes * 60000).toISOString();
      db.prepare("UPDATE schedule SET enabled=1, interval_minutes=?, next_run_at=? WHERE id=1")
        .run(intent.minutes, next);
      audit(db, "schedule", `Assistant scheduled checks every ${intent.minutes} minutes`);
      return { reply: `Scheduled: quality checks will run automatically every ${intent.minutes} minutes. Next run ${new Date(next).toLocaleTimeString()}.`,
        screen: "checks", refreshed: true };
    }
    case "export":
      return { reply: `Exporting the issue and anomaly report as ${intent.format.toUpperCase()} — your download should start now.`,
        download: { url: `/api/export/issues?datasetId=${datasetId}&format=${intent.format}`,
          filename: `veridata-issues.${intent.format}` }, screen: "history" };
    case "navigate":
      return { reply: `Opening ${intent.screen}.`, screen: intent.screen };
  }
}
