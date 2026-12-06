"""
build_web_assets.py — turn the raw Natural Earth downloads into the small
geometries the browser needs, and write the schematic monument massing.

Two outputs:

  web/data/land.json        110m land polygons, quantised to 0.05 deg, as flat
                            [lon, lat, ...] rings. ~1/4 the size of the source
                            GeoJSON and visually identical at atlas scale.
  web/data/structures.json  indicative building volumes per instrumented site,
                            positioned in metres from the site centroid. These
                            are a reading aid for the 3D diorama, not a survey.

Run:  .venv/bin/python tools/build_web_assets.py
"""
from __future__ import annotations

import json
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
RAW = ROOT / "data" / "raw"
OUT = ROOT / "web" / "data"

Q = 0.05          # quantisation step, degrees
MIN_RING = 5      # drop specks below this many vertices


def quantise(ring: list[list[float]]) -> list[float]:
    out: list[float] = []
    last = None
    for lon, lat in ring:
        q = (round(lon / Q) * Q, round(lat / Q) * Q)
        if q != last:
            out.extend((round(q[0], 3), round(q[1], 3)))
            last = q
    return out


def build_land() -> None:
    src = json.loads((RAW / "land.geojson").read_text())
    rings: list[list[float]] = []
    for feat in src["features"]:
        geom = feat["geometry"]
        polys = geom["coordinates"] if geom["type"] == "MultiPolygon" else [geom["coordinates"]]
        for poly in polys:
            for ring in poly[:1]:                      # outer ring only
                flat = quantise(ring)
                if len(flat) // 2 >= MIN_RING:
                    rings.append(flat)
    rings.sort(key=lambda r: -len(r))
    payload = {"step": Q, "source": "Natural Earth 1:110m land", "rings": rings}
    (OUT / "land.json").write_text(json.dumps(payload, separators=(",", ":")))
    pts = sum(len(r) // 2 for r in rings)
    print(f"land.json      {len(rings)} rings  {pts} points  "
          f"{(OUT / 'land.json').stat().st_size / 1024:.0f} KB")


# --------------------------------------------------------------------------
# Monument massing. x = metres east of the site centroid, z = metres north,
# w/d/h = footprint and height in metres, r = rotation in degrees.
# Figures are rounded from published descriptions and site plans; they are
# deliberately coarse. `dmg` scales how much a block settles and darkens at
# peak water in the diorama (0 = untouched, 1 = heavily affected).
# --------------------------------------------------------------------------
STRUCTURES = {
    "mohenjodaro": [
        # citadel mound: stupa plinth, Great Bath, granary, college
        dict(x=-40, z=90, w=110, d=140, h=14, r=8, dmg=0.9, label="Citadel mound"),
        dict(x=-95, z=120, w=26, d=26, h=9, r=8, dmg=0.7, label="Great Bath"),
        dict(x=10, z=150, w=46, d=24, h=8, r=8, dmg=0.6, label="Granary"),
        dict(x=-140, z=40, w=38, d=30, h=6, r=8, dmg=0.5, label="College"),
        # lower town: street grid, blocked houses
        dict(x=120, z=-40, w=190, d=150, h=6, r=0, dmg=0.8, label="Lower town"),
        dict(x=250, z=-110, w=70, d=60, h=5, r=0, dmg=0.6, label="Lower town east"),
    ],
    "chanchan": [
        # four great citadels of the Chimú capital
        dict(x=-520, z=180, w=380, d=260, h=9, r=-12, dmg=0.7, label="Ciudadela Tschudi"),
        dict(x=-60, z=120, w=340, d=240, h=9, r=-8, dmg=0.8, label="Ciudadela Rivero"),
        dict(x=330, z=40, w=300, d=220, h=8, r=-4, dmg=0.6, label="Ciudadela Laberinto"),
        dict(x=700, z=-60, w=260, d=200, h=8, r=0, dmg=0.5, label="Ciudadela Gran Chimú"),
        dict(x=1000, z=60, w=120, d=120, h=6, r=6, dmg=0.4, label="Huaca Arco Iris"),
        # the irrigated coastal plain the city drew from
        dict(x=-900, z=-320, w=520, d=90, h=1.2, r=0, dmg=0.3, label="Sunken gardens"),
    ],
    "timbuktu": [
        dict(x=-120, z=60, w=70, d=54, h=16, r=14, dmg=0.6, label="Djinguereber"),
        dict(x=210, z=140, w=58, d=46, h=14, r=-6, dmg=0.4, label="Sankore"),
        dict(x=40, z=-180, w=40, d=34, h=11, r=22, dmg=0.5, label="Sidi Yahya"),
        dict(x=0, z=0, w=520, d=340, h=6, r=0, dmg=0.7, label="Old town"),
    ],
    "djenne": [
        dict(x=0, z=0, w=80, d=80, h=20, r=0, dmg=0.9, label="Great Mosque"),
        dict(x=-60, z=-160, w=420, d=300, h=7, r=6, dmg=0.8, label="Old town"),
        dict(x=260, z=120, w=90, d=70, h=5, r=-10, dmg=0.5, label="Market quarter"),
        dict(x=-420, z=260, w=70, d=50, h=6, r=0, dmg=0.3, label="Petit marché"),
    ],
}


def build_structures() -> None:
    (OUT / "structures.json").write_text(json.dumps(STRUCTURES, indent=1))
    n = sum(len(v) for v in STRUCTURES.values())
    print(f"structures.json {len(STRUCTURES)} sites  {n} volumes")


if __name__ == "__main__":
    build_land()
    build_structures()