import { createHash, randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, readFile, rename, rm, writeFile } from "node:fs/promises";
import { devNull } from "node:os";
import { join } from "node:path";
import { execCommand, type PluginServerContext } from "@getpaseo/plugin/server";
import {
  connectGitRpc,
  getGitSettingsRpc,
  GIT_ERROR_MESSAGES as MESSAGES,
  GIT_INPUT_MESSAGES,
  gitSettingsSchema,
  type GitSettings,
} from "../shared/git";

type GitErrorCode = keyof typeof MESSAGES;

export class GitError extends Error {
  constructor(readonly code: GitErrorCode, message = MESSAGES[code]) {
    super(message);
    this.name = "GitError";
  }
}

// 순서대로 검사한다. stderr에는 URL 등이 섞일 수 있어 분류에만 쓰고 밖으로 내보내지 않는다.
const STDERR_PATTERNS: [GitErrorCode, RegExp][] = [
  ["host_key", /host key verification failed|remote host identification has changed/i],
  ["conflict", /\[rejected\]|not possible to fast-forward|can't be fast-forwarded|unrelated histories|would be overwritten/i],
  ["permission", /returned error: 403|permission to .* denied|write access to repository not granted|not allowed to push|read.only|\[remote rejected\]/i],
  ["auth", /authentication failed|could not read (username|password)|permission denied|too many authentication failures|returned error: 401/i],
  ["not_found", /repository .*not found|returned error: 404|does not appear to be a git repository|project .*could not be found/i],
  ["tls", /ssl certificate|certificate verif|certificate problem|ssl_connect/i],
  ["timeout", /timed out/i],
  ["network", /could not resolve|connection (refused|reset|closed)|failed to connect|couldn't connect|network is unreachable|no route to host/i],
];

// 호스트의 credential helper와 SSH 설정은 유지하고, 훅과 서명처럼 입력을 기다리거나 부작용이 있는 기능만 끈다.
const GIT_CONFIG = [
  `core.hooksPath=${devNull}`,
  "core.symlinks=false",
  "commit.gpgSign=false",
  "push.gpgSign=false",
  "submodule.recurse=false",
  "user.name=Paseo Sync",
  "user.email=paseo-sync@localhost",
].flatMap((entry) => ["-c", entry]);

const CONNECT_TIMEOUT_MS = 20_000; // 두 번 호출해도 Paseo RPC 제한(60초)보다 짧아야 한다.
const SYNC_TIMEOUT_MS = 120_000;

async function gitEnv(cwd: string): Promise<NodeJS.ProcessEnv> {
  const env: NodeJS.ProcessEnv = {
    ...process.env,
    LC_ALL: "C",
    GIT_TERMINAL_PROMPT: "0",
    GIT_ASKPASS: "",
    GCM_INTERACTIVE: "never",
    GIT_ALLOW_PROTOCOL: "https:ssh",
  };
  for (const key of ["GIT_DIR", "GIT_WORK_TREE", "GIT_INDEX_FILE", "GIT_COMMON_DIR", "GIT_OBJECT_DIRECTORY", "GIT_NAMESPACE"]) {
    delete env[key];
  }
  const ssh =
    env.GIT_SSH_COMMAND ||
    (await execCommand("git", ["config", "--get", "core.sshCommand"], { cwd, env, timeout: 5_000 }).then(
      ({ stdout }) => stdout.trim(),
      () => "",
    ));
  // shortcut: OpenSSH 옵션만 지원, plink 등을 지원해야 할 때 분기 추가
  if (ssh || !env.GIT_SSH) env.GIT_SSH_COMMAND = `${ssh || "ssh"} -oBatchMode=yes`;
  return env;
}

async function git(cwd: string, args: string[], timeout = SYNC_TIMEOUT_MS): Promise<string> {
  try {
    const { stdout } = await execCommand("git", [...GIT_CONFIG, ...args], {
      cwd,
      env: await gitEnv(cwd),
      shell: false,
      timeout,
      maxBuffer: 16 * 1024 * 1024,
    });
    return stdout;
  } catch (error) {
    const { code, killed, stderr = "" } = error as { code?: unknown; killed?: boolean; stderr?: string };
    if (code === "ENOENT") throw new GitError("missing_git");
    if (killed && code !== "ERR_CHILD_PROCESS_STDIO_MAXBUFFER") throw new GitError("timeout");
    throw new GitError(STDERR_PATTERNS.find(([, pattern]) => pattern.test(stderr))?.[0] ?? "unknown");
  }
}

const HOST = String.raw`(?:[A-Za-z0-9][A-Za-z0-9.-]*|\[[0-9A-Fa-f:]+\])`;
const USER = String.raw`[A-Za-z0-9_][A-Za-z0-9_.-]*`;
const HTTPS_URL = new RegExp(String.raw`^https://${HOST}(?::\d{1,5})?/[^?#]+$`, "i");
const SSH_URL = new RegExp(String.raw`^ssh://(?:${USER}@)?${HOST}(?::\d{1,5})?/[^?#]+$`, "i");
const SCP_URL = new RegExp(String.raw`^${USER}@${HOST}:[^-:][^?#]*$`);

export async function validateGitSettings(dataDir: string, input: GitSettings): Promise<GitSettings> {
  const url = input.url.trim();
  const branch = input.branch.trim();
  if (!url) throw new GitError("input", GIT_INPUT_MESSAGES.url_required);
  if (/^https:\/\/[^/]*@/i.test(url) || /^ssh:\/\/[^/@]*:[^/]*@/i.test(url)) {
    throw new GitError("input", GIT_INPUT_MESSAGES.url_credentials);
  }
  if (url.length > 2048 || /[\s\\\x00-\x1f\x7f]/.test(url) || ![HTTPS_URL, SSH_URL, SCP_URL].some((p) => p.test(url))) {
    throw new GitError("input", GIT_INPUT_MESSAGES.url_invalid);
  }
  const invalidBranch = new GitError("input", GIT_INPUT_MESSAGES.branch_invalid);
  if (!branch || branch.length > 200 || branch.startsWith("-") || branch === "HEAD" || branch.includes("\0")) {
    throw invalidBranch;
  }
  await git(dataDir, ["check-ref-format", `refs/heads/${branch}`]).catch((error: GitError) => {
    throw error.code === "unknown" ? invalidBranch : error;
  });
  return { url, branch };
}

const settingsPath = (dataDir: string) => join(dataDir, "git.json");

export async function readGitSettings(dataDir: string): Promise<GitSettings> {
  try {
    return gitSettingsSchema.parse(JSON.parse(await readFile(settingsPath(dataDir), "utf8")));
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return { url: "", branch: "main" };
    throw new GitError("settings");
  }
}

/** 읽기와 쓰기 권한을 확인한 뒤에만 설정을 저장한다. 원격은 변경하지 않는다. */
export async function connectGit(dataDir: string, input: GitSettings, timeout = CONNECT_TIMEOUT_MS): Promise<GitSettings> {
  const settings = await validateGitSettings(dataDir, input);
  const probe = await mkdtemp(join(dataDir, "probe-"));
  try {
    await git(probe, ["init", "--quiet", "--template="]);
    const heads = await git(probe, ["ls-remote", "--heads", settings.url], timeout);
    // 빈 저장소는 첫 push에서 브랜치가 만들어지므로 허용한다.
    if (heads && !heads.split("\n").some((line) => line.endsWith(`\trefs/heads/${settings.branch}`))) {
      throw new GitError("branch");
    }
    await git(probe, ["commit", "--quiet", "--allow-empty", "-m", "probe"]);
    await git(probe, ["push", "--dry-run", settings.url, `HEAD:refs/heads/paseo-sync-probe-${randomUUID()}`], timeout);

    const pending = join(probe, "git.json");
    await writeFile(pending, JSON.stringify(settings), { mode: 0o600 });
    await rename(pending, settingsPath(dataDir));
    return settings;
  } finally {
    await rm(probe, { recursive: true, force: true });
  }
}

// 저장소와 브랜치마다 폴더를 나눠, 연결 대상을 바꿔도 이전 작업이 남는다.
function checkoutPath(dataDir: string, { url, branch }: GitSettings): string {
  const id = createHash("sha256").update(`${url}\n${branch}`).digest("hex").slice(0, 16);
  return join(dataDir, "checkouts", id);
}

let queue: Promise<unknown> = Promise.resolve();
function exclusive<T>(task: () => Promise<T>): Promise<T> {
  const result = queue.then(task);
  queue = result.catch(() => {});
  return result;
}

async function fetchAndFastForward(cwd: string, branch: string): Promise<void> {
  await git(cwd, ["fetch", "--quiet", "origin"]);
  const remoteRef = `refs/remotes/origin/${branch}`;
  if (await git(cwd, ["for-each-ref", remoteRef])) await git(cwd, ["merge", "--quiet", "--ff-only", remoteRef]);
}

/** checkout을 만들거나 원격 변경을 fast-forward로 반영하고 경로를 반환한다. */
export function prepareCheckout(dataDir: string, input: GitSettings): Promise<string> {
  return exclusive(async () => {
    const settings = await validateGitSettings(dataDir, input);
    const target = checkoutPath(dataDir, settings);
    if (existsSync(target)) {
      await fetchAndFastForward(target, settings.branch);
      return target;
    }
    await mkdir(join(dataDir, "checkouts"), { recursive: true, mode: 0o700 });
    const staging = await mkdtemp(join(dataDir, "checkouts", "staging-"));
    try {
      await git(staging, ["init", "--quiet", "--template=", "-b", settings.branch]);
      await git(staging, ["remote", "add", "origin", settings.url]);
      await fetchAndFastForward(staging, settings.branch);
      await rename(staging, target);
      return target;
    } finally {
      await rm(staging, { recursive: true, force: true });
    }
  });
}

/** checkout의 변경을 커밋하고 push한다. push가 거부되면 로컬 커밋은 남는다. */
export function commitAndPush(dataDir: string, input: GitSettings, message: string): Promise<void> {
  return exclusive(async () => {
    const settings = await validateGitSettings(dataDir, input);
    const cwd = checkoutPath(dataDir, settings);
    if (!existsSync(cwd)) throw new GitError("checkout");
    await git(cwd, ["add", "--all"]);
    if (await git(cwd, ["status", "--porcelain"])) await git(cwd, ["commit", "--quiet", "-m", message]);
    const ref = `refs/heads/${settings.branch}`;
    if (await git(cwd, ["for-each-ref", ref])) await git(cwd, ["push", "--quiet", "origin", `${ref}:${ref}`]);
  });
}

export function registerGit(server: PluginServerContext): void {
  server.handle(getGitSettingsRpc, () => readGitSettings(server.dataDir));
  server.handle(connectGitRpc, (input) => connectGit(server.dataDir, input));
}
