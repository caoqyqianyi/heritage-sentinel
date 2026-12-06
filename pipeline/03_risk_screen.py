#!/usr/bin/env python3
"""
03_risk_screen.py
=================
First-order exposure screening for the whole inventory, plus the atlas payload the
web app reads.

This is deliberately *not* a risk assessment. It is a triage layer: with four open
proxies it answers "which properties sit in the kind of place where water arrives
fast?", so that limited instrument time goes to plausible candidates first.

Features (all open, all reproducible)
    dist_coast_km   Natural Earth 1:110m land polygons
    dist_river_km   Natural Earth 1:110m river centrelines
    elev_m          Copernicus DEM GLO-30, 3x3 median at the property centroid
    abs(lat)        crude proxy for the cyclone belt / aridity gradient

Model
    1. Two physical terms combine into a 0-100 exposure index:
           coastal  = exp(-d_coast/40 km) * elevation damping
           riverine = exp(-d_river/15 km)
           index    = 100 * max(coastal, riverine) * (0.45 + 0.55 * low_ground)
    2. A Gaussian mixture (k=5) groups properties into exposure archetypes. The five
       archetypes are named by the rank of their mean modelled exposure, so the
       legend reads as an ordinal band ("coastal lowland" -> "upland interior")
       rather than as a physical classification the data cannot support.

Output: web/data/atlas.json
"""

from __future__ import annotations

import json
from pathlib import Path

import numpy as np
from sklearn.mixture import GaussianMixture

ROOT = Path(__file__).resolve().parents[1]
RAW = ROOT / "data" / "raw" / "heritage_sites.geojson"
OUT = ROOT / "web" / "data" / "atlas.json"


def exposure(p):
    elev = 0.0 if p.get("elev_m") is None else max(0.0, float(p["elev_m"]))
    low_ground = float(np.exp(-elev / 90.0))
    coastal = np.exp(-float(p["dist_coast_km"]) / 40.0) * (0.25 + 0.75 * np.exp(-elev / 25.0))
    riverine = np.exp(-float(p["dist_river_km"]) / 15.0)
    return float(100 * max(coastal, riverine) * (0.45 + 0.55 * low_ground))


def main():
    fc = json.loads(RAW.read_text())
    rows = []
    for f in fc["features"]:
        p = f["properties"]
        lon, lat = f["geometry"]["coordinates"]
        rows.append({
            "id": p["id"],
            "name": p["name"],
            "country": p.get("country") or "",
            "lon": round(lon, 4),
            "lat": round(lat, 4),
            "year": p.get("year"),
            "elev": None if p.get("elev_m") is None else round(float(p["elev_m"]), 1),
            "d_coast": p["dist_coast_km"],
            "d_river": p["dist_river_km"],
            "idx": round(exposure(p), 1),
        })

    X = np.array([[np.log1p(r["d_coast"]), np.log1p(r["d_river"]),
                   np.log1p(max(r["elev"], 0) if r["elev"] is not None else 0),
                   abs(r["lat"])] for r in rows])
    mu, sd = X.mean(0), X.std(0) + 1e-6
    gmm = GaussianMixture(n_components=5, covariance_type="full", random_state=11, n_init=4)
    lab = gmm.fit_predict((X - mu) / sd)

    names_by_rank = ["Coastal lowland", "Riverine floodplain", "Coastal hinterland",
                     "Low inland basin", "Upland interior"]
    idx_arr = np.array([r["idx"] for r in rows])
    rank = sorted(range(5), key=lambda c: -float(idx_arr[lab == c].mean()))
    arche = {comp: names_by_rank[i] for i, comp in enumerate(rank)}

    arch_stats = {}
    for comp in range(5):
        m = lab == comp
        arch_stats[arche[comp]] = {
            "n": int(m.sum()),
            "mean_index": round(float(idx_arr[m].mean()), 1),
            "median_coast_km": round(float(np.median(np.expm1(X[m, 0]))), 0),
            "median_river_km": round(float(np.median(np.expm1(X[m, 1]))), 0),
            "median_elev_m": round(float(np.median(np.expm1(X[m, 2]))), 0),
        }

    for r, l in zip(rows, lab):
        r["arch"] = arche[int(l)]

    rows.sort(key=lambda r: -r["idx"])
    summary = {
        "count": len(rows),
        "high_exposure": sum(1 for r in rows if r["idx"] >= 60),
        "medium_exposure": sum(1 for r in rows if 35 <= r["idx"] < 60),
        "archetypes": arch_stats,
        "top": [r["id"] for r in rows if r["idx"] >= 45][:12],
    }

    OUT.parent.mkdir(parents=True, exist_ok=True)
    OUT.write_text(json.dumps({
        "meta": {
            "generated": "pipeline/03_risk_screen.py",
            "source": "Wikidata WDQS + Copernicus DEM GLO-30 + Natural Earth 1:110m",
            "n": len(rows),
            "note": "Composite exposure index from distance-to-coast, distance-to-river "
                    "and elevation. Screening only, not a risk assessment.",
        },
        "summary": summary,
        "sites": rows,
    }, separators=(",", ":")))

    print(f"{len(rows)} properties -> {OUT}  ({OUT.stat().st_size / 1024:.0f} KB)")
    for k, v in arch_stats.items():
        print(f"  {k:22s} n={v['n']:4d}  index={v['mean_index']:5.1f}")
    print("high exposure:", summary["high_exposure"], " medium:", summary["medium_exposure"])


if __name__ == "__main__":
    main()