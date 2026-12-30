import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, test } from "node:test";
import type { PluginServerContext } from "@getpaseo/plugin/server";
import { registerGit } from "../server/git";
import { withProfileLock } from "../server/operation";
import { profileFilePath, type SyncProfile } from "../server/profiles";
import { getSelectionRpc, listRemoteProfilesRpc, setSelectionRpc, type Selection } from "../shared/selection";
import { registerSync } from "../server/sync";
import { connectGitRpc, GIT_INPUT_MESSAGES } from "../shared/git";
import { applySyncRpc, previewSyncRpc, SYNC_ERROR_MESSAGES as MESSAGES, type SyncChange } from "../shared/sync";

const originalEnv = { ...process.env };
let root: string;
let bare: string;

const run = (cwd: string, ...args: string[]) =>
  execFileSync("git", ["-c", "user.name=T", "-c", "user.email=t@example.test", ...args], { cwd, encoding: "utf8", stdio: "pipe" });
const profile = (id: string, name = id, extra = {}): SyncProfile => ({ id, name, provider: "claude", ...extra });
const fails = (message: string) => (error: unknown) => {
  assert.equal((error as Error).message, message);
  return true;
};

/** 실제 bare 저장소에 연결된 호스트 하나. 데몬 설정만 흉내 낸다. */
function host(name: string, initial: SyncProfile[] = []) {
  const dataDir = join(root, name);
  mkdirSync(dataDir);
  writeFileSync(join(dataDir, "git.json"), JSON.stringify({ url: `git@example.test:${bare}`, branch: "main" }));
  const handlers = new Map<unknown, (input: unknown, context: unknown) => Promise<any>>();
  const self = {
    dataDir,
    profiles: structuredClone(initial),
    backups: [] as SyncProfile[][],
    onBackup: async () => {},
    onGet: () => {},
    onPatch: () => {},
    preview: (target = { url: `git@example.test:${bare}`, branch: "main" }): Promise<{ token: string; changes: SyncChange[] }> =>
      handlers.get(previewSyncRpc)!(previewSyncRpc.input.parse(target), { paseo }),
    apply: (token: string, choices: Record<string, "local" | "remote"> = {}): Promise<{ count: number }> =>
      handlers.get(applySyncRpc)!({ token, resolutions: Object.entries(choices).map(([id, choice]) => ({ id, choice })) }, { paseo }),
    selection: () => handlers.get(getSelectionRpc)!({}, { paseo }),
    select: (ids: Selection, expected: Selection = null) =>
      handlers.get(setSelectionRpc)!(setSelectionRpc.input.parse({ ids, expected }), { paseo }),
    remote: () => handlers.get(listRemoteProfilesRpc)!({ url: `git@example.test:${bare}`, branch: "main" }, { paseo }),
    connect: () => handlers.get(connectGitRpc)!({ url: `git@example.test:${bare}`, branch: "main" }, { paseo }),
    async sync(choices: Record<string, "local" | "remote"> = {}) {
      const { token, changes } = previewSyncRpc.output.parse(await self.preview());
      await self.apply(token, choices);
      return Object.fromEntries(changes.map(({ id, action }) => [id, action]));
    },
    names: () => Object.fromEntries(self.profiles.map((p) => [p.id, p.name])),
  };
  const paseo = {
    config: {
      get: async () => {
        self.onGet();
        return { config: { providers: { "my-codex": { extends: "codex" } }, agentProfiles: structuredClone(self.profiles) } };
      },
      patch: async (patch: { agentProfiles: SyncProfile[] }) => {
        self.onPatch();
        self.profiles = patch.agentProfiles.map(({ options, systemPrompt, ...rest }) => ({
          ...rest,
          ...(options && Object.keys(options).length ? { options } : {}),
          ...(systemPrompt ? { systemPrompt } : {}),
        }));
        return { config: { agentProfiles: structuredClone(self.profiles) } };
      },
    },
  };
  const server = {
    dataDir,
    handle: (contract: unknown, handler: (input: unknown, context: unknown) => Promise<any>) => handlers.set(contract, handler),
    get paseo() {
      throw new Error("must not use the plugin's own privileges");
    },
  } as unknown as PluginServerContext;
  registerGit(server);
  registerSync(server, async (dir, profiles) => {
    assert.equal(dir, dataDir);
    self.backups.push(structuredClone(profiles));
    await self.onBackup();
  });
  return self;
}

