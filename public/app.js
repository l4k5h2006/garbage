const $ = (s) => document.querySelector(s);
const esc = (v) => String(v ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const TYPE_COLOR = { Plastic: "#008cff", Organic: "#3cb44b", "C&D": "#a0a0a0", Mixed: "#dc5ac8" };

// ---------------------------------------------------------------- map
const map = L.map("map").setView([28.6139, 77.209], 12);
L.tileLayer("https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png", {
  maxZoom: 19, attribution: "&copy; OpenStreetMap contributors"
}).addTo(map);

const markerLayer = L.layerGroup().addTo(map);
const pointLayer = L.layerGroup().addTo(map);
let heatLayer = null;
let pickMarker = null;
let reports = [];

function setLocation(lat, lng, pan = false) {
  $("#lat").value = lat.toFixed(6);
  $("#lng").value = lng.toFixed(6);
  $("#locText").textContent = `Location set: ${lat.toFixed(5)}, ${lng.toFixed(5)}`;
  if (pickMarker) pickMarker.setLatLng([lat, lng]);
  else pickMarker = L.marker([lat, lng], { draggable: true }).addTo(map)
    .on("dragend", (e) => { const p = e.target.getLatLng(); setLocation(p.lat, p.lng); });
  if (pan) map.setView([lat, lng], 16);
}
map.on("click", (e) => setLocation(e.latlng.lat, e.latlng.lng));
$("#btnGps").addEventListener("click", () => {
  if (!navigator.geolocation) return flash("Geolocation is not supported by this browser.", true);
  flash("Finding your location…");
  navigator.geolocation.getCurrentPosition(
    (p) => { setLocation(p.coords.latitude, p.coords.longitude, true); flash(""); },
    (err) => flash(`Could not get your location (${err.message}). Click the map instead.`, true),
    { enableHighAccuracy: false, timeout: 30000, maximumAge: 60000 });
});

function popupHtml(r) {
  return `<strong>${esc(r.wasteType)} waste</strong><br>${esc(r.address || "")}<br>
    ${r.areaSqm} m² · ~${Math.round(r.weightKg)} kg<br>${esc(r.urgency)}
    ${r.imageUrl ? `<br><img src="${r.imageUrl}" alt="" style="width:160px;margin-top:6px;border-radius:6px">` : ""}`;
}

function drawMap() {
  markerLayer.clearLayers();
  reports.forEach((r) => {
    L.circleMarker([r.lat, r.lng], {
      radius: Math.min(18, 7 + Math.sqrt(r.areaSqm || 1) * 2),
      color: "#fff", weight: 2, fillColor: TYPE_COLOR[r.wasteType] || "#dc5ac8", fillOpacity: 0.85
    }).bindPopup(popupHtml(r)).addTo(markerLayer);
  });
  if (heatLayer) map.removeLayer(heatLayer);
  const maxArea = Math.max(1, ...reports.map((r) => r.areaSqm || 0));
  heatLayer = L.heatLayer(reports.map((r) => [r.lat, r.lng, 0.3 + 0.7 * ((r.areaSqm || 0) / maxArea)]), { radius: 32, blur: 24 });
  if ($("#btnHeat").classList.contains("on")) heatLayer.addTo(map);
}

function setLayer(mode) {
  $("#btnMarkers").classList.toggle("on", mode === "markers");
  $("#btnHeat").classList.toggle("on", mode === "heat");
  if (mode === "markers") { map.addLayer(markerLayer); if (heatLayer) map.removeLayer(heatLayer); }
  else { map.removeLayer(markerLayer); if (heatLayer) heatLayer.addTo(map); }
}
$("#btnMarkers").onclick = () => setLayer("markers");
$("#btnHeat").onclick = () => setLayer("heat");

async function loadPoints() {
  const { points } = await (await fetch("/api/disposal-points")).json();
  const icon = L.divIcon({ className: "", html: '<div style="width:14px;height:14px;background:#1f7a4d;border:2px solid #fff;border-radius:3px;box-shadow:0 0 3px #0006"></div>', iconSize: [14, 14] });
  points.forEach((p) => L.marker([p.lat, p.lng], { icon }).bindPopup(`<strong>${esc(p.name)}</strong><br>${esc(p.note)}`).addTo(pointLayer));
}

// ---------------------------------------------------------------- dashboard
const fmt = (n) => Number(n || 0).toLocaleString();

async function loadStats() {
  const s = await (await fetch("/api/stats")).json();
  $("#mReports").textContent = fmt(s.totalReports);
  $("#mArea").textContent = fmt(s.totalAreaSqm);
  $("#mWeight").textContent = fmt(s.totalWeightKg);
  $("#breakdown").innerHTML = s.byType.map((t) => `<span class="chip">${esc(t.type)}: <b>${t.n}</b></span>`).join("") +
    s.byUrgency.map((t) => `<span class="chip">${esc(t.urgency)}: <b>${t.n}</b></span>`).join("");
}

function renderList(list) {
  $("#list").innerHTML = list.length ? list.map((r) => `
    <article class="rec">
      ${r.imageUrl ? `<img src="${r.imageUrl}" alt="Reported waste" loading="lazy" />` : ""}
      <div>
        <h4>${esc(r.wasteType)} · ${r.areaSqm} m²</h4>
        <p>~${Math.round(r.weightKg)} kg · ${esc(r.urgency)}</p>
        <p>${esc(r.address || `${r.lat.toFixed(4)}, ${r.lng.toFixed(4)}`)}</p>
        <p>${new Date(r.createdAt).toLocaleString()}</p>
      </div>
    </article>`).join("") : '<div class="empty">No reports found.</div>';
}

async function loadReports(email = "") {
  const data = await (await fetch("/api/reports" + (email ? `?email=${encodeURIComponent(email)}` : ""))).json();
  if (!email) {
    reports = data.reports;
    drawMap();
    if (reports.length && !pickMarker) map.fitBounds(reports.map((r) => [r.lat, r.lng]), { padding: [30, 30], maxZoom: 15 });
  }
  renderList(data.reports);
}

$("#filterForm").addEventListener("submit", (e) => { e.preventDefault(); loadReports($("#filterEmail").value.trim()); });
$("#btnAll").onclick = () => { $("#filterEmail").value = ""; loadReports(); };

// ---------------------------------------------------------------- form
function flash(text, error = false) {
  const m = $("#msg"); m.textContent = text; m.classList.toggle("error", error);
}

$("#wasteImage").addEventListener("change", (e) => {
  const f = e.target.files[0], img = $("#preview");
  if (!f) { img.hidden = true; return; }
  img.src = URL.createObjectURL(f); img.hidden = false;
});

function showResult({ report: r, suggestions: s }) {
  $("#result").hidden = false;
  $("#rType").textContent = `${r.wasteType} waste`;
  const u = $("#rUrgency");
  u.textContent = `${r.urgency} urgency · ${r.urgencyScore}/100`;
  u.className = `pill urg ${String(r.urgency).toLowerCase()}`;
  $("#rUrgencyWhy").textContent = "Urgency depends on the waste area, the waste type and the primary problem you chose.";
  $("#rMask").src = r.maskUrl;
  $("#rArea").textContent = `${r.areaSqm} m²`;
  $("#rVol").textContent = `${r.volumeM3} m³`;
  $("#rWeight").textContent = `~${Math.round(r.weightKg)} kg`;
  $("#rRegions").textContent = r.regions;
  const names = { plastic: "Plastic", organic: "Organic", cnd: "C&D", other: "Other" };
  $("#rBars").innerHTML = Object.keys(names).map((k) =>
    `<div class="bar ${k}"><span>${names[k]}</span><b><i style="width:${r.pct[k]}%"></i></b><span>${r.pct[k]}%</span></div>`).join("");
  $("#rAdvice").textContent = s.advice;
  $("#rPoints").innerHTML = s.points.length
    ? s.points.map((p) => `<li><strong>${esc(p.name)}</strong> – ${p.distanceKm} km away (${esc(p.note)})</li>`).join("")
    : "<li>No disposal points configured (edit data/disposal_points.json).</li>";
  $("#rMethod").textContent = `Method: ${r.method}. Area, volume and weight are estimates (flat-ground and 25 cm pile-height assumptions).`;
  $("#result").scrollIntoView({ behavior: "smooth", block: "start" });
}

$("#report").addEventListener("submit", async (e) => {
  e.preventDefault();
  if (!$("#lat").value) return flash("Please set the location (GPS button or click the map).", true);
  const btn = $("#btnSubmit"); btn.disabled = true; btn.textContent = "Analysing…"; flash("");
  try {
    const res = await fetch("/api/reports", { method: "POST", body: new FormData(e.target) });
    const data = await res.json();
    if (!res.ok) throw new Error(data.error || "Submission failed.");
    showResult(data);
    flash("Report saved. A new marker was added to the map.");
    await Promise.all([loadReports(), loadStats()]);
    map.setView([data.report.lat, data.report.lng], 16);
  } catch (err) {
    flash(err.message, true);
  } finally {
    btn.disabled = false; btn.textContent = "Analyse & submit";
  }
});

loadPoints().catch(() => {});
loadReports().catch(() => flash("Could not load reports.", true));
loadStats().catch(() => {});
