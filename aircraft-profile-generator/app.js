const BASE_KEY_COLS = ['weightKg', 'pressureAltitudeFt'];
const TEMP_COL = 'temperatureC';
const DIST_COLS = ['takeoffGroundRollM', 'takeoffOver50M', 'landingGroundRollM', 'landingOver50M'];
const FACTOR_COLS = ['headwindTO%/kt', 'tailwindTO%/kt', 'headwindLDG%/kt', 'tailwindLDG%/kt', 'slopeTO%/%', 'slopeLDG%/%'];
let mergedPoints = [];
let foundDistCols = [];

// ── CSV parsing ──

function parseCSV(text) {
  const lines = text.trim().split('\n');
  const headers = lines[0].split(',').map(h => h.trim());
  return lines.slice(1).map(l => {
    const vals = l.split(',').map(v => v.trim());
    const obj = {};
    headers.forEach((h, i) => obj[h] = vals[i] || '');
    return obj;
  });
}

async function readFiles() {
  const files = document.getElementById('csvFiles').files;
  if (!files.length) return [];
  const all = [];
  for (const file of files) {
    const text = await file.text();
    all.push(...parseCSV(text));
  }
  return all;
}

function getKeyCols() {
  return [...BASE_KEY_COLS, TEMP_COL];
}

function makeKey(row) {
  return getKeyCols().map(k => row[k] || '').join('|');
}

// ── Generate ──

async function generate() {
  const status = document.getElementById('genStatus');
  const rows = await readFiles();
  if (rows.length === 0) { status.textContent = 'Load at least one CSV.'; status.className = 'status error'; return; }

  foundDistCols = DIST_COLS.filter(c => rows.some(r => r[c] && r[c] !== ''));
  if (foundDistCols.length === 0) { status.textContent = 'No distance columns found in CSVs.'; status.className = 'status error'; return; }

  const KEY_COLS = getKeyCols();
  const map = new Map();
  for (const row of rows) {
    const key = makeKey(row);
    if (!map.has(key)) {
      const base = {};
      KEY_COLS.forEach(k => base[k] = row[k]);
      map.set(key, base);
    }
    const merged = map.get(key);
    for (const c of [...DIST_COLS, ...FACTOR_COLS]) {
      if (row[c] && row[c] !== '') merged[c] = row[c];
    }
  }
  mergedPoints = [...map.values()];

  renderTable();
  status.textContent = `${mergedPoints.length} points, columns: ${foundDistCols.join(', ')}`;
  status.className = 'status';
  autofillFactors(rows);
}

// ── Correction factors from the loaded CSVs ──

const FACTOR_FIELDS = {
  'headwindTO%/kt': ['hwTo', Math.min], 'tailwindTO%/kt': ['twTo', Math.max],
  'headwindLDG%/kt': ['hwLdg', Math.min], 'tailwindLDG%/kt': ['twLdg', Math.max],
  'slopeTO%/%': ['slopeTo', null], 'slopeLDG%/%': ['slopeLdg', null],
};

// A field the pilot types in is theirs: autofill never touches it again
for (const [formId] of Object.values(FACTOR_FIELDS)) {
  document.getElementById(formId).addEventListener('input', e => delete e.target.dataset.auto);
}

// Fills the aircraft-wide factor fields from the CSVs, conservatively: the smallest headwind
// credit and the largest tailwind penalty; slope: the first value found. Only fields that are
// empty or were filled by a previous load are written, so a value the pilot typed is never
// overwritten, and a factor the new CSVs don't have is emptied again rather than left stale.
function autofillFactors(rows) {
  const filled = [];
  for (const [csvCol, [formId, pick]] of Object.entries(FACTOR_FIELDS)) {
    const field = document.getElementById(formId);
    const isAuto = field.dataset.auto === '1';
    if (field.value.trim() !== '' && !isAuto) continue;
    const vals = rows.map(r => parseFloat(r[csvCol])).filter(v => Number.isFinite(v) && v > 0);
    if (vals.length) {
      field.value = String(pick ? pick(...vals) : vals[0]);
      field.dataset.auto = '1';
      const range = Math.min(...vals) === Math.max(...vals) ? `${vals[0]}` : `${Math.min(...vals)}–${Math.max(...vals)}`;
      filled.push(`${csvCol} = ${field.value} (CSV ${range} on ${vals.length} points)`);
    } else if (isAuto) {
      field.value = '';
      delete field.dataset.auto;
    }
  }
  return filled;
}

