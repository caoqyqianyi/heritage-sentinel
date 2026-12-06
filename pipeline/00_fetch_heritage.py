#!/usr/bin/env python3
"""
00_fetch_heritage.py
====================
Build the working inventory of UNESCO World Heritage properties from Wikidata and
attach the three openly available geophysical proxies used by the screening layer.

Why Wikidata: the official whc.unesco.org list endpoint sits behind a bot challenge
and is not scriptable. The SPARQL query below is reproducible and the resulting
GeoJSON is committed, so the build never depends on the query working.

Precision note: the query keeps only properties that carry the machine-readable
World Heritage criteria (P2614) and are not a component part of a serial property
(P361). That yields ~1,000 properties against ~1,250 properties on the official
list. We prefer precision over recall and say so in the interface: the atlas is a
screening sample, not the register.

Output: data/raw/heritage_sites.geojson
"""

from __future__ import annotations

import json
import math
import time
import urllib.parse
import urllib.request
from pathlib import Path

import numpy as np
import rasterio

ROOT = Path(__file__).resolve().parents[1]
RAW = ROOT / "data" / "raw"
WDQS = "https://query.wikidata.org/sparql"

QUERY = """
SELECT ?item ?itemLabel ?coord ?countryLabel ?year ?criteria WHERE {
  ?item wdt:P1435 wd:Q9259 ;
        wdt:P625 ?coord ;
        wdt:P2614 ?criteria .
  FILTER NOT EXISTS { ?item wdt:P361 ?parent }   # drop serial components
  FILTER NOT EXISTS { ?item wdt:P31 wd:Q9259 }   # drop the concept itself
  OPTIONAL { ?item wdt:P17 ?country . }
  OPTIONAL { ?item wdt:P571 ?year . }
  SERVICE wikibase:label { bd:serviceParam wikibase:language "en,fr,es,ar". }
}
"""

# The public WDQS endpoint is occasionally rate limited or resets TLS connections.
# QLever serves the same graph over plain SPARQL and is the fallback.
QL_QUERY = """
PREFIX wdt: <http://www.wikidata.org/prop/direct/>
PREFIX wd: <http://www.wikidata.org/entity/>
PREFIX rdfs: <http://www.w3.org/2000/01/rdf-schema#>
SELECT ?item ?name ?coord ?country ?year ?criteria WHERE {
  ?item wdt:P1435 wd:Q9259 ; wdt:P625 ?coord ; wdt:P2614 ?criteria .
  FILTER NOT EXISTS { ?item wdt:P361 ?parent }
  OPTIONAL { ?item rdfs:label ?name . FILTER(lang(?name) = "en") }
  OPTIONAL { ?item wdt:P17 ?c . ?c rdfs:label ?country . FILTER(lang(?country) = "en") }
  OPTIONAL { ?item wdt:P571 ?year }
}
"""

ENDPOINTS = [
    # QLever first: it answers the same query in seconds, while the public WDQS
    # endpoint intermittently resets TLS connections from cloud hosts.
    ("https://qlever.cs.uni-freiburg.de/api/wikidata", QL_QUERY,
     {"Accept": "application/sparql-results+json"}),
    (WDQS, QUERY, {"Accept": "application/sparql-results+json"}),
]


def sparql() -> dict:
    last = None
    for url, query, headers in ENDPOINTS:
        full = url + "?" + urllib.parse.urlencode({"query": query, "format": "json"})
        for attempt in range(3):
            try:
                req = urllib.request.Request(full, headers={**headers,
                                                            "User-Agent": "heritage-sentinel/1.0"})
                with urllib.request.urlopen(req, timeout=60) as r:
                    return json.load(r)
            except Exception as exc:  # noqa: BLE001
                last = exc
                print(f"  {url.split('/')[2]} retry {attempt + 1} ({exc})")
                time.sleep(4 * (attempt + 1))
    raise RuntimeError(f"no SPARQL endpoint answered: {last}")


def normalise(b: dict) -> dict:
    """Both endpoints are mapped onto one flat row shape."""
    get = lambda k: b.get(k, {}).get("value", "")
    return {
        "qid": get("item").rsplit("/", 1)[-1],
        "name": get("itemLabel") or get("name"),
        "country": get("countryLabel") or get("country"),
        "coord": get("coord"),
        "year": get("year")[:4],
        "criteria": get("criteria").rsplit("/", 1)[-1],
    }


def parse_point(wkt: str):
    inner = wkt[wkt.find("(") + 1: wkt.rfind(")")].split()
    return float(inner[0]), float(inner[1])


def load_polylines(path: Path):
    gj = json.loads(path.read_text())
    segs = []
    for f in gj["features"]:
        g = f["geometry"]
        if g["type"] == "LineString":
            segs.append(np.array(g["coordinates"], dtype="float64")[:, :2])
        elif g["type"] == "MultiLineString":
            for part in g["coordinates"]:
                segs.append(np.array(part, dtype="float64")[:, :2])
    return segs


