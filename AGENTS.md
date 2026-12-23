# rPerf Tools

Browser tools that turn graphical POH performance charts into CSV data for the **rPerf** Flutter app (separate repo). Reading values off charts by hand is slow and error-prone; here the user traces the chart lines once and the tool extracts a full grid of data points. The user is a private pilot: target aircraft are the Robin DR400 (2-section charts, French DGAC-format POH) and the Diamond DA20 (4-section charts with wind and obstacle). Charts are scanned or photographed, so image quality varies. Accuracy matters: this data feeds real flight-planning decisions.

## Hard constraints

- **No build tooling and no external dependencies.** Vanilla HTML/CSS/JS that must work offline by opening `index.html` directly in a browser. Don't add npm, bundlers or CDNs.
- Dark theme UI (navy/dark blue palette).
- The output CSV column names are a contract with rPerf's importer; change them only together with `rPerf`.

## Layout

- `poh-chart-digitizer/`: `index.html`, `style.css`, `calibration.js`, `tracing.js`, `compute.js`, `project.js`, `app.js`, plus `projects/` (saved project JSON files).
- `aircraft-profile-generator/`: `index.html`, `style.css`, `app.js`.
- `docs/images/`: documentation images. `data-format.md`: the CSV format.

## Two-tool workflow

1. **POH Chart Digitizer**: digitize one chart at a time (takeoff or landing) and export a CSV of distances, with wind correction factors when the chart has a wind section.
2. **Aircraft Profile Generator**: load several digitized CSVs, merge them on `weightKg` + `pressureAltitudeFt` + `temperatureC` (exact string match, no conversion), add aircraft metadata and correction factors (auto-filled from the CSVs as soon as they are loaded, into empty fields only, never over a typed value: smallest headwind credit, largest tailwind penalty, first slope value; a factor the CSVs lack stays empty), edit in a table (edit/add/delete rows, raw CSV view), and export the final 19-column rPerf CSV. One runway type per export.

## How the charts work (core domain model)

POH charts have up to four sections that chain left to right and share one pixel Y axis:

1. **Outside Air Temperature (OAT)**: temperature on X, with labeled **altitude lines**. Enter at a temperature, go up to the altitude line, cross horizontally into the next section.
2. **Gross Weight**: weight (kg) on X, distance (m) on Y. Unlabeled **reference curves** define an interpolation field.
3. **Wind** *(optional)*: wind (kt) on X; negative = tailwind, positive = headwind.
4. **Obstacle height** *(optional)*: obstacle height (m) on X.

Key points, and frequent sources of mistakes:
- Only the OAT section has altitude lines. The reference curves in the other sections are guide lines: they are **not** paired with altitudes and carry no altitude labels.
- Each section is a flow field: enter at the crossover Y from the previous section, find its fractional position between the curves at the entry X, keep that fraction to the target X. That output Y becomes the next section's input.
- **Off the chart = no value, never a clamped one.** A grid point is left out of the CSV when any reading falls outside what was traced: a temperature past the end of its altitude line, a crossover outside the curves that span both X positions (no extrapolation; fewer than two such curves = no reading), or a reading outside the frame (Y calibration range ± 0.5%). A traced end counts up to 1% of the section's calibrated span past it (tracing imprecision). Holding the last value instead made the DA20 sample read 1008 m where the chart leaves its 1000 m frame (10 000 ft above 18 °C). rPerf then uses the nearest published value below, or errors above.
- Wind curves are only followed where they move the distance the physical way (shorter into a headwind, longer with a tailwind): the DA20 chart's dashed guide lines in the tailwind area were otherwise mixed in and gave tailwind factors near 0.
- Sections are optional: a section with no calibration or curves is skipped.

## Calibration

- Per section, N reference clicks per axis; pixel ↔ real conversion is piecewise linear between them (handles non-linear axes on scans). No curve fitting: the user adds points where lines bend.
- Gross Weight is calibrated first (X and Y) because its Y axis is the distance readout.
- OAT needs X (temperature) only: the crossover works in raw pixel Y.
- Wind and Obstacle: X and Y.
- Defaults: weight 800/900/1000 kg; distance 0/1000 m; OAT −20…40 °C every 10; wind −10/0/10/20 kt; obstacle 0/15 m. All can be edited.
- Calibration colors: OAT cyan, Gross Weight yellow, Wind magenta, Obstacle green.

## Computation (`compute.js`)

