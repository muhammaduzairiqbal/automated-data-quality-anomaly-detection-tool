import { useCallback, useEffect, useRef, useState } from "react";
import { api, post, fmt } from "./api";
import Assistant from "./Assistant";

type Screen = "dashboard" | "datasets" | "profiling" | "rules" | "checks" | "anomalies" | "issues" | "history";
const NAV: [Screen, string, string][] = [
  ["dashboard", "▦", "Dashboard"], ["datasets", "▤", "Datasets"], ["profiling", "◎", "Profiling"],
  ["rules", "✓", "Rules"], ["checks", "▶", "Quality Checks / Runs"], ["anomalies", "⚠", "Anomalies"],
  ["issues", "✉", "Issues / Inbox"], ["history", "↺", "History / Reports"],
];
const TITLES: Record<Screen, [string, string]> = {
  dashboard: ["Dashboard", "Quality score, table health, anomalies and trend at a glance."],
  datasets: ["Datasets", "Built-in sample data is the main dataset. Upload your own CSV, Excel or JSON to profile and check it."],
  profiling: ["Profiling", "Per-table and per-column profile: rows, nulls, distinct values, range, type and pattern."],
  rules: ["Rules", "Visual rule builder — no YAML or Python needed. Enable, disable and set severity per rule."],
  checks: ["Quality Checks / Runs", "Run all checks now, schedule automatic runs, and inspect every rule result."],
  anomalies: ["Anomalies", "Statistical and time-series detection. Broken data is separated from true business anomalies."],
  issues: ["Issues / Inbox", "Every failed rule as a triageable issue: severity, root-cause hint, fix and quarantine."],
  history: ["History / Reports", "Score trend, run history, audit trail, quarantine and report exports."],
};
const sevPill = (s: string) => s === "critical" || s === "high" ? "bad" : s === "medium" ? "warn" : "good";
const scorePill = (s: number) => s >= 90 ? "good" : s >= 75 ? "warn" : "bad";

function LineChart({ points, label, color = "#2563eb", height = 140 }:
  { points: { x: string; y: number }[]; label: string; color?: string; height?: number }) {
  if (points.length < 2) return <p className="muted">Not enough data for a chart yet.</p>;
  const w = 720, h = height, pad = 34;
  const ys = points.map((p) => p.y);
  const min = Math.min(...ys), max = Math.max(...ys), span = max - min || 1;
  const px = (i: number) => pad + (i / (points.length - 1)) * (w - pad * 2);
  const py = (y: number) => h - 24 - ((y - min) / span) * (h - 48);
  const d = points.map((p, i) => `${i ? "L" : "M"}${px(i).toFixed(1)},${py(p.y).toFixed(1)}`).join(" ");
  const maxI = ys.indexOf(max), minI = ys.indexOf(min);
  return (<div>
    <svg viewBox={`0 0 ${w} ${h}`} style={{ width: "100%" }} role="img" aria-label={label}>
      <path d={d} fill="none" stroke={color} strokeWidth="2.5" />
      <circle cx={px(maxI)} cy={py(max)} r="4.5" fill="#dc2626" />
      <circle cx={px(minI)} cy={py(min)} r="4.5" fill="#d97706" />
      <text x={px(maxI)} y={py(max) - 9} textAnchor="middle" fontSize="12" fontWeight="700" fill="#dc2626">
        {fmt(max)} · {points[maxI].x}</text>
      <text x={px(minI)} y={py(min) + 18} textAnchor="middle" fontSize="12" fontWeight="700" fill="#d97706">
        {fmt(min)} · {points[minI].x}</text>
    </svg>
    <small>{label} · {points[0].x} → {points[points.length - 1].x}</small>
  </div>);
}

