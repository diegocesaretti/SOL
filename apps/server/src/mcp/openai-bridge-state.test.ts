import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, unlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { readOpenAiBridgeState, writeOpenAiBridgeState } from "./openai-bridge-state.js";

test("recover bridge identity across truncation, NULs and lost files", async t => {
  const dir = await mkdtemp(join(tmpdir(), "sol-state-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const path = join(dir, "state.json");
  const identity = { gatewayUrl: "https://example.org", instanceId: "test", bridgeToken: "fixture" };
  assert.equal(await readOpenAiBridgeState(path), null);
  await writeOpenAiBridgeState({ ...identity, pairCode: "test" }, path);
  assert.deepEqual(JSON.parse(await readFile(path + ".bak", "utf8")), identity);
  for (const data of ["", "{", "\0".repeat(597), "{}", "null", '{"gatewayUrl":1,"instanceId":true,"bridgeToken":{}}']) {
    await writeFile(path, data);
    assert.deepEqual(await readOpenAiBridgeState(path), identity);
  }
  await unlink(path);
  assert.deepEqual(await readOpenAiBridgeState(path), identity);
  const rotated = { ...identity, bridgeToken: "new" };
  await writeOpenAiBridgeState(rotated, path);
  await assert.rejects(writeOpenAiBridgeState({ ...identity, bridgeToken: "" }, path));
  assert.deepEqual(await readOpenAiBridgeState(path), rotated);
  await writeFile(path, "{");
  assert.deepEqual(await readOpenAiBridgeState(path), rotated);
  await writeFile(path + ".bak", "{");
  assert.equal(await readOpenAiBridgeState(path), null);
});
