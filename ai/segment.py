#!/usr/bin/env python3
"""
Waste segmentation for the Garbage Detection System.

Usage:  python segment.py <image> <output_dir> <scene_width_m>
Prints one JSON object to stdout.

Two back-ends:
  * SAM (Segment Anything)  - used automatically when `segment_anything` + torch are
    installed and the checkpoint given in env SAM_CHECKPOINT exists
    (e.g. sam_vit_b_01ec64.pth). Every SAM mask is classified by colour.
  * OpenCV (default)        - clutter map + GrabCut pixel tracing. Runs anywhere,
    no model download needed.

Either way the output is a pixel mask of the waste, split into
Plastic / Organic / C&D / Other, from which area, volume and weight are estimated.
"""
import json
import os
import sys

import cv2
import numpy as np

MAX_SIDE = 640
CLASSES = ["plastic", "organic", "cnd", "other"]
# loose bulk density (kg per m3) and assumed pile height (m) -> rough weight estimate
DENSITY = {"plastic": 60, "organic": 380, "cnd": 1300, "other": 150}
PILE_HEIGHT_M = 0.25


def load(path):
    img = cv2.imread(path)
    if img is None:
        raise ValueError("Could not read image")
    h, w = img.shape[:2]
    s = MAX_SIDE / max(h, w)
    if s < 1:
        img = cv2.resize(img, (int(w * s), int(h * s)), interpolation=cv2.INTER_AREA)
    return img


# ---------------------------------------------------------------- OpenCV method
def opencv_mask(img):
    h, w = img.shape[:2]
    blur = cv2.GaussianBlur(img, (5, 5), 0)
    lab = cv2.cvtColor(blur, cv2.COLOR_BGR2LAB).astype(np.float32)
    hsv = cv2.cvtColor(blur, cv2.COLOR_BGR2HSV).astype(np.float32)

    # local colour variance (waste = many small, differently coloured objects)
    k = (15, 15)
    var = np.zeros((h, w), np.float32)
    for c in range(3):
        ch = lab[:, :, c]
        m = cv2.blur(ch, k)
        m2 = cv2.blur(ch * ch, k)
        var += np.sqrt(np.maximum(m2 - m * m, 0))
    edges = cv2.Canny(cv2.cvtColor(blur, cv2.COLOR_BGR2GRAY), 50, 140).astype(np.float32)
    density = cv2.blur(edges / 255.0, (21, 21))
    sat = cv2.blur(hsv[:, :, 1] / 255.0, (15, 15))

    def norm(a):
        return (a - a.min()) / (np.ptp(a) + 1e-6)

    clutter = 0.5 * norm(var) + 0.35 * norm(density) + 0.15 * norm(sat)
    # photos of dumps usually centre the pile, low in the frame: down-weight the borders/top
    yy, xx = np.mgrid[0:h, 0:w].astype(np.float32)
    prior = np.exp(-(((xx / w - 0.5) / 0.5) ** 2) - (((yy / h - 0.62) / 0.38) ** 2))
    clutter = clutter * (0.35 + 0.65 * prior)
    clutter8 = (clutter * 255).astype(np.uint8)
    t, _ = cv2.threshold(clutter8, 0, 255, cv2.THRESH_BINARY + cv2.THRESH_OTSU)

    gc = np.full((h, w), cv2.GC_PR_BGD, np.uint8)
    gc[clutter8 > t] = cv2.GC_PR_FGD
    gc[clutter8 > min(255, t * 1.45)] = cv2.GC_FGD
    gc[clutter8 < t * 0.45] = cv2.GC_BGD
    if not (gc == cv2.GC_FGD).any() or not (gc == cv2.GC_BGD).any():
        return np.zeros((h, w), np.uint8)

    bgd = np.zeros((1, 65), np.float64)
    fgd = np.zeros((1, 65), np.float64)
    try:
        cv2.grabCut(img, gc, None, bgd, fgd, 4, cv2.GC_INIT_WITH_MASK)
    except cv2.error:
        return (gc >= cv2.GC_PR_FGD).astype(np.uint8)
    mask = ((gc == cv2.GC_FGD) | (gc == cv2.GC_PR_FGD)).astype(np.uint8)
    return mask


# ---------------------------------------------------------------- optional SAM
def sam_mask(img):
    ckpt = os.environ.get("SAM_CHECKPOINT", "")
    if not ckpt or not os.path.exists(ckpt):
        return None
    try:
        import torch
        from segment_anything import SamAutomaticMaskGenerator, sam_model_registry
    except Exception:
        return None
    kind = os.environ.get("SAM_MODEL", "vit_b")
    sam = sam_model_registry[kind](checkpoint=ckpt)
    sam.to("cuda" if torch.cuda.is_available() else "cpu")
    gen = SamAutomaticMaskGenerator(sam, points_per_side=24, min_mask_region_area=200)
    masks = gen.generate(cv2.cvtColor(img, cv2.COLOR_BGR2RGB))
    # keep segments that look like litter (clutter prior from OpenCV step), union them
    prior = opencv_mask(img)
    out = np.zeros(img.shape[:2], np.uint8)
    for m in masks:
        seg = m["segmentation"]
        if seg.sum() > 0 and prior[seg].mean() > 0.5 and m["area"] < 0.5 * seg.size:
            out[seg] = 1
    return out


