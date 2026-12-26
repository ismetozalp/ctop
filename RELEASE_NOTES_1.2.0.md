# Cockpit Top v1.2.0

- **AMD GPUs are now supported.** The GPU box no longer needs an NVIDIA card — on
  an AMD/ROCm host it reads utilization, VRAM, temperature and power through
  `amd-smi`, shown exactly like the NVIDIA readout. ([#3](https://github.com/ismetozalp/ctop/issues/3))
- **Your GPU vendor is detected automatically.** Cockpit Top probes for
  `nvidia-smi` first, then `amd-smi`, and uses whichever is present. As before, the
  whole box simply stays hidden when neither tool is installed, so there's nothing
  to configure either way.
- **Readings degrade gracefully.** If a particular value isn't reported on your
  card or ROCm version, that field shows `--` instead of hiding the GPU box — the
  AMD reader is deliberately tolerant of differences between `amd-smi` versions.

_Requirement for the AMD readout: AMD's `amd-smi` tool (ships with ROCm 6 and
newer). NVIDIA hosts are unaffected and keep using `nvidia-smi`._
