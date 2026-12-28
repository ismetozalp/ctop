import test from "node:test";
import assert from "node:assert/strict";
import { parseNvidiaCsv, parseAmdMonitorJson, parseAmdNames, parseAmdBdfs, parseAmdSysfs } from "../src/gpuparse.js";

const MiB = 1048576, GiB = 1073741824;

// ── NVIDIA ──────────────────────────────────────────────────────────────────
test("nvidia: parses a full CSV line into bytes", () => {
  const [m] = parseNvidiaCsv("NVIDIA GeForce GTX 1080, 23, 1536, 8192, 55, 95.42\n");
  assert.equal(m.name, "NVIDIA GeForce GTX 1080");
  assert.equal(m.util, 23);
  assert.equal(m.memUsedBytes, 1536 * MiB);
  assert.equal(m.memTotalBytes, 8192 * MiB);
  assert.equal(m.tempC, 55);
  assert.equal(m.powerW, 95.42);
});

test("nvidia: ignores leading and trailing blank lines", () => {
  const [m] = parseNvidiaCsv("\nTesla T4, 0, 0, 15360, 40, 30\n\n");
  assert.equal(m.name, "Tesla T4");
  assert.equal(m.memTotalBytes, 15360 * MiB);
});

test("nvidia: too few fields or empty → null", () => {
  assert.equal(parseNvidiaCsv("broken, 1, 2"), null);
  assert.equal(parseNvidiaCsv(""), null);
  assert.equal(parseNvidiaCsv(null), null);
});

// ── AMD: grouped {value, unit} shape ─────────────────────────────────────────
test("amd: grouped value/unit objects; picks gfx util and edge temp", () => {
  const json = JSON.stringify([{
    gpu: 0,
    power_usage: { value: 156, unit: "W" },
    temperature: { edge: { value: 38, unit: "C" }, hotspot: { value: 52, unit: "C" }, mem: { value: 46, unit: "C" } },
    gfx: { utilization: { value: 45, unit: "%" }, clock: { value: 1800, unit: "MHz" } },
    mem: { utilization: { value: 12, unit: "%" }, clock: { value: 900, unit: "MHz" } },
    vram_usage: { used_vram: { value: 1200, unit: "MB" }, total_vram: { value: 16368, unit: "MB" } },
  }]);
  const [m] = parseAmdMonitorJson(json);
  assert.equal(m.util, 45, "gfx util, not mem util");
  assert.equal(m.powerW, 156);
  assert.equal(m.tempC, 38, "edge temp preferred over hotspot/mem");
  assert.equal(m.memUsedBytes, 1200 * MiB);
  assert.equal(m.memTotalBytes, 16368 * MiB);
});

// ── AMD: flat keys (table-column-ish), gpu_temp vs mem_temp ──────────────────
test("amd: flat keys; gpu_temp chosen over mem_temp, gfx_util over mem_util", () => {
  const json = JSON.stringify([{
    gpu: 0,
    socket_power: { value: 183, unit: "W" },
    gpu_temp: { value: 49, unit: "C" },
    mem_temp: { value: 48, unit: "C" },
    gfx_util: { value: 0, unit: "%" },
    mem_util: { value: 7, unit: "%" },
    vram_used: { value: 307, unit: "MB" },
    vram_total: { value: 196608, unit: "MB" },
  }]);
  const [m] = parseAmdMonitorJson(json);
  assert.equal(m.util, 0);
  assert.equal(m.powerW, 183);
  assert.equal(m.tempC, 49);
  assert.equal(m.memUsedBytes, 307 * MiB);
  assert.equal(m.memTotalBytes, 196608 * MiB);
});

// ── AMD: inline-unit strings, GB units, and an N/A field ─────────────────────
test("amd: string values with inline units, GB vram, N/A ignored", () => {
  const json = JSON.stringify([{
    gpu: 0,
    power: "320 W",
    edge_temperature: "65 C",
    gfx_activity: "88 %",
    vram: { used: "0.3 GB", total: "192.0 GB" },
    encoder_activity: "N/A",
  }]);
  const [m] = parseAmdMonitorJson(json);
  assert.equal(m.util, 88);
  assert.equal(m.powerW, 320);
  assert.equal(m.tempC, 65);
  assert.equal(m.memUsedBytes, 0.3 * GiB);
  assert.equal(m.memTotalBytes, 192 * GiB);
});

test("amd: missing metrics come back as NaN, not a thrown error", () => {
  const [m] = parseAmdMonitorJson(JSON.stringify([{ gpu: 0, pcie: { width: 16 } }]));
  assert.ok(Number.isNaN(m.util));
  assert.ok(Number.isNaN(m.powerW));
  assert.ok(Number.isNaN(m.tempC));
  assert.ok(Number.isNaN(m.memUsedBytes));
  assert.ok(Number.isNaN(m.memTotalBytes));
});

test("amd: invalid / empty JSON → null", () => {
  assert.equal(parseAmdMonitorJson("not json"), null);
  assert.equal(parseAmdMonitorJson("[]"), null);
  assert.equal(parseAmdMonitorJson("{}"), null);
});

// ── Multiple GPUs (#3) ───────────────────────────────────────────────────────
test("nvidia: returns every GPU, in order, with its index", () => {
  const gpus = parseNvidiaCsv("Tesla T4, 10, 100, 15360, 40, 30\nTesla V100, 20, 200, 16384, 50, 60\n");
  assert.deepEqual(gpus.map((g) => [g.index, g.name, g.util]), [[0, "Tesla T4", 10], [1, "Tesla V100", 20]]);
});

