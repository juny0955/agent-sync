import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, test } from "node:test";
import type { PluginServerContext } from "@getpaseo/plugin/server";
import { commitAndPush, connectGit, prepareCheckout, readGitSettings, registerGit, validateGitSettings } from "../server/git";
import { connectGitRpc, getGitSettingsRpc } from "../shared/git";

const originalEnv = { ...process.env };
let root: string;
let dataDir: string;
let bare: string;
let settings: { url: string; branch: string };

const run = (cwd: string, ...args: string[]) =>
  execFileSync("git", ["-c", "user.name=T", "-c", "user.email=t@example.test", ...args], { cwd, encoding: "utf8", stdio: "pipe" });
const code = (expected: string) => (error: unknown) => {
  assert.equal((error as { code?: string }).code, expected);
  assert.doesNotMatch((error as Error).message, /example\.test|fatal:|SECRET/);
  return true;
};

/** 원격 명령을 로컬에서 실행하는 가짜 ssh. body로 실패를 흉내 낸다. */
function fakeSsh(body = "") {
  const path = join(root, "ssh");
  writeFileSync(path, `#!/bin/sh\necho "$*" >> '${join(root, "ssh.log")}'\nfor last; do :; done\n${body}\neval "$last"\n`);
  chmodSync(path, 0o755);
  process.env.GIT_SSH_COMMAND = `'${path}'`;
}

function seed(files: Record<string, string>, branch = "main") {
  const work = mkdtempSync(join(root, "seed-"));
  run(work, "clone", "-q", bare, ".");
  run(work, "checkout", "-q", "-B", branch);
  for (const [name, text] of Object.entries(files)) writeFileSync(join(work, name), text);
  run(work, "add", "-A");
  run(work, "commit", "-qm", "seed");
  run(work, "push", "-q", "origin", branch);
}

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "paseo-sync-git-"));
  dataDir = join(root, "data");
  bare = join(root, "remote.git");
  mkdirSync(dataDir);
  process.env.GIT_CONFIG_GLOBAL = join(root, "gitconfig");
  process.env.GIT_CONFIG_NOSYSTEM = "1";
  writeFileSync(process.env.GIT_CONFIG_GLOBAL, "");
  run(root, "init", "-q", "--bare", "-b", "main", bare);
  settings = { url: `git@example.test:${bare}`, branch: "main" };
  fakeSsh();
});
afterEach(() => {
  for (const key of Object.keys(process.env)) if (!(key in originalEnv)) delete process.env[key];
  Object.assign(process.env, originalEnv);
  rmSync(root, { recursive: true, force: true });
});

test("허용 URL과 브랜치만 통과한다", async () => {
  for (const url of [
    "https://github.com/a/b.git", "https://git.example.com:8443/a/b", "ssh://git@example.com:22/a/b.git",
    "ssh://example.com/a/b", "git@github.com:a/b.git",
  ]) {
    assert.deepEqual(await validateGitSettings(dataDir, { url: ` ${url} `, branch: "feature/x" }), { url, branch: "feature/x" });
  }
  for (const url of [
    "", "http://example.com/a", "https://user:SECRET@example.com/a", "https://SECRET@example.com/a", "https://example.com/a?t=SECRET",
    "ssh://git:SECRET@example.com/a", "ssh://-oProxyCommand=x/a", "git@-oProxyCommand=x:a", "git@example.com:-x",
    "file:///tmp/a", "/tmp/a", "ext::sh -c id", "--upload-pack=x", "https://example.com/a\nb",
  ]) {
    await assert.rejects(validateGitSettings(dataDir, { url, branch: "main" }), code("input"), url);
  }
  for (const branch of ["", "-x", "HEAD", "a..b", "a b", "a:b", "+a*", "a.lock", "@{-1}", "a\0b"]) {
    await assert.rejects(validateGitSettings(dataDir, { ...settings, branch }), code("input"), branch);
  }
});

test("RPC는 daemon.manage만 허용하고 기본값을 반환한 뒤 연결을 저장한다", async () => {
  const handlers = new Map<unknown, (input: unknown) => Promise<unknown>>();
  registerGit({
    dataDir,
    handle: (contract: unknown, handler: (input: unknown) => Promise<unknown>) => handlers.set(contract, handler),
  } as unknown as PluginServerContext);
  assert.deepEqual([getGitSettingsRpc.permissions, connectGitRpc.permissions], [["daemon.manage"], ["daemon.manage"]]);
  assert.deepEqual(await handlers.get(getGitSettingsRpc)!({}), { url: "", branch: "main" });
  assert.deepEqual(await handlers.get(connectGitRpc)!(settings), settings);
  assert.deepEqual(await handlers.get(getGitSettingsRpc)!({}), settings);
});

test("연결 검사는 빈 원격과 기존 원격을 변경하지 않는다", async () => {
  await connectGit(dataDir, settings);
  assert.equal(run(bare, "for-each-ref"), "");
  seed({ "a.txt": "1" });
  const before = run(bare, "for-each-ref");
  await connectGit(dataDir, settings);
  assert.equal(run(bare, "for-each-ref"), before);
  assert.deepEqual(readdirSync(dataDir), ["git.json"]);
  const log = readFileSync(join(root, "ssh.log"), "utf8");
  assert.match(log, /-oBatchMode=yes/);
  assert.match(log, /git-receive-pack/);
});