# ---------------------------------------------------------------- classification
def classify(img, mask):
    """Per-pixel colour rules -> plastic / organic / C&D / other."""
    hsv = cv2.cvtColor(img, cv2.COLOR_BGR2HSV)
    H, S, V = [hsv[:, :, i].astype(np.int32) for i in range(3)]
    cls = np.full(mask.shape, 3, np.uint8)  # other

    plastic = ((S > 110) & (V > 70)) | ((V > 190) & (S < 45))   # vivid / glossy white bags
    organic = (H >= 5) & (H <= 40) & (S >= 45) & (V < 170) & ~plastic  # brown / rotten / earthy
    organic |= (H > 40) & (H < 90) & (S >= 45) & (V < 120) & ~plastic   # dark green matter
    cnd = (S < 60) & (V >= 70) & (V <= 190) & ~plastic & ~organic        # grey / beige debris

    cls[cnd] = 2
    cls[organic] = 1
    cls[plastic] = 0
    cls[mask == 0] = 255
    return cls


def main():
    path, outdir, scene_w = sys.argv[1], sys.argv[2], float(sys.argv[3])
    os.makedirs(outdir, exist_ok=True)
    img = load(path)
    h, w = img.shape[:2]

    method = "OpenCV (clutter map + GrabCut)"
    mask = None
    try:
        mask = sam_mask(img)
        if mask is not None:
            method = "Segment Anything (SAM) + colour classification"
    except Exception:
        mask = None
    if mask is None:
        mask = opencv_mask(img)

    # clean up: close gaps, drop specks
    kernel = cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (7, 7))
    mask = cv2.morphologyEx(mask, cv2.MORPH_CLOSE, kernel)
    n, labels, stats, _ = cv2.connectedComponentsWithStats(mask, connectivity=8)
    areas = [stats[i, cv2.CC_STAT_AREA] for i in range(1, n)]
    # drop specks and anything much smaller than the main pile
    min_area = max(0.004 * h * w, 0.25 * (max(areas) if areas else 0))
    keep = np.zeros_like(mask)
    regions = 0
    for i in range(1, n):
        if stats[i, cv2.CC_STAT_AREA] >= min_area:
            keep[labels == i] = 1
            regions += 1
    mask = keep

    cls = classify(img, mask)
    waste_px = int(mask.sum())
    area_fraction = waste_px / float(h * w)
    counts = {c: int((cls == i).sum()) for i, c in enumerate(CLASSES)}
    pct = {c: (counts[c] / waste_px if waste_px else 0.0) for c in CLASSES}

    scene_area = scene_w * (scene_w * h / w)          # m2 visible in photo (flat-ground assumption)
    area_m2 = area_fraction * scene_area
    volume_m3 = area_m2 * PILE_HEIGHT_M
    weight = volume_m3 * sum(pct[c] * DENSITY[c] for c in CLASSES)

    main_types = [c for c in ("plastic", "organic", "cnd") if pct[c] > 0]
    dominant = max(main_types, key=lambda c: pct[c]) if main_types and waste_px else "other"
    top2 = sorted(pct.items(), key=lambda kv: -kv[1])[:2]
    label = {"plastic": "Plastic", "organic": "Organic", "cnd": "C&D", "other": "Mixed / Other"}
    waste_type = "Mixed" if (waste_px and top2[0][1] < 0.45) else label[dominant]

    # overlay: coloured mask + outline
    colors = {0: (255, 140, 0), 1: (60, 180, 75), 2: (160, 160, 160), 3: (200, 90, 220)}  # BGR
    overlay = img.copy()
    for k, col in colors.items():
        overlay[cls == k] = col
    out = cv2.addWeighted(img, 0.55, overlay, 0.45, 0)
    cnts, _ = cv2.findContours(mask, cv2.RETR_EXTERNAL, cv2.CHAIN_APPROX_SIMPLE)
    cv2.drawContours(out, cnts, -1, (0, 0, 255), 2)
    cv2.imwrite(os.path.join(outdir, "overlay.png"), out)

    print(json.dumps({
        "method": method,
        "waste_type": waste_type,
        "area_fraction": round(area_fraction, 4),
        "area_sqm": round(area_m2, 2),
        "volume_m3": round(volume_m3, 2),
        "weight_kg": round(weight, 1),
        "regions": regions,
        "pct": {c: round(pct[c] * 100, 1) for c in CLASSES},
        "image_size": [w, h],
    }))


if __name__ == "__main__":
    try:
        main()
    except Exception as e:  # report cleanly to Node
        print(json.dumps({"error": str(e)}))
        sys.exit(1)
