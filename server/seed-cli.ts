import { openDb } from "./db.js";
import { seedIfEmpty } from "./seed.js";
import { runChecks } from "./service.js";
const db = openDb();
const seeded = seedIfEmpty(db);
const first = db.prepare("SELECT id FROM datasets ORDER BY id LIMIT 1").get() as any;
const summary = runChecks(db, first.id, "seed-cli");
console.log(seeded ? "Seeded sample dataset." : "Dataset already existed.");
console.log(JSON.stringify(summary, null, 2));