test("core.sshCommand 설정을 유지한다", async () => {
  run(root, "config", "--global", "core.sshCommand", process.env.GIT_SSH_COMMAND!);
  delete process.env.GIT_SSH_COMMAND;
  await connectGit(dataDir, settings);
  assert.match(readFileSync(join(root, "ssh.log"), "utf8"), /-oBatchMode=yes/);
});

test("연결 오류를 구별하고 기존 설정과 작업을 보존한다", async () => {
  await connectGit(dataDir, settings);
  seed({ "a.txt": "1" });
  const checkout = await prepareCheckout(dataDir, settings);
  writeFileSync(join(checkout, "draft.txt"), "작업 중");

  await assert.rejects(connectGit(dataDir, { ...settings, branch: "none" }), code("branch"));
  await assert.rejects(connectGit(dataDir, { ...settings, url: settings.url + "-none" }), code("not_found"));
  const failures: [string, string][] = [
    ["git@example.test: Permission denied (publickey).", "auth"],
    ["Host key verification failed.", "host_key"],
    ["ssh: Could not resolve hostname example.test", "network"],
    ["ssh: connect to host example.test port 22: Operation timed out", "timeout"],
    ["ERROR: Repository not found.", "not_found"],
    ["SECRET", "unknown"],
  ];
  for (const [stderr, expected] of failures) {
    fakeSsh(`echo '${stderr}' >&2; exit 128`);
    await assert.rejects(connectGit(dataDir, settings), code(expected), stderr);
  }
  fakeSsh(`case "$last" in *receive-pack*) echo 'ERROR: Permission to a/b denied to c.' >&2; exit 1;; esac`);
  await assert.rejects(connectGit(dataDir, settings), code("permission"));
  fakeSsh("exec sleep 5");
  await assert.rejects(connectGit(dataDir, settings, 300), code("timeout"));

  assert.deepEqual(await readGitSettings(dataDir), settings);
  assert.equal(readFileSync(join(checkout, "draft.txt"), "utf8"), "작업 중");
  assert.deepEqual(readdirSync(dataDir).sort(), ["checkouts", "git.json"]);
});

test("Git이 없거나 설정이 손상되면 구별되는 오류를 낸다", async () => {
  writeFileSync(join(dataDir, "git.json"), "{");
  await assert.rejects(readGitSettings(dataDir), code("settings"));
  process.env.PATH = root;
  await assert.rejects(connectGit(dataDir, settings), code("missing_git"));
});

test("빈 원격에 첫 push를 하고 이후 변경을 가져온다", async () => {
  await assert.rejects(commitAndPush(dataDir, settings, "x"), code("checkout"));
  const checkout = await prepareCheckout(dataDir, settings);
  await commitAndPush(dataDir, settings, "변경 없음");
  assert.equal(run(bare, "for-each-ref"), "");

  writeFileSync(join(checkout, "a.txt"), "1");
  await commitAndPush(dataDir, settings, "첫 동기화");
  assert.equal(run(bare, "show", "main:a.txt"), "1");
  await commitAndPush(dataDir, settings, "변경 없음");
  assert.equal(run(bare, "rev-list", "--count", "main").trim(), "1");

  seed({ "b.txt": "2" });
  assert.equal(await prepareCheckout(dataDir, settings), checkout);
  assert.equal(readFileSync(join(checkout, "b.txt"), "utf8"), "2");
});

test("원격이 앞서면 강제로 덮어쓰지 않고 로컬 커밋을 보존한다", async () => {
  seed({ "a.txt": "1" });
  const checkout = await prepareCheckout(dataDir, settings);
  seed({ "a.txt": "remote" });
  writeFileSync(join(checkout, "a.txt"), "local");
  await assert.rejects(prepareCheckout(dataDir, settings), code("conflict"));
  await assert.rejects(commitAndPush(dataDir, settings, "local"), code("conflict"));
  await assert.rejects(prepareCheckout(dataDir, settings), code("conflict"));
  assert.equal(run(bare, "show", "main:a.txt"), "remote");
  assert.equal(run(checkout, "show", "HEAD:a.txt"), "local");
});

test("브랜치별 checkout을 분리하고 clone 실패 시 남기지 않는다", async () => {
  seed({ "a.txt": "1" });
  seed({ "a.txt": "2" }, "dev");
  const main = await prepareCheckout(dataDir, settings);
  const dev = await prepareCheckout(dataDir, { ...settings, branch: "dev" });
  assert.notEqual(main, dev);
  assert.equal(readFileSync(join(dev, "a.txt"), "utf8"), "2");
  await assert.rejects(prepareCheckout(dataDir, { ...settings, url: settings.url + "-none" }), code("not_found"));
  assert.equal(readdirSync(join(dataDir, "checkouts")).length, 2);
  assert.ok(existsSync(main));
});
