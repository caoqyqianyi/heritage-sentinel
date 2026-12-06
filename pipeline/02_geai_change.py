#!/usr/bin/env python3
"""
02_geai_change.py
=================
The GeoAI layer, run on the co-registered Sentinel-2 cubes from step 01.

What it does, and why in this order:

  1. Spectral indices       NDVI (vegetation), MNDWI (water), NDBI (built surface).
  2. Water segmentation     MNDWI + Otsu threshold, guarded by a NIR brightness cap,
                            then morphological opening/closing and component pruning.
                            Otsu is re-estimated per scene, so the mask adapts to
                            season, haze and sun angle instead of a fixed global cut.
  3. Change classification  4-D feature stack per pixel
                            [NDVI_pre, NDVI_post, MNDWI_during, dNDVI]
                            clustered with KMeans (k=4); clusters are then *named*
                            from their own centroids (inundated / vegetation stress /
                            recovering / stable) instead of being assumed in advance.
  4. Exposure accounting    water and change shares inside the 1.5 km site core and
                            inside the full ~13 km window, so a local reading can be
                            compared with its regional context.

These are spectral proxies for surface water and vegetation condition. They are
not structural-damage assessments: 10 m pixels cannot see a cracked wall. See
docs/METHOD.md.

Outputs
    web/data/sites/<id>.json                 per-site statistics + change classes
    web/data/imagery/<id>_<epoch>.jpg        true colour, 1024 px
    web/data/imagery/<id>_<epoch>_mask.png   water mask overlay (RGBA)
    web/data/imagery/<id>_change.png         change classes overlay (RGBA)
    web/data/imagery/<id>_thumb.jpg          320 px tile
    data/processed/<id>.npz                  masks, for step 04
"""

from __future__ import annotations

import json
from pathlib import Path

import numpy as np
from PIL import Image, ImageFilter
from scipy import ndimage
from sklearn.cluster import KMeans

ROOT = Path(__file__).resolve().parents[1]
RAW = ROOT / "data" / "raw" / "imagery"
PROC = ROOT / "data" / "processed"
WEB_DATA = ROOT / "web" / "data"
WEB_IMG = WEB_DATA / "imagery"
WEB_SITES = WEB_DATA / "sites"
RES = 10.0
CORE_RADIUS_M = 1500

WATER_RGB = (74, 156, 206)
GAIN_RGB = (86, 198, 210)
LOSS_RGB = (226, 150, 96)
RESID_RGB = (52, 118, 176)


# --------------------------------------------------------------------------- utils
def stretch_limits(cubes: dict, lo=1.5, hi=99.0):
    """One shared mapping for every channel and every epoch of a site.

    Stretching each pass — or each channel — independently is the classic way to
    end up with a pastel, magenta-cast scene that cannot be compared with its
    neighbour. Per-channel ranges differ (blue is narrow, red is wide), so
    normalising them separately destroys the colour balance. A single range taken
    across the whole stack keeps the three epochs on the same footing and keeps
    bare ground looking like bare ground.
    """
    stack = np.concatenate([c[[2, 1, 0]].transpose(1, 2, 0).reshape(-1, 3) for c in cubes.values()])
    stack = stack[np.isfinite(stack).all(axis=1)]
    a, b = np.percentile(stack, [lo, hi])
    return (float(a), float(b))


def stretch(rgb: np.ndarray, limits, gamma=0.95, saturation=1.04) -> np.ndarray:
    a, b = limits
    out = np.clip((np.nan_to_num(rgb, nan=a) - a) / max(b - a, 1e-6), 0, 1) ** gamma
    mean = out.mean(axis=2, keepdims=True)
    out = np.clip(mean + (out - mean) * saturation, 0, 1)
    return (out * 255).astype("uint8")


