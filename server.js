// Garbage Detection System – Urban Waste Mapping Platform
// Node.js server (no npm dependencies). Uses built-in node:sqlite (Node 22.5+) and
// spawns the Python/OpenCV segmentation script in ./ai/segment.py
const http = require("http");
const fs = require("fs");
const path = require("path");
const crypto = require("crypto");
const { spawn } = require("child_process");
const { DatabaseSync } = require("node:sqlite");

const PORT = process.env.PORT || 3000;
const ROOT = __dirname;
const PUBLIC_DIR = path.join(ROOT, "public");
// DATA_DIR holds the database, uploads and masks. On a host with a persistent volume, point it at the volume.
const DATA_DIR = process.env.DATA_DIR || path.join(ROOT, "data");
const UPLOAD_DIR = path.join(DATA_DIR, "uploads");
const MASK_DIR = path.join(DATA_DIR, "masks");
const POINTS_FILE = path.join(ROOT, "data", "disposal_points.json"); // ships with the code
const SEGMENT_SCRIPT = path.join(ROOT, "ai", "segment.py");

const mimeTypes = {
  ".html": "text/html; charset=utf-8", ".css": "text/css; charset=utf-8",
  ".js": "application/javascript; charset=utf-8", ".json": "application/json; charset=utf-8",
  ".png": "image/png", ".jpg": "image/jpeg", ".jpeg": "image/jpeg",
  ".webp": "image/webp", ".svg": "image/svg+xml", ".ico": "image/x-icon"
};

fs.mkdirSync(UPLOAD_DIR, { recursive: true });
fs.mkdirSync(MASK_DIR, { recursive: true });

// ------------------------------------------------------------------ database
const db = new DatabaseSync(path.join(DATA_DIR, "reports.db"));
db.exec(`
  CREATE TABLE IF NOT EXISTS reports (
    id TEXT PRIMARY KEY,
    created_at TEXT NOT NULL,
    name TEXT, email TEXT, phone TEXT,
    address TEXT, landmark TEXT, notes TEXT, urgency TEXT,
    lat REAL NOT NULL, lng REAL NOT NULL,
    scene_width_m REAL,
    waste_type TEXT, area_sqm REAL, volume_m3 REAL, weight_kg REAL,
    pct_plastic REAL, pct_organic REAL, pct_cnd REAL, pct_other REAL,
    regions INTEGER, method TEXT,
    image TEXT, mask_image TEXT
  );
`);

for (const col of ["primary_problem TEXT", "urgency_score INTEGER"]) {
  try { db.exec(`ALTER TABLE reports ADD COLUMN ${col}`); } catch { /* already exists */ }
}

function toPublic(r) {
  return {
    id: r.id, createdAt: r.created_at, name: r.name, email: r.email, phone: r.phone,
    address: r.address, landmark: r.landmark, notes: r.notes, urgency: r.urgency,
    primaryProblem: r.primary_problem, urgencyScore: r.urgency_score,
    lat: r.lat, lng: r.lng, sceneWidthM: r.scene_width_m,
    wasteType: r.waste_type, areaSqm: r.area_sqm, volumeM3: r.volume_m3, weightKg: r.weight_kg,
    pct: { plastic: r.pct_plastic, organic: r.pct_organic, cnd: r.pct_cnd, other: r.pct_other },
    regions: r.regions, method: r.method,
    imageUrl: r.image ? `/uploads/${r.image}` : "",
    maskUrl: r.mask_image ? `/masks/${r.mask_image}` : ""
  };
}

// ------------------------------------------------------------------ helpers
function sendJson(res, status, payload) {
  const body = JSON.stringify(payload);
  res.writeHead(status, { "Content-Type": "application/json; charset=utf-8", "Content-Length": Buffer.byteLength(body) });
  res.end(body);
}

function safeJoin(base, target) {
  const resolved = path.resolve(base, target);
  if (resolved !== path.resolve(base) && !resolved.startsWith(path.resolve(base) + path.sep)) return null;
  return resolved;
}

