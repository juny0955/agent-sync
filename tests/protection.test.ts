import assert from "node:assert/strict";
import { chmodSync, linkSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, test } from "node:test";
import type { PluginServerContext } from "@getpaseo/plugin/server";
import { withProfileLock } from "../server/operation";
import { backupProfiles, registerProtection } from "../server/protection";
import { listBackupsRpc, previewRestoreRpc, setRetentionRpc, restoreBackupRpc } from "../shared/protection";

const SECRET = `sk-${"x".repeat(30)}`;
const a = { id: "a", name: "A", provider: "claude", options: { effort: "high" }, systemPrompt: "hi" };
const b = { id: "b", name: "B", provider: "codex" };
const c = { id: "c", name: "C", provider: "codex" };
const locked = { id: "locked", name: "Locked", provider: "codex", options: { apiKey: "local" } };

let dataDir: string;
let stored: any[];
let patches: number;
let failPatch: Error | null;
let handlers: Map<unknown, Function>;

const paseo = {
  config: {
    get: async () => ({ config: { agentProfiles: structuredClone(stored) } }),
    patch: async ({ agentProfiles }: { agentProfiles: any[] }) => {
      if (failPatch) throw failPatch;
      patches++;
      stored = structuredClone(agentProfiles);
      return { config: { agentProfiles: structuredClone(stored) } };
    },
  },
};
const call = (rpc: { input: any; output: any }, input: object) =>
  Promise.resolve(handlers.get(rpc)!(rpc.input.parse(input), { paseo })).then((output) => rpc.output.parse(output));
const list = async () => (await call(listBackupsRpc, {})).backups;
const backupFile = (id: string) => join(dataDir, "backups", `${id}.json`);
const safeError = (code: string) => (error: any) => {
  assert.equal(error.code, code);
  assert.ok(![dataDir, SECRET, "locked"].some((text) => error.message.includes(text)));
  return true;
};

let stop: () => Promise<void>;
beforeEach(async () => {
  dataDir = mkdtempSync(join(tmpdir(), "paseo-sync-backup-"));
  stored = [];
  patches = 0;
  failPatch = null;
  handlers = new Map();
  stop = await start();
});
function start() {
  return registerProtection({
    dataDir,
    handle: (rpc: unknown, handler: Function) => handlers.set(rpc, handler),
    get paseo() {
      throw new Error("must not use the plugin's own privileges");
    },
  } as unknown as PluginServerContext);
}
afterEach(async () => {
  await stop();
  rmSync(dataDir, { recursive: true, force: true });
});

test("requires daemon.manage", () => {
  for (const rpc of [listBackupsRpc, previewRestoreRpc, setRetentionRpc, restoreBackupRpc]) {
    assert.deepEqual(rpc.permissions, ["daemon.manage"]);
  }
});

test("writes private backups and lists metadata only", async () => {
  assert.deepEqual(await list(), []);
  await backupProfiles(dataDir, [a, b]);
  const [backup] = await list();
  assert.deepEqual(Object.keys(backup), ["id", "createdAt", "count"]);
  assert.equal(backup.count, 2);
  assert.deepEqual(readdirSync(join(dataDir, "backups")), [`${backup.id}.json`]);
  if (process.platform !== "win32") {
    assert.equal(statSync(join(dataDir, "backups")).mode & 0o777, 0o700);
    assert.equal(statSync(backupFile(backup.id)).mode & 0o777, 0o600);
  }
});

test("refuses secrets and hides host paths when a backup fails", async () => {
  await assert.rejects(backupProfiles(dataDir, [{ ...a, systemPrompt: SECRET }]), safeError("backup"));
  assert.deepEqual(await list(), []);
  writeFileSync(join(dataDir, "file"), "");
  await assert.rejects(backupProfiles(join(dataDir, "file"), [a]), safeError("backup"));
});

