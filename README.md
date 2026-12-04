# Garbage Detection System – Urban Waste Mapping Platform
CSE A4 · 5th Semester · Laksh Mehta & Nitish Gorka

Web app for reporting illegal dumping. A citizen uploads a photo and pins the location; the system
**segments the waste (pixel tracing)**, estimates **area (m²), volume, weight and type (Plastic / Organic / C&D)**,
drops a marker on the **city map**, shows a **heatmap**, and suggests the **nearest legal disposal point**.

## Run
Requirements: Node.js 22.5+ and Python 3.9+.

    pip install -r requirements.txt
    npm start                 # http://localhost:3000
    npm run seed              # optional: 8 demo reports so the map/heatmap/dashboard aren't empty
                              # (then type demo@example.com under Dashboard > My reports)

The map uses OpenStreetMap tiles + Leaflet from a CDN, so the browser needs internet.

## Architecture (matches the slides)
| Layer    | Tech |
|----------|------|
| Frontend | HTML5, CSS3, JavaScript, Leaflet.js (+ leaflet.heat) |
| Backend  | Node.js (`server.js`, no npm dependencies) |
| Database | SQLite (`data/reports.db`, via Node's built-in `node:sqlite`) |
| AI       | Python + OpenCV segmentation (`ai/segment.py`); optional SAM |

Workflow: **Upload** -> Node saves the photo and spawns `ai/segment.py` -> **Process** (segment, classify by colour,
compute area/volume/weight) -> **Result** stored in SQLite, marker appears on the map with eco-suggestions.

## Using SAM (optional)
    pip install torch segment-anything
    # download sam_vit_b_01ec64.pth from the Segment Anything repo
    set SAM_CHECKPOINT=path\to\sam_vit_b_01ec64.pth      (Linux/macOS: export ...)
`segment.py` uses SAM automatically when it can load the checkpoint; otherwise it falls back to OpenCV.

## Important notes / limitations
* Default back-end is **classical OpenCV** (clutter map + GrabCut), not a trained network. Waste type comes from
  colour rules, so treat it as a heuristic. It works best on photos where the pile is near the centre.
* Area needs a scale: the form asks for the approximate width of the scene in metres (default 4 m).
  Volume assumes a 25 cm pile height; weight uses typical bulk densities. These are estimates.
* `data/disposal_points.json` holds **sample placeholder** disposal points around Delhi. Replace with real ones.
* `data/` holds uploads, masks and the DB.

## API
POST `/api/reports` (multipart) · GET `/api/reports[?email=]` · GET `/api/stats` · GET `/api/disposal-points`

## Deployment
The project is deployed on [Railway](https://garbage-production-6cef82f1.up.railway.app/)
