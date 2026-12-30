import { randomUUID } from "node:crypto";
import { mkdtemp, readFile, rename, rm, writeFile } from "node:fs/promises";
import { devNull } from "node:os";
import { join } from "node:path";
import { execCommand, type PluginServerContext } from "@getpaseo/plugin/server";
import {
  connectGitRpc,
  getGitSettingsRpc,
  GIT_ERROR_MESSAGES,
  GIT_INPUT_MESSAGES,
  gitSettingsSchema,
  type GitSettings,
} from "../shared/git";
import { SYNC_ERROR_MESSAGES } from "../shared/sync";
import { withProfileLock } from "./operation";


export const MESSAGES = { ...GIT_ERROR_MESSAGES, content: SYNC_ERROR_MESSAGES.remote, too_large: SYNC_ERROR_MESSAGES.too_large };
type GitErrorCode = keyof typeof MESSAGES;

export class GitError extends Error {
  constructor(readonly code: GitErrorCode, message = MESSAGES[code]) {
    super(message);
    this.name = "GitError";
  }
}

// 순서대로 검사한다. stderr에는 URL 등이 섞일 수 있어 분류에만 쓰고 밖으로 내보내지 않는다.
const STDERR_PATTERNS: [GitErrorCode, RegExp][] = [
  ["branch", /couldn't find remote ref/i],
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
const NETWORK_TIMEOUT_MS = 15_000; // 적용은 fetch, ls-remote, push를 차례로 하며 합이 60초보다 짧아야 한다.
const LOCAL_TIMEOUT_MS = 10_000;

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

async function git(cwd: string, args: string[], timeout = LOCAL_TIMEOUT_MS): Promise<string> {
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
export async function connectGit(
  dataDir: string,
  input: GitSettings,
  timeout = CONNECT_TIMEOUT_MS,
  beforeSave?: (settings: GitSettings) => void,
): Promise<GitSettings> {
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
    beforeSave?.(settings);
    await rename(pending, settingsPath(dataDir));
    return settings;
  } finally {
    await rm(probe, { recursive: true, force: true });
  }
}

/** 백업 파일 한도(16 MiB)에 들여쓰기나 이스케이프로 늘어날 여유를 둔 프로필 합계 한도. */
export const MAX_PROFILES_BYTES = 8 * 1024 * 1024;

export interface RemoteFile {
  path: string;
  content: string;
}

export interface RemoteProfiles {
  /** 브랜치가 아직 없으면 null이다. */
  head: string | null;
  /** profiles/ 아래의 일반 파일. */
  files: RemoteFile[];
  /** 원격 브랜치가 아직 `head`를 가리키는지 확인한다. */
  isCurrent(): Promise<boolean>;
  /** `head` 위에 커밋 하나를 만들어 push한다. content가 null이면 삭제한다. */
  push(files: { path: string; content: string | null }[], message: string): Promise<void>;
}

// 심볼릭 링크(120000), 서브모듈(160000), 하위 폴더와 다른 이름은 모두 거부한다.
const PROFILE_ENTRY = /^100(?:644|755) blob ([0-9a-f]+) +(\d+)\t(profiles\/[0-9a-f]{64}\.json)$/;

async function readProfileFiles(cwd: string, head: string): Promise<RemoteFile[]> {
  const entries = (await git(cwd, ["ls-tree", "-r", "-l", "-z", head, "--", "profiles"]))
    .split("\0")
    .filter(Boolean)
    .map((line) => {
      const [, oid, size, path] = PROFILE_ENTRY.exec(line) ?? [];
      if (!path) throw new GitError("content");
      return { oid, size: Number(size), path };
    });
  if (entries.reduce((total, { size }) => total + size, 0) > MAX_PROFILES_BYTES) throw new GitError("too_large");
  const files: RemoteFile[] = [];
  // 프로필마다 프로세스를 띄우지 않도록 여러 blob을 이어서 읽고 크기로 나눈다. 묶음은 Windows 명령줄 길이 제한보다 작다.
  for (let start = 0; start < entries.length; start += 200) {
    const batch = entries.slice(start, start + 200);
    const output = Buffer.from(await git(cwd, ["show", ...batch.map(({ oid }) => oid)]));
    let offset = 0;
    for (const { path, size } of batch) {
      files.push({ path, content: output.toString("utf8", offset, (offset += size)) });
    }
    // UTF-8이 아닌 파일은 디코딩하면서 길이가 달라진다.
    if (offset !== output.length) throw new GitError("content");
  }
  return files;
}

async function pushFiles(
  cwd: string,
  { url, branch }: GitSettings,
  head: string | null,
  files: { path: string; content: string | null }[],
  message: string,
): Promise<void> {
  // 작업 트리를 거치지 않아 다른 파일과 .gitattributes 필터의 영향이 없다.
  if (head) await git(cwd, ["read-tree", head]);
  for (const { path, content } of files) {
    if (content === null) {
      await git(cwd, ["update-index", "--force-remove", "--", path]);
      continue;
    }
    await writeFile(join(cwd, "blob"), content, { mode: 0o600 });
    const oid = (await git(cwd, ["hash-object", "-w", "--no-filters", "--", "blob"])).trim();
    await git(cwd, ["update-index", "--add", "--cacheinfo", `100644,${oid},${path}`]);
  }
  const tree = (await git(cwd, ["write-tree"])).trim();
  const commit = (await git(cwd, ["commit-tree", tree, ...(head ? ["-p", head] : []), "-m", message])).trim();
  await git(cwd, ["push", "--quiet", url, `${commit}:refs/heads/${branch}`], NETWORK_TIMEOUT_MS);
}

/** 임시 저장소에 원격을 받아 작업하고 항상 지운다. push에 실패한 커밋이 남아 재시도를 막지 않는다. */
export async function withRemoteProfiles<T>(
  dataDir: string,
  input: GitSettings,
  task: (remote: RemoteProfiles) => Promise<T>,
): Promise<T> {
  const settings = await validateGitSettings(dataDir, input);
  const ref = `refs/heads/${settings.branch}`;
  const cwd = await mkdtemp(join(dataDir, "sync-"));
  try {
    await git(cwd, ["init", "--quiet", "--template="]);
    const head = await git(cwd, ["fetch", "--quiet", "--no-tags", "--depth=1", settings.url, ref], NETWORK_TIMEOUT_MS).then(
      async () => (await git(cwd, ["rev-parse", "FETCH_HEAD"])).trim(),
      (error: GitError) => {
        if (error.code === "branch") return null;
        throw error;
      },
    );
    return await task({
      head,
      files: head ? await readProfileFiles(cwd, head) : [],
      isCurrent: async () => {
        const heads = await git(cwd, ["ls-remote", "--heads", settings.url, ref], NETWORK_TIMEOUT_MS);
        const line = heads.split("\n").find((entry) => entry.endsWith(`\t${ref}`));
        return (line?.split("\t")[0] ?? null) === head;
      },
      push: (files, message) => pushFiles(cwd, settings, head, files, message),
    });
  } finally {
    await rm(cwd, { recursive: true, force: true });
  }
}

export function registerGit(server: PluginServerContext, beforeSave?: (settings: GitSettings) => void): void {
  server.handle(getGitSettingsRpc, () => readGitSettings(server.dataDir));
  server.handle(connectGitRpc, (input) =>
    withProfileLock(() => connectGit(server.dataDir, input, CONNECT_TIMEOUT_MS, beforeSave)),
  );
}