/** 다른 클라이언트가 원격을 직접 바꾼다. */
function commitRemote(files: Record<string, string>) {
  const work = mkdtempSync(join(root, "work-"));
  run(work, "clone", "-q", bare, ".");
  run(work, "checkout", "-q", "-B", "main");
  mkdirSync(join(work, "profiles"), { recursive: true });
  for (const [name, text] of Object.entries(files)) writeFileSync(join(work, name), text);
  run(work, "add", "-A");
  run(work, "commit", "-qm", "x");
  run(work, "push", "-q", "origin", "main");
}
const remoteFiles = () => run(bare, "ls-tree", "-r", "--name-only", "main").trim().split("\n").filter(Boolean);
const head = () => run(bare, "for-each-ref", "--format=%(objectname)", "refs/heads/main").trim();

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "paseo-sync-e2e-"));
  bare = join(root, "remote.git");
  const ssh = join(root, "ssh");
  writeFileSync(ssh, `#!/bin/sh\nfor last; do :; done\neval "$last"\n`);
  chmodSync(ssh, 0o755);
  writeFileSync(join(root, "gitconfig"), "");
  Object.assign(process.env, {
    GIT_CONFIG_GLOBAL: join(root, "gitconfig"),
    GIT_CONFIG_NOSYSTEM: "1",
    GIT_SSH_COMMAND: `'${ssh}'`,
  });
  run(root, "init", "-q", "--bare", "-b", "main", bare);
});
afterEach(() => {
  for (const key of Object.keys(process.env)) if (!(key in originalEnv)) delete process.env[key];
  Object.assign(process.env, originalEnv);
  rmSync(root, { recursive: true, force: true });
});

test("최초 합집합 뒤 생성, 수정, 삭제가 양방향으로 전파되고 서로 다른 변경은 자동 병합된다", async () => {
  const a = host("a", [profile("1", "하나", { systemPrompt: "hi", options: { effort: "high" } }), profile("2")]);
  const b = host("b", [profile("3")]);
  assert.deepEqual(await a.sync(), { 1: "upload", 2: "upload" });
  assert.equal(run(bare, "log", "-1", "--format=%s", "main").trim(), "Sync Paseo agent profiles");
  commitRemote({ "README.md": "keep" });
  assert.deepEqual(await b.sync(), { 3: "upload", 1: "download", 2: "download" });
  assert.deepEqual(await a.sync(), { 3: "download" });
  assert.deepEqual(a.names(), { 1: "하나", 2: "2", 3: "3" });
  assert.deepEqual(b.profiles.find((p) => p.id === "1"), a.profiles.find((p) => p.id === "1"));

  a.profiles[0].name = "A 수정";
  a.profiles = a.profiles.filter((p) => p.id !== "2");
  b.profiles.find((p) => p.id === "3")!.name = "B 수정";
  assert.deepEqual(await a.sync(), { 1: "upload", 2: "deleteRemote" });
  const preview = await b.preview();
  assert.deepEqual(preview.changes.find((c) => c.id === "2"), { id: "2", name: "2", action: "deleteLocal", localName: "2", remoteName: null });
  assert.deepEqual(await b.sync(), { 3: "upload", 1: "download", 2: "deleteLocal" });
  assert.deepEqual(await a.sync(), { 3: "download" });
  assert.deepEqual(a.names(), { 1: "A 수정", 3: "B 수정" });
  assert.deepEqual(b.names(), a.names());
  assert.deepEqual(remoteFiles().sort(), ["README.md", profileFilePath("1"), profileFilePath("3")].sort());

  const before = head();
  assert.deepEqual([await a.sync(), await b.sync()], [{}, {}]);
  assert.equal(head(), before);

  // 마지막 프로필까지 삭제해도 전파된다.
  a.profiles = [];
  assert.deepEqual(await a.sync(), { 1: "deleteRemote", 3: "deleteRemote" });
  assert.deepEqual(await b.sync(), { 1: "deleteLocal", 3: "deleteLocal" });
  assert.deepEqual([b.profiles, remoteFiles()], [[], ["README.md"]]);
});

