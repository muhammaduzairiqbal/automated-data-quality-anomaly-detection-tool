// Pure intent parser for the VeriData assistant (shared by UI tests and server).
export type Intent =
  | { kind: "quality_score" }
  | { kind: "worst_table" }
  | { kind: "run_checks" }
  | { kind: "anomalies" }
  | { kind: "explain_issue" }
  | { kind: "create_rule"; ruleType: string; table: string; column: string }
  | { kind: "schedule"; minutes: number }
  | { kind: "export"; format: "csv" | "xlsx" }
  | { kind: "navigate"; screen: string }
  | { kind: "help" }
  | { kind: "off_topic" };

const SCREENS: [RegExp, string][] = [
  [/dashboard|home|overview/, "dashboard"],
  [/dataset|tables|upload/, "datasets"],
  [/profil/, "profiling"],
  [/rules?/, "rules"],
  [/checks?|runs?/, "checks"],
  [/anomal/, "anomalies"],
  [/issues?|inbox/, "issues"],
  [/history|reports?/, "history"],
];

export function parseIntent(raw: string): Intent {
  const s = raw.toLowerCase().trim();
  if (!s) return { kind: "help" };
  if (/\b(help|what can you do|commands)\b/.test(s)) return { kind: "help" };

  const create = s.match(/create (?:a )?(?:simple )?rule:?\s*(not null|unique|email format|phone format|range)?\s*(?:on|for)?\s*(\w+)[. ](\w+)/);
  if (/create.*rule|add.*rule|new rule/.test(s) && create) {
    const map: Record<string, string> = { "not null": "not_null", unique: "unique",
      "email format": "format", "phone format": "format", range: "range" };
    return { kind: "create_rule", ruleType: map[create[1] ?? "not null"] ?? "not_null",
      table: create[2], column: create[3] };
  }
  if (/schedule|every \d+ (minute|hour)/.test(s)) {
    const m = s.match(/every (\d+)\s*(minute|hour)/);
    const minutes = m ? Number(m[1]) * (m[2] === "hour" ? 60 : 1) : 60;
    return { kind: "schedule", minutes: Math.max(1, Math.min(10080, minutes)) };
  }
  if (/run (the )?(checks|rules|quality)|check (the )?data now|re-?run/.test(s)) return { kind: "run_checks" };
  if (/^(open|go to|show|take me to)\b/.test(s)) {
    for (const [re, screen] of SCREENS) if (re.test(s)) return { kind: "navigate", screen };
  }
  if (/worst|lowest|weakest|bad table/.test(s)) return { kind: "worst_table" };
  if (/quality score|overall score|how good|score/.test(s)) return { kind: "quality_score" };
  if (/anomal/.test(s)) return { kind: "anomalies" };
  if (/explain|why|root cause|what.*issue|top issue|worst issue/.test(s)) return { kind: "explain_issue" };
  if (/export|download.*report|report.*(csv|excel)/.test(s))
    return { kind: "export", format: /excel|xlsx/.test(s) ? "xlsx" : "csv" };
  return { kind: "off_topic" };
}

export const OFF_TOPIC_REPLY =
  "I only do tasks inside VeriData — quality scores, running checks, anomalies, issues, rules, schedules, exports and navigation. Try: \"What is the quality score?\" or \"Run the checks\".";
export const HELP_REPLY =
  "I can tell you the quality score and worst table, run the checks (I will ask first), list today's anomalies, explain the top issue, create a simple rule like \"create rule not null on customers.email\", schedule checks like \"schedule checks every 30 minutes\", export the issue report, and open any screen. Everything also works manually with the buttons.";
