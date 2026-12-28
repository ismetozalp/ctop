// src/gpuparse.js — pure GPU-telemetry parsers, framework-free so they can be
// unit-tested without a browser or real hardware.
//
// The metric parsers return one entry per GPU (or null when the output is unusable):
//   [{ index, name?, util, memUsedBytes, memTotalBytes, tempC, powerW }, …]
// Numbers that couldn't be read come back as NaN; the GPU box renders those as
// "--" rather than hiding the whole box.

const num = (s) => { const n = parseFloat(s); return Number.isFinite(n) ? n : NaN; };

// ── NVIDIA ────────────────────────────────────────────────────────────────
// nvidia-smi --query-gpu=name,utilization.gpu,memory.used,memory.total,
//            temperature.gpu,power.draw --format=csv,noheader,nounits
// → "GeForce GTX 1080, 12, 1024, 8192, 55, 60.5"  (mem in MiB)
// One line per GPU, in index order.
export function parseNvidiaCsv(out) {
  const lines = String(out == null ? "" : out).split("\n").filter((l) => l.trim().length > 0);
  const gpus = [];
  lines.forEach((line, index) => {
    const f = line.split(",").map((s) => s.trim());
    if (f.length < 6) return;
    const memUsedMiB = num(f[2]);
    const memTotalMiB = num(f[3]);
    gpus.push({
      index,
      name: f[0] || "GPU",
      util: num(f[1]),
      memUsedBytes: Number.isFinite(memUsedMiB) ? memUsedMiB * 1048576 : NaN,
      memTotalBytes: Number.isFinite(memTotalMiB) ? memTotalMiB * 1048576 : NaN,
      tempC: num(f[4]),
      powerW: num(f[5]),
    });
  });
  return gpus.length ? gpus : null;
}

// ── AMD (amd-smi --json) ────────────────────────────────────────────────────
// amd-smi's JSON is an array of per-GPU objects (`{ "gpu": 0, ... }`), which some
// subcommands/versions wrap as `{ "gpu_data": [...] }`, whose
// metric values are either plain numbers or `{ "value": N, "unit": "..." }`
// wrappers. The exact key names and nesting vary between amd-smi versions and
// between `monitor` and `metric`, so instead of parsing fixed positions we flatten
// the object to leaves and pick each metric by its UNIT (%/W/C/MB…) plus key
// tokens (gfx, socket_power, edge, vram…). This survives key/column reshuffles.

// Binary multipliers — GPU memory is reported in powers of two even when the
// unit is spelled "MB"/"GB" (e.g. a 16 GiB card reads "16368 MB").
function unitBytes(u) {
  switch (u) {
    case "b": return 1;
    case "kb": case "kib": return 1024;
    case "mb": case "mib": return 1048576;
    case "gb": case "gib": return 1073741824;
    case "tb": case "tib": return 1099511627776;
    default: return 1048576; // amd-smi --vram-usage is documented "in MB"
  }
}

const isByteUnit = (u) => /^(b|kb|mb|gb|tb|kib|mib|gib|tib)$/.test(u);

// Walk an amd-smi GPU object into a flat list of { path, value, unit }, where
// `path` is the lowercased dotted key path and `unit` is lowercased ("" if none).
function collectLeaves(node, path, out) {
  if (node == null) return;
  if (Array.isArray(node)) { for (const el of node) collectLeaves(el, path, out); return; }
  if (typeof node === "object") {
    // { value, unit } wrapper → one leaf, don't descend further.
    if (Object.prototype.hasOwnProperty.call(node, "value") &&
        (typeof node.value === "number" || typeof node.value === "string")) {
      const n = typeof node.value === "number" ? node.value : parseFloat(node.value);
      if (Number.isFinite(n)) {
        out.push({ path, value: n, unit: String(node.unit == null ? "" : node.unit).trim().toLowerCase() });
      }
      return;
    }
    for (const k of Object.keys(node)) {
      collectLeaves(node[k], path ? path + "." + k.toLowerCase() : k.toLowerCase(), out);
    }
    return;
  }
  if (typeof node === "number") { if (Number.isFinite(node)) out.push({ path, value: node, unit: "" }); return; }
  if (typeof node === "string") {
    const s = node.trim();
    if (!s || /^n\/?a$/i.test(s)) return;               // "N/A" → absent
    const m = s.match(/^(-?\d+(?:\.\d+)?)\s*([%a-z°/]+)?/i);
    if (m) out.push({ path, value: parseFloat(m[1]), unit: (m[2] || "").replace("°", "").trim().toLowerCase() });
  }
}

// Parse amd-smi JSON into [{ index, gpu }], one per physical GPU. Partitioned GPUs
// emit extra rows with the same "gpu" id; the first one carries the card's metrics.
function amdGpus(jsonText) {
  let data;
  try { data = JSON.parse(jsonText); } catch { return []; }
  if (data && Array.isArray(data.gpu_data)) data = data.gpu_data;
  const seen = new Map();
  (Array.isArray(data) ? data : [data]).forEach((gpu, i) => {
    if (!gpu || typeof gpu !== "object") return;
    const index = Number.isInteger(gpu.gpu) ? gpu.gpu : i;
    if (!seen.has(index)) seen.set(index, { index, gpu });
  });
  return [...seen.values()];
}