test("충돌은 빠짐없이 선택해야 하고 선택한 쪽으로 정리된다", async () => {
  const a = host("a", [profile("1", "A"), profile("2"), profile("3")]);
  const b = host("b", [profile("1", "B")]);
  await a.sync();
  const { token, changes } = await b.preview();
  assert.deepEqual(changes[0], { id: "1", name: "B", action: "conflict", localName: "B", remoteName: "A" });
  for (const choices of [{}, { 2: "local" }, { 1: "local", 2: "local" }] as Record<string, "local">[]) {
    await assert.rejects(b.apply(token, choices), fails(MESSAGES.resolution));
  }
  assert.equal(b.backups.length, 0);
  assert.deepEqual(await b.apply(token, { 1: "local" }), { count: 3 });
  assert.deepEqual(await a.sync(), { 1: "download" });

  // 수정과 삭제가 겹치면 어느 쪽 선택이든 반영된다.
  a.profiles = [profile("1", "B"), profile("2", "수정"), profile("3", "수정")];
  b.profiles = [profile("1", "B")];
  await a.sync();
  assert.deepEqual(await b.sync({ 2: "local", 3: "remote" }), { 2: "conflict", 3: "conflict" });
  assert.deepEqual(b.names(), { 1: "B", 3: "수정" });
  assert.deepEqual(await a.sync(), { 2: "deleteLocal" });

  // 양쪽의 같은 변경은 변경이 아니다.
  a.profiles[0].name = b.profiles[0].name = "같음";
  await a.sync();
  assert.deepEqual(await b.sync(), {});
});

test("변경이 0건이어도 적용하면 기준을 기록해 이후 삭제가 전파된다", async () => {
  const a = host("a", [profile("1")]);
  const b = host("b", [profile("1")]);
  await a.sync();
  const { token, changes } = await b.preview();
  assert.deepEqual(changes, []);
  assert.deepEqual(readdirSync(b.dataDir), ["git.json"]);
  assert.deepEqual(await b.apply(token), { count: 0 });
  assert.equal(b.backups.length, 0);
  b.profiles = [];
  assert.deepEqual(await b.sync(), { 1: "deleteRemote" });
});

test("설정, 로컬, 원격, 기준이 바뀐 토큰은 백업 전에 거부한다", async () => {
  const a = host("a", [profile("1")]);
  await a.sync();
  a.backups.length = 0;
  a.profiles.push(profile("2"));
  const baseFile = join(a.dataDir, "sync-base", readdirSync(join(a.dataDir, "sync-base"))[0]);
  const settingsFile = join(a.dataDir, "git.json");
  run(bare, "branch", "dev", "main");
  const mutations: (() => void)[] = [
    () => void (a.profiles[0].name = "바뀜"),
    () => commitRemote({ "README.md": "x" }),
    () => writeFileSync(baseFile, "[]"),
  ];
  for (const mutate of mutations) {
    const { token } = await a.preview();
    mutate();
    const before = head();
    await assert.rejects(a.apply(token), fails(MESSAGES.stale));
    assert.equal(head(), before);
  }
  const { token } = await a.preview();
  const legacy = { url: `git@example.test:${bare}`, branch: "dev" };
  writeFileSync(settingsFile, JSON.stringify(legacy));
  const before = run(bare, "for-each-ref");
  await assert.rejects(a.preview(legacy), fails(GIT_INPUT_MESSAGES.branch_invalid));
  await assert.rejects(a.apply(token), fails(GIT_INPUT_MESSAGES.branch_invalid));
  assert.equal(run(bare, "for-each-ref"), before);
  assert.equal(a.backups.length, 0);
});

test("화면의 저장소가 저장된 설정과 다르면 원격에 접속하기 전에 미리보기를 거부한다", async () => {
  const a = host("a", [profile("1")]);
  const url = `git@example.test:${bare}`;
  const log = join(root, "ssh.log");
  writeFileSync(join(root, "ssh"), `#!/bin/sh\necho x >> '${log}'\nfor last; do :; done\neval "$last"\n`);
  await assert.rejects(a.preview({ url, branch: "dev" }), fails(MESSAGES.stale));
  await assert.rejects(a.preview({ url: `${url}-old`, branch: "main" }), fails(MESSAGES.stale));
  assert.equal(existsSync(log), false);
  assert.equal((await a.preview({ url, branch: "main" })).changes.length, 1);
  assert.equal(existsSync(log), true);
});

test("백업하는 동안 바뀌면 쓰기 직전에 거부하고, 백업 실패 시 아무것도 바꾸지 않는다", async () => {
  const a = host("a", [profile("1")]);
  const b = host("b", [profile("2")]);
  await a.sync();
  const baseline = () => [head(), b.names(), readdirSync(b.dataDir).filter(name => name !== "history.json")];
  const { token } = await b.preview();
  let before = baseline();
  b.onBackup = async () => {
    assert.deepEqual(baseline().slice(0, 2), before.slice(0, 2));
    throw new Error("SECRET /path");
  };
  await assert.rejects(b.apply(token), fails(MESSAGES.backup));
  assert.deepEqual(baseline(), before);
  assert.deepEqual(b.backups, [[profile("2")]]);

  b.onBackup = async () => void b.profiles.push(profile("4"));
  await assert.rejects(b.apply(token), fails(MESSAGES.stale));
  assert.equal(head(), before[0]);

  const next = await b.preview();
  b.onBackup = async () => commitRemote({ "README.md": "x" });
  await assert.rejects(b.apply(next.token), fails(MESSAGES.stale));
  assert.deepEqual(b.names(), { 2: "2", 4: "4" });
  assert.deepEqual(readdirSync(b.dataDir).sort(), ["git.json", "history.json"]);
  b.onBackup = async () => {};
  await b.sync();
  assert.deepEqual(b.names(), { 1: "1", 2: "2", 4: "4" });
});

