# Method note

This document records what each stage does, the decisions behind it, and the places where the
result is weaker than it looks. It is written for a reviewer who wants to know whether to trust a
number, not for a tutorial.

---

## 1. Inventory: 1,114 properties

World Heritage properties are queried from Wikidata as items with heritage designation
`P1435 = Q9259`. Two filters cut the false positives that the raw designation returns:

```sparql
?item wdt:P1435 wd:Q9259 .
FILTER NOT EXISTS { ?item wdt:P361 ?parent }   # drop components of serial properties
?item wdt:P2614 ?criteria .                    # keep only machine-readable criteria
```

Without the second filter the set is 3,212 items, of which 1,461 are in Brazil — a symptom of
bulk-imported war cemeteries and memorials. With both filters it is 1,114, and the per-country
counts sit next to the official register (Italy 58, China 52, Germany 50, France 50).

Two consequences worth stating plainly:

- this is a **filtered sample**, not the UNESCO register;
- the filter trades recall for precision — properties without a `P2614` statement are absent.

The query runs against **QLever** (`qlever.cs.uni-freiburg.de/api/wikidata`) with WDQS as a
fallback. QLever answers in about a second; WDQS reset TLS connections from this host repeatedly
and rate-limits aggressively.

Each property is then joined to Copernicus DEM GLO-30 (single-point elevation) and Natural Earth
1:110m (distance to coastline and to the nearest river centreline). DEM reads are cached in
`data/raw/dem_cache.json` so a re-run does not repeat ~1,100 remote COG reads.

## 2. Acquisition: one grid, three passes

Sentinel-2 L2A is discovered through the Earth Search STAC API and read directly from the public
`sentinel-cogs` bucket with `rasterio`. Three decisions matter:

**(a) One grid per site.** Each band is reprojected onto a fixed 10 m EPSG:4326 grid covering a
0.26° × 0.22° window. Reading each band with its own window and transform produced 79% NaN and
misaligned pixels; projecting everything onto one target grid made the epochs comparable.

**(b) Candidate ranking uses the window, not the scene.** A granule that is 54% cloudy across
110 km can be perfectly clear over a 13 km box on a desert coast. Candidates are first filtered by
coverage of the window (a coarse 100 m probe, requiring ≥ 90% valid), then ranked by clear-sky
fraction computed from the 20 m scene-classification band inside the window. The scene-wide
`eo:cloud_cover` figure is only a tie-breaker.

**(c) One MGRS tile per series.** Passes from different tiles have different footprints, and the
intersection of three footprints can be a third of the window. Each site is therefore anchored to
a single tile (Chan Chan is pinned to 17MQM; the others fall out of the event pass). Chan Chan
sits close to the L/M latitude-band boundary, and the first attempt at this series produced a
16% window — that failure is why the pin exists.

Clipped swath edges are **not** painted over. Fully-empty border rows and columns are trimmed, and
everything downstream normalises by valid pixels; the remaining nodata wedge stays visible in the
imagery, because it is a true statement about the observation.

## 3. Change detection

Per scene:

- `NDVI = (NIR − Red) / (NIR + Red)`
- `MNDWI = (Green − SWIR1) / (Green + SWIR1)`
- `NDBI = (SWIR1 − NIR) / (SWIR1 + NIR)`

Water mask: Otsu threshold on MNDWI, floored at −0.08, intersected with `NIR < 0.30` to reject
bright cloud, then a morphological open/close to remove speckle.

Change classes: K-Means (k = 4) over the standardised stack `[NDVI_pre, NDVI_post, MNDWI_during,
NDVI_post − NDVI_pre]`, computed on 8× block-reduced pixels and then applied back. Classes are
named by their centroids after the fit — the cluster with the highest MNDWI is *inundated*, the
one with the largest negative ΔNDVI is *vegetation stress*, the rest split into *recovering* and
*stable surface*. Names are assigned by rule, not by hand, so a re-run with new data keeps the same
semantics.

