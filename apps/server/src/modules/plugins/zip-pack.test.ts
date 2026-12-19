import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { packPluginDirectory } from "./zip-pack.js";
import { extractZipBuffer } from "./zip.js";

test("rollback archive obeys both installer limits and restores mixed entries", async t => {
  const dir = await mkdtemp(join(tmpdir(), "sol-pack-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const data = Buffer.alloc(1600, 42);
  await writeFile(join(dir, "content"), data);
  await writeFile(join(dir, "tiny"), "x");
  await assert.rejects(packPluginDirectory(dir, 800), /expands/);
  const archive = await packPluginDirectory(dir, 1024);
  assert.ok(archive.length <= 1024);
  const out = join(dir, "out");
  extractZipBuffer(archive, out, { maxUncompressedBytes: 2048 });
  assert.deepEqual(await readFile(join(out, "content")), data);
  assert.equal(await readFile(join(out, "tiny"), "utf8"), "x");
});
