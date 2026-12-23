// ── Interpolation Helpers ──
//
// A traced line or curve is only read where it was traced. Outside it the chart publishes
// nothing (a line that leaves the frame, a curve that stops), so the helpers return null and
// the grid point is skipped. Holding the last traced value instead (the old behaviour) invented
// distances that were too short, e.g. DA20 10 000 ft above 18 °C read as the chart's 1000 m top.

// How far past a traced end still counts as on the line: 1% of the section's calibrated span
function sectionTolerancePx(section) {
  const px = cal[section].xPts.map(p => p.px);
  return px.length >= 2 ? (Math.max(...px) - Math.min(...px)) * 0.01 : 0;
}

// Left line: given a temperature, return the pixel Y on that altitude line, or null off the line
function leftLinePyAtTemp(line, tempC) {
  const realPts = line.points.map(p => {
    const r = pxToReal('left', p.px, p.py);
    return { temp: r.x, py: p.py };
  }).sort((a, b) => a.temp - b.temp);

  const xVals = cal.left.xVals;
  const tol = (Math.max(...xVals) - Math.min(...xVals)) * 0.01;
  if (tempC < realPts[0].temp - tol || tempC > realPts[realPts.length - 1].temp + tol) return null;
  // Within the tolerance past an end (tracing imprecision): the end value
  if (tempC <= realPts[0].temp) return realPts[0].py;
  if (tempC >= realPts[realPts.length - 1].temp) return realPts[realPts.length - 1].py;
  for (let i = 0; i < realPts.length - 1; i++) {
    if (tempC >= realPts[i].temp && tempC <= realPts[i + 1].temp) {
      const t = (tempC - realPts[i].temp) / (realPts[i + 1].temp - realPts[i].temp);
      return realPts[i].py + t * (realPts[i + 1].py - realPts[i].py);
    }
  }
  return null;
}

// Given a reference curve and a pixel X, return the pixel Y on that curve, or null off the curve
function curvePyAtPx(curve, targetPx, tolPx = 0) {
  const pts = [...curve.points].sort((a, b) => a.px - b.px);
  if (targetPx < pts[0].px - tolPx || targetPx > pts[pts.length - 1].px + tolPx) return null;
  if (targetPx <= pts[0].px) return pts[0].py;
  if (targetPx >= pts[pts.length - 1].px) return pts[pts.length - 1].py;
  for (let i = 0; i < pts.length - 1; i++) {
    if (targetPx >= pts[i].px && targetPx <= pts[i + 1].px) {
      const t = (targetPx - pts[i].px) / (pts[i + 1].px - pts[i].px);
      return pts[i].py + t * (pts[i + 1].py - pts[i].py);
    }
  }
  return null;
}

// True when a distance read off the chart lies inside the frame (the Y calibration's range)
function insideFrame(py) {
  if (py == null) return false;
  const vals = calY.pts.map(p => p.val);
  const lo = Math.min(...vals), hi = Math.max(...vals), tol = (hi - lo) * 0.005;
  const d = pyToDistance(py);
  return d >= lo - tol && d <= hi + tol;
}

// Follow reference curves from entryPx to targetPx given a crossover pixel Y; null when fewer
// than two curves span both X positions (no guessing from curves that stop short).
function followCurves(refCurves, crossoverPy, entryPx, targetPx, tolPx = 0) {
  if (refCurves.length === 0) return crossoverPy;
  if (crossoverPy == null) return null;

  const curves = refCurves.filter(c => curvePyAtPx(c, entryPx, tolPx) != null && curvePyAtPx(c, targetPx, tolPx) != null);
  if (curves.length < 2) return null;

  const order = curves.map((c, i) => ({ idx: i, entryPy: curvePyAtPx(c, entryPx, tolPx) }))
    .sort((a, b) => a.entryPy - b.entryPy);

  const sortedEntryPy = order.map(o => o.entryPy);
  const sortedTargetPy = order.map(o => curvePyAtPx(curves[o.idx], targetPx, tolPx));

  for (let i = 0; i < sortedEntryPy.length - 1; i++) {
    const yA = sortedEntryPy[i], yB = sortedEntryPy[i + 1];
    if (crossoverPy >= yA && crossoverPy <= yB) {
      const f = (yB === yA) ? 0 : (crossoverPy - yA) / (yB - yA);
      return sortedTargetPy[i] + f * (sortedTargetPy[i + 1] - sortedTargetPy[i]);
    }
  }

  // Outside the curves that span the move: no extrapolation (it can err short), the point is left
  // out and rPerf uses the nearest published value instead
  return null;
}