For each altitude × temperature × weight (temperatures −20…40 °C step 5 by default, configurable):
1. OAT: pixel Y on the altitude line at that temperature (`leftLinePyAtTemp`).
2. Gross Weight: follow the curves from the entry X (leftmost curve point) to the weight (`followCurves`).
3. Wind (if active): distances are always computed at **0 kt** (the baseline). For each user wind sample, `pctPerKt = (dWind − dBase) / dBase / |kt| × 100`; samples the chart can't be read at (e.g. −10 kt on a chart that stops at −5) are skipped. Per point, the CSV gets the **smallest** headwind value and the **largest** tailwind value: rPerf applies the factor as a straight line and the curves flatten with wind, so an average over-credits strong headwinds. The status bar shows the mean of the per-point values.
4. Obstacle (if active): run at 0 m (ground roll) and 15 m (over 50 ft), producing both distance columns from one chart (the distance-type dropdown is hidden).
5. Read the distance from the last active section's Y calibration, rounded **up** to whole metres (rounding to nearest published up to 0.5 m short).

The frame is the Y calibration's range: a reading above the highest calibrated value is dropped as off the chart. So calibrate Y up to the frame's top line, even when its last label is lower (DR400 landing: labels stop at 650 m, the frame and guide lines reach 700 m).

## Output CSV

- Digitizer: `weightKg, pressureAltitudeFt, temperatureC` + distance column(s) (`takeoffGroundRollM` / `takeoffOver50M` or `landingGroundRollM` / `landingOver50M`) + `headwindTO%/kt, tailwindTO%/kt` (or the LDG variants) when the wind section is active.
- Temperature is always absolute OAT `temperatureC`; rPerf also stores and interpolates on OAT. Nobody converts.
- Profile generator: the full 19-column rPerf format (metadata repeated on every row). Text fields are quoted like rPerf's `_csvEscape` (comma or quote → `"…"`, quotes doubled; newlines become spaces).
- **Empty is not 0.** A form field left empty, or a cell with no value, is written as an empty cell, never `0`: rPerf reads an empty grass penalty as "not set" (grass is then refused) but `0` as "no penalty", and a `0` tailwind factor means a tailwind changes nothing. So the grass penalty and wind factor fields start empty ("from POH"), and number fields are never read with `parseFloat(x) || default` (that turns a real 0, e.g. a 0 °C limit, into the default).

## Save / load (digitizer)

Project JSON holds calibration for all sections, traced lines, altitude and curve configs, the computed grid and the Compute & Export settings; the filename matches the image. The image itself is not saved and must be reloaded. Loading stays compatible with the old 2-point calibration and single-section curve formats; keep it that way.

## UI notes

- Digitizer: resizable left sidebar (260–600 px) with the 10-step workflow, canvas main area (mouse-wheel zoom), bottom status bar with live real-world coordinates.
- Optional sections are dimmed to 70% and brighten on hover; each has a Reset.
- Trace button turns red and is disabled while tracing; Done turns green; Undo/Done are disabled outside trace mode.

## Known limitations

- No curve smoothing: accuracy depends on the user placing enough points.
- No visual preview of the computed crossover paths.
- The image is not stored in the project file.

<!-- trail:start -->
## Trail — repo context graph

This repo is indexed in `.trail/cache/`: small linked markdown nodes that explain each
system and carry exact file:line spans, kept in sync with the code through git.

For ANY task here — understanding how something works, finding where code lives,
or scoping a change — get context from the graph before grepping or opening
source files. Re-ask freely (it's cheap) and reuse literal identifiers you
already have (symbol, error string, file name) as the query. New to this repo?
Run `trail map` first — a token-budgeted orientation (dir clusters, hubs,
hotspots), no LLM, no key.

- Run `trail ask "<your question>" --source` → ranked nodes with the relevant
  code spans inlined (each hit's ≤8-line crux by default; `--full` for whole
  definitions when the crux isn't enough). Match the tool to the task shape:
  for understanding or editing, the top node IS the answer — cite its
  `covers:` file:line spans and edit straight from `--source`. For
  exhaustive tasks ("every occurrence / every caller of this pattern"), ranked
  results are top-N, not complete — run `trail grep "<literal>"` instead
  (exhaustive over indexed files, grouped by enclosing symbol), falling back
  to raw `grep -rn` only for unindexed files.
- `trail skeleton <file>` → every definition's signature + span, ~10× cheaper
  than reading the file; use it to skim an API surface.
- `trail callers <symbol>` gives precomputed, exact edges — who calls this.
  Add `--direction out` for what it calls, or `--depth N` to walk
  transitively for the full blast radius. For structural questions, skip
  ranking and use this directly.
- Or browse: `.trail/cache/INDEX.md` lists every node; follow the links.
- Monorepos and folders of multiple repos rank fairly across sub-projects —
  hits carry `[scope/]` labels naming which one they're from. Narrow with
  `trail ask "<task>" --in <scope>/` once you know where you're working.

If a returned span is truncated ("+N more lines"), open the file at that exact
range before finalizing. Only open source files when a node genuinely lacks a
needed detail, and then at the exact file:line the node points to — never
re-read whole files.

After big code changes, refresh the graph with `trail build` (deterministic,
no API key, $0).
<!-- trail:end -->
