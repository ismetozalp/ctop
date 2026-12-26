// src/boxes/gpuBox.js
import { BrailleGraph } from "../graph.js";
import { Meter } from "../meter.js";
import { theme } from "../theme.js";
import { humanize } from "../humanize.js";
import { RingBuffer } from "../ringbuffer.js";
import { settings } from "../settings.js";
import { parseNvidiaCsv, parseAmdMonitorJson, parseAmdName } from "../gpuparse.js";

const scale = (c) => settings.get("tempScale") === "F" ? { v: c * 9 / 5 + 32, u: "°F" } : { v: c, u: "°C" };

export class GpuBox {
  constructor(root) { this.root = root; }
  mount() {
    this.root.innerHTML = `
      <div class="box gpu-box">
        <div class="box-title">gpu</div>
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
        </div>
      </div>`;
    this.nameEl = this.root.querySelector(".gpu-name");
    this.utilMeter = new Meter(this.root.querySelector(".gpu-util-meter"),
      { gradient: theme.gradients.cpu, bgColor: theme.colors.meter_bg });
    this.utilPctEl = this.root.querySelector(".gpu-util-pct");
    this.graph = new BrailleGraph(this.root.querySelector(".gpu-graph"),
      { height: 3, gradient: theme.gradients.cpu });
    this.memMeter = new Meter(this.root.querySelector(".gpu-mem-meter"),
      { gradient: theme.gradients.used, bgColor: theme.colors.meter_bg });
    this.memValEl = this.root.querySelector(".gpu-mem-val");
    this.tempEl = this.root.querySelector(".gpu-temp");
    this.powerEl = this.root.querySelector(".gpu-power");
    this._util = new RingBuffer(600);
    this._inFlight = false;
    this._vendor = null;   // "nvidia" | "amd" | null (probe both while unknown)
    this._amdName = null;  // cached AMD product name (amd-smi has no name in monitor)
    this._refresh();
    this._timer = setInterval(() => this._refresh(), 2000);
  }

  _refresh() {
    if (!window.cockpit || this._inFlight) return;
    this._inFlight = true;
    this._fetch()
      .then((m) => { this._inFlight = false; if (m) this._render(m); else this.root.style.display = "none"; })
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
        const m = parseAmdMonitorJson(out);
        if (!m) return null;
        if (this._amdName != null) { m.name = this._amdName; return m; }
        // amd-smi monitor carries no product name — fetch it once, best-effort.
        return window.cockpit.spawn(["amd-smi", "static", "--asic", "--json"], { err: "message" })
          .then((s) => { this._amdName = parseAmdName(s) || "AMD GPU"; m.name = this._amdName; return m; })
          .catch(() => { this._amdName = "AMD GPU"; m.name = this._amdName; return m; });
      })
      .catch(() => null);
  }

  _render(m) {
    this.root.style.display = "";
    this.nameEl.textContent = m.name || "GPU";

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

  stop() {
    if (this._timer) { clearInterval(this._timer); this._timer = null; }
  }
}