Statistics are normalised by valid pixels per epoch. The before/after arithmetic (`gain`, `loss`,
`residual`) counts only pixels valid in all three passes, so fill can never be read as dry land.

## 4. 3D reconstruction

Terrain is Copernicus DEM GLO-30 resampled bilinearly onto a 160 × 160 grid over the same window,
smoothed with a 1.4-cell Gaussian and stored as integer metres. The smoothing is not cosmetic: a
30 m DEM carries about a metre of vertical noise, and normalised so that the full relief occupies
13% of the model width, that metre becomes a spike half a cell high.

The water surface is the interesting decision. Two simpler options were tried and rejected. A
horizontal plane at the median elevation of classified water pixels under-reads a flood badly,
because most of those pixels are the river that was already there — for Mohenjo-daro it moved the
plane 0.2 m between the dry and the flooded pass. A plane placed at the quantile matching the
observed inundated share gets the *area* right but, on a floodplain with three metres of relief,
submerges every unrelated low point and renders the result as an archipelago.

What is used instead: the classified mask is resampled to a 480 × 480 raster, cleaned of
components below ~0.15 km², and used as an alpha mask over a copy of the terrain mesh lifted 4 mm
above the ground. The surface therefore follows the terrain and covers exactly the pixels the
classifier called water.

It is a classified extent, not a gauge reading. On a 30 m DEM beside a river the height of that
surface is good to roughly ±1 m; what it shows reliably is *where*, and by how much, the wet area
grew between passes.

Vertical exaggeration is `clamp(110 / relief, 2.2, 16)`, applied in the viewer rather than baked
into the data, so flat floodplains stay readable without misrepresenting relative heights on steep
sites.

An earlier build extruded schematic building volumes on top of the terrain. They were removed:
at a 13–29 km footprint a mosque becomes a two-pixel box, and the boxes read as loose objects
floating on the flood rather than as architecture. The inscribed core is now marked with a ground
ring instead, and the scene carries only measured layers — DEM, Sentinel-2 texture, classified
water. `blender/build_site_diorama.py` still offers the massing volumes for offline renders, where
they can be composed at a closer camera.

## 5. Exposure screening

\[
\text{index} = 100 \cdot \left(0.42\,e^{-d_{coast}/40} + 0.33\,e^{-d_{river}/12} + 0.25\,e^{-z/60}\right)
\]

with distance in km and elevation in metres, clipped to 0–100. A Gaussian mixture (5 components,
full covariance) over `[log d_coast, log d_river, log z, |latitude|]` sorts the inventory into
archetypes; components are named by mean index, from *coastal lowland* to *upland interior*.

This is a **triage layer**. It has no hazard frequency, no exposure of people, no vulnerability of
fabric. The four instrumented sites are marked on the map so the difference between "screened" and
"measured" is visible at a glance.

## 6. Known failure modes

| Symptom | Cause | Handling |
|---|---|---|
| Water share dominated by sea | window includes open ocean | reported as-is; core ring is the honest number (Chan Chan) |
| No signal during the event | pass is weeks late, or the hazard is mud not water | kept and documented, not hidden (Chan Chan) |
| Seasonal false positive | baseline is a dry month | post-pass is what separates flood from season |
| Cloud classified as water | thin cirrus, bright rooftops | NIR guard plus SCL check at selection time |
| Fill counted as land | clipped swath | valid-pixel normalisation, common-valid mask for change |
| 30 m DEM smears a levee | DEM resolution | stated; the water plane is area-consistent, not hydraulic |

## 7. Reproducibility

Every stage writes its intermediate state to disk (`data/raw`, `data/processed`, `web/data`) and
reads only from those files, so stages can be re-run independently or scoped to one site. Random
state is fixed (`random_state=7` for K-Means, 11 for the mixture). Scene identifiers, timestamps
and clear-sky fractions for every epoch are written into `data/raw/imagery/manifest.json` and
copied into each site JSON, so any figure on the page can be traced back to the granule it came
from.