export default function App() {
  const [screen, setScreen] = useState<Screen>("dashboard");
  const [datasets, setDatasets] = useState<any[]>([]);
  const [datasetId, setDatasetId] = useState(1);
  const [dash, setDash] = useState<any>(null);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [tick, setTick] = useState(0);
  const refresh = useCallback(() => setTick((t) => t + 1), []);

  useEffect(() => {
    api<any[]>("/api/datasets").then((d) => {
      setDatasets(d);
      if (d.length && !d.some((x) => x.id === datasetId)) setDatasetId(d[0].id);
    }).catch((e) => setError(e.message));
  }, [tick]); // eslint-disable-line
  useEffect(() => {
    api<any>(`/api/dashboard?datasetId=${datasetId}`).then(setDash).catch((e) => setError(e.message));
  }, [datasetId, tick]);

  const dataset = datasets.find((d) => d.id === datasetId);
  const go = (s: string) => setScreen(s as Screen);

  return (<div className="layout">
    <aside className="sidebar">
      <div className="brand"><div className="brand-mark">✓</div>
        <div><strong>VeriData</strong><small>Data Quality &amp; Anomaly Detection</small></div></div>
      <nav>{NAV.map(([key, icon, label]) => (
        <button key={key} className={screen === key ? "nav active" : "nav"} onClick={() => setScreen(key)}>
          <span>{icon}</span>{label}</button>))}</nav>
      <div className="side-note">
        Broken data vs true anomaly — explained, not just flagged.<br />
        {dash && <>Score <strong style={{ color: "#fff" }}>{dash.score}/100</strong> · {dash.openIssues} open issues</>}
      </div>
    </aside>
    <main className="main">
      <div className="topbar">
        <h1>{TITLES[screen][0]}</h1><p className="muted">{TITLES[screen][1]}</p>
      </div>
      <div className="card filters">
        <label>Dataset
          <select value={datasetId} onChange={(e) => setDatasetId(Number(e.target.value))}>
            {datasets.map((d) => <option key={d.id} value={d.id}>{d.name} ({d.source})</option>)}
          </select></label>
        {dataset && <small>{dataset.tables.map((t: any) => `${t.name}: ${fmt(t.rowCount)} rows`).join(" · ")}</small>}
        <button className="btn primary" onClick={async () => {
          try {
            const r = await post<any>("/api/runs", { datasetId });
            setNotice(`Checks finished: score ${r.score}/100, ${r.rulesPassed}/${r.rulesTotal} rules passed, ${r.issuesFound} issues, ${r.anomaliesFound} anomalies in ${r.durationMs} ms.`);
            refresh();
          } catch (e: any) { setError(e.message); }
        }}>▶ Run checks now</button>
      </div>
      {error && <div className="alert error">{error} <button className="btn small" onClick={() => setError("")}>Dismiss</button></div>}
      {notice && <div className="alert ok">{notice} <button className="btn small" onClick={() => setNotice("")}>Dismiss</button></div>}
      {screen === "dashboard" && dash && <Dashboard dash={dash} go={go} />}
      {screen === "datasets" && <Datasets datasets={datasets} datasetId={datasetId}
        setDatasetId={setDatasetId} refresh={refresh} setError={setError} setNotice={setNotice} go={go} />}
      {screen === "profiling" && dataset && <Profiling tables={dataset.tables} tick={tick} />}
      {screen === "rules" && dataset && <Rules datasetId={datasetId} tables={dataset.tables} tick={tick}
        refresh={refresh} setError={setError} setNotice={setNotice} />}
      {screen === "checks" && <Checks datasetId={datasetId} tick={tick} refresh={refresh}
        setError={setError} setNotice={setNotice} />}
      {screen === "anomalies" && <Anomalies datasetId={datasetId} tick={tick} />}
      {screen === "issues" && <Issues datasetId={datasetId} tick={tick} refresh={refresh}
        setError={setError} setNotice={setNotice} />}
      {screen === "history" && <History datasetId={datasetId} tick={tick} />}
    </main>
    <Assistant datasetId={datasetId} navigate={go} refresh={refresh} />
  </div>);
}