def otsu(values: np.ndarray, bins: int = 128) -> float:
    """Otsu threshold, computed on the histogram of valid pixels only.

    Between-class variance in its unnormalised form: with W the cumulative weight,
    M the cumulative sum and T the total weight, the objective is
    (M_total * W - M_k * T)^2 / (W * (T - W)). Getting this wrong is silent — it
    returns the last bin and quietly reports zero water — so the arithmetic is
    written out rather than borrowed.
    """
    v = values[np.isfinite(values)]
    if v.size < 1000:
        return 0.0
    hist, edges = np.histogram(v, bins=bins)
    centres = (edges[:-1] + edges[1:]) / 2
    w = hist.astype("float64")
    total = w.sum()
    cum_w = np.cumsum(w)
    cum_m = np.cumsum(w * centres)
    m_total = cum_m[-1]
    denom = cum_w * (total - cum_w)
    between = np.where(denom > 0, (m_total * cum_w - cum_m * total) ** 2 / np.maximum(denom, 1e-9), -1.0)
    return float(centres[int(np.argmax(between))])


def indices(cube: np.ndarray) -> dict:
    """Spectral indices, with a validity mask carried alongside.

    Bands arrive as blue, green, red, nir, swir16, swir22 in surface reflectance.
    """
    eps = 1e-6
    blue, green, red, nir, swir1, swir2 = cube
    valid = np.isfinite(cube).all(axis=0)

    def norm(a, b):
        return (a - b) / (a + b + eps)

    return {
        "valid": valid,
        "ndvi": norm(nir, red),
        "mndwi": norm(green, swir1),
        "ndbi": norm(swir1, nir),
        "ndwi": norm(green, nir),
    }


def clean_mask(mask: np.ndarray, size: int = 3) -> np.ndarray:
    """Open then close: drop single-pixel speckle, then fill pin-holes."""
    m = ndimage.binary_opening(mask, structure=np.ones((size, size)))
    return ndimage.binary_closing(m, structure=np.ones((size, size)))


def rgba_layer(mask: np.ndarray, colour: tuple) -> Image.Image:
    """A single-colour RGBA overlay; the page blends it over the imagery."""
    ch = np.zeros((*mask.shape, 4), dtype="uint8")
    ch[..., 0], ch[..., 1], ch[..., 2] = colour
    ch[..., 3] = np.where(mask, 205, 0).astype("uint8")
    return Image.fromarray(ch, mode="RGBA")


