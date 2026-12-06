#!/usr/bin/env python3
"""
04_build_scene.py
=================
Turn measured data into the payload the 3D viewer (and the Blender exporter) needs.

For each site:
  * terrain     Copernicus DEM GLO-30 sampled on a 128 x 128 grid over the same
                window as the imagery, stored as integer metres.
  * water level  the median DEM elevation of pixels classified as water, per epoch.
                This is an estimate of the water *surface* height, which is what the
                3D scene has to place the water plane at. On a 30 m DEM next to a
                river it is good to roughly +-1 m; it is not a gauge reading.
  * relief      min/max of the window, so the viewer can pick a vertical exaggeration
                that keeps flat floodplains readable.

Outputs
    web/data/terrain/<id>.json
    data/processed/scene_<id>.npz   (terrain grid + water levels, for Blender)
"""

from __future__ import annotations

import json
import math
from pathlib import Path

import numpy as np
import rasterio
from scipy import ndimage
from rasterio.transform import Affine
from rasterio.warp import Resampling, reproject, transform_bounds
from rasterio.windows import from_bounds

ROOT = Path(__file__).resolve().parents[1]
RAW = ROOT / "data" / "raw" / "imagery"
PROC = ROOT / "data" / "processed"
OUT = ROOT / "web" / "data" / "terrain"
GRID = 160
HI = 480


def read_dem(bbox, n=GRID):
    left, bottom, right, top = bbox
    mid_lat = (bottom + top) / 2
    transform = Affine((right - left) / n, 0, left, 0, -(top - bottom) / n, top)
    dst = np.full((n, n), np.nan, dtype="float32")
    # Copernicus DEM tiles are 1 degree; a site window can straddle two tiles
    for lon0 in range(math.floor(left), math.floor(right) + 1):
        for lat0 in range(math.floor(bottom), math.floor(top) + 1):
            ns = "N" if lat0 >= 0 else "S"
            ew = "E" if lon0 >= 0 else "W"
            name = f"Copernicus_DSM_COG_10_{ns}{abs(lat0):02d}_00_{ew}{abs(lon0):03d}_00_DEM"
            href = f"https://copernicus-dem-30m.s3.amazonaws.com/{name}/{name}.tif"
            try:
                with rasterio.open(href) as src:
                    l, b, r, t = transform_bounds("EPSG:4326", src.crs,
                                                  left - 0.01, bottom - 0.01,
                                                  right + 0.01, top + 0.01)
                    win = from_bounds(l, b, r, t, src.transform).round_offsets().round_lengths()
                    arr = src.read(1, window=win, boundless=True, fill_value=-32768).astype("float32")
                    wt = src.window_transform(win)
                    part = np.full((n, n), np.nan, dtype="float32")
                    reproject(arr, part, src_transform=wt, src_crs=src.crs,
                              dst_transform=transform, dst_crs="EPSG:4326",
                              resampling=Resampling.bilinear,
                              src_nodata=-32768, dst_nodata=np.nan)
                    dst = np.where(np.isfinite(part), part, dst)
            except Exception as exc:  # noqa: BLE001 - missing ocean tiles are fine
                print(f"    dem tile {name}: {exc}")
    dst = np.where(dst < -100, np.nan, dst)
    if np.isnan(dst).any() and np.isfinite(dst).any():
        dst = np.nan_to_num(dst, nan=float(np.nanmedian(dst)))
    return dst, transform