function Dashboard({ dash, go }: { dash: any; go: (s: string) => void }) {
  return (<>
    <div className="kpis">
      <div className="card kpi"><small>Quality score</small><strong>{dash.score}/100</strong>
        <small>{dash.rulesPassed} of {dash.rulesTotal} rules passed</small></div>
      <div className="card kpi"><small>Open issues</small><strong>{dash.openIssues}</strong>
        <small>{Object.entries(dash.openIssuesBySeverity).map(([k, v]) => `${k}: ${v}`).join(" · ") || "none"}</small></div>
      <div className="card kpi"><small>True anomalies</small><strong>{dash.anomalies.true_anomaly ?? 0}</strong>
        <small>valid but unusual business values</small></div>
      <div className="card kpi"><small>Broken-data anomalies</small><strong>{dash.anomalies.quality_issue ?? 0}</strong>
        <small>extreme values that break valid ranges</small></div>
      <div className="card kpi"><small>Worst table</small><strong className="small-strong">{dash.worstTable?.name}</strong>
        <small>{dash.worstTable?.score}/100 — fix this first</small></div>
    </div>
    <div className="grid2">
      <div className="card"><h2>Overall quality score</h2>
        <div className="score-ring" style={{ ["--p" as any]: dash.score }}>
          <div><span><strong>{dash.score}</strong><small>out of 100</small></span></div></div>
        <p className="muted" style={{ textAlign: "center" }}>
          Last run {dash.lastRunAt ? new Date(dash.lastRunAt).toLocaleString() : "never"}.
          Score = 100 − severity-weighted failing share of each failed rule.</p>
      </div>
      <div className="card"><h2>Table quality scores</h2>
        <div className="bars">{dash.tables.map((t: any) => (
          <div className="bar-row" key={t.id}><span className="bar-label">{t.name}</span>
            <div className="bar-track"><div className="bar-fill" style={{
              width: `${t.score}%`, background: t.score >= 90 ? "#059669" : t.score >= 75 ? "#d97706" : "#dc2626" }} /></div>
            <span className="bar-val">{t.score} · {fmt(t.rowCount)} rows</span></div>))}
        </div>
        <h3>Score trend (seeded demo history + real runs)</h3>
        <LineChart label="Quality score trend" height={120}
          points={dash.trend.map((t: any) => ({ x: String(t.at).slice(5, 10), y: t.score }))} />
      </div>
    </div>
    <div className="grid2">
      <div className="card"><h2>Daily revenue — last 30 days (PKR)</h2>
        <LineChart label="Daily revenue with spike and drop marked" color="#059669"
          points={dash.series.map((s: any) => ({ x: s.day.slice(5), y: s.revenue }))} />
        <p className="muted">Spikes and drops outside the rolling 14-day mean ±3σ band are flagged as
          <strong> true anomalies</strong> on the Anomalies screen.</p>
      </div>
      <div className="card"><h2>Failed rules needing attention</h2>
        {dash.failedRules.length === 0 ? <p className="up">Every enabled rule passed. 🎉</p> :
          <ul className="alerts">{dash.failedRules.slice(0, 8).map((r: any, i: number) => (
            <li key={i}><span className={`pill ${sevPill(r.severity)}`}>{r.severity}</span>{" "}
              <strong>{r.rule}</strong> — {r.message}</li>))}</ul>}
        <button className="btn" onClick={() => go("issues")}>Open Issues / Inbox</button>{" "}
        <button className="btn" onClick={() => go("anomalies")}>View anomalies</button>
      </div>
    </div>
  </>);
}

function Datasets({ datasets, datasetId, setDatasetId, refresh, setError, setNotice, go }: any) {
  const [name, setName] = useState("");
  const fileRef = useRef<HTMLInputElement>(null);
  async function upload(file: File) {
    try {
      const buf = await file.arrayBuffer();
      let binary = ""; const bytes = new Uint8Array(buf);
      for (let i = 0; i < bytes.length; i += 32768)
        binary += String.fromCharCode(...bytes.subarray(i, i + 32768));
      const r = await post<any>("/api/datasets/upload",
        { name: name || file.name, filename: file.name, contentBase64: btoa(binary) });
      setNotice(`Uploaded "${name || file.name}": ${r.tables.map((t: any) => `${t.name} (${t.rows} rows)`).join(", ")}. Now profile it and add rules.`);
      setDatasetId(r.datasetId); refresh(); go("profiling");
    } catch (e: any) { setError(e.message); }
  }
  return (<>
    <div className="card"><h2>Upload your own dataset (optional)</h2>
      <p className="muted">CSV, Excel (.xlsx, each sheet becomes a table) or JSON (array of rows, or
        {" { tableName: [rows] }"}). Max 5 MB, 20,000 rows and 60 columns per table. Malformed or empty
        files are rejected with a clear error — nothing half-loads.</p>
      <div className="row">
        <label>Dataset name<input value={name} onChange={(e) => setName(e.target.value)}
          placeholder="e.g. My shop sales" /></label>
        <input ref={fileRef} type="file" accept=".csv,.xlsx,.xls,.json" style={{ display: "none" }}
          onChange={(e) => e.target.files?.[0] && upload(e.target.files[0])} />
        <button className="btn primary" onClick={() => fileRef.current?.click()}>Upload CSV / Excel / JSON</button>
      </div>
    </div>
    {datasets.map((d: any) => (
      <div className="card" key={d.id}>
        <h2>{d.name} {d.id === datasetId && <span className="pill good">selected</span>}</h2>
        <small>Source: {d.source} · added {new Date(d.createdAt).toLocaleString()}</small>
        <div className="table-wrap"><table><thead><tr><th>Table</th><th>Rows</th><th>Columns</th><th>Updated</th></tr></thead>
          <tbody>{d.tables.map((t: any) => (<tr key={t.id}><td><strong>{t.name}</strong></td>
            <td>{fmt(t.rowCount)}</td><td>{t.columns.join(", ")}</td>
            <td>{new Date(t.updatedAt).toLocaleDateString()}</td></tr>))}</tbody></table></div>
        {d.id !== datasetId && <button className="btn small" onClick={() => setDatasetId(d.id)}>Use this dataset</button>}
      </div>))}
  </>);
}

