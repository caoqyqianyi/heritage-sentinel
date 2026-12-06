#!/usr/bin/env python3
"""
01_fetch_sentinel.py
====================
Acquire Copernicus Sentinel-2 L2A surface-reflectance windows for every
heritage site / epoch declared in config/sites.json.

Data route (no credentials, no account):
    STAC API  -> https://earth-search.aws.element84.com/v1   (collection: sentinel-2-l2a)
    COG pixels-> s3://sentinel-cogs  (public, read over HTTPS by rasterio)

Every band is warped onto one fixed grid per site (10 m, EPSG:4326), so the three
epochs and all six bands are pixel-aligned by construction and nodata can be
carried as NaN instead of silently becoming "water".

Scene choice: lowest cloud cover, but only among scenes that actually cover the
window (Sentinel-2 tiles are partially filled; a low-cloud scene whose swath ends
2 km away is useless). Coverage is probed on a coarse grid before the real read.

Outputs
    data/raw/imagery/<site>/<epoch>.npz      float32 reflectance, 0-1, NaN = nodata
    data/raw/imagery/<site>/<epoch>.json     provenance (scene id, datetime, cloud)
    data/raw/imagery/manifest.json           everything the later steps need

Usage
    python pipeline/01_fetch_sentinel.py                # all sites
    python pipeline/01_fetch_sentinel.py djenne
"""

from __future__ import annotations

import json
import math
import sys
import time
import urllib.error
import urllib.request
from pathlib import Path

import numpy as np
import rasterio
from rasterio.transform import Affine
from rasterio.warp import Resampling, reproject, transform_bounds
from rasterio.windows import from_bounds

ROOT = Path(__file__).resolve().parents[1]
CONFIG = ROOT / "config" / "sites.json"
OUT = ROOT / "data" / "raw" / "imagery"
STAC = "https://earth-search.aws.element84.com/v1/search"

BANDS = ("blue", "green", "red", "nir", "swir16", "swir22")
TARGET_RES = 10.0


def stac_search(bbox, dt_range, max_cloud, limit=40):
    body = {
        "collections": ["sentinel-2-l2a"],
        "bbox": bbox,
        "datetime": f"{dt_range[0]}/{dt_range[1]}",
        "limit": limit,
        "query": {"eo:cloud_cover": {"lt": max_cloud}},
    }
    req = urllib.request.Request(
        STAC,
        data=json.dumps(body).encode(),
        headers={"Content-Type": "application/json", "User-Agent": "heritage-sentinel/1.0"},
    )
    for attempt in range(4):
        try:
            with urllib.request.urlopen(req, timeout=60) as r:
                return json.load(r).get("features", [])
        except (urllib.error.URLError, TimeoutError) as exc:
            if attempt == 3:
                raise
            print(f"    stac retry ({exc})")
            time.sleep(2 + 2 * attempt)


def target_grid(bbox, res=TARGET_RES):
    """One lon/lat grid shared by every band and every epoch of a site."""
    left, bottom, right, top = bbox
    mid_lat = (bottom + top) / 2
    width_m = (right - left) * 111_320 * math.cos(math.radians(mid_lat))
    height_m = (top - bottom) * 110_574
    nx = max(256, int(round(width_m / res)))
    ny = max(256, int(round(height_m / res)))
    transform = Affine((right - left) / nx, 0, left, 0, -(top - bottom) / ny, top)
    return transform, (ny, nx)


def read_window(href, bbox, transform, shape, margin=0.02, scale=1):
    """Warp one band into the shared grid; nodata and out-of-tile areas become NaN.

    `scale` coarsens the source read for the cheap coverage probe (scale=6 -> 60 m).
    """
    with rasterio.open(href) as src:
        l, b, r, t = transform_bounds(
            "EPSG:4326", src.crs,
            bbox[0] - margin, bbox[1] - margin, bbox[2] + margin, bbox[3] + margin,
        )
        win = from_bounds(l, b, r, t, src.transform).round_offsets().round_lengths()
        out_shape = (max(2, int(win.height / scale)), max(2, int(win.width / scale)))
        arr = src.read(1, window=win, boundless=True, fill_value=0,
                       out_shape=out_shape).astype("float32")
        win_transform = src.window_transform(win) * Affine.scale(
            win.width / out_shape[1], win.height / out_shape[0])
        dst = np.full(shape, np.nan, dtype="float32")
        reproject(
            source=arr, destination=dst,
            src_transform=win_transform, src_crs=src.crs,
            dst_transform=transform, dst_crs="EPSG:4326",
            resampling=Resampling.bilinear,
            src_nodata=0, dst_nodata=np.nan,
        )
        return dst


def tile_of(feature) -> str:
    """MGRS tile of a scene, e.g. '17LQL'. Passes from the same tile overlap fully."""
    return feature["properties"].get("grid:code", "").replace("MGRS-", "")