def main():
    manifest = json.loads((RAW / "manifest.json").read_text())
    OUT.mkdir(parents=True, exist_ok=True)
    PROC.mkdir(parents=True, exist_ok=True)
    index = {}

    for site_id, entry in manifest.items():
        bbox = None
        for ep in ("pre", "during", "post"):
            if ep in entry["epochs"]:
                bbox = entry["epochs"][ep]["bbox"]
                break
        if bbox is None:
            continue
        print(f"[{site_id}] terrain …")
        dem, transform = read_dem(bbox)
        zmin, zmax = float(np.nanmin(dem)), float(np.nanmax(dem))
        # A 30 m DEM sampled onto 230 m cells keeps its vertical noise but loses
        # its context: one metre of SRTM jitter becomes a spike a tenth of the
        # model wide. Two cells of smoothing is roughly the resolution the model
        # is actually shown at.
        dem = ndimage.gaussian_filter(np.nan_to_num(dem, nan=zmin), sigma=1.4)

        # Water surface height. Taking the median elevation of classified water
        # pixels under-reads a flood, because most of those pixels are the river
        # that was already there. Instead the plane is placed at the elevation
        # quantile that reproduces the *share of the window* the classifier says
        # is underwater: the 3D surface then covers the same area as the mask,
        # on terrain that was actually measured.
        site_json = ROOT / "web" / "data" / "sites" / f"{site_id}.json"
        shares = {}
        if site_json.exists():
            sj = json.loads(site_json.read_text())
            shares = {e["key"]: e["water_pct"] / 100 for e in sj.get("epochs", [])}

        flat = dem[np.isfinite(dem)]
        levels, masks = {}, {}
        npz = np.load(PROC / f"{site_id}.npz")
        for ep in ("pre", "during", "post"):
            if ep not in shares:
                continue
            q = float(np.clip(shares[ep], 0.0005, 0.98))
            levels[ep] = round(float(np.quantile(flat, q)), 1)

            # The 3D water body is not a global plane: on a floodplain a few metres
            # of relief, one horizontal surface submerges scattered lows that were
            # never wet. The classified mask is resampled to the terrain grid
            # instead, and draped over the measured ground, so the shape on screen
            # is the shape the satellite saw.
            key = f"water_{ep}"
            if key in npz:
                m = npz[key]
                f = max(1, m.shape[0] // GRID)
                hh, ww = (m.shape[0] // f) * f, (m.shape[1] // f) * f
                small = m[:hh, :ww].reshape(hh // f, f, ww // f, f).mean(axis=(1, 3))
                gridded = np.zeros((GRID, GRID), dtype="uint8")
                sh, sw = min(GRID, small.shape[0]), min(GRID, small.shape[1])
                gridded[:sh, :sw] = (small[:sh, :sw] > 0.4).astype("uint8")
                # A cell touching fewer than three wet neighbours is almost always
                # a mixed pixel at the edge of a field, not water. Left in, they
                # read on screen as loose blue confetti floating on dry ground.
                near = ndimage.uniform_filter(gridded.astype("float32"), size=3) * 9 - gridded
                gridded[(gridded == 1) & (near < 3)] = 0
                gu8 = (gridded * 255).astype("uint8")
                gu8 = ndimage.grey_opening(gu8, size=(2, 2))
                gridded = (gu8 > 127).astype("uint8")
                masks[ep] = "".join(str(int(v)) for v in gridded.ravel())

                # The shoreline on screen is driven by a 480-cell raster, not the
                # 160-cell display grid: at 180 m a cell, a flood edge reads as a
                # staircase no amount of smoothing hides.
                f2 = max(1, m.shape[0] // HI)
                hh2, ww2 = (m.shape[0] // f2) * f2, (m.shape[1] // f2) * f2
                hi = m[:hh2, :ww2].reshape(hh2 // f2, f2, ww2 // f2, f2).mean(axis=(1, 3))
                canvas = np.ones((HI, HI), dtype="float32")
                sh2, sw2 = min(HI, hi.shape[0]), min(HI, hi.shape[1])
                canvas[:sh2, :sw2] = np.clip((hi[:sh2, :sw2] - 0.35) / 0.45, 0, 1)
                # Isolated specks are field ponds and mixed pixels. Each one would
                # otherwise draw its own shoreline ring and the plain would fill
                # with confetti; components under ~0.15 km2 are dropped.
                lab, nlab = ndimage.label(canvas > 0.5)
                if nlab:
                    sizes = ndimage.sum(canvas > 0.5, lab, range(1, nlab + 1))
                    keep = np.isin(lab, np.where(sizes >= 36)[0] + 1)
                    canvas = np.where(keep, canvas, 0.0).astype("float32")
                canvas = ndimage.gaussian_filter(canvas, 1.0)
                from PIL import Image
                Image.fromarray((canvas * 255).astype("uint8")).save(
                    OUT / f"{site_id}_{ep}.png", optimize=True
                )

        known = {k: v for k, v in levels.items() if v is not None}
        for ep in ("pre", "during", "post"):
            if levels.get(ep) is None:
                levels[ep] = known.get("during", zmin)

        left, bottom, right, top = bbox
        width_km = (right - left) * 111.32 * math.cos(math.radians((bottom + top) / 2))
        height_km = (top - bottom) * 110.57

        payload = {
            "id": site_id,
            "bbox": bbox,
            "size_km": [round(width_km, 2), round(height_km, 2)],
            "grid": GRID,
            "zmin": round(zmin, 1),
            "zmax": round(zmax, 1),
            "water_level_m": levels,
            "water_masks": masks,
            "h": [[round(float(v), 1) for v in row] for row in dem],
        }
        (OUT / f"{site_id}.json").write_text(json.dumps(payload, separators=(",", ":")))
        np.savez_compressed(PROC / f"scene_{site_id}.npz",
                            dem=dem.astype("float32"), water_levels=np.array(
                                [levels.get(e, zmin) for e in ("pre", "during", "post")]))
        print(f"   masks {[(k, v.count('1')) for k, v in masks.items()]}")
        index[site_id] = {"zmin": round(zmin, 1), "zmax": round(zmax, 1),
                          "size_km": payload["size_km"], "water_level_m": levels}
        print(f"   relief {zmin:.1f}..{zmax:.1f} m   water levels {levels}")

    (OUT / "index.json").write_text(json.dumps(index, indent=2))
    print(f"{len(index)} scenes -> {OUT}")


if __name__ == "__main__":
    main()