function Profiling({ tables, tick }: { tables: any[]; tick: number }) {
  const [tableId, setTableId] = useState(tables[0]?.id);
  const [profile, setProfile] = useState<any>(null);
  useEffect(() => { if (tables.length && !tables.some((t) => t.id === tableId)) setTableId(tables[0].id); }, [tables]); // eslint-disable-line
  useEffect(() => {
    if (tableId) api<any>(`/api/tables/${tableId}/profile`).then(setProfile).catch(() => setProfile(null));
  }, [tableId, tick]);
  return (<div className="card">
    <div className="row"><label>Table
      <select value={tableId} onChange={(e) => setTableId(Number(e.target.value))}>
        {tables.map((t) => <option key={t.id} value={t.id}>{t.name} ({fmt(t.rowCount)} rows)</option>)}
      </select></label>
      {profile && <small>Profiling {fmt(profile.rows)} rows · type and pattern are inferred from the actual values</small>}
    </div>
    {profile && (<>
      <div className="table-wrap"><table>
        <thead><tr><th>Column</th><th>Type</th><th>Nulls</th><th>Distinct</th><th>Min</th><th>Max</th>
          <th>Mean</th><th>Median</th><th>Pattern / format</th><th>Top values</th><th>Column score</th></tr></thead>
        <tbody>{profile.columns.map((c: any) => (<tr key={c.column}>
          <td><strong>{c.column}</strong></td><td>{c.inferredType}</td>
          <td>{c.nulls} ({c.nullPct}%)</td><td>{fmt(c.distinct)}</td>
          <td>{String(c.min ?? "—").slice(0, 22)}</td><td>{String(c.max ?? "—").slice(0, 22)}</td>
          <td>{fmt(c.mean)}</td><td>{fmt(c.median)}</td><td style={{ whiteSpace: "normal", minWidth: 180 }}>{c.pattern}</td>
          <td style={{ whiteSpace: "normal", minWidth: 160 }}>{c.topValues.map((v: any) => `${v.value}×${v.count}`).join(", ")}</td>
          <td><span className={`pill ${scorePill(c.qualityScore)}`}>{c.qualityScore}</span></td></tr>))}
        </tbody></table></div>
      <h3>Sample rows</h3>
      <pre>{JSON.stringify(profile.sampleRows, null, 1)}</pre>
    </>)}
  </div>);
}

const RULE_TYPES: [string, string][] = [
  ["not_null", "Not null — column must have a value"], ["unique", "Unique — no duplicate values"],
  ["range", "Range — numeric value between min and max"], ["format", "Format — valid email or phone"],
  ["regex", "Regex — value matches a pattern"], ["accepted_values", "Accepted values — only allowed values"],
  ["referential", "Referential integrity — value exists in another table"],
  ["freshness", "Freshness — latest date within N hours"], ["row_count", "Row count — table volume between min and max"],
  ["threshold", "Custom threshold — aggregate (avg/sum/max/null %) vs limit"],
];