test("push나 로컬 적용이 실패해도 기준을 저장하지 않고 재시도로 완료된다", async () => {
  const a = host("a", [profile("1")]);
  const b = host("b", [profile("2")]);
  await a.sync();
  const hook = join(bare, "hooks", "pre-receive");
  mkdirSync(join(bare, "hooks"), { recursive: true });
  writeFileSync(hook, "#!/bin/sh\necho SECRET >&2\nexit 1\n");
  chmodSync(hook, 0o755);
  const before = head();
  await assert.rejects(b.sync(), (error: Error) => !/SECRET|example\.test/.test(error.message));
  assert.deepEqual([head(), b.names(), readdirSync(b.dataDir).sort()], [before, { 2: "2" }, ["git.json", "history.json"]]);
  rmSync(hook);

  b.onPatch = () => {
    throw new Error("SECRET 프로필 내용");
  };
  await assert.rejects(b.sync(), fails(MESSAGES.partial));
  assert.notEqual(head(), before);
  assert.deepEqual([b.names(), readdirSync(b.dataDir).sort()], [{ 2: "2" }, ["git.json", "history.json"]]);
  b.onPatch = () => {};
  writeFileSync(join(b.dataDir, "sync-base"), "기준 폴더를 만들 수 없게 막는다");
  await assert.rejects(b.preview(), fails(MESSAGES.unknown));
  rmSync(join(b.dataDir, "sync-base"));
  assert.deepEqual(await b.sync(), { 1: "download" });
  assert.deepEqual(b.names(), { 1: "1", 2: "2" });
  assert.deepEqual(readdirSync(b.dataDir).sort(), ["git.json", "history.json", "sync-base"]);
});

test("잘못된 원격과 민감한 로컬 프로필은 내용을 노출하지 않고 거부한다", async () => {
  const a = host("a", [profile("1", "1", { options: { apiKey: "SECRET" } })]);
  await assert.rejects(a.preview(), fails(MESSAGES.local));
  a.profiles = [];
  commitRemote({ [profileFilePath("1")]: '{"SECRET' });
  await assert.rejects(a.preview(), fails(MESSAGES.remote));
  commitRemote({ [profileFilePath("1")]: JSON.stringify(profile("2")) });
  await assert.rejects(a.preview(), fails(MESSAGES.remote));
});

test("적용할 수 없는 원격 프로필은 ID나 필드명 없이 거부한다", async () => {
  const a = host("a", [profile("private-id", "1", { provider: "my-codex", options: { fast_mode: true } })]);
  const b = host("b");
  await a.sync();
  await assert.rejects(b.sync(), fails(MESSAGES.unsupported));
  assert.deepEqual(b.profiles, []);
});

test("한도를 넘는 원격이나 병합 결과는 백업과 쓰기 전에 거부한다", async () => {
  const big = (id: string) => profile(id, id, { notes: "x".repeat(5 * 1024 * 1024) });
  const a = host("a", [big("1")]);
  const b = host("b", [big("2")]);
  await a.sync();
  const before = head();
  await assert.rejects(b.sync(), fails(MESSAGES.too_large));
  assert.deepEqual([head(), b.backups, b.names()], [before, [], { 2: "2" }]);
  commitRemote({ [profileFilePath("2")]: JSON.stringify(big("2")) });
  await assert.rejects(host("c").preview(), fails(MESSAGES.too_large));
});

test("원격 브랜치가 사라지면 로컬을 지우지 않고 다시 올린다", async () => {
  const a = host("a", [profile("1")]);
  await a.sync();
  run(bare, "update-ref", "-d", "refs/heads/main");
  assert.deepEqual(await a.sync(), { 1: "upload" });
});

