import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { GpuBox, AMD_SYSFS_SCRIPT } from "../src/boxes/gpuBox.js";

const val = (value, unit) => ({ value, unit });
const discrete = (gpu) => ({ gpu, power_usage: val(12, "W"), hotspot_temperature: val(34, "C"), gfx: val(5, "%"),
  vram_used: val(0.1, "GB"), vram_total: val(31.9, "GB") });
// As reported in #3: `amd-smi monitor` has only VRAM for the integrated GPU.
const integrated = { gpu: 2, power_usage: "N/A", hotspot_temperature: "N/A", gfx: "N/A",
  vram_used: val(0.6, "GB"), vram_total: val(60.6, "GB") };
const LIST = [{ gpu: 0, bdf: "0000:03:00.0" }, { gpu: 1, bdf: "0000:07:00.0" }, { gpu: 2, bdf: "0000:7e:00.0" }];

// Stub cockpit.spawn; `list` and `sysfs` are outputs, or an Error to reject with.
function host(gpus, { list = JSON.stringify(LIST), sysfs = "" } = {}) {
  const calls = [];
  const reply = (r) => { if (r instanceof Error) throw r; return r; };
  globalThis.window = { cockpit: { spawn: async (argv) => {
    calls.push(argv);
    if (argv[0] === "sh") return reply(sysfs);
    if (argv[1] === "monitor") return JSON.stringify(gpus);
    if (argv[1] === "list") return reply(list);
    return "{}";
  } } };
  return calls;
}
const count = (calls, what) => calls.filter((c) => c[0] === what || c[1] === what).length;

test("amd: fills missing util and temperature from the kernel, for that GPU only", async () => {
  const calls = host([discrete(0), discrete(1), integrated], { sysfs: "0000:7e:00.0 2 46000\n" });
  const box = new GpuBox(null);
  for (let i = 0; i < 3; i++) {
    const gpus = await box._amd();
    assert.deepEqual(gpus.map((g) => [g.util, g.tempC, g.powerW]), [[5, 34, 12], [5, 34, 12], [2, 46, NaN]]);
  }
  assert.equal(count(calls, "list"), 1, "PCI addresses are looked up once");
  assert.deepEqual(calls.find((c) => c[0] === "sh").slice(4), ["/sys/bus/pci/devices", "0000:7e:00.0"]);
});

test("amd: no extra commands when monitor reports everything", async () => {
  const calls = host([discrete(0), discrete(1)]);
  await new GpuBox(null)._amd();
  assert.equal(count(calls, "list") + count(calls, "sh"), 0);
});

test("amd: GPUs still show when the fallback fails", async () => {
  for (const opts of [{ list: new Error("x") }, { sysfs: new Error("x") }, { sysfs: "0000:7e:00.0 - -\n" }]) {
    host([discrete(0), integrated], opts);
    const gpus = await new GpuBox(null)._amd();
    assert.deepEqual(gpus.map((g) => g.tempC), [34, NaN]);
  }
});

test("amd sysfs script: reads each GPU and marks unreadable values", () => {
  const root = mkdtempSync(join(tmpdir(), "ctop-gpu-"));
  try {
    const dev = join(root, "0000:7e:00.0");
    mkdirSync(join(dev, "hwmon", "hwmon4"), { recursive: true });
    writeFileSync(join(dev, "gpu_busy_percent"), "2\n");
    writeFileSync(join(dev, "hwmon", "hwmon4", "temp1_input"), "46000\n");
    const out = execFileSync("sh", ["-c", AMD_SYSFS_SCRIPT, "sh", root, "0000:7e:00.0", "0000:03:00.0"], { encoding: "utf8" });
    assert.equal(out, "0000:7e:00.0 2 46000\n0000:03:00.0 - -\n");
  } finally { rmSync(root, { recursive: true }); }
});