function Rules({ datasetId, tables, tick, refresh, setError, setNotice }: any) {
  const [rules, setRules] = useState<any[]>([]);
  const [form, setForm] = useState<any>({ tableName: tables[0]?.name ?? "", columnName: "",
    type: "not_null", name: "", severity: "medium", min: 0, max: 100000, format: "email",
    pattern: "^[A-Z]+-[0-9]+$", values: "", refTable: tables[0]?.name ?? "", refColumn: "",
    maxAgeHours: 48, aggregate: "null_pct", operator: "<=", limit: 2 });
  useEffect(() => { api<any[]>(`/api/rules?datasetId=${datasetId}`).then(setRules).catch(() => {}); }, [datasetId, tick]);
  const table = tables.find((t: any) => t.name === form.tableName) ?? tables[0];
  const refTable = tables.find((t: any) => t.name === form.refTable) ?? tables[0];
  const set = (k: string, v: any) => setForm((f: any) => ({ ...f, [k]: v }));

  async function create() {
    const params: any = {};
    if (form.type === "range" || form.type === "row_count") { params.min = Number(form.min); params.max = Number(form.max); }
    if (form.type === "format") params.format = form.format;
    if (form.type === "regex") params.pattern = form.pattern;
    if (form.type === "accepted_values") params.values = form.values.split(",").map((v: string) => v.trim()).filter(Boolean);
    if (form.type === "referential") { params.refTable = form.refTable; params.refColumn = form.refColumn || refTable?.columns[0]; }
    if (form.type === "freshness") params.maxAgeHours = Number(form.maxAgeHours);
    if (form.type === "threshold") { params.aggregate = form.aggregate; params.operator = form.operator; params.limit = Number(form.limit); }
    try {
      await post("/api/rules", { datasetId, tableName: form.tableName,
        columnName: form.type === "row_count" ? null : (form.columnName || table?.columns[0]),
        type: form.type, name: form.name || `${form.tableName}.${form.columnName || ""} ${form.type.replace("_", " ")}`,
        params, severity: form.severity, enabled: true });
      setNotice("Rule created. Run the checks to see its result."); refresh();
    } catch (e: any) { setError(e.message); }
  }

  return (<>
    <div className="card"><h2>Create a rule (visual builder)</h2>
      <div className="mapping">
        <label>Table<select value={form.tableName} onChange={(e) => set("tableName", e.target.value)}>
          {tables.map((t: any) => <option key={t.id}>{t.name}</option>)}</select></label>
        <label>Column<select value={form.columnName} onChange={(e) => set("columnName", e.target.value)}>
          <option value="">(first column)</option>
          {table?.columns.map((c: string) => <option key={c}>{c}</option>)}</select></label>
        <label>Rule type<select value={form.type} onChange={(e) => set("type", e.target.value)}>
          {RULE_TYPES.map(([v, l]) => <option key={v} value={v}>{l}</option>)}</select></label>
        <label>Severity<select value={form.severity} onChange={(e) => set("severity", e.target.value)}>
          {["critical", "high", "medium", "low"].map((s) => <option key={s}>{s}</option>)}</select></label>
        <label>Rule name (optional)<input value={form.name} onChange={(e) => set("name", e.target.value)}
          placeholder="e.g. orders.amount is required" /></label>
        {(form.type === "range" || form.type === "row_count") && (<>
          <label>Min<input type="number" value={form.min} onChange={(e) => set("min", e.target.value)} /></label>
          <label>Max<input type="number" value={form.max} onChange={(e) => set("max", e.target.value)} /></label></>)}
        {form.type === "format" && <label>Format<select value={form.format} onChange={(e) => set("format", e.target.value)}>
          <option>email</option><option>phone</option></select></label>}
        {form.type === "regex" && <label>Pattern<input value={form.pattern} onChange={(e) => set("pattern", e.target.value)} /></label>}
        {form.type === "accepted_values" && <label>Accepted values (comma separated)
          <input value={form.values} onChange={(e) => set("values", e.target.value)} placeholder="delivered, shipped, pending" /></label>}
        {form.type === "referential" && (<>
          <label>Referenced table<select value={form.refTable} onChange={(e) => set("refTable", e.target.value)}>
            {tables.map((t: any) => <option key={t.id}>{t.name}</option>)}</select></label>
          <label>Referenced column<select value={form.refColumn} onChange={(e) => set("refColumn", e.target.value)}>
            <option value="">(first column)</option>
            {refTable?.columns.map((c: string) => <option key={c}>{c}</option>)}</select></label></>)}
        {form.type === "freshness" && <label>Max age (hours)
          <input type="number" value={form.maxAgeHours} onChange={(e) => set("maxAgeHours", e.target.value)} /></label>}
        {form.type === "threshold" && (<>
          <label>Aggregate<select value={form.aggregate} onChange={(e) => set("aggregate", e.target.value)}>
            <option value="null_pct">null %</option><option value="avg">average</option>
            <option value="sum">sum</option><option value="max">max</option></select></label>
          <label>Operator<select value={form.operator} onChange={(e) => set("operator", e.target.value)}>
            <option>{"<="}</option><option>{">="}</option><option>{"<"}</option><option>{">"}</option></select></label>
          <label>Limit<input type="number" value={form.limit} onChange={(e) => set("limit", e.target.value)} /></label></>)}
      </div>
      <button className="btn primary" onClick={create}>Create rule</button>
      <small> &nbsp;Or ask the assistant: “create rule not null on customers.email”.</small>
    </div>
    <div className="card"><h2>Rules ({rules.filter((r) => r.enabled).length} enabled of {rules.length})</h2>
      <div className="table-wrap"><table>
        <thead><tr><th>On</th><th>Rule</th><th>Table.column</th><th>Type</th><th>Parameters</th><th>Severity</th><th></th></tr></thead>
        <tbody>{rules.map((r) => (<tr key={r.id}>
          <td><button aria-label={`Toggle ${r.name}`} className={r.enabled ? "toggle on" : "toggle"}
            onClick={async () => { await api(`/api/rules/${r.id}`, { method: "PATCH",
              body: JSON.stringify({ enabled: !r.enabled }) }); refresh(); }} /></td>
          <td style={{ whiteSpace: "normal", minWidth: 220 }}><strong>{r.name}</strong></td>
          <td>{r.tableName}{r.columnName ? `.${r.columnName}` : ""}</td><td>{r.type}</td>
          <td><code>{JSON.stringify(r.params)}</code></td>
          <td><span className={`pill ${sevPill(r.severity)}`}>{r.severity}</span></td>
          <td><button className="btn small danger" onClick={async () => {
            await api(`/api/rules/${r.id}`, { method: "DELETE" }); refresh(); }}>Delete</button></td>
        </tr>))}</tbody></table></div>
    </div>
  </>);
}