// ── Section helpers ──

function isSectionActive(section) {
  return cal[section].done && lines.some(l => l.side === section);
}

function processSection(section, crossoverPy, targetXVal) {
  let refCurves = lines.filter(l => l.side === section);
  if (refCurves.length === 0) return crossoverPy;
  if (crossoverPy == null) return null;

  // For the wind section, entry is at 0 kt (the crossover from the previous section).
  // For other sections, entry is at the leftmost calibrated X value.
  let entryXVal;
  if (section === 'headwind') {
    entryXVal = 0; // Wind section: crossover is always at 0 kt
  } else {
    // Use the leftmost calibrated value (e.g., 0 m for obstacle)
    entryXVal = Math.min(...cal[section].xVals);
  }

  // If target equals entry, no change
  if (Math.abs(targetXVal - entryXVal) < 1e-6) return crossoverPy;

  const entryPx = realXToPx(section, entryXVal);
  const targetPx = realXToPx(section, targetXVal);
  const tol = sectionTolerancePx(section);

  if (section === 'headwind') {
    // Only follow curves that move the distance the physical way: shorter into a headwind, longer
    // with a tailwind. Guide lines drawn for another purpose (e.g. dashed lines in the tailwind
    // area) would otherwise be mixed with the wind curves and give meaningless factors.
    refCurves = refCurves.filter(c => {
      const a = curvePyAtPx(c, entryPx, tol), b = curvePyAtPx(c, targetPx, tol);
      if (a == null || b == null) return false;
      const dEntry = pyToDistance(a), dTarget = pyToDistance(b);
      return targetXVal > entryXVal ? dTarget <= dEntry : dTarget >= dEntry;
    });
  }
  return followCurves(refCurves, crossoverPy, entryPx, targetPx, tol);
}

function readDistance(py) {
  return pyToDistance(py);
}

// Compute distance for one (alt, temp, weight) combo at a given wind value.
// Returns the distance in meters from the last active section, or null when any section's
// reading leaves the traced lines or the chart's frame (the POH publishes no value there).
function computeOnePoint(leftLine, temp, wt, rightCurves, entryPx, windVal, hasHeadwind, hasObstacle, obstacleX) {
  const crossoverPy = leftLinePyAtTemp(leftLine, temp);
  if (!insideFrame(crossoverPy)) return null;
  const targetPx = realXToPx('right', wt);
  let py = followCurves(rightCurves, crossoverPy, entryPx, targetPx, sectionTolerancePx('right'));
  if (!insideFrame(py)) return null;

  if (hasHeadwind) {
    py = processSection('headwind', py, windVal);
    if (!insideFrame(py)) return null;
  }

  if (hasObstacle) {
    py = processSection('obstacle', py, obstacleX);
    if (!insideFrame(py)) return null;
  }

  return readDistance(py);
}

// ── Compute Grid ──
let gridData = [];
let computedWindFactors = null; // { headwindPctPerKt, tailwindPctPerKt }

