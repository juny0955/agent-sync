import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import type { PluginServerContext } from "@getpaseo/plugin/server";
import { recordHistory, registerHistory, trackApply } from "../server/history";
import { HISTORY_LIMIT, listHistoryRpc } from "../shared/history";

test("호스트별 이력은 최신순으로 제한하고 원본 오류나 저장소 정보는 남기지 않는다", async t => {
  const dataDir = mkdtempSync(join(tmpdir(), "history-"));
  t.after(() => rmSync(dataDir, { recursive: true, force: true }));
  let list!: () => Promise<unknown>;
  registerHistory({ dataDir, handle: (rpc: unknown, handler: typeof list) => {
    assert.equal(rpc, listHistoryRpc);
    list = handler;
  } } as unknown as PluginServerContext);
  assert.deepEqual(listHistoryRpc.permissions, ["daemon.manage"]);
  assert.deepEqual(await list(), { entries: [] });
  for (let count = 0; count < HISTORY_LIMIT; count++) recordHistory(dataDir, { source: "auto", result: "success", count });
  const error = Object.assign(new Error("private"), { code: "partial" });
  await assert.rejects(trackApply(dataDir, "manual", async () => { throw error; }), error);
  const { entries } = listHistoryRpc.output.parse(await list());
  assert.equal(entries.length, HISTORY_LIMIT);
  assert.equal(entries[0].result, "unverified");
  assert.equal(entries[1].count, HISTORY_LIMIT - 1);
  assert.equal(entries.at(-1)?.count, 1);
  const path = join(dataDir, "history.json");
  assert.doesNotMatch(readFileSync(path, "utf8"), /private/);
  if (process.platform !== "win32") assert.equal(statSync(path).mode & 0o777, 0o600);
  t.mock.method(console, "warn", () => {});
  writeFileSync(path, "damaged");
  assert.deepEqual(await trackApply(dataDir, "manual", async () => ({ count: 2 })), { count: 2 });
  assert.equal(readFileSync(path, "utf8"), "damaged");
  await assert.rejects(list(), /이력을 읽지 못했습니다/);
  if (process.platform !== "win32") {
    rmSync(path);
    writeFileSync(join(dataDir, "other"), '{"entries":[]}');
    symlinkSync(join(dataDir, "other"), path);
    await assert.rejects(list(), /이력을 읽지 못했습니다/);
  }
});
