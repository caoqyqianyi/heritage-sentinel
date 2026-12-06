# Data sources

Every layer in this repository is fetched from a public endpoint with no credential. This page
records the exact endpoint, the format, the licence and — where relevant — what did not work and
why, so the next person does not repeat the search.

## Satellite imagery

**Sentinel-2 L2A — Copernicus / ESA**

- Discovery: `https://earth-search.aws.element84.com/v1/search` (STAC 1.0, collection
  `sentinel-2-l2a`). No key, no account.
- Pixels: cloud-optimised GeoTIFFs in `s3://sentinel-cogs`, read over HTTPS by `rasterio` with a
  window per band. Bands used: `blue, green, red, nir, swir16, swir22`, plus `scl` (20 m scene
  classification) at selection time.
- Dates must be RFC 3339: `2022-08-01T00:00:00Z/2022-09-15T23:59:59Z`. A bare date returns
  `400 BadRequest`.
- Licence: free and open under the Copernicus programme. Attribution: "Contains modified
  Copernicus Sentinel data 2017–2023".

**Sentinel-1 GRD — considered, not used.** Present in the same catalogue, but the source bucket
holds non-COG striped TIFFs that cannot be window-read cheaply. A SAR layer would fix the mudflow
blind spot described in the Chan Chan chapter; it is listed as future work rather than pretended.

## Terrain

**Copernicus DEM GLO-30**

- Tiles: `https://copernicus-dem-30m.s3.amazonaws.com/Copernicus_DSM_COG_10_{N|S}{lat:02d}_00_{E|W}{lon:03d}_00_DEM/…tif`
- Also indexed in Earth Search as collections `cop-dem-glo-30` and `cop-dem-glo-90`.
- Used for: single-point elevation in the inventory, terrain grids in the 3D scene, and the
  elevation quantile behind the water plane.
- Licence: free and open (Copernicus DEM, ESA).

## Map geometry

**Natural Earth 1:110m**

- `https://raw.githubusercontent.com/nvkelso/natural-earth-vector/master/geojson/ne_110m_land.geojson` (138 KB)
- `…/ne_110m_rivers_lake_centerlines.geojson` (38 KB)
- Used for: coastline and river distance in the inventory, the atlas basemap, and the point-cloud
  globe in the hero.
- Licence: public domain. The atlas geometry is quantised to 0.05° in `tools/build_web_assets.py`,
  which brings 127 rings down to about 60 KB of JSON.

## Heritage inventory

**Wikidata**

- Query service: `https://qlever.cs.uni-freiburg.de/api/wikidata` (primary),
  `https://query.wikidata.org/sparql` (fallback).
- Designation: `P1435 = Q9259` (World Heritage Site), filtered as described in `METHOD.md`.
- Licence: CC0.

**UNESCO official list — not used.** `https://whc.unesco.org/en/list/xml/` sits behind a bot
challenge and returns an interstitial page rather than the XML. The inventory is therefore built
from Wikidata and described in the interface as a filtered sample. If an official export becomes
available, `pipeline/00_fetch_heritage.py` is the only file that needs to change.

## OpenStreetMap — not used

Overpass API returned 406 and 502 consistently from this host during the build. Building footprints
would have improved the massing layer; without them, massing stays schematic and is labelled as
such. Recorded here because a reviewer will reasonably ask why the buildings are boxes.

## Endpoints that were tested and rejected

| Endpoint | Result |
|---|---|
| `whc.unesco.org/en/list/xml/` | Cloudflare interstitial, no data |
| WDQS SPARQL | repeated TLS resets (`UNEXPECTED_EOF_WHILE_READING`), 429s |
| Overpass API | 406 / 502, unstable |
| `s3://sentinel-s1-l1c` | non-COG striped TIFF, window reads impractical |
| Sentinel-2 scenes at Bagerhat, Venice, Shibam | no usable pass inside the event window (see below) |

## Sites dropped during the build

Three candidates were tested and removed, which is itself part of the result:

- **Bagerhat (Bangladesh)** — monsoon-season passes at 30–35% cloud; the images were unusable for
  a before/during/after comparison.
- **Venice and its lagoon (Italy)** — the November 2019 acqua alta week had no cloud-free pass.
- **Shibam (Yemen)** — three passes at 0% cloud, but the wadi flood peak had already drained by
  the overpass: measured water share during the event was 0.0%.

Each one is an operational constraint that a disaster-risk workflow has to plan around, not an
argument against the method.

## Packaging

- **three.js 0.170.0** — vendored in `web/vendor/three/` (module build plus `OrbitControls`),
  MIT licence, so the page runs offline and does not depend on a CDN.
- **Fonts** — system stacks only (`Iowan Old Style`, Palatino, Georgia for text;
  `ui-monospace` for labels). No webfont request, no third-party tracking.