async function loadFiles() {
  const load = document.getElementById('loadStatus');
  const rows = await readFiles();
  const n = document.getElementById('csvFiles').files.length;
  if (!rows.length) { load.textContent = n ? 'No rows found.' : ''; return; }
  const filled = autofillFactors(rows);
  load.textContent = `Loaded ${rows.length} rows from ${n} file(s). `
    + (filled.length ? `Correction factors filled from the CSVs: ${filled.join('; ')}. Points keep their own values.`
                     : 'No correction factors in the CSVs: enter them from the POH, or leave empty.');
}

// ── Editable table ──

function getVisibleCols() {
  const factorsPresent = FACTOR_COLS.filter(c => mergedPoints.some(r => r[c] && r[c] !== ''));
  return [...getKeyCols(), ...foundDistCols, ...factorsPresent];
}

function renderTable() {
  const wrap = document.getElementById('table-wrap');
  const cols = getVisibleCols();
  if (mergedPoints.length === 0 || cols.length === 0) { wrap.innerHTML = ''; return; }

  const shortNames = {
    weightKg: 'Wt(kg)', pressureAltitudeFt: 'PA(ft)',
    temperatureC: 'OAT(°C)',
    takeoffGroundRollM: 'TO GR(m)', takeoffOver50M: 'TO 50(m)',
    landingGroundRollM: 'LDG GR(m)', landingOver50M: 'LDG 50(m)',
    'headwindTO%/kt': 'HW TO', 'tailwindTO%/kt': 'TW TO',
    'headwindLDG%/kt': 'HW LDG', 'tailwindLDG%/kt': 'TW LDG',
    'slopeTO%/%': 'Slope TO', 'slopeLDG%/%': 'Slope LDG',
  };

  let html = '<table><thead><tr>';
  html += cols.map(c => `<th>${shortNames[c] || c}</th>`).join('');
  html += '<th></th></tr></thead><tbody>';
  mergedPoints.forEach((pt, ri) => {
    html += '<tr>';
    cols.forEach(c => {
      html += `<td><input value="${pt[c] || ''}" onchange="editCell(${ri},'${c}',this.value)"></td>`;
    });
    html += `<td class="del-cell"><button onclick="deleteRow(${ri})">✕</button></td>`;
    html += '</tr>';
  });
  html += '</tbody></table>';
  wrap.innerHTML = html;

  const out = document.getElementById('output');
  if (out.style.display !== 'none') out.value = buildCSV();
}

function editCell(rowIdx, col, val) {
  mergedPoints[rowIdx][col] = val;
  const out = document.getElementById('output');
  if (out.style.display !== 'none') out.value = buildCSV();
}

function deleteRow(rowIdx) {
  mergedPoints.splice(rowIdx, 1);
  renderTable();
}

function addRow() {
  if (mergedPoints.length === 0 && foundDistCols.length === 0) return;
  const pt = {};
  getKeyCols().forEach(k => pt[k] = '');
  DIST_COLS.forEach(k => pt[k] = '');
  FACTOR_COLS.forEach(k => pt[k] = '');
  mergedPoints.push(pt);
  renderTable();
  const wrap = document.getElementById('table-wrap');
  wrap.scrollTop = wrap.scrollHeight;
}

function toggleRaw() {
  const out = document.getElementById('output');
  if (out.style.display === 'none') {
    out.value = buildCSV();
    out.style.display = '';
  } else {
    out.style.display = 'none';
  }
}

// ── Build output ──

// A number field, or '' when it is empty or unreadable. Never 0 for "not filled in": rPerf
// reads an empty grass penalty as "not set" and refuses grass, but 0 as "no penalty at all".
function numField(id) {
  const v = parseFloat(document.getElementById(id).value);
  return Number.isFinite(v) ? String(v) : '';
}

function getMeta() {
  return {
    aircraftId: document.getElementById('aircraftId').value,
    registration: document.getElementById('registration').value,
    name: document.getElementById('acName').value,
    mtowKg: numField('mtowKg'),
    grassPenalty: numField('grassPenalty'),
    runwayType: document.getElementById('runwayType').value,
    hwTo: numField('hwTo'),
    twTo: numField('twTo'),
    hwLdg: numField('hwLdg'),
    twLdg: numField('twLdg'),
    slopeTo: numField('slopeTo'),
    slopeLdg: numField('slopeLdg'),
  };
}