def fetch_epoch(site, epoch, dlon, dlat, max_cloud, prefer_tile=None):
    lon, lat = site["lon"], site["lat"]
    bbox = [lon - dlon, lat - dlat, lon + dlon, lat + dlat]
    feats = stac_search(bbox, site["epochs"][epoch], max_cloud)
    if not feats:
        print(f"    !! no scene for {site['id']}/{epoch}")
        return None

    feats.sort(key=lambda f: (round(f["properties"]["eo:cloud_cover"], 3), f["id"]))
    if prefer_tile:
        same = [f for f in feats if tile_of(f) == prefer_tile]
        if same:
            feats = same
    transform, shape = target_grid(bbox)
    coarse_t, coarse_shape = target_grid(bbox, res=TARGET_RES * 10)

    # Rank candidates by what the window actually sees, not by the scene-wide
    # cloud figure: a granule can be 50% cloudy overall and perfectly clear over
    # a 13 km desert coast. Coverage first, then clear-sky share inside the
    # window, read from the 20 m scene-classification band.
    scored = []
    for cand in feats[:12]:
        probe = read_window(cand["assets"]["red"]["href"], bbox, coarse_t, coarse_shape, scale=6)
        cov = float(np.isfinite(probe).mean())
        if cov < 0.90:
            continue
        clear = 1.0
        if "scl" in cand["assets"]:
            scl = read_window(cand["assets"]["scl"]["href"], bbox, coarse_t, coarse_shape, scale=6)
            ok = np.isfinite(scl)
            # 4 vegetation, 5 bare, 6 water, 7 unclassified, 11 snow
            clear_px = np.isin(np.round(scl), [4, 5, 6, 7, 11]) & ok
            if ok.mean() > 0.5:
                clear = float(clear_px.sum() / ok.sum())
        scored.append((clear, cov, cand))

    if not scored:
        print(f"    !! no scene covering the window for {site['id']}/{epoch}")
        return None

    scored.sort(key=lambda t: (-t[0], -t[1], t[2]["properties"]["eo:cloud_cover"]))
    clear, best_cov, best = scored[0]
    if best_cov < 0.92:
        print(f"    !  best coverage {best_cov:.0%} for {site['id']}/{epoch}")
    if clear < 0.90:
        print(f"    !  window clear-sky {clear:.0%} for {site['id']}/{epoch}")

    assets = best["assets"]
    stack = [read_window(assets[b]["href"], bbox, transform, shape) for b in BANDS]
    cube = np.clip(np.stack(stack) / 10000.0, 0.0, 1.2)
    return cube, best, bbox, clear


def main(targets):
    cfg = json.loads(CONFIG.read_text())
    dlon, dlat = cfg["window"]["dlon"], cfg["window"]["dlat"]
    mpath = OUT / "manifest.json"
    manifest = json.loads(mpath.read_text()) if mpath.exists() else {}
    for site in cfg["sites"]:
        if targets and site["id"] not in targets:
            continue
        sdir = OUT / site["id"]
        sdir.mkdir(parents=True, exist_ok=True)
        manifest[site["id"]] = {
            "meta": {k: site[k] for k in ("name", "country", "lon", "lat", "hazard",
                                          "hazard_class", "event", "inscribed", "criteria")},
            "epochs": {},
        }
        # the event pass is the anchor: it must actually cover the site, and the
        # other two epochs then follow it onto the same MGRS tile
        prefer = site.get("tile")     # optional: pin the whole series to one MGRS tile
        for epoch in ("during", "pre", "post"):
            print(f"[{site['id']}] {epoch} …", flush=True)
            got = fetch_epoch(site, epoch, dlon, dlat, site.get("max_cloud", 30), prefer)
            if got is None:
                continue
            cube, scene, bbox, clear = got
            valid_pct = 100 * float(np.isfinite(cube).mean())
            if site.get("tile") is None and prefer is None and valid_pct >= 90:
                prefer = tile_of(scene)           # keep later epochs on this tile
            np.savez_compressed(sdir / f"{epoch}.npz", cube=cube)
            prov = {
                "scene_id": scene["id"],
                "datetime": scene["properties"]["datetime"],
                "cloud_cover": round(scene["properties"]["eo:cloud_cover"], 3),
                "epsg": scene["properties"].get("proj:epsg"),
                "bbox": bbox,
                "shape": list(cube.shape),
                "bands": list(BANDS),
                "collection": "sentinel-2-l2a",
                "valid_pct": round(valid_pct, 1),
                "clear_pct": round(100 * clear, 1),
                "mgrs_tile": tile_of(scene),
            }
            (sdir / f"{epoch}.json").write_text(json.dumps(prov, indent=2))
            manifest[site["id"]]["epochs"][epoch] = prov
            print(f"    {scene['id']}  {prov['datetime'][:10]}  cloud={prov['cloud_cover']}%  "
                  f"valid={prov['valid_pct']}%  {cube.shape}")
    (OUT / "manifest.json").write_text(json.dumps(manifest, indent=2))
    print(f"\nmanifest -> {OUT / 'manifest.json'}")


if __name__ == "__main__":
    main(set(sys.argv[1:]))