function computeGrid() {
  const leftLines = lines.filter(l => l.side === 'left');
  const rightCurves = lines.filter(l => l.side === 'right');

  if (leftLines.length === 0 || rightCurves.length === 0) {
    setInfo('Need altitude lines on OAT section and reference curves on Gross Weight section.'); return;
  }
  if (!cal.left.done || !cal.right.done || !calY.done) {
    setInfo('OAT, Gross Weight, and Y axis must be calibrated first.'); return;
  }

  const hasHeadwind = isSectionActive('headwind');
  const hasObstacle = isSectionActive('obstacle');

  if (hasHeadwind && !cal.headwind.done) {
    setInfo('Wind section has curves but is not calibrated.'); return;
  }
  if (hasObstacle && !cal.obstacle.done) {
    setInfo('Obstacle section has curves but is not calibrated.'); return;
  }

  const weights = document.getElementById('weights').value.split(',').map(s => parseFloat(s.trim())).filter(n => !isNaN(n));
  if (weights.length === 0) { setInfo('Enter at least one weight.'); return; }

  // Warn if weights are outside calibrated range
  const calWeights = cal.right.xVals;
  const minCal = Math.min(...calWeights);
  const maxCal = Math.max(...calWeights);
  const outOfRange = weights.filter(w => w < minCal || w > maxCal);
  if (outOfRange.length > 0) {
    setInfo(`Warning: weights [${outOfRange.join(', ')}] are outside calibrated range (${minCal}–${maxCal} kg). Results may be inaccurate.`);
  }

  // 0 °C is a valid limit: only an empty or unreadable field falls back to the default
  // (`|| -20` turned a 0 °C limit into -20/+40 and sampled temperatures outside the chart)
  const numOr = (id, dflt) => { const v = parseFloat(document.getElementById(id).value); return Number.isFinite(v) ? v : dflt; };
  const tFrom = numOr('temp-from', -20);
  const tTo = numOr('temp-to', 40);
  const tStep = parseFloat(document.getElementById('temp-step').value) || 5;
  if (tStep <= 0) { setInfo('Temperature step must be positive.'); return; }
  const temps = [];
  for (let t = tFrom; t <= tTo + 0.001; t += tStep) temps.push(Math.round(t * 10) / 10);

  // Parse wind samples
  const windSamples = hasHeadwind
    ? document.getElementById('wind-samples').value.split(',').map(s => parseFloat(s.trim())).filter(n => !isNaN(n) && n !== 0)
    : [];

  const obstacleVals = hasObstacle ? [0, 15] : [null];

  // Entry X = leftmost extent of the weight section's reference curves
  // (where you cross over from the OAT section)
  let entryPx = Infinity;
  for (const c of rightCurves) {
    for (const p of c.points) {
      if (p.px < entryPx) entryPx = p.px;
    }
  }
  const altValues = [...new Set(leftLines.map(l => l.value))];

  gridData = [];
  let offChart = 0;

  // %/kt over the wind samples the chart can be read at (null when none can). rPerf applies it as a
  // straight line, but the wind curves are not straight, so take the conservative sample: the
  // smallest headwind credit and the largest tailwind penalty (an average over-credits strong winds).
  // A tailwind reading that is not longer than the no-wind distance is not a reading: near the
  // chart's edge the wind curves end and the held end value gives the same height. Written as 0 it
  // would be "not set" in rPerf, and blended with its neighbours it would shrink their penalty: skip it.
  const windFactor = (samples, baseDist, readAt, pick) => {
    const f = samples.map(kt => {
      const d = readAt(kt);
      if (d == null || (kt < 0 && d <= baseDist)) return null;
      return Math.abs(((d - baseDist) / baseDist) * 100 / Math.abs(kt));
    }).filter(v => v != null);
    return f.length ? Math.round(pick(...f) * 100) / 100 : null;
  };

  for (const alt of altValues) {
    const leftLine = leftLines.find(l => l.value === alt);
    if (!leftLine) continue;

    for (const temp of temps) {
      for (const wt of weights) {
        for (const obsX of obstacleVals) {
          // Baseline: compute at 0 kt wind
          const baseDist = computeOnePoint(leftLine, temp, wt, rightCurves, entryPx, 0, hasHeadwind, hasObstacle, obsX);
          if (baseDist == null) { offChart++; continue; } // not published: leave it out, never clamp

          // Per-point wind factors (samples off the chart, e.g. beyond its wind axis, are skipped)
          let hwPctPerKt = null, twPctPerKt = null;
          if (hasHeadwind && baseDist > 0) {
            const readAt = kt => computeOnePoint(leftLine, temp, wt, rightCurves, entryPx, kt, true, hasObstacle, obsX);
            hwPctPerKt = windFactor(windSamples.filter(v => v > 0), baseDist, readAt, Math.min);
            twPctPerKt = windFactor(windSamples.filter(v => v < 0), baseDist, readAt, Math.max);
          }

          gridData.push({
            weightKg: wt,
            pressureAltitudeFt: alt,
            temperatureC: temp,
            // Whole metres, rounded UP: rounding to nearest could publish up to 0.5 m short (the
            // epsilon keeps a reading that is a whole number up to float noise from gaining 1 m)
            distanceM: Math.ceil(baseDist - 1e-6),
            distType: hasObstacle ? (obsX === 0 ? 'groundroll' : 'over50') : null,
            hwPctPerKt,
            twPctPerKt,
          });
        }
      }
    }
  }

  // Compute average wind correction factors (for status display and JSON export)
  computedWindFactors = null;
  if (hasHeadwind) {
    const hwVals = gridData.filter(r => r.hwPctPerKt != null).map(r => r.hwPctPerKt);
    const twVals = gridData.filter(r => r.twPctPerKt != null).map(r => r.twPctPerKt);
    computedWindFactors = {
      headwindPctPerKt: hwVals.length > 0 ? Math.round(hwVals.reduce((a, b) => a + b, 0) / hwVals.length * 100) / 100 : 0,
      tailwindPctPerKt: twVals.length > 0 ? Math.round(twVals.reduce((a, b) => a + b, 0) / twVals.length * 100) / 100 : 0,
    };
  }

  // Build output text
  const chartType = document.getElementById('chart-type').value;
  const out = document.getElementById('output');
  const wf = computedWindFactors;
  const hwCol = chartType === 'takeoff' ? 'headwindTO%/kt' : 'headwindLDG%/kt';
  const twCol = chartType === 'takeoff' ? 'tailwindTO%/kt' : 'tailwindLDG%/kt';
  const hasWindCols = hasHeadwind;

  if (hasObstacle) {
    const grCol = chartType === 'takeoff' ? 'takeoffGroundRollM' : 'landingGroundRollM';
    const ovCol = chartType === 'takeoff' ? 'takeoffOver50M' : 'landingOver50M';

    const merged = new Map();
    for (const r of gridData) {
      const key = `${r.weightKg}|${r.pressureAltitudeFt}|${r.temperatureC}`;
      if (!merged.has(key)) merged.set(key, { weightKg: r.weightKg, pressureAltitudeFt: r.pressureAltitudeFt, temperatureC: r.temperatureC, hwPctPerKt: r.hwPctPerKt, twPctPerKt: r.twPctPerKt });
      const m = merged.get(key);
      if (r.distType === 'groundroll') m.groundRollM = r.distanceM;
      else m.over50M = r.distanceM;
    }

    const header = `weightKg,pressureAltitudeFt,temperatureC,${grCol},${ovCol}${hasWindCols ? `,${hwCol},${twCol}` : ''}`;
    const rows = [...merged.values()].map(r => {
      let row = `${r.weightKg},${r.pressureAltitudeFt},${r.temperatureC},${r.groundRollM ?? ''},${r.over50M ?? ''}`;
      if (hasWindCols) row += `,${r.hwPctPerKt ?? ''},${r.twPctPerKt ?? ''}`;
      return row;
    });
    out.value = header + '\n' + rows.join('\n');
  } else {
    const distCol = getDistanceColumnName();
    const header = `weightKg,pressureAltitudeFt,temperatureC,${distCol}${hasWindCols ? `,${hwCol},${twCol}` : ''}`;
    const rows = gridData.map(r => {
      let row = `${r.weightKg},${r.pressureAltitudeFt},${r.temperatureC},${r.distanceM}`;
      if (hasWindCols) row += `,${r.hwPctPerKt ?? ''},${r.twPctPerKt ?? ''}`;
      return row;
    });
    out.value = header + '\n' + rows.join('\n');
  }

  const uniquePoints = hasObstacle ? new Set(gridData.map(r => `${r.weightKg}|${r.pressureAltitudeFt}|${r.temperatureC}`)).size : gridData.length;
  let msg = `Computed ${uniquePoints} data points (0 kt wind baseline).`;
  if (offChart) msg += ` ${offChart} off the chart (beyond a traced line or the frame) left out: the POH publishes no value there.`;
  if (wf) {
    msg += ` Avg wind factors: headwind ${wf.headwindPctPerKt}%/kt, tailwind ${wf.tailwindPctPerKt}%/kt (per-point values in CSV).`;
  }
  if (hasObstacle) msg += ' Both ground roll and over 50ft computed.';
  setInfo(msg);
}

