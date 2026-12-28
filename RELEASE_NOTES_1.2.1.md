# Cockpit Top v1.2.1

- **Every GPU is now shown.** On a machine with more than one GPU, the GPU box used
  to show only the first. Each GPU now gets its own panel with utilization, graph,
  memory, temperature and power, on both AMD and NVIDIA hosts.
  ([#3](https://github.com/ismetozalp/ctop/issues/3))
- **Identical cards are easy to tell apart.** With several GPUs, each name starts with
  its number (`0:`, `1:`, …), matching `amd-smi` and `nvidia-smi`. Panels sit side by
  side and stack on narrow windows. Single-GPU machines look the same as before.
- **Integrated AMD GPUs read correctly.** A GPU that reports only its memory now shows
  `--` for utilization, rather than its memory percentage by mistake.
- **Install instructions are up to date.** The README names the current release again.