def block_reduce(a: np.ndarray, factor: int) -> np.ndarray:
    """Average over factor x factor blocks, ignoring fill, keeping channels last."""
    squeeze = a.ndim == 2
    if squeeze:
        a = a[..., None]
    h, w = a.shape[0] // factor * factor, a.shape[1] // factor * factor
    a = a[:h, :w]
    a = a.reshape(h // factor, factor, w // factor, factor, -1)
    out = np.nanmean(a, axis=(1, 3))
    return out[..., 0] if squeeze else out


def water_mask(ix: dict, cube: np.ndarray):
    mndwi = ix["mndwi"]
    thr = otsu(mndwi[ix["valid"]]) if ix["valid"].any() else 0.0
    thr = max(thr, -0.08)                     # a real water surface is never very negative
    nir = np.nan_to_num(cube[3], nan=1.0)
    return clean_mask((mndwi > thr) & (nir < 0.30) & ix["valid"]), thr


# ------------------------------------------------------------------------- worker
def process_site(site_id: str, meta: dict, scene_meta: dict):
    print(f"[{site_id}]")
    cubes, idxs, masks, epochs = {}, {}, {}, []
    for ep in ("pre", "during", "post"):
        if ep not in scene_meta:
            continue
        cubes[ep] = np.load(RAW / site_id / f"{ep}.npz")["cube"].astype("float32")

    # A Sentinel-2 swath is not a neat rectangle: a pass can clip a corner of the
    # window. Rather than cropping until something breaks, trim only borders that
    # hold nothing at all and normalise every statistic by valid pixels, so a
    # clipped edge costs precision instead of inventing land cover.
    stack = np.stack([cubes[e] for e in cubes])
    shared = np.isfinite(stack).all(axis=0).all(axis=0)
    r0, r1, c0, c1 = 0, shared.shape[0], 0, shared.shape[1]
    while r1 - r0 > 64 and shared[r0, c0:c1].mean() < 0.01:
        r0 += 1
    while r1 - r0 > 64 and shared[r1 - 1, c0:c1].mean() < 0.01:
        r1 -= 1
    while c1 - c0 > 64 and shared[r0:r1, c0].mean() < 0.01:
        c0 += 1
    while c1 - c0 > 64 and shared[r0:r1, c1 - 1].mean() < 0.01:
        c1 -= 1
    bbox = scene_meta[list(cubes)[0]]["bbox"]
    ny, nx = shared.shape
    dx = (bbox[2] - bbox[0]) / nx
    dy = (bbox[3] - bbox[1]) / ny
    analysis_bbox = [round(bbox[0] + c0 * dx, 5), round(bbox[1] + (ny - r1) * dy, 5),
                     round(bbox[0] + c1 * dx, 5), round(bbox[1] + (ny - r0) * dy, 5)]
    if (r1 - r0) * (c1 - c0) < 0.85 * ny * nx:
        print(f"   ! window cropped to {(r1-r0)*(c1-c0)/(ny*nx):.0%} of the frame")

    for ep in list(cubes):
        cubes[ep] = cubes[ep][:, r0:r1, c0:c1]
        cube = cubes[ep]
        ix = indices(cube)
        m, thr = water_mask(ix, cube)
        idxs[ep], masks[ep] = ix, m
        epochs.append({
            "key": ep,
            "scene": scene_meta[ep]["scene_id"],
            "date": scene_meta[ep]["datetime"][:10],
            "cloud_pct": scene_meta[ep]["cloud_cover"],
            "water_km2": round(float(m.sum()) * RES * RES / 1e6, 2),
            "water_pct": round(100 * float(m.sum()) / max(float(ix["valid"].sum()), 1), 2),
            "ndvi_mean": round(float(np.nanmean(ix["ndvi"][ix["valid"]])), 3),
            "valid_pct": round(100 * float(ix["valid"].mean()), 1),
            "mndwi_threshold": round(thr, 3),
        })

    h, w = masks["pre"].shape
    yy, xx = np.ogrid[:h, :w]
    core = (yy - h // 2) ** 2 + (xx - w // 2) ** 2 <= (CORE_RADIUS_M / RES) ** 2
    core_px = float(core.sum())
    for e in epochs:
        ok_core = core & idxs[e["key"]]["valid"]
        e["core_water_pct"] = round(
            100 * float(masks[e["key"]][ok_core].sum()) / max(float(ok_core.sum()), 1), 2)

    pre_w, dur_w, post_w = masks["pre"], masks["during"], masks["post"]
    # only pixels valid in every pass can carry a before/after statement
    common = shared[r0:r1, c0:c1]
    gain = dur_w & ~pre_w & common     # water where the pre-event scene was dry
    loss = pre_w & ~dur_w & common     # water that drained or evaporated
    resid = post_w & ~pre_w & common   # still inundated a month later

    feats = np.stack([
        idxs["pre"]["ndvi"], idxs["post"]["ndvi"], idxs["during"]["mndwi"],
        idxs["post"]["ndvi"] - idxs["pre"]["ndvi"],
    ], axis=-1)
    small = block_reduce(feats, 8)
    flat = small.reshape(-1, 4)
    ok = np.isfinite(flat).all(axis=1)
    flat_ok = flat[ok]
    rng = np.random.default_rng(7)
    sample = flat_ok[rng.choice(len(flat_ok), size=min(30000, len(flat_ok)), replace=False)]
    mu, sd = sample.mean(0), sample.std(0) + 1e-6
    km = KMeans(n_clusters=4, n_init=10, random_state=7).fit((sample - mu) / sd)
    labels = np.full(len(flat), -1, dtype="int16")
    labels[ok] = km.predict((flat_ok - mu) / sd)
    cen = km.cluster_centers_ * sd + mu

    water_i = int(np.argmax(cen[:, 2]))
    rest = [i for i in range(4) if i != water_i]
    stress_i = min(rest, key=lambda i: cen[i][3])
    names = {i: "stable surface" for i in range(4)}
    names[water_i] = "inundated"
    names[stress_i] = "vegetation stress"
    for i in rest:
        if i != stress_i and cen[i][3] > 0.02:
            names[i] = "recovering"

    lab_img = labels.reshape(small.shape[:2])
    total_lab = max(1, int((lab_img >= 0).sum()))
    classes = [{
        "id": i,
        "label": names[i],
        "share_pct": round(100 * float((lab_img == i).sum()) / total_lab, 1),
        "ndvi_pre": round(float(cen[i][0]), 3),
        "ndvi_post": round(float(cen[i][1]), 3),
        "mndwi": round(float(cen[i][2]), 3),
    } for i in range(4)]

    px_km2 = RES * RES / 1e6
    change = {
        "water_gain_km2": round(float(gain.sum()) * px_km2, 2),
        "water_loss_km2": round(float(loss.sum()) * px_km2, 2),
        "residual_water_km2": round(float(resid.sum()) * px_km2, 2),
        "core_gain_km2": round(float((gain & core).sum()) * px_km2, 3),
        "core_water_change_pct": round(
            float(epochs[1]["core_water_pct"]) - float(epochs[0]["core_water_pct"]), 1),
        "changed_surface_pct": round(100 * float((gain | loss).sum()) / max(float(common.sum()), 1), 2),
        "shared_valid_pct": round(100 * float(common.mean()), 1),
        "core_km2": round(core_px * px_km2, 2),
        "classes": classes,
    }

    WEB_IMG.mkdir(parents=True, exist_ok=True)
    limits = stretch_limits(cubes)
    for ep in cubes:
        rgb = cubes[ep][[2, 1, 0]].transpose(1, 2, 0)
        img = Image.fromarray(stretch(rgb, limits)).resize((1024, 1024), Image.LANCZOS)
        img.save(WEB_IMG / f"{site_id}_{ep}.jpg", quality=84, optimize=True, progressive=True)
        if ep == "post":
            img.resize((320, 320), Image.LANCZOS).save(
                WEB_IMG / f"{site_id}_thumb.jpg", quality=82, optimize=True)
        m = block_reduce(masks[ep].astype("float32"), max(1, masks[ep].shape[1] // 1024))
        rgba_layer(m > 0.5, WATER_RGB).resize((1024, 1024), Image.BILINEAR).save(
            WEB_IMG / f"{site_id}_{ep}_mask.png", optimize=True)

    ch = np.zeros((*gain.shape, 4), dtype="uint8")
    ch[gain] = (*GAIN_RGB, 200)
    ch[loss] = (*LOSS_RGB, 170)
    ch[resid] = (*RESID_RGB, 210)
    (Image.fromarray(ch).resize((1024, 1024), Image.NEAREST)
     .filter(ImageFilter.GaussianBlur(0.5))
     .save(WEB_IMG / f"{site_id}_change.png", optimize=True))

    PROC.mkdir(parents=True, exist_ok=True)
    np.savez_compressed(PROC / f"{site_id}.npz", bbox=np.array(analysis_bbox),
                        water_pre=masks["pre"], water_during=masks["during"],
                        water_post=masks["post"], gain=gain, loss=loss, resid=resid,
                        core=core, labels=lab_img)

    WEB_SITES.mkdir(parents=True, exist_ok=True)
    (WEB_SITES / f"{site_id}.json").write_text(json.dumps({
        "id": site_id, **meta,
        "epochs": epochs,
        "change": change,
        "scenes": {ep: scene_meta[ep]["scene_id"] for ep in scene_meta},
        "analysis_bbox": analysis_bbox,
        "resolution_m": RES,
    }, indent=2))
    print(f"   water %: {[e['water_pct'] for e in epochs]}  gain {change['water_gain_km2']} km²  "
          f"core {change['core_water_change_pct']:+.1f} pp")


def main(targets=None):
    manifest = json.loads((RAW / "manifest.json").read_text())
    for site_id, entry in manifest.items():
        if targets and site_id not in targets:
            continue
        process_site(site_id, entry["meta"], entry["epochs"])


if __name__ == "__main__":
    import sys
    main(set(sys.argv[1:]))