function getDistanceColumnName() {
  const chartType = document.getElementById('chart-type').value;
  const distType = document.getElementById('dist-type').value;
  if (chartType === 'takeoff') {
    return distType === 'groundroll' ? 'takeoffGroundRollM' : 'takeoffOver50M';
  } else {
    return distType === 'groundroll' ? 'landingGroundRollM' : 'landingOver50M';
  }
}

async function exportCSV() {
  if (gridData.length === 0) { setInfo('Compute the grid first.'); return; }

  const chartType = document.getElementById('chart-type').value;
  const hasObstacle = isSectionActive('obstacle');
  let csv;

  const wf = computedWindFactors;
  const hwCol = chartType === 'takeoff' ? 'headwindTO%/kt' : 'headwindLDG%/kt';
  const twCol = chartType === 'takeoff' ? 'tailwindTO%/kt' : 'tailwindLDG%/kt';
  const hasWindCols = isSectionActive('headwind');

  if (hasObstacle) {
    const grCol = chartType === 'takeoff' ? 'takeoffGroundRollM' : 'landingGroundRollM';
    const ovCol = chartType === 'takeoff' ? 'takeoffOver50M' : 'landingOver50M';

    const merged = new Map();
    for (const r of gridData) {
      const key = `${r.weightKg}|${r.pressureAltitudeFt}|${r.temperatureC}`;
      if (!merged.has(key)) merged.set(key, { weightKg: r.weightKg, pressureAltitudeFt: r.pressureAltitudeFt, temperatureC: r.temperatureC, hwPctPerKt: r.hwPctPerKt, twPctPerKt: r.twPctPerKt });
      const m = merged.get(key);
      if (r.distType === 'groundroll') m.groundRollM = r.distanceM;
      else m.over50M = r.distanceM;
    }

    const header = `weightKg,pressureAltitudeFt,temperatureC,${grCol},${ovCol}${hasWindCols ? `,${hwCol},${twCol}` : ''}`;
    const rows = [...merged.values()].map(r => {
      let row = `${r.weightKg},${r.pressureAltitudeFt},${r.temperatureC},${r.groundRollM ?? ''},${r.over50M ?? ''}`;
      if (hasWindCols) row += `,${r.hwPctPerKt ?? ''},${r.twPctPerKt ?? ''}`;
      return row;
    });
    csv = header + '\n' + rows.join('\n');
  } else {
    const distCol = getDistanceColumnName();
    const header = `weightKg,pressureAltitudeFt,temperatureC,${distCol}${hasWindCols ? `,${hwCol},${twCol}` : ''}`;
    const rows = gridData.map(r => {
      let row = `${r.weightKg},${r.pressureAltitudeFt},${r.temperatureC},${r.distanceM}`;
      if (hasWindCols) row += `,${r.hwPctPerKt ?? ''},${r.twPctPerKt ?? ''}`;
      return row;
    });
    csv = header + '\n' + rows.join('\n');
  }

  const baseName = imgName ? imgName.replace(/\.[^.]+$/, '') : chartType + '_performance';
  let name;
  try {
    name = await saveFile(`${baseName}_${chartType}.csv`, csv, 'text/csv', '.csv', 'Performance CSV');   // project.js
  } catch (e) { setInfo('Export failed: ' + e.message); return; }
  if (!name) { setInfo('Export cancelled.'); return; }
  let msg = `Exported as ${name}`;
  if (wf) {
    msg += ` | Avg wind: HW ${wf.headwindPctPerKt}%/kt, TW ${wf.tailwindPctPerKt}%/kt`;
  }
  setInfo(msg);
}
