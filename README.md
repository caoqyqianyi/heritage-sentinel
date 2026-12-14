# Heritage Sentinel

**An open geospatial observatory for World Heritage properties under water-related hazard.**
Four sites, twelve Copernicus Sentinel-2 passes, one GeoAI change layer, and a 3D reconstruction
you can orbit — every number derived from open data, every step reproducible from the scripts in
this repository.

`Python 3.12` · `rasterio` · `scikit-learn` · `NumPy` · `three.js` · `Blender (bpy)` · `no API keys`

**Live site — [caoqyqianyi.github.io/heritage-sentinel](https://caoqyqianyi.github.io/heritage-sentinel/)**

![The observatory landing view](docs/screenshots/01-hero.png)

*The landing view: a graticule globe, the screened inventory, and the four instrumented sites.*

---

## Contents

- [What this is](#what-this-is)
- [What it looks like](#what-it-looks-like)
- [The four sites](#the-four-sites)
- [Results](#results)
- [How it works](#how-it-works)
- [Running it](#running-it)
- [Data sources and licences](#data-sources-and-licences)
- [What this cannot see](#what-this-cannot-see)
- [Why this exists at all](#why-this-exists-at-all)
- [Repository layout](#repository-layout)
- [Citation](#citation)
- [License](#license)

---

## What this is

A disaster does not photograph well from orbit. A flood peak is almost always under cloud, a
mudflow looks like wet ground, and the pixels that would settle the question arrive three weeks
late. Heritage Sentinel is built around that constraint rather than around it.

The observatory has four moving parts:

1. **A screened inventory** of 1,114 World Heritage properties with coordinates, elevation and
   distance to coast and river — a triage layer that says *where to look first*, not *what will
   flood*.
2. **A matched three-epoch observation** for four sites — before, during and after a specific
   water-related event — warped onto a single 10 m grid so the passes are comparable pixel for
   pixel.
3. **A GeoAI change layer**: per-scene Otsu water masks from MNDWI, then K-Means over a
   four-dimensional change stack to separate inundated, stressed and recovering surfaces.
4. **An interactive 3D reconstruction** of each site: Copernicus DEM terrain, Sentinel-2 texture
   draped over it, a ground ring marking the inscribed core, and a water surface placed at the
   elevation that reproduces the observed inundated area.

The output is a single static page — `web/index.html` — with no build step, no framework and no
runtime dependency beyond a vendored copy of three.js.

### What it looks like

![The atlas](docs/screenshots/02-atlas.png)

*The atlas. 1,114 properties on an Equal Earth graticule, coloured by exposure archetype and
narrowed by search, archetype and a minimum index. Every dot is a control: click one for its
profile, scroll to zoom, drag to pan, and the selected dot keeps a ring so the map still shows what
the card is describing.*

The screen also exists as its own project —
**[Where the water will arrive first](https://caoqyqianyi.github.io/water-arrives-first/)** — with a
full viewport, a sortable table and CSV/GeoJSON export of all 1,114 rows. It takes a different job
seriously: this page is a narrative with four deep dives, that one is a tool you can filter and
export from. The data and the index are identical, and the check script in that repository
re-derives every score from the same file.

![A site chapter](docs/screenshots/03-site-chapter.jpg)

*A site chapter. The satellite window and the terrain model sit on one line and share an edge:
Sentinel-2 true colour on the left, the Copernicus DEM relief with the classified water draped over
it on the right. The ring marks the property centroid and the compass is fixed north-up, because
the analysis window is a north-up crop in EPSG:4326. The before/during/after tabs drive the imagery;
the timeline below the terrain moves the water surface between the same three passes.*

![Djenné, September 2023](docs/screenshots/04-djenne-chapter.jpg)

*Djenné. The Bani fills the floodplain west of the town while the inner Niger channels stay
visible — the difference between a wet season and a flood is exactly this comparison. In the
terrain model the water sits on the elevation surface, so the town reads as a low mound inside its
own flood.*

![The three figures](docs/screenshots/05-analysis.png)

*The three figures are drawn by hand in `web/assets/js/charts.js`, from the same JSON the rest of
the page reads — no chart library, and no number typed twice.*

## The four sites

| Site | Country | Hazard | Event | Signal |
|---|---|---|---|---|
| Mohenjo-daro | Pakistan | Riverine flood | Indus monsoon floods, Aug–Sep 2022 | strong |
| Chan Chan | Peru | Coastal El Niño, mudflow | El Niño Costero, Mar 2017 | **null (documented)** |
| Timbuktu | Mali | Riverine flood | Niger flood, Sep 2023 | weak, real |
| Djenné | Mali | Riverine flood | Bani flood, Sep 2023 | strong |

Chan Chan is kept deliberately. Its post-peak pass finds no open water, and the chapter explains
why that is the most useful result in the set: mudflows and saturated ground are invisible to an
optical water index, which is the argument for pairing this pipeline with SAR.

## Results

Water share of the 13 km analysis window, per pass:

| Site | before | during | after | core change | new water |
|---|---|---|---|---|---|
| Mohenjo-daro | 1.8% | 52.8% | 15.8% | +23.7 pp | 320 km² |
| Chan Chan | 38.1% | 38.1% | 38.0% | +0.1 pp | 2 km² |
| Timbuktu | 0.2% | 1.5% | 0.9% | +0.0 pp | 8 km² |
| Djenné | 1.2% | 26.1% | 2.1% | +28.5 pp | 170 km² |

"Core" is a 1.5 km radius around the property centroid — the part a site manager actually
walks. Timbuktu's near-zero core change is the honest reading: the Niger floods the plain north
of the city, not the city itself, and the value of the observation is precisely that it separates
those two things.

## How it works

```
Wikidata ──┐
Natural Earth ──┼─► 00 inventory ─► atlas.json ──────────────┐
Copernicus DEM ─┘                                             │
                                                              ▼
STAC (Earth Search) ─► 01 acquire ─► one 10 m grid ─► 02 GeoAI ─► masks, stats, imagery
                                                              │
Copernicus DEM ─────────────► 04 scene ─► terrain + water levels ─► 3D
                                                              │
                                                    three.js page (web/)
```

- **00 — inventory.** Wikidata (`P1435 = Q9259`) queried through QLever, filtered to properties
  that carry machine-readable criteria, then joined to Copernicus DEM GLO-30 elevation and
  Natural Earth coastline/river distance.
- **01 — acquisition.** Sentinel-2 L2A via the Earth Search STAC API, read window-by-window from
  the public `sentinel-cogs` bucket. Candidates are ranked by coverage of the *window* and by
  clear-sky fraction from the 20 m scene-classification band — not by the scene-wide cloud figure,
  which says little about a 13 km box. Everything is reprojected onto one fixed 10 m EPSG:4326
  grid so the epochs align.
- **02 — change detection.** NDVI / MNDWI / NDBI, a per-scene Otsu threshold on MNDWI, a
  NIR guard against cloud, then K-Means (k = 4) over `[NDVI_pre, NDVI_post, MNDWI_during,
  ΔNDVI]` to name the surface classes. Statistics normalise by valid pixels; the change layer
  only counts pixels valid in all three passes.
- **03 — screening.** A composite exposure index over distance-to-coast, distance-to-river and
  elevation, plus a Gaussian mixture that sorts the inventory into five archetypes.
- **04 — reconstruction.** DEM sampled on a 160 × 160 grid and smoothed, then written as terrain
  plus a 480 × 480 water-mask raster per pass. The 3D water surface is the terrain mesh itself,
  masked, so it follows the ground and covers only the pixels the classifier called water.

Implementation notes live in [`docs/METHOD.md`](docs/METHOD.md); source-by-source detail in
[`docs/DATA_SOURCES.md`](docs/DATA_SOURCES.md).

## Running it

```bash
git clone <this repository>
cd heritage-sentinel

python -m venv .venv
.venv/bin/pip install -r requirements.txt

# 1. inventory (~10 min: one DEM read per property)
.venv/bin/python pipeline/00_fetch_heritage.py

# 2. imagery for the four configured sites (~1.5 GB, 10–20 min)
.venv/bin/python pipeline/01_fetch_sentinel.py

# 3. change detection, masks, imagery, site JSON
.venv/bin/python pipeline/02_geai_change.py

# 4. screening layer
.venv/bin/python pipeline/03_risk_screen.py

# 5. terrain and water levels for the 3D view
.venv/bin/python pipeline/04_build_scene.py

# 6. serve (ES modules need HTTP, not file://)
.venv/bin/python serve.py        # → http://localhost:8000
```

Every step is idempotent and can be scoped to one site:
`pipeline/01_fetch_sentinel.py djenne`.

### 3D assets and Blender

The browser geometry is generated by `pipeline/04_build_scene.py` and written as compact JSON, so
the page works with nothing installed. `blender/build_site_diorama.py` is the same scene expressed
as a `bpy` script: it rebuilds the terrain mesh, drapes the satellite texture and exports a GLB for
offline rendering or animation.

```bash
blender -b -P blender/build_site_diorama.py -- djenne
```

Blender is optional. If it is not on your machine, everything in `web/` still runs.

## Data sources and licences

| Layer | Source | Licence |
|---|---|---|
| Sentinel-2 L2A | Copernicus / ESA, via Earth Search STAC and the AWS Open Data `sentinel-cogs` bucket | free, open (Copernicus) |
| Copernicus DEM GLO-30 | Copernicus DEM, public COG | free, open (Copernicus) |
| Natural Earth 1:110m | Natural Earth | public domain |
| Heritage inventory | Wikidata | CC0 |
| three.js 0.170.0 | vendored in `web/vendor/` | MIT |
| Inter (400/500/600/700) | vendored in `web/vendor/fonts/` — the interface face of the UNESCO data portal; headings, text, labels and figure axes | SIL OFL 1.1 |

No credentials, no paid tier, no rate-limited commercial endpoint. The one exception is documented
in `docs/DATA_SOURCES.md`: the official UNESCO list endpoint sits behind a bot challenge, so the
inventory is built from Wikidata and described as a *filtered sample*, not the official register.

## What this cannot see

- **Structural damage.** 10 m pixels resolve water and vegetation, not a cracked wall.
- **Seasonality.** A wet-season pass is not automatically a flood; the post-event pass is what
  separates the two.
- **The worst weeks.** Storm peaks are cloudy. Two candidate sites were dropped because no usable
  pass existed during their event, and Chan Chan's nearest pass came three weeks late.
- **Mud and debris.** Optical water indices under-read mudflows, saturation and debris cover.
- **People.** The index knows where a property is, not who depends on it.
- **Risk.** Four proxies, three of them static. This is a shortlist generator.

## Why this exists at all

This repository was built as a working sample for the UNESCO *Consultant — DRR, Digital Innovation
and Climate Resilience* brief. Each part maps onto one of its workstreams:

- **NbS readiness** — every site carries hazard, exposure and a candidate green–grey response in
  the same schema, which is the shape a national self-assessment needs.
- **Digital Innovation Hub** — a tool entry is only useful if it states what it measures, at what
  resolution, under what licence, with what failure mode. Each layer here is documented that way.
- **Climate finance** — repeatable satellite baselines are the cheapest credible way to supply the
  baseline and the indicator in an Adaptation Fund or GCF concept note.

It is not an official UNESCO product and carries no institutional endorsement.

## Repository layout

```
config/sites.json          the four sites: coordinates, windows, hazard, tile pins
pipeline/00–04             the five stages above
tools/build_web_assets.py  land geometry for the atlas
web/                       the page (vanilla ES modules, vendored three.js)
blender/                   optional bpy scene exporter
docs/                      method note, data sources, DIH notes, screenshots
serve.py                   local static server
```

## Citation

> Heritage Sentinel (2026). *Open satellite monitoring and 3D reconstruction of World Heritage
> under water-related hazard.* Contains modified Copernicus Sentinel data 2017–2023.

## License

Code: MIT. Text and figures: CC BY 4.0. Satellite imagery © Copernicus / ESA; map data © Natural
Earth contributors; inventory data © Wikidata contributors (CC0).