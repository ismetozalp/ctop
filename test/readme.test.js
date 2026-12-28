import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const read = (f) => readFileSync(new URL("../" + f, import.meta.url), "utf8");

// The README's install commands name a concrete zip; keep it on the current release.
test("README install instructions reference the current version", () => {
  const versions = [...read("README.md").matchAll(/ctop-(\d+\.\d+\.\d+)\.zip/g)].map((m) => m[1]);
  assert.ok(versions.length > 0, "README names a release zip");
  for (const v of versions) assert.equal(v, read("VERSION").trim());
});
