// src/boxes/gpuBox.js
import { BrailleGraph } from "../graph.js";
import { Meter } from "../meter.js";
import { theme } from "../theme.js";
import { humanize } from "../humanize.js";
import { RingBuffer } from "../ringbuffer.js";
import { settings } from "../settings.js";
import { parseNvidiaCsv, parseAmdMonitorJson, parseAmdNames, parseAmdBdfs, parseAmdSysfs } from "../gpuparse.js";

const scale = (c) => settings.get("tempScale") === "F" ? { v: c * 9 / 5 + 32, u: "°F" } : { v: c, u: "°C" };

// One GPU's name, meters, graph and history. The box holds one panel per GPU.
class GpuPanel {
  constructor() {
    this.el = document.createElement("div");
    this.el.className = "gpu-panel";
    this.el.innerHTML = `
        <div class="gpu-header">
          <span class="gpu-name"></span>
        </div>
        <div class="gpu-row gpu-util-row">
          <span class="gpu-label">util</span>
          <canvas class="gpu-util-meter"></canvas>
          <span class="gpu-util-pct">--%</span>
        </div>
        <canvas class="gpu-graph"></canvas>
        <div class="gpu-row gpu-mem-row">
          <span class="gpu-label">mem</span>
          <canvas class="gpu-mem-meter"></canvas>
          <span class="gpu-mem-val">-- MiB / -- MiB</span>
        </div>
        <div class="gpu-row gpu-misc-row">
          <span class="gpu-temp">--°C</span>
          <span class="gpu-power">-- W</span>
        </div>`;
    this.nameEl = this.el.querySelector(".gpu-name");
    this.utilMeter = new Meter(this.el.querySelector(".gpu-util-meter"),
      { gradient: theme.gradients.cpu, bgColor: theme.colors.meter_bg });
    this.utilPctEl = this.el.querySelector(".gpu-util-pct");
    this.graph = new BrailleGraph(this.el.querySelector(".gpu-graph"),
      { height: 3, gradient: theme.gradients.cpu });
    this.memMeter = new Meter(this.el.querySelector(".gpu-mem-meter"),
      { gradient: theme.gradients.used, bgColor: theme.colors.meter_bg });
    this.memValEl = this.el.querySelector(".gpu-mem-val");
    this.tempEl = this.el.querySelector(".gpu-temp");
    this.powerEl = this.el.querySelector(".gpu-power");
    this._util = new RingBuffer(600);
  }

  // `numbered` prefixes the GPU index, to tell identical cards apart.
  render(m, numbered) {
    this.nameEl.textContent = (numbered ? m.index + ": " : "") + (m.name || "GPU");

    const util = Number.isFinite(m.util) ? m.util : 0;
    this._util.push(util);
    this.graph.render(this._util.toArray(), { maxValue: 100 });
    this.utilMeter.render(util);
    this.utilPctEl.textContent = (Number.isFinite(m.util) ? m.util.toFixed(0) : "--") + "%";

    const haveMem = Number.isFinite(m.memUsedBytes) && Number.isFinite(m.memTotalBytes);
    const memPct = (haveMem && m.memTotalBytes > 0) ? (m.memUsedBytes * 100 / m.memTotalBytes) : 0;
    this.memMeter.render(memPct);
    this.memValEl.textContent = haveMem
      ? `${humanize(m.memUsedBytes)} / ${humanize(m.memTotalBytes)}`
      : "-- MiB / -- MiB";

    if (Number.isFinite(m.tempC)) { const s = scale(m.tempC); this.tempEl.textContent = s.v.toFixed(0) + s.u; }
    else this.tempEl.textContent = "--°C";
    this.powerEl.textContent = (Number.isFinite(m.powerW) ? m.powerW.toFixed(0) : "--") + " W";
  }
}

// Prints "<pci address> <busy %> <millidegrees C>" per GPU, "-" for unreadable values.
// $1 is the PCI devices directory, the rest are PCI addresses.
export const AMD_SYSFS_SCRIPT = `
root=$1; shift
for bdf; do
  busy=$(cat "$root/$bdf/gpu_busy_percent" 2>/dev/null)
  temp=$(cat "$root/$bdf"/hwmon/hwmon*/temp1_input 2>/dev/null | head -n1)
  echo "$bdf \${busy:--} \${temp:--}"
done`;