test("작업 중에는 적용과 저장소 연결을 즉시 거절하고, 실패해도 잠금을 푼다", async () => {
  const a = host("a", [profile("1")]);
  const { token } = await a.preview();
  let release = () => {};
  const held = withProfileLock(() => new Promise<void>((_, reject) => (release = () => reject(new Error("x")))));
  await assert.rejects(a.apply(token), fails(MESSAGES.busy));
  await assert.rejects(a.connect(), fails(MESSAGES.busy));
  await assert.rejects(a.select([]), fails(MESSAGES.busy));
  release();
  await assert.rejects(held, fails("x"));
  await a.connect();
  assert.deepEqual(await a.apply(token), { count: 1 });
  assert.match(readFileSync(join(a.dataDir, "git.json"), "utf8"), /main/);
  assert.deepEqual([previewSyncRpc.permissions, applySyncRpc.permissions], [["daemon.manage"], ["daemon.manage"]]);
});

test("push 중 편집된 로컬 프로필은 보존하고 기준을 확정하지 않는다", async () => {
  const a = host("a", [profile("1")]);
  const b = host("b", [profile("2")]);
  await a.sync();
  const before = head();
  b.onGet = () => {
    if (head() !== before) b.profiles[0].name = "edited";
  };
  await assert.rejects(b.sync(), fails(MESSAGES.partial));
  assert.deepEqual(b.names(), { 2: "edited" });
  assert.deepEqual(readdirSync(b.dataDir).sort(), ["git.json", "history.json"]);
  const { entries } = JSON.parse(readFileSync(join(b.dataDir, "history.json"), "utf8"));
  assert.equal(entries[0].result, "unverified");
});

test("호스트별 선택은 양방향에 적용하고 백업에는 제외한 로컬 프로필도 남긴다", async () => {
  const a = host("a", [profile("a", "same", { notes: "private", systemPrompt: "instructions" }), profile("shared")]);
  await a.sync();
  const b = host("b", [profile("b", "same"), profile("upload"), profile("unsafe", "local", { options: { apiKey: "secret" } })]);
  assert.deepEqual(await b.selection(), { ids: null });
  const remote = listRemoteProfilesRpc.output.parse(await b.remote());
  assert.equal(remote.profiles.length, 2);
  assert.doesNotMatch(JSON.stringify(await b.remote()), /private|instructions/);
  await b.select(["upload", "shared"]);
  assert.deepEqual(await b.selection(), { ids: ["shared", "upload"] });
  assert.deepEqual(await b.sync(), { upload: "upload", shared: "download" });
  assert.deepEqual(b.names(), { b: "same", upload: "upload", shared: "shared", unsafe: "local" });
  assert.deepEqual(b.backups, [[profile("b", "same"), profile("upload")]]);
  assert.deepEqual(await a.sync(), { upload: "download" });
  a.profiles.push(profile("new"));
  await a.sync();
  assert.deepEqual(await b.sync(), {});
  assert.deepEqual(await a.selection(), { ids: null });
});

test("제외와 재선택 사이의 삭제를 전파하지 않고 계속 선택한 프로필의 비교 기준을 유지한다", async () => {
  const a = host("a", [profile("1"), profile("2"), profile("3")]);
  await a.sync();
  const b = host("b");
  await b.sync();
  await b.select(["1"]);
  b.profiles = [profile("1"), profile("2")];
  b.profiles[1].name = "local";
  a.profiles[0].name = "new";
  a.profiles[1].name = "remote";
  await a.sync();
  assert.deepEqual((await b.preview()).changes.map(c => c.id), ["1"]);
  await b.select(null, ["1"]);
  assert.deepEqual(await b.sync({ 2: "local" }), { 1: "download", 2: "conflict", 3: "download" });
  assert.deepEqual(b.names(), { 1: "new", 2: "local", 3: "3" });
  await b.select([]);
  b.profiles = [];
  const before = head();
  assert.deepEqual(await b.sync(), {});
  assert.equal(head(), before);
  assert.deepEqual(b.profiles, []);
});

test("선택 변경은 적용 대기 중인 미리보기를 무효화하고 손상된 설정은 전체 동기화를 막는다", async () => {
  const a = host("a", [profile("1")]);
  const { token } = await a.preview();
  await a.select(["1"]);
  await assert.rejects(a.apply(token), fails(MESSAGES.stale));
  await assert.rejects(a.select(null), fails(MESSAGES.selection_stale));
  assert.deepEqual(await a.selection(), { ids: ["1"] });
  writeFileSync(join(a.dataDir, "selection.json"), "{}");
  await assert.rejects(a.preview(), fails(MESSAGES.selection));
  assert.equal(head(), "");
  assert.deepEqual(a.backups, []);
});