test("previews, backs up the current state, then restores the snapshot", async () => {
  await backupProfiles(dataDir, [a, b]);
  const [{ id }] = await list();
  stored = [{ ...a, name: "A2" }, c, locked];
  const before = structuredClone(stored);
  const preview = await call(previewRestoreRpc, { id });
  assert.deepEqual(preview.changes, [
    { id: "a", name: "A", action: "update" },
    { id: "c", name: "C", action: "delete" },
    { id: "b", name: "B", action: "create" },
  ]);
  assert.deepEqual(preview.kept, [{ id: "locked", name: "Locked" }]);
  assert.equal(patches, 0);

  assert.deepEqual(await call(restoreBackupRpc, { id, token: preview.token }), { count: 3 });
  assert.deepEqual(stored.map((p) => p.name), ["A", "Locked", "B"]);
  assert.deepEqual(stored[1], locked);
  const undo = (await list()).find((backup: any) => backup.id !== id);
  assert.deepEqual(JSON.parse(readFileSync(backupFile(undo.id), "utf8")).profiles, before.slice(0, 2));

  const same = await call(previewRestoreRpc, { id });
  assert.deepEqual(same.changes, []);
  assert.deepEqual(await call(restoreBackupRpc, { id, token: same.token }), { count: 0 });
  assert.equal((await list()).length, 2);
});

test("refuses a restore the user did not review", async () => {
  await backupProfiles(dataDir, [a]);
  const [{ id }] = await list();
  stored = [b];
  const { token } = await call(previewRestoreRpc, { id });
  stored = [b, c];
  await assert.rejects(call(restoreBackupRpc, { id, token }), safeError("stale"));
  assert.equal(patches, 0);
  assert.equal((await list()).length, 1);
});

test("does not change profiles when the backup before a restore fails", async () => {
  await backupProfiles(dataDir, [a]);
  const [{ id }] = await list();
  // 백업 크기 제한을 넘겨 실패시킨다.
  stored = [{ ...b, notes: "x".repeat(17 * 1024 * 1024) }];
  const { token } = await call(previewRestoreRpc, { id });
  await assert.rejects(call(restoreBackupRpc, { id, token }), safeError("backup"));
  assert.equal(patches, 0);
});

test("hides daemon error details", async () => {
  await backupProfiles(dataDir, [a]);
  const [{ id }] = await list();
  const { token } = await call(previewRestoreRpc, { id });
  failPatch = new Error(`${dataDir} ${SECRET}`);
  await assert.rejects(call(restoreBackupRpc, { id, token }), safeError("unknown"));
});

test("rejects bad ids, links and damaged files", async () => {
  for (const id of ["../git", "x", "", "1".repeat(13)]) assert.equal(previewRestoreRpc.input.safeParse({ id }).success, false);
  const id = (n: number) => `170000000000${n}-00000000-0000-4000-8000-000000000000`;
  await assert.rejects(call(previewRestoreRpc, { id: id(0) }), safeError("missing"));
  mkdirSync(join(dataDir, "backups"));
  const outside = join(dataDir, "outside.json");
  writeFileSync(outside, JSON.stringify({ version: 1, profiles: [a] }));
  symlinkSync(outside, backupFile(id(0)));
  const bad = [
    `{"x": ${SECRET}`,
    JSON.stringify({ version: 2, profiles: [] }),
    JSON.stringify({ version: 1, profiles: [a, a] }),
    JSON.stringify({ version: 1, profiles: [{ ...a, systemPrompt: SECRET }] }),
  ];
  bad.forEach((content, index) => writeFileSync(backupFile(id(index + 1)), content));
  writeFileSync(join(dataDir, "backups", "notes.json"), "{}");
  const backups = await list();
  assert.equal(backups.length, 5);
  for (const backup of backups) {
    assert.equal(backup.count, null);
    await assert.rejects(call(previewRestoreRpc, { id: backup.id }), safeError("damaged"));
  }
});

