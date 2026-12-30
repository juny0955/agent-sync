import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { chmodSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, test } from "node:test";
import type { PluginServerContext } from "@getpaseo/plugin/server";
import { connectGit, readGitSettings, registerGit, validateGitSettings, withRemoteProfiles } from "../server/git";
import { connectGitRpc, getGitSettingsRpc, GIT_INPUT_MESSAGES, gitUrlError } from "../shared/git";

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

test("공유 URL 검사는 공백을 제거하지 않고 고정 오류 문구를 반환한다", () => {
  assert.equal(gitUrlError(settings.url), null);
  assert.equal(gitUrlError(""), GIT_INPUT_MESSAGES.url_required);
  assert.equal(gitUrlError("https://SECRET@example.com/a"), GIT_INPUT_MESSAGES.url_credentials);
  assert.equal(gitUrlError(` ${settings.url} `), GIT_INPUT_MESSAGES.url_invalid);
});

test("허용 URL과 브랜치만 통과한다", async () => {
  for (const url of [
    "https://github.com/a/b.git", "https://git.example.com:8443/a/b", "ssh://git@example.com:22/a/b.git",
    "ssh://example.com/a/b", "git@github.com:a/b.git",
  ]) {
    assert.deepEqual(await validateGitSettings(dataDir, { url: ` ${url} `, branch: "main" }), { url, branch: "main" });
  }
  for (const url of [
    "", "http://example.com/a", "https://user:SECRET@example.com/a", "https://SECRET@example.com/a", "https://example.com/a?t=SECRET",
    "ssh://git:SECRET@example.com/a", "ssh://-oProxyCommand=x/a", "git@-oProxyCommand=x:a", "git@example.com:-x",
    "file:///tmp/a", "/tmp/a", "ext::sh -c id", "--upload-pack=x", "https://example.com/a\nb",
  ]) {
    await assert.rejects(validateGitSettings(dataDir, { url, branch: "main" }), code("input"), url);
  }
  for (const branch of ["", "feature/x", "Main", " main ", "-x", "HEAD", "a..b", "a b", "a:b", "+a*", "a.lock", "@{-1}", "a\0b"]) {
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
  const legacy = { ...settings, branch: "dev" };
  const file = join(dataDir, "git.json");
  writeFileSync(file, JSON.stringify(legacy));
  assert.deepEqual(await handlers.get(getGitSettingsRpc)!({}), legacy);
  await assert.rejects(handlers.get(connectGitRpc)!(legacy), code("input"));
  assert.deepEqual(await readGitSettings(dataDir), legacy);
  writeFileSync(file, JSON.stringify({ ...legacy, url: "https://SECRET@example.com/a" }));
  assert.deepEqual(await handlers.get(getGitSettingsRpc)!({}), { ...legacy, url: "" });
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

test("연결 오류를 구별하고 기존 설정을 보존한다", async () => {
  await connectGit(dataDir, settings);
  seed({ "a.txt": "1" }, "dev");

  await assert.rejects(connectGit(dataDir, settings), code("branch"));
  run(bare, "branch", "main", "dev");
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
  assert.deepEqual(readdirSync(dataDir), ["git.json"]);
});

test("Git이 없거나 설정이 손상되면 구별되는 오류를 낸다", async () => {
  writeFileSync(join(dataDir, "git.json"), "{");
  await assert.rejects(readGitSettings(dataDir), code("settings"));
  process.env.PATH = root;
  await assert.rejects(connectGit(dataDir, settings), code("missing_git"));
});

const file = (char: string) => `profiles/${char.repeat(64)}.json`;

test("profiles/만 바꿔 push하고 다른 파일과 이력을 보존한다", async () => {
  const text = '{"이름":"가"}\r\n';
  await withRemoteProfiles(dataDir, settings, async (remote) => {
    assert.deepEqual([remote.head, remote.files, await remote.isCurrent()], [null, [], true]);
    await remote.push([{ path: file("a"), content: "가\n" }, { path: file("b"), content: "b" }], "첫 동기화");
    assert.equal(await remote.isCurrent(), false);
  });
  seed({ ".gitattributes": "* text eol=lf\n", "keep.txt": "1\r\n" });
  const kept = run(bare, "rev-parse", "main:keep.txt");
  await withRemoteProfiles(dataDir, settings, async (remote) => {
    assert.deepEqual(remote.files, [{ path: file("a"), content: "가\n" }, { path: file("b"), content: "b" }]);
    await remote.push([{ path: file("a"), content: null }, { path: file("c"), content: text }], "변경");
  });
  assert.equal(run(bare, "show", `main:${file("c")}`), text);
  assert.deepEqual(run(bare, "ls-tree", "-r", "--name-only", "main").trim().split("\n"), [".gitattributes", "keep.txt", file("b"), file("c")]);
  assert.equal(run(bare, "rev-parse", "main:keep.txt"), kept);
  assert.equal(run(bare, "rev-list", "--count", "main").trim(), "3");
  assert.deepEqual(readdirSync(dataDir), []);
});

test("원격이 앞서면 덮어쓰지 않고, 실패한 커밋이 재시도를 막지 않는다", async () => {
  seed({ "a.txt": "1" });
  await assert.rejects(
    withRemoteProfiles(dataDir, settings, async (remote) => {
      seed({ "a.txt": "remote" });
      await remote.push([{ path: file("a"), content: "x" }], "x");
    }),
    code("conflict"),
  );
  assert.equal(run(bare, "show", "main:a.txt"), "remote");
  assert.deepEqual(readdirSync(dataDir), []);
  await withRemoteProfiles(dataDir, settings, (remote) => remote.push([{ path: file("a"), content: "x" }], "x"));
  assert.equal(run(bare, "show", `main:${file("a")}`), "x");
  await assert.rejects(withRemoteProfiles(dataDir, { ...settings, url: settings.url + "-none" }, async () => {}), code("not_found"));
});

test("profiles/의 심볼릭 링크와 예상 밖 파일을 거부한다", async () => {
  const cases: ((work: string) => void)[] = [
    (work) => symlinkSync("/etc", join(work, "profiles")),
    (work) => writeFileSync(join(work, "profiles"), "x"),
    (work) => (mkdirSync(join(work, "profiles")), symlinkSync("/etc/passwd", join(work, file("a")))),
    (work) => (mkdirSync(join(work, "profiles")), writeFileSync(join(work, "profiles/other.txt"), "x")),
    (work) => (mkdirSync(join(work, "profiles")), writeFileSync(join(work, file("a")), Buffer.from([0xff, 0xfe]))),
  ];
  for (const prepare of cases) {
    const work = mkdtempSync(join(root, "bad-"));
    run(work, "init", "-q", "-b", "main");
    prepare(work);
    run(work, "add", "-A");
    run(work, "commit", "-qm", "x");
    run(work, "push", "-q", "--force", bare, "main");
    await assert.rejects(withRemoteProfiles(dataDir, settings, async () => {}), code("content"));
  }
});

test("검토 후 삭제된 브랜치를 되살리거나 새로 생긴 브랜치를 덮어쓰지 않는다", async () => {
  seed({ "a.txt": "1" });
  const old = run(bare, "rev-parse", "main").trim();
  await withRemoteProfiles(dataDir, settings, async (remote) => {
    run(bare, "update-ref", "-d", "refs/heads/main");
    await assert.rejects(remote.push([], "deleted"), code("conflict"));
    assert.equal(run(bare, "branch"), "");
  });
  await withRemoteProfiles(dataDir, settings, async (remote) => {
    assert.equal(remote.head, null);
    run(bare, "update-ref", "refs/heads/main", old);
    await assert.rejects(remote.push([], "created"), code("conflict"));
    assert.equal(run(bare, "rev-parse", "main").trim(), old);
  });
});