function Checks({ datasetId, tick, refresh, setError, setNotice }: any) {
  const [runs, setRuns] = useState<any[]>([]);
  const [results, setResults] = useState<any[]>([]);
  const [schedule, setSchedule] = useState<any>(null);
  const [minutes, setMinutes] = useState(60);
  useEffect(() => {
    api<any[]>(`/api/runs?datasetId=${datasetId}`).then((r) => {
      setRuns(r);
      if (r[0]) api<any[]>(`/api/runs/${r[0].id}/results`).then(setResults).catch(() => {});
    }).catch(() => {});
    api<any>("/api/schedule").then((s) => { setSchedule(s); setMinutes(s.intervalMinutes); }).catch(() => {});
  }, [datasetId, tick]);
  return (<>
    <div className="grid2">
      <div className="card"><h2>Run checks now</h2>
        <p className="muted">Runs every enabled rule plus statistical and time-series anomaly detection,
          recomputes table/dataset scores and refreshes the issue inbox.</p>
        <button className="btn primary" onClick={async () => {
          try { const r = await post<any>("/api/runs", { datasetId });
            setNotice(`Run #${r.runId} done in ${r.durationMs} ms: score ${r.score}/100, ${r.issuesFound} issues, ${r.anomaliesFound} anomalies.`);
            refresh(); } catch (e: any) { setError(e.message); } }}>▶ Run all checks</button>
        {runs[0] && <p><small>Latest run #{runs[0].id} ({runs[0].trigger}) at {new Date(runs[0].startedAt).toLocaleString()} ·
          score {runs[0].score} · {runs[0].rulesPassed}/{runs[0].rulesTotal} rules passed</small></p>}
      </div>
      <div className="card"><h2>Scheduled checks</h2>
        {schedule && (<>
          <p>{schedule.enabled
            ? <>Automatic checks are <strong className="up">ON</strong> — every {schedule.intervalMinutes} minutes.
              Next run {schedule.nextRunAt ? new Date(schedule.nextRunAt).toLocaleString() : "—"}.</>
            : <>Automatic checks are <strong>OFF</strong>. Turn them on so bad data is caught without anyone remembering.</>}</p>
          <div className="row">
            <label>Every (minutes)<input type="number" min={1} value={minutes}
              onChange={(e) => setMinutes(Number(e.target.value))} /></label>
            <button className="btn primary" onClick={async () => {
              await api("/api/schedule", { method: "PUT",
                body: JSON.stringify({ enabled: true, intervalMinutes: Math.max(1, minutes) }) });
              setNotice(`Scheduled: checks every ${minutes} minutes.`); refresh(); }}>Enable schedule</button>
            <button className="btn" onClick={async () => {
              await api("/api/schedule", { method: "PUT",
                body: JSON.stringify({ enabled: false, intervalMinutes: Math.max(1, minutes) }) });
              refresh(); }}>Disable</button>
          </div></>)}
      </div>
    </div>
    <div className="card"><h2>Latest run — rule by rule</h2>
      <div className="table-wrap"><table>
        <thead><tr><th>Result</th><th>Rule</th><th>Table</th><th>Checked</th><th>Failed</th><th>Fail %</th><th>What happened</th></tr></thead>
        <tbody>{results.map((r, i) => (<tr key={i}>
          <td><span className={`pill ${r.passed ? "good" : "bad"}`}>{r.passed ? "PASS" : "FAIL"}</span></td>
          <td style={{ whiteSpace: "normal", minWidth: 200 }}><strong>{r.rule}</strong></td>
          <td>{r.table}</td><td>{fmt(r.checked)}</td><td>{fmt(r.failed)}</td><td>{r.failPct}%</td>
          <td style={{ whiteSpace: "normal", minWidth: 260 }}>{r.message}</td></tr>))}
        </tbody></table></div>
    </div>
    <div className="card"><h2>Run history</h2>
      <div className="table-wrap"><table>
        <thead><tr><th>Run</th><th>Trigger</th><th>Started</th><th>Duration</th><th>Score</th><th>Rules passed</th><th>Issues</th><th>Anomalies</th></tr></thead>
        <tbody>{runs.map((r) => (<tr key={r.id}><td>#{r.id}</td><td>{r.trigger}</td>
          <td>{new Date(r.startedAt).toLocaleString()}</td><td>{r.durationMs} ms</td>
          <td><span className={`pill ${scorePill(r.score)}`}>{r.score}</span></td>
          <td>{r.rulesPassed}/{r.rulesTotal}</td><td>{r.issuesFound}</td><td>{r.anomaliesFound}</td></tr>))}
        </tbody></table></div>
    </div>
  </>);
}