// Same quoting rule as rPerf's _csvEscape: quote fields containing a comma or a quote, double
// the quotes. rPerf splits rows on newlines before parsing, so newlines become spaces.
function csvEscape(v) {
  const s = (v === undefined || v === null) ? '' : String(v).replace(/[\r\n]+/g, ' ');
  return /[",]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s;
}

// '' only when the cell is really empty: a "0" value is kept
const cell = v => (v === undefined || v === null) ? '' : String(v);
const orDefault = (v, dflt) => (v === undefined || v === null || v === '') ? dflt : v;

function buildCSV() {
  const m = getMeta();
  const headers = [
    'aircraftId','registration','name','mtowKg','grassPenaltyPercentIfNoGrassData',
    'runwayType','weightKg','pressureAltitudeFt','temperatureC',
    'takeoffGroundRollM','takeoffOver50M','landingGroundRollM','landingOver50M',
    'headwindTO%/kt','tailwindTO%/kt','headwindLDG%/kt','tailwindLDG%/kt',
    'slopeTO%/%','slopeLDG%/%'
  ];
  const formDefaults = {
    'headwindTO%/kt': m.hwTo, 'tailwindTO%/kt': m.twTo,
    'headwindLDG%/kt': m.hwLdg, 'tailwindLDG%/kt': m.twLdg,
    'slopeTO%/%': m.slopeTo, 'slopeLDG%/%': m.slopeLdg,
  };
  const lines = [headers.join(',')];
  for (const pt of mergedPoints) {
    lines.push([
      m.aircraftId, m.registration, m.name, m.mtowKg, m.grassPenalty,
      m.runwayType,
      cell(pt.weightKg), cell(pt.pressureAltitudeFt), cell(pt.temperatureC),
      cell(pt.takeoffGroundRollM), cell(pt.takeoffOver50M),
      cell(pt.landingGroundRollM), cell(pt.landingOver50M),
      orDefault(pt['headwindTO%/kt'], formDefaults['headwindTO%/kt']),
      orDefault(pt['tailwindTO%/kt'], formDefaults['tailwindTO%/kt']),
      orDefault(pt['headwindLDG%/kt'], formDefaults['headwindLDG%/kt']),
      orDefault(pt['tailwindLDG%/kt'], formDefaults['tailwindLDG%/kt']),
      orDefault(pt['slopeTO%/%'], formDefaults['slopeTO%/%']),
      orDefault(pt['slopeLDG%/%'], formDefaults['slopeLDG%/%']),
    ].map(csvEscape).join(','));
  }
  return lines.join('\n');
}


// Saves text through the browser's "Save as" dialog where there is one (Chrome, Edge), else as a
// plain download (Firefox, Safari). Returns the saved file's name, or null if the dialog was
// cancelled. Must be called straight from the click: the dialog needs the user gesture.
// (Same helper as the digitizer's project.js: the tools share no files.)
async function saveFile(suggestedName, content, mime, ext, description) {
  if (window.showSaveFilePicker) {
    let handle = null;
    try {
      handle = await window.showSaveFilePicker({
        id: 'rperf-generator', suggestedName, types: [{ description, accept: { [mime]: [ext] } }],
      });
    } catch (e) {
      if (e.name === 'AbortError') return null;   // cancelled
      // anything else (e.g. a page the browser won't allow it on): fall back to a download
    }
    if (handle) {
      const w = await handle.createWritable();
      await w.write(content);
      await w.close();
      return handle.name;
    }
  }
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob([content], { type: mime }));
  a.download = suggestedName;
  a.click();
  return suggestedName;
}

async function doExport() {
  const status = document.getElementById('genStatus');
  if (mergedPoints.length === 0) { status.textContent = 'Generate first.'; return; }
  const m = getMeta();
  const content = buildCSV();
  document.getElementById('output').value = content;
  document.getElementById('output').style.display = '';
  try {
    const name = await saveFile((m.aircraftId || 'aircraft') + '.csv', content, 'text/csv', '.csv', 'rPerf aircraft profile');
    status.textContent = name ? `Exported as ${name}` : 'Export cancelled.';
    status.className = 'status';
  } catch (e) { status.textContent = 'Export failed: ' + e.message; status.className = 'status error'; }
}
