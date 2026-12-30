import { createHash, randomUUID } from "node:crypto";
import { mkdir, readdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { PluginServerContext } from "@getpaseo/plugin/server";
import { z } from "zod";
import type { GitSettings } from "../shared/git";
import { getSelectionRpc, listRemoteProfilesRpc, selectionSchema, setSelectionRpc, type Selection } from "../shared/selection";
import { applySyncRpc, previewSyncRpc, SYNC_ERROR_MESSAGES as MESSAGES, type SyncChange } from "../shared/sync";
import { GitError, MAX_PROFILES_BYTES, readGitSettings, withRemoteProfiles, type RemoteFile } from "./git";
import { trackApply } from "./history";
import { withProfileLock } from "./operation";
import {
  applyProfileChanges,
  deserializeProfile,
  profileFilePath,
  ProfileSyncError,
  readProfiles,
  serializeProfile,
  type SyncProfile,
} from "./profiles";

type Paseo = Pick<PluginServerContext["paseo"], "config">;
type Backup = (dataDir: string, profiles: SyncProfile[]) => Promise<void>;
type Resolution = { id: string; choice: "local" | "remote" };
type Side = Map<string, { profile: SyncProfile; content: string }>;
/** 마지막 성공 시점의 프로필 ID별 내용 해시. */
type Base = Map<string, string>;

export class SyncError extends Error {
  constructor(readonly code: keyof typeof MESSAGES) {
    super(MESSAGES[code]);
    this.name = "SyncError";
  }
}

const hash = (text: string) => createHash("sha256").update(text).digest("hex");

type Scope = Set<string> | null;

function toSide(profiles: { id: string }[], scope: Scope = null): Side {
  const side: Side = new Map();
  for (const input of profiles) {
    try {
      const { content } = serializeProfile(input);
      side.set(input.id, { profile: JSON.parse(content), content });
    } catch (error) {
      // 복원과 마찬가지로 백업할 수 없는 제외 프로필은 그대로 둔다.
      if (!(error instanceof ProfileSyncError) || !scope || scope.has(input.id)) throw error;
    }
  }
  return side;
}

function selected(side: Side, scope: Scope): Side {
  return scope ? new Map([...side].filter(([id]) => scope.has(id))) : side;
}

/** 한도를 넘는 상태를 적용하면 다음 동기화에서 백업할 수 없으므로 읽을 때와 합친 뒤 모두 확인한다. */
function assertSize(side: Side): Side {
  let total = 0;
  for (const { content } of side.values()) total += Buffer.byteLength(content);
  if (total > MAX_PROFILES_BYTES) throw new SyncError("too_large");
  return side;
}

async function readLocal(paseo: Paseo, scope: Scope): Promise<Side> {
  try {
    return assertSize(toSide(await readProfiles(paseo), scope));
  } catch (error) {
    throw error instanceof ProfileSyncError ? new SyncError("local") : error;
  }
}

function parseRemote(files: RemoteFile[]): Side {
  try {
    return assertSize(toSide(files.map(({ path, content }) => deserializeProfile(path, content))));
  } catch (error) {
    throw error instanceof ProfileSyncError ? new SyncError("remote") : error;
  }
}

const basePath = (dataDir: string, { url, branch }: GitSettings) =>
  join(dataDir, "sync-base", `${hash(`${url}\n${branch}`)}.json`);

async function readBase(path: string): Promise<Base> {
  let text: string;
  try {
    text = await readFile(path, "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return new Map();
    throw error;
  }
  try {
    return new Map(z.array(z.tuple([z.string(), z.string()])).parse(JSON.parse(text)));
  } catch {
    // 기준이 손상되면 첫 동기화로 본다. 삭제는 일어나지 않고 서로 다른 내용은 충돌이 된다.
    return new Map();
  }
}

async function writeJson(target: string, value: unknown) {
  const pending = `${target}.${randomUUID()}`;
  try {
    await writeFile(pending, JSON.stringify(value), { mode: 0o600, flag: "wx" });
    await rename(pending, target);
  } finally {
    await rm(pending, { force: true });
  }
}

async function writeBase(dataDir: string, settings: GitSettings, merged: Side) {
  await mkdir(join(dataDir, "sync-base"), { recursive: true, mode: 0o700 });
  const entries = Array.from(merged, ([id, { content }]) => [id, hash(content)] as const);
  await writeJson(basePath(dataDir, settings), entries);
  return new Map(entries);
}

const selectionPath = (dataDir: string) => join(dataDir, "selection.json");

export async function readSelection(dataDir: string): Promise<Selection> {
  try {
    return selectionSchema.parse(JSON.parse(await readFile(selectionPath(dataDir), "utf8"))).ids;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw new SyncError("selection");
  }
}

// 제외 중 사라진 프로필을 다시 선택할 때 삭제로 전파하지 않는다.
// 저장소를 바꿨다가 돌아와도 계속 선택한 ID의 비교 기준만 사용한다.
async function keepSelectedBases(dataDir: string, kept: Set<string>) {
  const dir = join(dataDir, "sync-base");
  const files = await readdir(dir, { withFileTypes: true }).catch((error: NodeJS.ErrnoException) => {
    if (error.code === "ENOENT") return [];
    throw error;
  });
  for (const file of files) {
    if (!file.isFile() || !/^[a-f0-9]{64}\.json$/.test(file.name)) continue;
    const path = join(dir, file.name);
    const base = await readBase(path);
    const entries = [...base].filter(([id]) => kept.has(id));
    if (entries.length !== base.size) await writeJson(path, entries);
  }
}

function compare(local: Side, remote: Side, base: Base): SyncChange[] {
  return [...new Set([...local.keys(), ...remote.keys()])].flatMap((id) => {
    const l = local.get(id);
    const r = remote.get(id);
    if (l?.content === r?.content) return [];
    const before = base.get(id);
    let action: SyncChange["action"] = "conflict";
    if ((l && hash(l.content)) === before) action = r ? "download" : "deleteLocal";
    else if ((r && hash(r.content)) === before) action = l ? "upload" : "deleteRemote";
    const localName = l?.profile.name ?? null;
    const remoteName = r?.profile.name ?? null;
    return [{ id, name: localName ?? remoteName ?? "", action, localName, remoteName }];
  });
}

/** 비교에 쓰인 모든 상태를 묶는다. 하나라도 바뀌면 토큰이 달라진다. */
function snapshotToken(settings: GitSettings, head: string | null, local: Side, base: Base, scope: Scope): string {
  const contents = Array.from(local, ([id, { content }]) => [id, content]).sort(([a], [b]) => (a < b ? -1 : 1));
  return hash(JSON.stringify([settings.url, settings.branch, head, contents, [...base], scope && [...scope]]));
}

async function readState(dataDir: string, paseo: Paseo, settings: GitSettings, head: string | null) {
  const ids = await readSelection(dataDir);
  const scope = ids && new Set(ids);
  const local = await readLocal(paseo, scope);
  // 원격 브랜치가 사라졌으면 모두 삭제된 것으로 보지 않고 첫 동기화로 다룬다.
  const base = head === null ? new Map<string, string>() : await readBase(basePath(dataDir, settings));
  return { local, base, scope, token: snapshotToken(settings, head, local, base, scope) };
}

export async function previewSync(
  dataDir: string,
  paseo: Paseo,
  expected: GitSettings,
  recordIfEqual = false,
): Promise<{ token: string; changes: SyncChange[] }> {
  const settings = await readGitSettings(dataDir);
  if (settings.url !== expected.url || settings.branch !== expected.branch) throw new SyncError("stale");
  return withRemoteProfiles(dataDir, settings, async ({ head, files }) => {
    const { local, base, token, scope } = await readState(dataDir, paseo, settings, head);
    const included = selected(local, scope);
    const changes = compare(included, selected(parseRemote(files), scope), base);
    // 처음부터 양쪽이 같아도 기준이 있어야 다음 확인에서 삭제를 감지한다.
    if (recordIfEqual && !changes.length &&
        (included.size !== base.size || [...included].some(([id, entry]) => base.get(id) !== hash(entry.content)))) {
      const recorded = await writeBase(dataDir, settings, included);
      return { token: snapshotToken(settings, head, local, recorded, scope), changes };
    }
    return { token, changes };
  });
}

/** 충돌은 하나도 빠짐없이 선택되어야 하고, 충돌이 아닌 프로필은 선택할 수 없다. */
function resolve(changes: SyncChange[], resolutions: Resolution[]): Map<string, "local" | "remote"> {
  const choices = new Map(resolutions.map(({ id, choice }) => [id, choice]));
  const conflicts = changes.filter(({ action }) => action === "conflict");
  if (resolutions.length !== conflicts.length || conflicts.some(({ id }) => !choices.has(id))) {
    throw new SyncError("resolution");
  }
  return new Map(
    changes.map(({ id, action }) => [
      id,
      choices.get(id) ?? (action === "upload" || action === "deleteRemote" ? "local" : "remote"),
    ]),
  );
}

export async function applySync(
  dataDir: string,
  paseo: Paseo,
  backup: Backup,
  { token, resolutions }: { token: string; resolutions: Resolution[] },
  expected?: GitSettings,
): Promise<{ count: number }> {
  const settings = await readGitSettings(dataDir);
  if (expected && (settings.url !== expected.url || settings.branch !== expected.branch)) throw new SyncError("stale");
  return withRemoteProfiles(dataDir, settings, async (repo) => {
    const { local, base, scope, token: current } = await readState(dataDir, paseo, settings, repo.head);
    if (current !== token) throw new SyncError("stale");
    const remote = parseRemote(repo.files);
    const changes = compare(selected(local, scope), selected(remote, scope), base);
    const winners = resolve(changes, resolutions);
    // 제외 프로필은 양쪽에서 각자 유지되므로 최종 크기도 각각 검사한다.
    const nextLocal = new Map(local);
    const nextRemote = new Map(remote);
    for (const [id, winner] of winners) {
      const entry = (winner === "remote" ? remote : local).get(id);
      const destination = winner === "remote" ? nextLocal : nextRemote;
      if (entry) destination.set(id, entry);
      else destination.delete(id);
    }
    assertSize(nextLocal);
    assertSize(nextRemote);

    if (changes.length > 0) {
      await backup(dataDir, Array.from(local.values(), ({ profile }) => profile)).catch(() => {
        throw new SyncError("backup");
      });
    }

    // 백업하는 동안 바뀌었을 수 있으므로 쓰기 직전에 다시 확인한다.
    const latest = await readGitSettings(dataDir);
    const remoteCurrent = await repo.isCurrent();
    if (!remoteCurrent || (await readState(dataDir, paseo, latest, repo.head)).token !== token) throw new SyncError("stale");

    const uploads = changes.filter(({ id }) => winners.get(id) === "local");
    const downloads = changes.filter(({ id }) => winners.get(id) === "remote");
    // push를 먼저 한다. 거부되면 로컬은 그대로이고, 이후 로컬 적용이 실패해도 남은 변경은 다음 미리보기에 다시 나온다.
    if (uploads.length > 0) {
      const files = uploads.map(({ id }) => ({ path: profileFilePath(id), content: local.get(id)?.content ?? null }));
      await repo.push(files, "Sync Paseo agent profiles").catch((error: unknown) => {
        if (!(error instanceof GitError)) throw error;
        if (error.code === "conflict") throw new SyncError("stale");
        // 응답을 못 받았으면 원격에 반영됐는지 알 수 없다.
        throw ["timeout", "network", "unknown"].includes(error.code) ? new SyncError("partial") : error;
      });
      // push 동안 로컬이 바뀌면 다운로드와 기준 저장을 중단한다.
      const saved = await readLocal(paseo, scope).catch(() => {
        throw new SyncError("partial");
      });
      if (snapshotToken(settings, repo.head, saved, base, scope) !== token) throw new SyncError("partial");
    }
    await applyProfileChanges(
      paseo,
      downloads.map(({ id }) => ({ id, expected: local.get(id)?.profile ?? null, next: remote.get(id)?.profile ?? null })),
    ).catch((error: unknown) => {
      // unverified를 뺀 ProfileSyncError는 데몬에 쓰기 전에 난다. push도 없었다면 바뀐 것이 없다.
      const untouched = uploads.length === 0 && error instanceof ProfileSyncError && error.code !== "unverified";
      throw untouched ? error : new SyncError("partial");
    });

    await writeBase(dataDir, settings, selected(nextLocal, scope)).catch(() => {
      throw new SyncError("partial");
    });
    return { count: changes.length };
  });
}

/** 고정 문구만 내보낸다. 프로필, 데몬, 파일 시스템 오류에는 ID나 필드명, 내용이 섞일 수 있다. */
async function safely<T>(task: () => Promise<T>): Promise<T> {
  try {
    return await task();
  } catch (error) {
    if (error instanceof SyncError || error instanceof GitError) throw error;
    if (error instanceof ProfileSyncError) throw new SyncError(error.code === "stale" ? "stale" : "unsupported");
    throw new SyncError("unknown");
  }
}

export function registerSync(server: PluginServerContext, backup: Backup, onSuccess?: () => void, disableAuto?: () => void): void {
  const { dataDir } = server;
  server.handle(getSelectionRpc, async () => ({ ids: await readSelection(dataDir) }));
  server.handle(setSelectionRpc, input => withProfileLock(async () => {
    const current = await readSelection(dataDir);
    if (JSON.stringify(current) !== JSON.stringify(input.expected)) throw new SyncError("selection_stale");
    const ids = input.ids && [...new Set(input.ids)].sort();
    if (JSON.stringify(current) === JSON.stringify(ids)) return { ids };
    try {
      disableAuto?.();
      if (current) await keepSelectedBases(dataDir, new Set(current));
      await writeJson(selectionPath(dataDir), { ids });
    } catch {
      throw new SyncError("selection");
    }
    return { ids };
  }));
  server.handle(listRemoteProfilesRpc, input => safely(async () => {
    const settings = await readGitSettings(dataDir);
    if (input.url !== settings.url || input.branch !== settings.branch) throw new SyncError("stale");
    return withRemoteProfiles(dataDir, settings, async ({ files }) => ({
      profiles: Array.from(parseRemote(files).values(), ({ profile: { id, name, provider, model } }) =>
        ({ id, name, provider, model })),
    }));
  }));
  server.handle(previewSyncRpc, (input, { paseo }) => safely(() => previewSync(server.dataDir, paseo, input)));
  server.handle(applySyncRpc, (input, { paseo }) =>
    withProfileLock(() => trackApply(server.dataDir, "manual", () => safely(async () => {
      const result = await applySync(server.dataDir, paseo, backup, input);
      onSuccess?.();
      return result;
    }))),
  );
}