function serveFrom(baseDir, relative, res) {
  const resolved = safeJoin(baseDir, relative);
  if (!resolved) { res.writeHead(403); res.end("Forbidden"); return; }
  fs.readFile(resolved, (err, content) => {
    if (err) { res.writeHead(404, { "Content-Type": "text/plain" }); res.end("Not found"); return; }
    res.writeHead(200, { "Content-Type": mimeTypes[path.extname(resolved).toLowerCase()] || "application/octet-stream" });
    res.end(content);
  });
}

function collectBody(req, limit = 15 * 1024 * 1024) {
  return new Promise((resolve, reject) => {
    const chunks = []; let size = 0;
    req.on("data", (c) => {
      size += c.length;
      if (size > limit) { reject(new Error("Upload too large. Keep the image under 15 MB.")); req.destroy(); return; }
      chunks.push(c);
    });
    req.on("end", () => resolve(Buffer.concat(chunks)));
    req.on("error", reject);
  });
}

function parseMultipart(buffer, boundary) {
  const sections = buffer.toString("binary").split(`--${boundary}`).slice(1, -1);
  const fields = {}, files = {};
  for (const section of sections) {
    const trimmed = section.replace(/^\r\n/, "").replace(/\r\n$/, "");
    const sep = trimmed.indexOf("\r\n\r\n");
    if (sep === -1) continue;
    const rawHeaders = trimmed.slice(0, sep), rawBody = trimmed.slice(sep + 4);
    const d = rawHeaders.match(/Content-Disposition: form-data; name="([^"]+)"(?:; filename="([^"]*)")?/i);
    if (!d) continue;
    if (d[2]) files[d[1]] = { filename: path.basename(d[2]), data: Buffer.from(rawBody, "binary") };
    else fields[d[1]] = Buffer.from(rawBody, "binary").toString("utf8");
  }
  return { fields, files };
}

function haversineKm(aLat, aLng, bLat, bLng) {
  const R = 6371, rad = (d) => (d * Math.PI) / 180;
  const dLat = rad(bLat - aLat), dLng = rad(bLng - aLng);
  const x = Math.sin(dLat / 2) ** 2 + Math.cos(rad(aLat)) * Math.cos(rad(bLat)) * Math.sin(dLng / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(x));
}

function loadPoints() {
  try { return JSON.parse(fs.readFileSync(POINTS_FILE, "utf8")); } catch { return []; }
}

const WASTE_KEY = { Plastic: "plastic", Organic: "organic", "C&D": "cnd" };
const ADVICE = {
  plastic: "Mostly plastic: keep it dry and clean, separate PET bottles and bags, and send it to a recycling centre.",
  organic: "Mostly organic: send it to a compost plant or pit. Do not burn it; it will smell and attract pests.",
  cnd: "Mostly construction debris: it needs a C&D processing yard (heavy vehicle). Report to the municipal body for pickup.",
  mixed: "Mixed waste: segregate at source (wet / dry / hazardous) and use the nearest municipal transfer station.",
  general: "Use the nearest municipal transfer station."
};

// Eco-suggestions: nearest legal disposal point(s) matching the AI classification.
function suggest(wasteType, pct, lat, lng) {
  const key = WASTE_KEY[wasteType] || "general";
  const points = loadPoints();
  const near = (cat) => points.filter((p) => p.category === cat)
    .map((p) => ({ ...p, distanceKm: Number(haversineKm(lat, lng, p.lat, p.lng).toFixed(1)) }))
    .sort((a, b) => a.distanceKm - b.distanceKm)[0];
  const out = { advice: ADVICE[WASTE_KEY[wasteType] ? key : "mixed"], points: [] };
  const wanted = key === "general" ? ["general"] : [key, "general"];
  if (wasteType === "Mixed") { // mixed: suggest the top two material streams + general
    const order = Object.entries({ plastic: pct.plastic, organic: pct.organic, cnd: pct.cnd }).sort((a, b) => b[1] - a[1]);
    wanted.length = 0; wanted.push(order[0][0], order[1][0], "general");
  }
  for (const cat of wanted) { const p = near(cat); if (p) out.points.push(p); }
  return out;
}