function Anomalies({ datasetId, tick }: { datasetId: number; tick: number }) {
  const [list, setList] = useState<any[]>([]);
  const [filter, setFilter] = useState("all");
  useEffect(() => { api<any[]>(`/api/anomalies?datasetId=${datasetId}`).then(setList).catch(() => {}); },
    [datasetId, tick]);
  const shown = list.filter((a) => filter === "all" || a.classification === filter);
  return (<>
    <div className="card"><h2>Quality issue vs true anomaly — the key distinction</h2>
      <p><span className="chip quality">DATA QUALITY ISSUE</span> The data itself is broken: nulls, duplicates,
        bad formats, orphan keys, values outside the valid range. <strong>Fix or quarantine the row.</strong></p>
      <p><span className="chip true">TRUE ANOMALY</span> The data is valid but the business value is unusual:
        a revenue spike, a bulk order, a sales drop. <strong>Investigate the business cause — do not delete the data.</strong></p>
      <p className="muted">Detection: z-score (≥3.5σ) and IQR fences on numeric columns, plus daily revenue/order-count
        vs a rolling 14-day mean ±3σ band. A statistical outlier that also breaks a valid range is classified as a
        quality issue; one that passes all rules is a true anomaly.</p>
      <div className="row">
        {[["all", `All (${list.length})`],
          ["true_anomaly", `True anomalies (${list.filter((a) => a.classification === "true_anomaly").length})`],
          ["quality_issue", `Broken data (${list.filter((a) => a.classification === "quality_issue").length})`]]
          .map(([v, l]) => <button key={v} className={filter === v ? "btn primary" : "btn"}
            onClick={() => setFilter(v)}>{l}</button>)}
      </div>
    </div>
    {shown.map((a) => (
      <div className="card" key={a.id}>
        <div className="crumbs">
          <span className={`chip ${a.classification === "true_anomaly" ? "true" : "quality"}`}>
            {a.classification === "true_anomaly" ? "TRUE ANOMALY" : "DATA QUALITY ISSUE"}</span>
          <span className={`pill ${sevPill(a.severity)}`}>{a.severity}</span>
          <strong>{a.tableName}.{a.columnName} = {fmt(a.value)}</strong>
          <small>{a.rowRef} · {a.kind === "time_series" ? "time-series" : "statistical"} · {a.method}</small>
        </div>
        <p style={{ margin: ".6rem 0" }}>{a.explanation}</p>
        <small>Expected: {a.expected} · anomaly score {a.score}σ</small>
      </div>))}
    {shown.length === 0 && <div className="card"><p className="muted">No anomalies in this view. Run the checks to scan again.</p></div>}
  </>);
}