test("refuses a linked backup folder without touching its target", { skip: process.platform === "win32" }, async () => {
  const outside = join(dataDir, "outside");
  mkdirSync(outside);
  chmodSync(outside, 0o755);
  const id = "1700000000000-00000000-0000-4000-8000-000000000000";
  writeFileSync(join(outside, `${id}.json`), JSON.stringify({ version: 1, profiles: [a] }));
  symlinkSync(outside, join(dataDir, "backups"));
  await assert.rejects(backupProfiles(dataDir, [a]), safeError("backup"));
  await assert.rejects(list(), safeError("list"));
  await assert.rejects(call(previewRestoreRpc, { id }), safeError("damaged"));
  assert.equal(statSync(outside).mode & 0o777, 0o755);
  assert.equal(readdirSync(outside).length, 1);
});

test("refuses to restore while another operation holds the lock", async () => {
  await backupProfiles(dataDir, [a]);
  const [{ id }] = await list();
  const { token } = await call(previewRestoreRpc, { id });
  await withProfileLock(() => assert.rejects(call(restoreBackupRpc, { id, token })));
  assert.equal(patches, 0);
  assert.deepEqual(await call(restoreBackupRpc, { id, token }), { count: 1 });
});

const day = 86_400_000;
const snapshot = JSON.stringify({ version: 1, profiles: [a] });
const aged = (days: number) => backupFile(`${Date.now() - days * day}-00000000-0000-4000-8000-000000000000`);
const retain = (days: number) => call(setRetentionRpc, { days, confirmed: true });

test("requires confirmation and keeps the latest valid backup beyond the listing limit", async () => {
  const dir = join(dataDir, "backups");
  mkdirSync(dir);
  const newest = aged(10);
  writeFileSync(newest, snapshot);
  for (let age = 11; age <= 65; age++) writeFileSync(aged(age), snapshot);
  writeFileSync(aged(8), "broken");
  writeFileSync(join(dir, "notes.json"), snapshot);
  const outside = join(dataDir, "outside");
  writeFileSync(outside, snapshot);
  symlinkSync(outside, aged(9));
  linkSync(outside, aged(70));
  await stop();
  stop = await start();
  assert.equal((await call(listBackupsRpc, {})).days, 0);
  for (const input of [{ days: 7 }, { days: 7, confirmed: false }, { days: 1, confirmed: true }]) {
    await assert.rejects(handlers.get(setRetentionRpc)!(input), safeError("retention"));
  }
  await withProfileLock(() => assert.rejects(retain(7)));
  assert.equal(readdirSync(dir).length, 60);
  assert.deepEqual(await retain(7), { deleted: 55 });
  assert.equal(readFileSync(newest, "utf8"), snapshot);
  assert.equal(readdirSync(dir).length, 5);
});

test("persists retention and cleans on startup and daily until disposed", async t => {
  await backupProfiles(dataDir, [a]);
  writeFileSync(aged(40), snapshot);
  assert.deepEqual(await retain(90), { deleted: 0 });
  assert.deepEqual(await retain(30), { deleted: 1 });
  await stop();
  writeFileSync(aged(45), snapshot);
  let tick!: () => Promise<void>;
  const timer = {};
  t.mock.method(globalThis, "setInterval", (callback: typeof tick, ms: number) => {
    assert.equal(ms, day);
    tick = callback;
    return timer;
  });
  const clear = t.mock.method(globalThis, "clearInterval", () => {});
  stop = await start();
  assert.equal((await list()).length, 1);
  writeFileSync(aged(60), snapshot);
  await withProfileLock(tick);
  assert.equal((await list()).length, 2);
  await tick();
  assert.equal((await list()).length, 1);
  await retain(0);
  writeFileSync(aged(60), snapshot);
  await tick();
  assert.equal((await list()).length, 2);
  await stop();
  assert.equal(clear.mock.calls[0].arguments[0], timer);
});