def load_polygon_edges(path: Path):
    """Coastline = every ring of the land polygons, flattened to segments."""
    gj = json.loads(path.read_text())
    segs = []
    for f in gj["features"]:
        g = f["geometry"]
        polys = [g["coordinates"]] if g["type"] == "Polygon" else g["coordinates"]
        for poly in polys:
            for ring in poly:
                arr = np.array(ring, dtype="float64")[:, :2]
                if len(arr) > 1:
                    segs.append(arr)
    return segs


def min_distance_km(lon: float, lat: float, segs, km_per_deg_lat=110.57, cap=900.0):
    """Equirectangular nearest-segment distance: good to a few percent at these scales."""
    kx = km_per_deg_lat * math.cos(math.radians(lat))
    best = cap
    px, py = lon * kx, lat * km_per_deg_lat
    for arr in segs:
        x = arr[:, 0] * kx
        y = arr[:, 1] * km_per_deg_lat
        # bounding-box reject before the segment maths
        if x.max() < px - best or x.min() > px + best or y.max() < py - best or y.min() > py + best:
            continue
        x1, y1, x2, y2 = x[:-1], y[:-1], x[1:], y[1:]
        dx, dy = x2 - x1, y2 - y1
        denom = dx * dx + dy * dy
        denom[denom == 0] = 1e-9
        t = np.clip(((px - x1) * dx + (py - y1) * dy) / denom, 0, 1)
        d = np.hypot(px - (x1 + t * dx), py - (y1 + t * dy))
        if d.size:
            m = float(d.min())
            if m < best:
                best = m
    return best


def dem_elevation(lon: float, lat: float):
    """3x3 median read from the Copernicus DEM GLO-30 COG for this 1 degree tile."""
    ns = "N" if lat >= 0 else "S"
    ew = "E" if lon >= 0 else "W"
    name = f"Copernicus_DSM_COG_10_{ns}{math.floor(abs(lat)):02d}_00_{ew}{math.floor(abs(lon)):03d}_00_DEM"
    href = f"https://copernicus-dem-30m.s3.amazonaws.com/{name}/{name}.tif"
    try:
        with rasterio.open(href) as src:
            row, col = src.index(lon, lat)
            arr = src.read(1, window=((row - 1, row + 2), (col - 1, col + 2)), boundless=True)
            arr = arr[arr > -1000]
            return float(np.median(arr)) if arr.size else None
    except Exception:  # noqa: BLE001 - ocean tiles are absent, that is expected
        return None


def main():
    RAW.mkdir(parents=True, exist_ok=True)
    print("querying wikidata …")
    res = [normalise(b) for b in sparql()["results"]["bindings"]]

    seen, items = set(), []
    for row in res:
        qid = row["qid"]
        if qid in seen:
            continue
        try:
            lon, lat = parse_point(row["coord"])
        except Exception:  # noqa: BLE001
            continue
        if not (-180 <= lon <= 180 and -90 <= lat <= 90):
            continue
        seen.add(qid)
        items.append({
            "id": qid,
            "name": row["name"] or qid,
            "country": row["country"] or "",
            "lon": round(lon, 5),
            "lat": round(lat, 5),
            "year": int(row["year"]) if row["year"].isdigit() else None,
            "criteria": row["criteria"],
        })
    items.sort(key=lambda d: d["name"])
    print(f"  {len(items)} properties")

    land = load_polygon_edges(RAW / "land.geojson")
    rivers = load_polylines(RAW / "rivers.geojson")

    print("deriving distance-to-coast / distance-to-river …")
    for i, it in enumerate(items):
        it["dist_coast_km"] = round(min_distance_km(it["lon"], it["lat"], land), 1)
        it["dist_river_km"] = round(min_distance_km(it["lon"], it["lat"], rivers), 1)
        if i % 100 == 0:
            print(f"  {i}/{len(items)}", flush=True)

    print("reading Copernicus DEM at each property (cached) …")
    cache_path = RAW / "dem_cache.json"
    cache = json.loads(cache_path.read_text()) if cache_path.exists() else {}
    for i, it in enumerate(items):
        if it["id"] in cache:
            it["elev_m"] = cache[it["id"]]
            continue
        it["elev_m"] = dem_elevation(it["lon"], it["lat"])
        cache[it["id"]] = it["elev_m"]
        if i % 40 == 0:
            cache_path.write_text(json.dumps(cache))
            print(f"  dem {i}/{len(items)}", flush=True)
    cache_path.write_text(json.dumps(cache))

    fc = {
        "type": "FeatureCollection",
        "metadata": {
            "source": "Wikidata WDQS (P1435=Q9259, P2614 criteria) + Copernicus DEM GLO-30 + Natural Earth 1:110m",
            "generated": time.strftime("%Y-%m-%d"),
            "count": len(items),
            "note": "Coordinates are property centroids; elevation is a 3x3 median at the centroid.",
        },
        "features": [{
            "type": "Feature",
            "geometry": {"type": "Point", "coordinates": [it["lon"], it["lat"]]},
            "properties": {k: v for k, v in it.items() if k not in ("lon", "lat")},
        } for it in items],
    }
    out = RAW / "heritage_sites.geojson"
    out.write_text(json.dumps(fc, ensure_ascii=False, separators=(",", ":")))
    print(f"wrote {out}  ({out.stat().st_size / 1e6:.2f} MB)")


if __name__ == "__main__":
    main()