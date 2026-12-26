import test from "node:test";
import assert from "node:assert/strict";
import { parseNvidiaCsv, parseAmdMonitorJson, parseAmdName } from "../src/gpuparse.js";

const MiB = 1048576, GiB = 1073741824;

// ── NVIDIA ──────────────────────────────────────────────────────────────────
test("nvidia: parses a full CSV line into bytes", () => {
  const m = parseNvidiaCsv("NVIDIA GeForce GTX 1080, 23, 1536, 8192, 55, 95.42\n");
  assert.equal(m.name, "NVIDIA GeForce GTX 1080");
  assert.equal(m.util, 23);
  assert.equal(m.memUsedBytes, 1536 * MiB);
  assert.equal(m.memTotalBytes, 8192 * MiB);
  assert.equal(m.tempC, 55);
  assert.equal(m.powerW, 95.42);
});

test("nvidia: uses the first non-empty line and ignores trailing blanks", () => {
  const m = parseNvidiaCsv("\nTesla T4, 0, 0, 15360, 40, 30\n\n");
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
  const m = parseAmdMonitorJson(json);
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
  const m = parseAmdMonitorJson(json);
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
  const m = parseAmdMonitorJson(json);
  assert.equal(m.util, 88);
  assert.equal(m.powerW, 320);
  assert.equal(m.tempC, 65);
  assert.equal(m.memUsedBytes, 0.3 * GiB);
  assert.equal(m.memTotalBytes, 192 * GiB);
});

test("amd: missing metrics come back as NaN, not a thrown error", () => {
  const m = parseAmdMonitorJson(JSON.stringify([{ gpu: 0, pcie: { width: 16 } }]));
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

// ── AMD: product name ────────────────────────────────────────────────────────
test("amd name: market_name wins over product_name", () => {
  const json = JSON.stringify([{
    gpu: 0,
    asic: { market_name: "AMD Instinct MI300X", vendor_id: "0x1002" },
    board: { product_name: "Aqua Vanjaram [Instinct MI300X]" },
  }]);
  assert.equal(parseAmdName(json), "AMD Instinct MI300X");
});

test("amd name: falls back to product_name then name", () => {
  assert.equal(parseAmdName(JSON.stringify([{ gpu: 0, board: { product_name: "Radeon RX 7900 XTX" } }])), "Radeon RX 7900 XTX");
  assert.equal(parseAmdName(JSON.stringify([{ gpu: 0, name: "Radeon Pro W6800" }])), "Radeon Pro W6800");
  assert.equal(parseAmdName(JSON.stringify([{ gpu: 0, market_name: "N/A" }])), null);
  assert.equal(parseAmdName("nope"), null);
});
