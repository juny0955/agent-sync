import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import type { PluginServerContext } from "@getpaseo/plugin/server";
import contribute from "../index.server";
import { getAutoSyncRpc, setAutoSyncRpc } from "../shared/auto";
import { connectGitRpc, GIT_ERROR_MESSAGES } from "../shared/git";
import { listHistoryRpc } from "../shared/history";
import { listBackupsRpc, previewRestoreRpc, restoreBackupRpc } from "../shared/protection";
import { applySyncRpc, previewSyncRpc, SYNC_ERROR_MESSAGES } from "../shared/sync";
import { setSelectionRpc } from "../shared/selection";
import { profileFilePath } from "../server/profiles";
import { withProfileLock } from "../server/operation";

test("자동 동기화 주기, 보호, 재시도 및 수명 주기", async t => {
  const root = mkdtempSync(join(tmpdir(), "auto-sync-"));
  const env = { ...process.env };
  const ssh = join(root, "ssh");
  writeFileSync(ssh, '#!/bin/sh\nfor last; do :; done\neval "$last"\n', { mode: 0o700 });
  Object.assign(process.env, {
    GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_NOSYSTEM: "1", GIT_SSH_COMMAND: `'${ssh}'`,
  });
  t.after(() => {
    process.env = env;
    rmSync(root, { recursive: true, force: true });
  });
  const bare = join(root, "repo.git");
  const git = (...args: string[]) => execFileSync("git", args, { cwd: root, encoding: "utf8" });
  git("init", "-q", "--bare", "-b", "main", bare);
  const target = { url: `git@example.test:${bare}`, branch: "main" };
  const head = () => git("--git-dir", bare, "rev-parse", "main");
  const timers = new Map<object, () => Promise<void>>();
  const timeout = setTimeout;
  const clear = clearTimeout;
  t.mock.method(globalThis, "setTimeout", (fn: () => Promise<void>, ms: number, ...args: unknown[]) => {
    if (ms !== 60_000) return timeout(fn as (...args: unknown[]) => void, ms, ...args);
    const timer = {};
    timers.set(timer, fn);
    return timer;
  });
  t.mock.method(globalThis, "clearTimeout", (timer: NodeJS.Timeout) => {
    if (!timers.delete(timer)) clear(timer);
  });
  function tick() {
    assert.equal(timers.size, 1);
    const [timer, callback] = [...timers][0];
    timers.delete(timer);
    return callback();
  }

  const notices: any[] = [];
  const profile = (name: string, id = "a") => ({ name, id, provider: "claude" });
  async function host(name: string) {
    const dataDir = join(root, name);
    mkdirSync(dataDir);
    writeFileSync(join(dataDir, "git.json"), JSON.stringify(target));
    const handlers = new Map<unknown, Function>();
    const local = { profiles: [profile("private")], fail: false };
    const paseo = { config: {
      get: async () => {
        if (local.fail) throw new Error("private");
        return { config: { agentProfiles: structuredClone(local.profiles) } };
      },
      patch: async ({ agentProfiles }: { agentProfiles: typeof local.profiles }) => {
        local.profiles = agentProfiles;
        return { config: { agentProfiles } };
      },
    } };
    const start = () => contribute({
      dataDir, paseo,
      notifications: { send: async (msg: unknown) => notices.push(msg) },
      handle: (rpc: unknown, handler: Function) => handlers.set(rpc, handler),
    } as unknown as PluginServerContext);
    let stop = await start();
    t.after(() => stop());
    const call = async (rpc: unknown, input = {}) => handlers.get(rpc)!(input, { paseo });
    return {
      local, call, stop: () => stop(),
      restart: async () => { await stop(); stop = await start(); },
      status: async () => getAutoSyncRpc.output.parse(await call(getAutoSyncRpc)),
      set: (extra = {}) => call(setAutoSyncRpc, { ...target, ids: null, enabled: true, intervalMinutes: 1, ...extra }),
      sync: async (resolutions: object[] = []) => {
        const { token } = await call(previewSyncRpc, target);
        return call(applySyncRpc, { token, resolutions });
      },
      history: async () => listHistoryRpc.output.parse(await call(listHistoryRpc)).entries,
      backups: async () => (await call(listBackupsRpc)).backups,
    };
  }
  const a = await host("one");
  const b = await host("two");
  assert.deepEqual(await a.status(), {
    enabled: false, intervalMinutes: 5, state: "off", lastSyncAt: null, lastCheckAt: null, message: null,
  });
  assert.equal(timers.size, 0);
  await assert.rejects(a.set({ branch: "other" }));
  await assert.rejects(a.set({ url: "https://example.test/other" }));
  await assert.rejects(a.set({ intervalMinutes: 2 }));
  await a.set();
  await a.restart();
  await withProfileLock(tick);
  assert.equal((await a.status()).lastCheckAt, null);
  const first = tick();
  assert.equal((await a.status()).state, "running");
  await assert.rejects(a.set({ enabled: false }), { message: SYNC_ERROR_MESSAGES.busy });
  await first;
  const synced = await a.status();
  assert.ok(synced.lastSyncAt && synced.lastCheckAt);
  const original = head();
  await tick();
  assert.equal(head(), original);
  assert.equal((await a.backups()).length, 1);
  assert.equal((await a.status()).lastSyncAt, synced.lastSyncAt);
  assert.deepEqual((await a.history()).map(({ source, result, count }) => [source, result, count]), [["auto", "success", 1]]);

  await a.set({ enabled: false });
  const equal = await host("equal");
  await equal.set();
  await tick();
  assert.equal((await equal.backups()).length, 0);
  equal.local.profiles = [];
  await tick();
  assert.equal((await equal.status()).state, "deletion");
  assert.equal(head(), original);
  await equal.stop();
  notices.length = 0;
  await a.set();
  await b.sync();
  assert.ok((await b.status()).lastSyncAt);
  assert.equal((await b.status()).lastCheckAt, null);
  b.local.profiles = [profile("remote")];
  await b.sync();
  a.local.fail = true;
  await tick();
  await tick();
  assert.equal((await a.status()).state, "error");
  assert.equal(notices.length, 1);
  assert.equal((await a.history())[0].result, "error");
  assert.ok(!JSON.stringify([notices, await a.status()]).includes("private"));
  a.local.fail = false;
  Object.assign(a.local.profiles[0], { options: { apiKey: "private" } });
  await tick();
  assert.equal((await a.status()).message, SYNC_ERROR_MESSAGES.local);
  assert.ok(!JSON.stringify([notices, await a.status()]).includes("private"));
  a.local.profiles = [profile("private")];
  writeFileSync(ssh, '#!/bin/sh\necho "Permission denied (publickey)" >&2\nexit 1\n');
  await tick();
  assert.equal((await a.status()).message, GIT_ERROR_MESSAGES.auth);
  writeFileSync(ssh, '#!/bin/sh\nfor last; do :; done\neval "$last"\n');
  await tick();
  assert.equal(a.local.profiles[0].name, "remote");
  assert.equal((await a.status()).state, "idle");

  a.local.profiles = [profile("local"), profile("extra", "b")];
  b.local.profiles = [profile("other")];
  await b.sync();
  const before = head();
  await tick();
  assert.equal(head(), before);
  assert.equal((await a.status()).state, "conflict");
  assert.deepEqual(notices.at(-1).open, { type: "screen", screenId: "sync" });
  await a.restart();
  await a.set();
  assert.equal(timers.size, 0);
  await assert.rejects(a.sync());
  assert.equal((await a.status()).state, "conflict");
  await a.sync([{ id: "a", choice: "remote" }]);
  assert.equal((await a.status()).state, "idle");
  a.local.profiles = [profile("other")];
  await tick();
  assert.equal((await a.status()).state, "deletion");
  assert.equal(timers.size, 0);
  const { id } = (await a.backups()).at(-1);
  const { token } = await a.call(previewRestoreRpc, { id });
  await a.call(restoreBackupRpc, { id, token });
  assert.equal((await a.status()).enabled, false);
  await a.restart();
  const history = await a.history();
  assert.deepEqual(history.slice(0, 5).map(({ source, result }) => [source, result]), [
    ["restore", "success"], ["auto", "deletion"], ["manual", "success"], ["manual", "error"], ["auto", "conflict"],
  ]);
  assert.doesNotMatch(JSON.stringify(history), /private|example\.test|apiKey/);
  assert.equal(timers.size, 0);
  await a.set();
  git("--git-dir", bare, "branch", "other", "main");
  const legacy = { ...target, branch: "other" };
  const autoFile = join(root, "one", "auto.json");
  const saved = JSON.parse(readFileSync(autoFile, "utf8"));
  assert.equal(saved.enabled, true);
  writeFileSync(autoFile, JSON.stringify({ ...saved, target: legacy }));
  writeFileSync(join(root, "one", "git.json"), JSON.stringify(legacy));
  await a.restart();
  assert.equal(timers.size, 0);
  assert.equal(JSON.parse(readFileSync(autoFile, "utf8")).enabled, false);
  await assert.rejects(a.set(legacy));
  await assert.rejects(a.set());
  await assert.rejects(a.call(previewSyncRpc, legacy));
  await assert.rejects(a.call(connectGitRpc, legacy));
  await a.call(connectGitRpc, target);
  assert.equal(timers.size, 0);
  assert.equal((await a.status()).state, "off");
  assert.equal((await a.status()).lastSyncAt, null);
  await a.set();
  // 범위 변경은 예약을 취소한다. 재시작 후에도 제외한 양쪽 프로필은 건드리지 않는다.
  const cancelled = [...timers.values()][0];
  const beforeSelection = head().trim();
  await a.call(setSelectionRpc, { ids: ["c"], expected: null });
  await cancelled();
  assert.equal(timers.size, 0);
  assert.equal((await a.status()).enabled, false);
  a.local.profiles = [profile("local-only", "local"), profile("shared", "c")];
  await assert.rejects(a.set(), { message: SYNC_ERROR_MESSAGES.selection_stale });
  await a.set({ ids: ["c"] });
  await a.restart();
  await tick();
  assert.equal((await a.status()).state, "idle");
  assert.deepEqual(a.local.profiles.map(p => p.id), ["local", "c"]);
  assert.equal(git("--git-dir", bare, "diff", "--name-status", beforeSelection, "main").trim(), "A\t" + profileFilePath("c"));
  assert.equal((await a.history())[0].count, 1);
  rmSync(join(root, "one", "selection.json"));
  const beforeMissing = head();
  await tick();
  assert.equal((await a.status()).message, SYNC_ERROR_MESSAGES.selection_stale);
  assert.equal(head(), beforeMissing);
  const previousCheck = (await a.status()).lastCheckAt;
  const queued = [...timers.values()][0];
  await a.stop();
  await queued();
  assert.equal((await a.status()).lastCheckAt, previousCheck);
  assert.equal(timers.size, 0);
});