function Issues({ datasetId, tick, refresh, setError, setNotice }: any) {
  const [issues, setIssues] = useState<any[]>([]);
  const [status, setStatus] = useState("all");
  useEffect(() => {
    api<any[]>(`/api/issues?datasetId=${datasetId}${status !== "all" ? `&status=${status}` : ""}`)
      .then(setIssues).catch(() => {});
  }, [datasetId, tick, status]);
  async function act(path: string, options: RequestInit, ok: string) {
    try { await api(path, options); setNotice(ok); refresh(); }
    catch (e: any) { setError(e.message); }
  }
  return (<>
    <div className="card"><div className="row" style={{ margin: 0 }}>
      {["all", "open", "acknowledged", "resolved"].map((s) => (
        <button key={s} className={status === s ? "btn primary" : "btn"} onClick={() => setStatus(s)}>
          {s[0].toUpperCase() + s.slice(1)}</button>))}
      <a className="btn" href={`/api/export/issues?datasetId=${datasetId}&format=csv`}>Export issues CSV</a>
      <a className="btn" href={`/api/export/issues?datasetId=${datasetId}&format=xlsx`}>Export issues Excel</a>
    </div></div>
    {issues.map((i) => (
      <div className={`issue ${i.severity}`} key={i.id}>
        <div className="crumbs">
          <span className={`pill ${sevPill(i.severity)}`}>{i.severity}</span>
          <span className={`chip ${i.status}`}>{i.status}</span>
          <strong>{i.title}</strong>
          <small>{i.tableName}{i.columnName ? `.${i.columnName}` : ""} · {fmt(i.affectedRows)} affected rows</small>
        </div>
        <p style={{ margin: ".55rem 0" }}>{i.detail}</p>
        <p className="muted" style={{ margin: ".3rem 0" }}><strong>Likely root cause:</strong> {i.rootCause}</p>
        <p className="muted" style={{ margin: ".3rem 0" }}><strong>Fix suggestion:</strong> {i.fixSuggestion}</p>
        {i.sample?.length > 0 && <details><summary>Sample bad rows ({i.sample.length})</summary>
          <pre>{JSON.stringify(i.sample, null, 1)}</pre></details>}
        <div className="row" style={{ margin: ".6rem 0 0" }}>
          {i.status === "open" && <button className="btn small" onClick={() => act(`/api/issues/${i.id}`,
            { method: "PATCH", body: JSON.stringify({ status: "acknowledged" }) }, "Issue acknowledged.")}>Acknowledge</button>}
          {i.status !== "resolved" && <button className="btn small" onClick={() => act(`/api/issues/${i.id}`,
            { method: "PATCH", body: JSON.stringify({ status: "resolved" }) }, "Issue marked resolved.")}>Mark resolved</button>}
          {i.status === "resolved" && <button className="btn small" onClick={() => act(`/api/issues/${i.id}`,
            { method: "PATCH", body: JSON.stringify({ status: "open" }) }, "Issue reopened.")}>Reopen</button>}
          <button className="btn small" onClick={() => act(`/api/issues/${i.id}/quarantine`,
            { method: "POST", body: "{}" }, "Bad rows moved to quarantine (see History / Reports).")}>
            Quarantine bad rows</button>
        </div>
      </div>))}
    {issues.length === 0 && <div className="card"><p className="up">No issues with this status. 🎉</p></div>}
  </>);
}

function History({ datasetId, tick }: { datasetId: number; tick: number }) {
  const [hist, setHist] = useState<any>(null);
  const [runs, setRuns] = useState<any[]>([]);
  const [quarantine, setQuarantine] = useState<any[]>([]);
  useEffect(() => {
    api<any>(`/api/history?datasetId=${datasetId}`).then(setHist).catch(() => {});
    api<any[]>(`/api/runs?datasetId=${datasetId}`).then(setRuns).catch(() => {});
    api<any[]>("/api/quarantine").then(setQuarantine).catch(() => {});
  }, [datasetId, tick]);
  return (<>
    <div className="grid2">
      <div className="card"><h2>Quality score trend</h2>
        {hist && <LineChart label="Dataset quality score over time (first 13 points are seeded demo history)"
          points={hist.trend.map((t: any) => ({ x: String(t.at).slice(5, 10), y: t.score }))} />}
        <div className="row" style={{ marginTop: "1rem" }}>
          <a className="btn primary" href={`/api/export/issues?datasetId=${datasetId}&format=xlsx`}>Download Excel report</a>
          <a className="btn" href={`/api/export/issues?datasetId=${datasetId}&format=csv`}>Download CSV report</a>
        </div>
        <small>Report includes every issue and anomaly, classified, with root cause and fix. Excel adds table scores.</small>
      </div>
      <div className="card"><h2>Run history</h2>
        <div className="table-wrap"><table>
          <thead><tr><th>Run</th><th>Trigger</th><th>Score</th><th>Issues</th><th>Anomalies</th><th>When</th></tr></thead>
          <tbody>{runs.map((r) => (<tr key={r.id}><td>#{r.id}</td><td>{r.trigger}</td>
            <td><span className={`pill ${scorePill(r.score)}`}>{r.score}</span></td>
            <td>{r.issuesFound}</td><td>{r.anomaliesFound}</td>
            <td>{new Date(r.startedAt).toLocaleString()}</td></tr>))}</tbody></table></div>
      </div>
    </div>
    <div className="grid2">
      <div className="card"><h2>Quarantined bad rows ({quarantine.length})</h2>
        {quarantine.length === 0 ? <p className="muted">Nothing quarantined yet. Use “Quarantine bad rows” on an issue.</p> :
          <pre>{JSON.stringify(quarantine.slice(0, 6).map((q) => ({ table: q.table, row: q.row })), null, 1)}</pre>}
      </div>
      <div className="card"><h2>Audit trail</h2>
        <ul className="alerts">{hist?.audit?.map((a: any, i: number) => (
          <li key={i}><strong>{a.action}</strong> — {a.detail} <small>({new Date(a.at).toLocaleString()})</small></li>))}
        </ul>
      </div>
    </div>
  </>);
}