// ------------------------------------------------------------------ AI call
function runSegmentation(imagePath, outDir, sceneWidth) {
  const candidates = process.env.PYTHON ? [process.env.PYTHON] : process.platform === "win32" ? ["python", "py"] : ["python3", "python"];
  return new Promise((resolve, reject) => {
    const attempt = (i) => {
      if (i >= candidates.length) return reject(new Error("Python not found. Install Python 3 and run: pip install -r requirements.txt"));
      const p = spawn(candidates[i], [SEGMENT_SCRIPT, imagePath, outDir, String(sceneWidth)]);
      let out = "", err = "";
      p.stdout.on("data", (d) => (out += d));
      p.stderr.on("data", (d) => (err += d));
      p.on("error", () => attempt(i + 1));
      p.on("close", (code) => {
        let parsed = null;
        try { parsed = JSON.parse(out.trim().split("\n").pop()); } catch { /* ignore */ }
        if (parsed && !parsed.error) return resolve(parsed);
        const msg = (parsed && parsed.error) || err.split("\n").filter(Boolean).pop() || `segmentation failed (${code})`;
        reject(new Error(/No module named/.test(msg) ? "Missing Python packages. Run: pip install -r requirements.txt" : msg));
      });
    };
    attempt(0);
  });
}

// ------------------------------------------------------------------ routes
const insert = db.prepare(`INSERT INTO reports (id, created_at, name, email, phone, address, landmark, notes, urgency, lat, lng,
  scene_width_m, waste_type, area_sqm, volume_m3, weight_kg, pct_plastic, pct_organic, pct_cnd, pct_other, regions, method, image, mask_image)
  VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`);

const PROBLEM_POINTS = { "Road obstruction": 30, "Drainage block": 28, Smell: 20, Others: 5 };
const TYPE_POINTS = { Organic: 25, "C&D": 15, Mixed: 15, Plastic: 10 };

function computeUrgency(ai, problem) {
  const area = Math.min(30, ai.area_sqm * 4);            // 7.5 m² or more = full 30 points
  const type = TYPE_POINTS[ai.waste_type] ?? 10;          // organic = health risk
  const prob = PROBLEM_POINTS[problem] ?? 5;
  const score = Math.round(((area + type + prob) / 85) * 100);   // 85 = max possible
  const level = score >= 70 ? "Critical" : score >= 50 ? "High" : score >= 30 ? "Medium" : "Low";
  return { score, level };
}

