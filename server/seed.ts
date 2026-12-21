import type { DB } from "./db.js";
import { audit } from "./db.js";
import type { Row } from "./engine.js";

// Deterministic RNG so the sample dataset (and its seeded faults) is reproducible.
function mulberry32(seed: number) {
  return () => {
    seed |= 0; seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
const FIRST = ["Ali", "Fatima", "Ahmed", "Ayesha", "Bilal", "Hira", "Usman", "Zainab", "Hamza", "Mahnoor", "Omar", "Iqra", "Shahid", "Nimra", "Tariq", "Sana"];
const LAST = ["Khan", "Malik", "Ahmed", "Raza", "Iqbal", "Shah", "Butt", "Chaudhry", "Akhtar", "Hussain"];
const CITIES = ["Lahore", "Karachi", "Islamabad", "Faisalabad", "Multan", "Peshawar", "Rawalpindi", "Quetta"];
const CATEGORIES = ["Grocery", "Electronics", "Clothing", "Home", "Beauty", "Sports"];
const PRODUCT_NAMES = ["Rice 5kg", "Cooking Oil 3L", "Wireless Earbuds", "Cotton Shirt", "Ceiling Fan", "Shampoo 400ml", "Cricket Bat", "Tea 950g", "Smart Watch", "Denim Jeans", "Electric Kettle", "Face Cream", "Football", "Sugar 2kg", "Bluetooth Speaker", "Winter Jacket"];
const day = (offset: number) => {
  const d = new Date(); d.setDate(d.getDate() - offset);
  return d.toISOString().slice(0, 10);
};

export interface SampleData { tables: { name: string; rows: Row[] }[] }

export function generateSample(): SampleData {
  const rnd = mulberry32(20261222);
  const pick = <T,>(a: T[]) => a[Math.floor(rnd() * a.length)];
  const int = (lo: number, hi: number) => lo + Math.floor(rnd() * (hi - lo + 1));

  // ---- customers (240) with seeded quality issues ----
  const customers: Row[] = [];
  for (let i = 1; i <= 240; i++) {
    const first = pick(FIRST), last = pick(LAST);
    customers.push({
      customer_id: `CUST-${1000 + i}`,
      full_name: `${first} ${last}`,
      email: `${first.toLowerCase()}.${last.toLowerCase()}${i}@example.com`,
      phone: `+92 3${int(0, 4)}${int(0, 9)} ${int(1000000, 9999999)}`,
      city: pick(CITIES),
      signup_date: day(int(5, 400)),
      loyalty_points: int(0, 4500),
    });
  }
  for (let i = 0; i < 12; i++) customers[i * 17].email = null;                    // missing emails
  for (let i = 0; i < 9; i++) customers[5 + i * 23].email = `user${i}@gmail`;      // invalid email format
  for (let i = 0; i < 7; i++) customers[9 + i * 29].phone = `03${int(10, 99)}-CALL-ME`; // invalid phones
  for (let i = 0; i < 6; i++) customers[3 + i * 31].city = null;                   // missing city
  customers[40].loyalty_points = -250;                                             // negative points
  customers[41].loyalty_points = 999999;                                           // extreme points (quality)
  for (let i = 0; i < 5; i++) customers.push({ ...customers[i * 40] });            // duplicate customer rows

  // ---- products (80), stale updated_at ----
  const products: Row[] = [];
  for (let i = 1; i <= 80; i++) {
    products.push({
      product_id: `PROD-${2000 + i}`,
      product_name: `${pick(PRODUCT_NAMES)} #${i}`,
      category: pick(CATEGORIES),
      price: int(250, 45000),
      stock_qty: int(0, 600),
      updated_at: day(int(9, 20)), // nothing updated for 9+ days -> freshness failure
    });
  }
  for (let i = 0; i < 4; i++) products[i * 13].category = null;
  products[7].price = 0; products[8].price = -1500; products[9].price = 999999;    // broken prices
  products[10].stock_qty = -40;                                                    // negative stock
  products[11].category = "Electronics "; products[12].category = "electronic";    // inconsistent category

  // ---- orders: 60 days, spike 3 days ago, drop 10 days ago ----
  const orders: Row[] = [];
  let oid = 5000;
  for (let d = 59; d >= 0; d--) {
    let count = int(12, 18);
    if (d === 3) count = 58;        // TRUE ANOMALY: campaign spike (valid rows)
    if (d === 10) count = 2;        // TRUE ANOMALY: outage/holiday drop (valid rows)
    for (let k = 0; k < count; k++) {
      oid++;
      const qty = int(1, 6);
      orders.push({
        order_id: `ORD-${oid}`,
        customer_id: `CUST-${1000 + int(1, 240)}`,
        product_id: `PROD-${2000 + int(1, 80)}`,
        order_date: day(d),
        quantity: qty,
        amount: qty * int(600, 4200),
        status: pick(["delivered", "delivered", "delivered", "shipped", "pending", "cancelled"]),
      });
    }
  }
  // One legit bulk order: valid, inside range rule, but statistically extreme.
  orders.push({ order_id: "ORD-99001", customer_id: "CUST-1042", product_id: "PROD-2015",
    order_date: day(1), quantity: 40, amount: 68500, status: "delivered" });
  // Seeded quality issues in orders
  for (let i = 0; i < 11; i++) orders[i * 71].customer_id = `CUST-9${900 + i}`;    // orphan customers
  for (let i = 0; i < 8; i++) orders[13 + i * 97].status = pick(["deliverd", "SHIPPED", "unknown", "done"]);
  for (let i = 0; i < 6; i++) orders[21 + i * 83].amount = null;                   // missing amount
  for (let i = 0; i < 3; i++) orders[31 + i * 61].quantity = -2;                   // negative quantity
  orders[50].amount = -4200;                                                       // negative amount
  orders.push({ ...orders[100] }, { ...orders[200] }, { ...orders[300] });         // duplicate order rows

  // ---- payments ----
  const payments: Row[] = [];
  let pid = 7000;
  for (const o of orders) {
    if (o.status === "cancelled" || rnd() < 0.08) continue;
    pid++;
    payments.push({
      payment_id: `PAY-${pid}`,
      order_id: o.order_id,
      method: pick(["card", "card", "cash", "bank_transfer", "jazzcash", "easypaisa"]),
      amount: o.amount,
      paid_at: o.order_date,
    });
  }
  for (let i = 0; i < 9; i++) payments[i * 67].order_id = `ORD-8${800 + i}`;       // orphan payments
  for (let i = 0; i < 6; i++) payments[17 + i * 71].method = pick(["bitcoin", "cheque", "CARD ", "unknown"]);
  payments[25].amount = -999;
  for (let i = 0; i < 4; i++) payments.push({ ...payments[i * 90] });              // duplicate payments

  return { tables: [
    { name: "customers", rows: customers },
    { name: "products", rows: products },
    { name: "orders", rows: orders },
    { name: "payments", rows: payments },
  ]};
}

export const SAMPLE_RULES: { table: string; column: string | null; type: string; name: string;
  params: Record<string, unknown>; severity: string }[] = [
  { table: "customers", column: "customer_id", type: "not_null", name: "customers.customer_id is required", params: {}, severity: "critical" },
  { table: "customers", column: "customer_id", type: "unique", name: "customers.customer_id is unique", params: {}, severity: "critical" },
  { table: "customers", column: "email", type: "not_null", name: "customers.email is required", params: {}, severity: "high" },
  { table: "customers", column: "email", type: "format", name: "customers.email is a valid email", params: { format: "email" }, severity: "high" },
  { table: "customers", column: "phone", type: "format", name: "customers.phone is a valid phone", params: { format: "phone" }, severity: "medium" },
  { table: "customers", column: "loyalty_points", type: "range", name: "loyalty_points between 0 and 10000", params: { min: 0, max: 10000 }, severity: "medium" },
  { table: "products", column: "product_id", type: "unique", name: "products.product_id is unique", params: {}, severity: "critical" },
  { table: "products", column: "category", type: "accepted_values", name: "products.category is a known category",
    params: { values: CATEGORIES }, severity: "medium" },
  { table: "products", column: "price", type: "range", name: "products.price between 1 and 200000", params: { min: 1, max: 200000 }, severity: "high" },
  { table: "products", column: "stock_qty", type: "range", name: "products.stock_qty is not negative", params: { min: 0, max: 100000 }, severity: "high" },
  { table: "products", column: "updated_at", type: "freshness", name: "products updated within 72 hours", params: { maxAgeHours: 72 }, severity: "high" },
  { table: "orders", column: "order_id", type: "unique", name: "orders.order_id is unique", params: {}, severity: "critical" },
  { table: "orders", column: "customer_id", type: "referential", name: "every order belongs to a real customer",
    params: { refTable: "customers", refColumn: "customer_id" }, severity: "critical" },
  { table: "orders", column: "amount", type: "not_null", name: "orders.amount is required", params: {}, severity: "high" },
  { table: "orders", column: "amount", type: "range", name: "orders.amount between 1 and 100000", params: { min: 1, max: 100000 }, severity: "high" },
  { table: "orders", column: "quantity", type: "range", name: "orders.quantity between 1 and 100", params: { min: 1, max: 100 }, severity: "medium" },
  { table: "orders", column: "status", type: "accepted_values", name: "orders.status is a known status",
    params: { values: ["delivered", "shipped", "pending", "cancelled"] }, severity: "medium" },
  { table: "orders", column: "order_date", type: "freshness", name: "orders are fresh (48 hours)", params: { maxAgeHours: 48 }, severity: "medium" },
  { table: "orders", column: null, type: "row_count", name: "orders volume is sane", params: { min: 100, max: 100000 }, severity: "low" },
  { table: "payments", column: "payment_id", type: "unique", name: "payments.payment_id is unique", params: {}, severity: "critical" },
  { table: "payments", column: "order_id", type: "referential", name: "every payment belongs to a real order",
    params: { refTable: "orders", refColumn: "order_id" }, severity: "critical" },
  { table: "payments", column: "method", type: "accepted_values", name: "payments.method is supported",
    params: { values: ["card", "cash", "bank_transfer", "jazzcash", "easypaisa"] }, severity: "medium" },
  { table: "payments", column: "amount", type: "range", name: "payments.amount between 1 and 100000", params: { min: 1, max: 100000 }, severity: "high" },
  { table: "customers", column: "email", type: "threshold", name: "missing-email share stays under 2%",
    params: { aggregate: "null_pct", operator: "<=", limit: 2 }, severity: "medium" },
];

export function insertDataset(db: DB, name: string, source: string,
  tables: { name: string; rows: Row[] }[]): number {
  const now = new Date().toISOString();
  const ds = db.prepare("INSERT INTO datasets(name, source, created_at) VALUES(?,?,?)").run(name, source, now);
  const datasetId = Number(ds.lastInsertRowid);
  const insTable = db.prepare("INSERT INTO data_tables(dataset_id, name, columns_json, row_count, updated_at) VALUES(?,?,?,?,?)");
  const insRow = db.prepare("INSERT INTO data_rows(table_id, row_json) VALUES(?,?)");
  const tx = db.transaction(() => {
    for (const t of tables) {
      const columns = [...new Set(t.rows.flatMap((r) => Object.keys(r)))];
      const info = insTable.run(datasetId, t.name, JSON.stringify(columns), t.rows.length, now);
      const tableId = Number(info.lastInsertRowid);
      for (const r of t.rows) insRow.run(tableId, JSON.stringify(r));
    }
  });
  tx();
  return datasetId;
}

export function seedIfEmpty(db: DB): boolean {
  const count = (db.prepare("SELECT COUNT(*) c FROM datasets").get() as { c: number }).c;
  if (count > 0) return false;
  const sample = generateSample();
  const datasetId = insertDataset(db, "Retail Operations (sample)", "built-in sample", sample.tables);
  const now = new Date().toISOString();
  const insRule = db.prepare(`INSERT INTO rules(dataset_id, table_name, column_name, type, name, params_json, severity, enabled, created_at)
    VALUES(?,?,?,?,?,?,?,?,?)`);
  for (const r of SAMPLE_RULES) {
    insRule.run(datasetId, r.table, r.column, r.type, r.name, JSON.stringify(r.params), r.severity, 1, now);
  }
  // Seeded 14-day score trend (demo history; labelled as seeded in the UI/README).
  const insScore = db.prepare("INSERT INTO score_history(dataset_id, table_name, score, recorded_at) VALUES(?,?,?,?)");
  const trend = [93.0, 92.4, 91.8, 90.6, 89.9, 89.2, 88.4, 87.9, 88.6, 87.4, 86.8, 86.1, 85.7, 0];
  trend.forEach((score, i) => {
    if (!score) return;
    const d = new Date(); d.setDate(d.getDate() - (trend.length - 1 - i));
    insScore.run(datasetId, null, score, d.toISOString());
  });
  audit(db, "seed", "Sample dataset Retail Operations seeded with 4 tables and 24 rules");
  return true;
}
