# Notes toward a Digital Innovation Hub

These notes are about the part of the UNESCO brief that is not remote sensing: the Digital
Innovation Hub, which has to know which tools exist, who actually uses them, and which of them are
worth recommending to a national heritage agency with two staff and no GIS licence.

They are written from what building this repository exposed, not from a survey of the field. Treat
them as a working method plus a first pass of evidence, not as a finished assessment.

## 1. A tool assessment frame that survives contact with a ministry

Most "digital tool" inventories are lists. A list answers *what exists*. A ministry needs *what to
do on Monday*, which is a different question. The frame used here scores any candidate tool on five
axes, each answerable in under an hour by someone who is not a developer:

| Axis | The question asked | Why it discriminates |
|---|---|---|
| Data dependency | Does it need data the agency does not already hold? | The binding constraint in most heritage agencies is not software, it is a licensed imagery subscription or a lidar survey that was never flown |
| Entry cost | Can it be run by one person with a laptop and no procurement? | A tool that needs a server is a two-year budget cycle |
| Failure visibility | When it is wrong, does it say so? | Optical water indices silently fail on mudflows; a tool that reports "no change" with no confidence is worse than no tool |
| Output legibility | Can the result be pasted into a nomination file or a ministry memo? | A GeoTIFF is not an output. A one-page PDF with a date, a footprint and a percentage is |
| Exit cost | What happens when the donor funding ends? | Open formats and local files survive; SaaS seats do not |

This repository is a worked example of the frame applied to itself: it scores well on entry cost and
exit cost, and badly on failure visibility, which is exactly why the Chan Chan chapter is written as
a negative control rather than dropped. A tool inventory that only lists successes is marketing.

## 2. What the user research would actually need to answer

The Hub's user analysis tends to collapse into personas — "the site manager", "the policy officer".
Both are real, but neither is a decision-maker for a digital tool. The useful segmentation is by
*what the person is trying to produce this month*:

- **A nomination or state-of-conservation dossier.** Needs static, citable, dated evidence. Tolerates
  a two-week turnaround. Cannot tolerate an interactive tool that requires a browser.
- **A rapid post-disaster situation report.** Needs an answer in 48 hours, at low precision, with the
  uncertainty stated. Tolerates a screenshot.
- **A monitoring baseline that will be repeated annually.** Needs reproducibility above all: same
  sensor, same window, same code, versioned.
- **A funding proposal.** Needs a number that survives a reviewer's scepticism — which usually means
  a range and a method, not a point estimate.

Each of these wants a different artefact from the same pipeline. One of the design decisions in this
repository follows from that: the same run emits a raster, a JSON of numbers, a set of figures and a
3D scene, because those four are what the four audiences above will actually open.

## 3. Curation: what a Hub should host, and what it should point at

A Hub that hosts everything becomes a link farm. A workable rule is to host only what the Hub can
keep running, and to *point at* everything else with a one-line note on its failure mode.

Host (small, stable, re-runnable):

- curated scripts and notebooks with pinned environments;
- region-specific recipes: which sensor, which season, which threshold range;
- a register of hazard events with dates and footprints, because every downstream analysis needs it
  and no single agency maintains it;
- the failure catalogue — negative results, cloud gaps, sensor limits.

Point at (large, maintained elsewhere):

- imagery archives (Copernicus, Landsat, Planet);
- cloud compute (the Copernicus Data Space, Earth Engine);
- 3D viewers and formats (three.js, glTF, Blender).

The negative-results register is the part nobody builds and everybody needs. Three of the five sites
first chosen for this project were dropped because no cloud-free pass existed inside the event
window: Bagerhat, Venice and Shibam. That is a finding about the sensor, not a failure of the
analysis, and it is the kind of finding that saves the next analyst three weeks.

## 4. What this project would do differently at Hub scale

- **One sensor is not a system.** Adding Sentinel-1 would close the mudflow gap; the reason it is
  absent here is technical (GRD products are not cloud-optimised, so windowed reads from object
  storage are not possible without a preprocessing tier) and that constraint is itself a Hub design
  question: somebody has to run that tier.
- **Sampling is the weak point.** The inventory used here is a Wikidata subset of 1,114 properties,
  filtered to those with inscribed criteria, not the official list. At Hub scale the register should
  be the authoritative one, with the subsetting made explicit in the interface — which is why the
  atlas on the site says "sample" and not "all World Heritage".
- **The 3D layer is a communication device, not a measurement.** It is honest about that: terrain and
  water extent are measured, monument massing is schematic and labelled so.