// Key names as emitted by `amd-smi monitor --json`; values from the #3 report:
// two discrete cards plus an integrated GPU that reports only VRAM.
const amdCard = (gpu, gfx, temp, watts) => ({
  gpu, xcp: 0,
  power_usage: { value: watts, unit: "W" }, max_power: { value: 300, unit: "W" },
  hotspot_temperature: { value: temp, unit: "C" }, memory_temperature: { value: 40, unit: "C" },
  gfx_clk: { value: 24, unit: "MHz" }, gfx: { value: gfx, unit: "%" }, mem: { value: 0, unit: "%" },
  encoder: "N/A", decoder: "N/A",
  vram_used: { value: 69, unit: "MB" }, vram_free: { value: 32555, unit: "MB" },
  vram_total: { value: 32624, unit: "MB" }, vram_percent: { value: 0.21, unit: "%" },
});
const amdIntegrated = {
  gpu: 2, xcp: 0, power_usage: "N/A", max_power: "N/A", hotspot_temperature: "N/A", memory_temperature: "N/A",
  gfx_clk: "N/A", gfx: "N/A", mem: "N/A", encoder: "N/A", decoder: "N/A",
  vram_used: { value: 109, unit: "MB" }, vram_free: { value: 61966, unit: "MB" },
  vram_total: { value: 62075, unit: "MB" }, vram_percent: { value: 0.18, unit: "%" },
  pviol: { value: 7, unit: "%" },
};
const amdThree = [amdCard(0, 2, 31, 13), amdCard(1, 3, 32, 14), amdIntegrated];

test("amd: returns every GPU, including one that only reports VRAM", () => {
  const gpus = parseAmdMonitorJson(JSON.stringify(amdThree));
  assert.deepEqual(gpus.map((g) => [g.index, g.util, g.tempC, g.powerW]),
    [[0, 2, 31, 13], [1, 3, 32, 14], [2, NaN, NaN, NaN]]);
  assert.equal(gpus[2].memUsedBytes, 109 * MiB);
  assert.equal(gpus[2].memTotalBytes, 62075 * MiB);
});

test("amd: accepts the { gpu_data: [...] } wrapper", () => {
  assert.equal(parseAmdMonitorJson(JSON.stringify({ gpu_data: amdThree })).length, 3);
});

test("amd: extra per-partition rows don't duplicate a GPU", () => {
  const rows = [amdCard(0, 50, 60, 200), { gpu: 0, xcp: 1, gfx: "N/A" }, amdCard(1, 5, 30, 20)];
  const gpus = parseAmdMonitorJson(JSON.stringify(rows));
  assert.deepEqual(gpus.map((g) => [g.index, g.util]), [[0, 50], [1, 5]]);
});

// ── AMD: product names ───────────────────────────────────────────────────────
test("amd names: market_name wins over product_name", () => {
  const json = JSON.stringify([{
    gpu: 0,
    asic: { market_name: "AMD Instinct MI300X", vendor_id: "0x1002" },
    board: { product_name: "Aqua Vanjaram [Instinct MI300X]" },
  }]);
  assert.deepEqual([...parseAmdNames(json)], [[0, "AMD Instinct MI300X"]]);
});

test("amd names: falls back to product_name then name", () => {
  const first = (o) => parseAmdNames(JSON.stringify([o])).get(0);
  assert.equal(first({ gpu: 0, board: { product_name: "Radeon RX 7900 XTX" } }), "Radeon RX 7900 XTX");
  assert.equal(first({ gpu: 0, name: "Radeon Pro W6800" }), "Radeon Pro W6800");
  assert.equal(first({ gpu: 0, market_name: "N/A" }), undefined);
  assert.equal(parseAmdNames("nope").size, 0);
});

test("amd names: each GPU keeps its own name, bare list or gpu_data wrapper", () => {
  const list = ["AMD Radeon AI PRO R9700", "AMD Radeon AI PRO R9700", "AMD Radeon Graphics"]
    .map((market_name, gpu) => ({ gpu, asic: { market_name } }));
  const want = list.map((g) => [g.gpu, g.asic.market_name]);
  assert.deepEqual([...parseAmdNames(JSON.stringify(list))], want);
  assert.deepEqual([...parseAmdNames(JSON.stringify({ gpu_data: list }))], want);
});

// ── AMD: kernel readings for what `monitor` leaves N/A (#3) ───────────────────
test("amd bdfs: maps GPU index to PCI address, ignoring anything else", () => {
  const json = JSON.stringify([{ gpu: 0, bdf: "0000:03:00.0" }, { gpu: 1, bdf: "N/A" }, { gpu: 2, bdf: "0000:7E:00.0" }]);
  assert.deepEqual([...parseAmdBdfs(json)], [[0, "0000:03:00.0"], [2, "0000:7e:00.0"]]);
  assert.equal(parseAmdBdfs("nope").size, 0);
});

test("amd sysfs: busy % and millidegrees, unreadable values are NaN", () => {
  const m = parseAmdSysfs("0000:7e:00.0 2 46000\n0000:03:00.0 - -\n");
  assert.deepEqual(m.get("0000:7e:00.0"), { util: 2, tempC: 46 });
  assert.deepEqual(m.get("0000:03:00.0"), { util: NaN, tempC: NaN });
  assert.equal(parseAmdSysfs("").size, 0);
});