export class GpuBox {
  constructor(root) { this.root = root; }
  mount() {
    this.root.innerHTML = `
      <div class="box gpu-box">
        <div class="box-title">gpu</div>
        <div class="gpu-panels"></div>
      </div>`;
    this.panelsEl = this.root.querySelector(".gpu-panels");
    this._panels = new Map();  // GPU index → GpuPanel
    this._inFlight = false;
    this._vendor = null;   // "nvidia" | "amd" | null (probe both while unknown)
    this._amdNames = null; // cached index → product name (amd-smi has no name in monitor)
    this._amdBdfs = null;  // cached index → PCI address, looked up when first needed
    this._refresh();
    this._timer = setInterval(() => this._refresh(), 2000);
  }

  _refresh() {
    if (!window.cockpit || this._inFlight) return;
    this._inFlight = true;
    this._fetch()
      .then((gpus) => { this._inFlight = false; if (gpus) this._render(gpus); else this.root.style.display = "none"; })
      .catch(() => { this._inFlight = false; this.root.style.display = "none"; });
  }

  // Resolve GPU metrics from whichever vendor tool is present. Once a vendor
  // answers we stick with it; while unknown we try NVIDIA then AMD.
  _fetch() {
    if (this._vendor === "nvidia") return this._nvidia();
    if (this._vendor === "amd") return this._amd();
    return this._nvidia().then((m) => {
      if (m) { this._vendor = "nvidia"; return m; }
      return this._amd().then((am) => { if (am) this._vendor = "amd"; return am; });
    });
  }

  _nvidia() {
    return window.cockpit.spawn(
      ["nvidia-smi", "--query-gpu=name,utilization.gpu,memory.used,memory.total,temperature.gpu,power.draw",
        "--format=csv,noheader,nounits"],
      { err: "message" })
      .then((out) => parseNvidiaCsv(out))
      .catch(() => null);
  }

  _amd() {
    // No flags → amd-smi enables all metrics (power, temp, gfx, vram, …).
    return window.cockpit.spawn(["amd-smi", "monitor", "--json"], { err: "message" })
      .then((out) => {
        const gpus = parseAmdMonitorJson(out);
        return gpus && this._amdFillGaps(gpus);
      })
      .then((gpus) => {
        if (!gpus) return null;
        const named = () => {
          for (const g of gpus) g.name = this._amdNames.get(g.index) || "AMD GPU";
          return gpus;
        };
        if (this._amdNames) return named();
        // amd-smi monitor carries no product name — fetch them once, best-effort.
        return window.cockpit.spawn(["amd-smi", "static", "--asic", "--json"], { err: "message" })
          .then((s) => { this._amdNames = parseAmdNames(s); return named(); })
          .catch(() => { this._amdNames = new Map(); return named(); });
      })
      .catch(() => null);
  }

  // amd-smi monitor reports N/A for an integrated GPU's utilization and temperature,
  // though the kernel exposes both. Read them there, for the GPUs that need it. Power
  // is left alone: for integrated GPUs the kernel's figure includes the CPU.
  async _amdFillGaps(gpus) {
    const gaps = gpus.filter((g) => !Number.isFinite(g.util) || !Number.isFinite(g.tempC));
    if (!gaps.length) return gpus;
    const { spawn } = window.cockpit;
    try {
      if (!this._amdBdfs) {
        this._amdBdfs = await spawn(["amd-smi", "list", "--json"], { err: "message" })
          .then(parseAmdBdfs, () => new Map());
      }
      const bdfs = gaps.map((g) => this._amdBdfs.get(g.index)).filter(Boolean);
      if (!bdfs.length) return gpus;
      const readings = parseAmdSysfs(await spawn(
        ["sh", "-c", AMD_SYSFS_SCRIPT, "sh", "/sys/bus/pci/devices", ...bdfs], { err: "message" }));
      for (const g of gaps) {
        const r = readings.get(this._amdBdfs.get(g.index));
        if (!r) continue;
        if (!Number.isFinite(g.util)) g.util = r.util;
        if (!Number.isFinite(g.tempC)) g.tempC = r.tempC;
      }
    } catch { /* best-effort: the missing values stay "--" */ }
    return gpus;
  }

  _render(gpus) {
    this.root.style.display = "";
    const present = new Set(gpus.map((g) => g.index));
    for (const [index, panel] of this._panels) {
      if (!present.has(index)) { panel.el.remove(); this._panels.delete(index); }
    }
    // Attach every panel before drawing any: canvases are sized from the layout.
    for (const g of gpus) {
      if (!this._panels.has(g.index)) this._panels.set(g.index, new GpuPanel());
      const { el } = this._panels.get(g.index);
      if (!el.isConnected) this.panelsEl.appendChild(el);
    }
    for (const g of gpus) this._panels.get(g.index).render(g, gpus.length > 1);
  }

  stop() {
    if (this._timer) { clearInterval(this._timer); this._timer = null; }
  }
}
