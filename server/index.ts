import { openDb } from "./db.js";
import { createApp, schedulerTick } from "./app.js";
const db = openDb();
const app = createApp(db);
const port = Number(process.env.PORT || 4000);
setInterval(() => { try { schedulerTick(db); } catch (e) { console.error("scheduler", e); } }, 30_000);
app.listen(port, () => console.log(`VeriData API + app on http://localhost:${port}`));