async function handleSubmit(req, res) {
  const m = (req.headers["content-type"] || "").match(/boundary=(?:"([^"]+)"|([^;]+))/i);
  if (!m) return sendJson(res, 400, { error: "Invalid form upload." });
  let imagePath = "", maskDir = "";
  try {
    const { fields, files } = parseMultipart(await collectBody(req), m[1] || m[2]);
    const missing = ["name", "email", "phone", "lat", "lng"].filter((f) => !String(fields[f] || "").trim());
    if (missing.length) return sendJson(res, 400, { error: `Missing required fields: ${missing.join(", ")}` });
    const lat = Number(fields.lat), lng = Number(fields.lng);
    if (!(lat >= -90 && lat <= 90 && lng >= -180 && lng <= 180)) return sendJson(res, 400, { error: "Invalid location." });
    const image = files.wasteImage;
    if (!image || !image.data.length) return sendJson(res, 400, { error: "Please upload a photo of the waste site." });
    const ext = path.extname(image.filename).toLowerCase();
    if (![".jpg", ".jpeg", ".png", ".webp"].includes(ext)) return sendJson(res, 400, { error: "Image must be JPG, PNG or WebP." });

    const id = crypto.randomUUID();
    const stored = `${Date.now()}-${crypto.randomBytes(5).toString("hex")}${ext}`;
    imagePath = path.join(UPLOAD_DIR, stored);
    fs.writeFileSync(imagePath, image.data);

    const sceneWidth = Math.min(30, Math.max(0.5, Number(fields.sceneWidthM) || 4));
    maskDir = path.join(MASK_DIR, id);
    const ai = await runSegmentation(imagePath, maskDir, sceneWidth);
    const maskName = `${id}.png`;
    fs.renameSync(path.join(maskDir, "overlay.png"), path.join(MASK_DIR, maskName));
    fs.rmSync(maskDir, { recursive: true, force: true });

    const urg = computeUrgency(ai, fields.primaryProblem);
    insert.run(id, new Date().toISOString(), fields.name.trim(), fields.email.trim().toLowerCase(), fields.phone.trim(),
      (fields.address || "").trim(), (fields.landmark || "").trim(), (fields.notes || "").trim(), urg.level,
      lat, lng, sceneWidth, ai.waste_type, ai.area_sqm, ai.volume_m3, ai.weight_kg,
      ai.pct.plastic, ai.pct.organic, ai.pct.cnd, ai.pct.other, ai.regions, ai.method, stored, maskName);

    db.prepare("UPDATE reports SET primary_problem = ?, urgency_score = ? WHERE id = ?")
      .run(fields.primaryProblem || "Others", urg.score, id);

    const row = db.prepare("SELECT * FROM reports WHERE id = ?").get(id);
    sendJson(res, 201, { report: toPublic(row), suggestions: suggest(ai.waste_type, ai.pct, lat, lng) });
  } catch (e) {
    if (imagePath) fs.rmSync(imagePath, { force: true });
    if (maskDir) fs.rmSync(maskDir, { recursive: true, force: true });
    sendJson(res, 500, { error: e.message || "Could not process report." });
  }
}

function handleStats(res) {
  const t = db.prepare(`SELECT COUNT(*) n, COALESCE(SUM(area_sqm),0) area, COALESCE(SUM(weight_kg),0) weight FROM reports`).get();
  const byType = db.prepare(`SELECT waste_type type, COUNT(*) n FROM reports GROUP BY waste_type ORDER BY n DESC`).all();
  const byUrgency = db.prepare(`SELECT urgency, COUNT(*) n FROM reports GROUP BY urgency ORDER BY n DESC`).all();
  sendJson(res, 200, { totalReports: t.n, totalAreaSqm: Math.round(t.area * 10) / 10, totalWeightKg: Math.round(t.weight), byType, byUrgency });
}

const server = http.createServer((req, res) => {
  const url = new URL(req.url, `http://${req.headers.host}`);
  const p = decodeURIComponent(url.pathname);

  if (req.method === "POST" && p === "/api/reports") return void handleSubmit(req, res);
  if (req.method !== "GET") return sendJson(res, 405, { error: "Method not allowed." });

  if (p === "/api/reports") {
    const email = (url.searchParams.get("email") || "").trim().toLowerCase();
    const rows = email
      ? db.prepare("SELECT * FROM reports WHERE email = ? ORDER BY created_at DESC").all(email)
      : db.prepare("SELECT * FROM reports ORDER BY created_at DESC LIMIT 500").all();
    return sendJson(res, 200, { reports: rows.map(toPublic) });
  }
  if (p === "/api/stats") return handleStats(res);
  if (p === "/api/disposal-points") return sendJson(res, 200, { points: loadPoints() });
  if (p.startsWith("/uploads/")) return serveFrom(UPLOAD_DIR, p.replace(/^\/uploads\//, ""), res);
  if (p.startsWith("/masks/")) return serveFrom(MASK_DIR, p.replace(/^\/masks\//, ""), res);
  serveFrom(PUBLIC_DIR, p === "/" ? "index.html" : p.replace(/^\/+/, ""), res);
});

server.listen(PORT, () => console.log(`Garbage Detection System running at http://localhost:${PORT}`));

// Optional: set SEED_DEMO=1 to add the demo reports on startup (safe to leave on; it never duplicates).
if (process.env.SEED_DEMO === "1") require("./seed.js");