function findUtil(leaves) {
  // Graphics-engine utilization (%). Prefer a "gfx"/"graphics" leaf; fall back to
  // any percentage that isn't memory/encoder/decoder/clock/voltage/throttling.
  const pctish = leaves.filter((l) => l.unit === "%" || /util|activity|usage|busy/.test(l.path));
  const notOther = (l) => !/mem|vram|viol|umc|vcn|enc|dec|jpeg|clk|clock|volt/.test(l.path);
  const gfx = pctish.filter((l) => /gfx|graphic/.test(l.path) && notOther(l));
  const best = gfx[0] || pctish.filter(notOther)[0];
  if (!best) return NaN;
  return (best.unit === "%" || (best.value >= 0 && best.value <= 100)) ? best.value : NaN;
}

function findPower(leaves) {
  const watts = leaves.filter((l) => l.unit === "w");
  const usage = (watts.length ? watts : leaves.filter((l) => /power/.test(l.path)))
    .filter((l) => !/cap|limit|management|budget|default|max|min/.test(l.path));
  const best = usage.find((l) => /socket|current|average|usage|draw/.test(l.path)) || usage[0];
  return best ? best.value : NaN;
}

function findTemp(leaves) {
  const temps = leaves.filter((l) => l.unit === "c" || /temp|edge|hotspot|junction/.test(l.path));
  const nonMem = temps.filter((l) => !/mem|hbm|vram/.test(l.path));
  const pick = (re) => nonMem.find((l) => re.test(l.path));
  const best = pick(/edge/) || pick(/gpu_t|gpu_temp|(^|\.)temp(erature)?$/) || pick(/hotspot|junction/) || nonMem[0] || temps[0];
  return best ? best.value : NaN;
}

function findVram(leaves) {
  const vram = leaves.filter((l) =>
    /vram|gtt/.test(l.path) && (isByteUnit(l.unit) || l.unit === "") &&
    !/%|util|activity|clk|clock|temp|bandwidth/.test(l.path));
  const toBytes = (l) => (l ? l.value * unitBytes(l.unit) : NaN);
  const used = vram.filter((l) => /used/.test(l.path));
  const total = vram.filter((l) => /total|size/.test(l.path));
  return { used: toBytes(used[0]), total: toBytes(total[0]) };
}

// Parse the JSON of `amd-smi monitor --json` (or any amd-smi --json metrics) for
// every GPU. Returns null only when nothing parseable is found.
export function parseAmdMonitorJson(jsonText) {
  const gpus = [];
  for (const { index, gpu } of amdGpus(jsonText)) {
    const leaves = [];
    collectLeaves(gpu, "", leaves);
    if (!leaves.length) continue;
    const vram = findVram(leaves);
    gpus.push({
      index,
      util: findUtil(leaves),
      memUsedBytes: vram.used,
      memTotalBytes: vram.total,
      tempC: findTemp(leaves),
      powerW: findPower(leaves),
    });
  }
  return gpus.length ? gpus : null;
}

// Prefers market_name, then product_name, then a plain "name". Null if none.
function amdName(gpu) {
  const hits = { market: null, product: null, name: null };
  const walk = (node) => {
    if (node == null || typeof node !== "object") return;
    if (Array.isArray(node)) { node.forEach(walk); return; }
    for (const k of Object.keys(node)) {
      const v = node[k];
      if (typeof v === "string") {
        const s = v.trim();
        if (s && !/^n\/?a$/i.test(s)) {
          if (/market_name/i.test(k) && !hits.market) hits.market = s;
          else if (/product_name/i.test(k) && !hits.product) hits.product = s;
          else if (/^name$/i.test(k) && !hits.name) hits.name = s;
        }
      } else { walk(v); }
    }
  };
  walk(gpu);
  return hits.market || hits.product || hits.name || null;
}

// Parse `amd-smi static --asic --json` (or similar) into a Map of GPU index →
// human-readable name. GPUs without a usable name are left out.
export function parseAmdNames(jsonText) {
  const names = new Map();
  for (const { index, gpu } of amdGpus(jsonText)) {
    const name = amdName(gpu);
    if (name) names.set(index, name);
  }
  return names;
}

// Parse `amd-smi list --json` into a Map of GPU index → PCI address ("0000:7e:00.0").
export function parseAmdBdfs(jsonText) {
  const bdfs = new Map();
  for (const { index, gpu } of amdGpus(jsonText)) {
    const bdf = String(gpu.bdf).toLowerCase();
    if (/^[0-9a-f]{4,}:[0-9a-f]{2}:[0-9a-f]{2}\.[0-7]$/.test(bdf)) bdfs.set(index, bdf);
  }
  return bdfs;
}

// Parse "<pci address> <busy %> <millidegrees C>" lines ("-" = unreadable) into a
// Map of PCI address → { util, tempC }.
export function parseAmdSysfs(out) {
  const readings = new Map();
  for (const line of String(out).split("\n")) {
    const [bdf, util, milliC] = line.trim().split(/\s+/);
    if (bdf) readings.set(bdf, { util: num(util), tempC: num(milliC) / 1000 });
  }
  return readings;
}
