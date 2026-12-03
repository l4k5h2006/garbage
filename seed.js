// Inserts a few clearly-labelled DEMO reports so the map / heatmap / dashboard have data.
// Run: npm run seed   (safe to run repeatedly; it only adds rows whose id starts with "demo-")
const path = require("path");
const { DatabaseSync } = require("node:sqlite");
const db = new DatabaseSync(path.join(process.env.DATA_DIR || path.join(__dirname, "data"), "reports.db"));
db.exec(`CREATE TABLE IF NOT EXISTS reports (id TEXT PRIMARY KEY, created_at TEXT NOT NULL, name TEXT, email TEXT, phone TEXT,
 address TEXT, landmark TEXT, notes TEXT, urgency TEXT, lat REAL NOT NULL, lng REAL NOT NULL, scene_width_m REAL, waste_type TEXT,
 area_sqm REAL, volume_m3 REAL, weight_kg REAL, pct_plastic REAL, pct_organic REAL, pct_cnd REAL, pct_other REAL, regions INTEGER,
 method TEXT, image TEXT, mask_image TEXT);`);

const demo = [
  ["Demo – Market lane", 28.6139, 77.2090, "Mixed", 3.1, 410, 37, 5, 40, 18, "High"],
  ["Demo – Near market", 28.6155, 77.2125, "Plastic", 1.8, 90, 72, 8, 6, 14, "Medium"],
  ["Demo – Drain side", 28.6101, 77.2052, "Organic", 2.4, 560, 10, 70, 4, 16, "Critical"],
  ["Demo – Highway edge", 28.6502, 77.2300, "C&D", 6.5, 2100, 5, 4, 82, 9, "High"],
  ["Demo – Park gate", 28.6290, 77.2780, "Plastic", 1.2, 60, 65, 12, 8, 15, "Low"],
  ["Demo – Colony corner", 28.5355, 77.2100, "Organic", 2.0, 430, 12, 66, 6, 16, "Critical"],
  ["Demo – Old bridge", 28.5700, 77.3200, "Mixed", 4.2, 700, 30, 22, 35, 13, "Medium"],
  ["Demo – School road", 28.6178, 77.2101, "Mixed", 2.7, 380, 33, 20, 30, 17, "Low"]
];
const ins = db.prepare(`INSERT OR IGNORE INTO reports (id, created_at, name, email, phone, address, landmark, notes, urgency, lat, lng,
 scene_width_m, waste_type, area_sqm, volume_m3, weight_kg, pct_plastic, pct_organic, pct_cnd, pct_other, regions, method, image, mask_image)
 VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`);
demo.forEach((d, i) => {
  ins.run(`demo-${i + 1}`, new Date(Date.now() - i * 86400000).toISOString(), d[0], "demo@example.com", "0000000000",
    d[0], "", "Seeded demo data", d[10], d[1], d[2], 4, d[3], d[4], +(d[4] * 0.25).toFixed(2), d[5], d[6], d[7], d[8], d[9], 1, "Demo data", "", "");
});
console.log("Seeded demo reports. Use demo@example.com in 'My reports' to see them.");
