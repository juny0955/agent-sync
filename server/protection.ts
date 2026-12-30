import { createHash, randomUUID } from "node:crypto";
import { chmod, lstat, mkdir, open, readdir, readFile, rename, rm, unlink, writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { PluginServerContext } from "@getpaseo/plugin/server";
import { z } from "zod";
import {
  isBackupId,
  listBackupsRpc,
  previewRestoreRpc,
  PROTECTION_ERROR_MESSAGES as MESSAGES,
  restoreBackupRpc,
  setRetentionRpc,
  type RetentionDays,
} from "../shared/protection";
import { trackApply } from "./history";
import { withProfileLock } from "./operation";
import {
  applyProfileChanges,
  parseProfile,
  ProfileSyncError,
  readProfiles,
  serializeProfile,
  type ProfileChange,
  type SyncProfile,
} from "./profiles";

type ProtectionErrorCode = keyof typeof MESSAGES;

export class ProtectionError extends Error {
  constructor(readonly code: ProtectionErrorCode) {
    super(MESSAGES[code]);
    this.name = "ProtectionError";
  }
}

const MAX_BACKUP_BYTES = 16 * 1024 * 1024;
const DAY = 86_400_000;
const LIST_LIMIT = 50;

const backupFileSchema = z.strictObject({ version: z.literal(1), profiles: z.array(z.unknown()) });
const backupsDir = (dataDir: string) => join(dataDir, "backups");

/** 링크를 따라가 다른 경로를 읽거나 권한을 바꾸지 않도록, 폴더가 있으면 실제 디렉터리인지 확인한다. */
async function assertBackupsDir(dataDir: string, code: ProtectionErrorCode): Promise<void> {
  const info = await lstat(backupsDir(dataDir));
  if (!info.isDirectory()) throw new ProtectionError(code);
}

/** `profiles`는 이 호스트의 동기화 가능한 프로필 전체여야 한다. 복원하면 여기에 없는 프로필은 삭제 대상이 된다. */
export async function backupProfiles(dataDir: string, profiles: SyncProfile[]): Promise<void> {
  const dir = backupsDir(dataDir);
  const id = `${Date.now()}-${randomUUID()}`;
  const pending = join(dir, `${id}.tmp`);
  try {
    const content = JSON.stringify({ version: 1, profiles: profiles.map(parseProfile) });
    if (Buffer.byteLength(content) > MAX_BACKUP_BYTES) throw new ProtectionError("backup");
    await mkdir(dir, { recursive: true, mode: 0o700 });
    await assertBackupsDir(dataDir, "backup");
    await chmod(dir, 0o700);
    try {
      const file = await open(pending, "wx", 0o600);
      try {
        await file.writeFile(content);
        await file.sync();
      } finally {
        await file.close();
      }
      await rename(pending, join(dir, `${id}.json`));
    } finally {
      await rm(pending, { force: true });
    }
  } catch {
    // 원본 오류에는 호스트 경로가 들어 있다.
    throw new ProtectionError("backup");
  }
}

async function readBackup(dataDir: string, id: string): Promise<SyncProfile[]> {
  if (!isBackupId(id)) throw new ProtectionError("missing");
  const path = join(backupsDir(dataDir), `${id}.json`);
  try {
    await assertBackupsDir(dataDir, "damaged");
    const info = await lstat(path);
    if (!info.isFile() || info.nlink !== 1 || info.size > MAX_BACKUP_BYTES) throw new ProtectionError("damaged");
    const profiles = backupFileSchema.parse(JSON.parse(await readFile(path, "utf8"))).profiles.map(parseProfile);
    if (new Set(profiles.map((profile) => profile.id)).size !== profiles.length) throw new ProtectionError("damaged");
    return profiles;
  } catch (error) {
    throw new ProtectionError((error as NodeJS.ErrnoException).code === "ENOENT" ? "missing" : "damaged");
  }
}

async function backupIds(dataDir: string) {
  let names: string[];
  try {
    await assertBackupsDir(dataDir, "list");
    names = await readdir(backupsDir(dataDir));
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return [];
    throw new ProtectionError("list");
  }
  return names
    .filter((name) => name.endsWith(".json"))
    .map((name) => name.slice(0, -".json".length))
    .filter(isBackupId)
    .sort()
    .reverse();
}

async function cleanup(dataDir: string, days: RetentionDays) {
  if (!days) return 0;
  const cutoff = Date.now() - days * DAY;
  let kept = false;
  let deleted = 0;
  for (const id of await backupIds(dataDir)) {
    if (kept && Number(id.slice(0, 13)) >= cutoff) continue;
    try {
      await readBackup(dataDir, id);
    } catch {
      continue;
    }
    if (!kept) {
      kept = true;
      continue;
    }
    await unlink(join(backupsDir(dataDir), `${id}.json`));
    deleted++;
  }
  return deleted;
}

async function listBackups(dataDir: string) {
  const ids = (await backupIds(dataDir)).slice(0, LIST_LIMIT);
  const backups: { id: string; createdAt: number; count: number | null }[] = [];
  // 큰 파일이 한꺼번에 메모리에 올라오지 않도록 하나씩 읽는다.
  for (const id of ids) {
    const count = await readBackup(dataDir, id).then((profiles) => profiles.length, () => null);
    backups.push({ id, createdAt: Number(id.slice(0, 13)), count });
  }
  return backups;
}

async function planRestore(dataDir: string, paseo: PluginServerContext["paseo"], id: string) {
  const backup = new Map((await readBackup(dataDir, id)).map((profile) => [profile.id, profile]));
  const current: SyncProfile[] = [];
  const kept: { id: string; name: string }[] = [];
  const changes: (ProfileChange & { name: string; action: "create" | "update" | "delete" })[] = [];
  for (const raw of await readProfiles(paseo)) {
    let expected: SyncProfile;
    try {
      expected = parseProfile(raw);
    } catch {
      // 백업할 수 없는 프로필은 되돌릴 수도 없으므로 덮어쓰거나 지우지 않는다.
      kept.push({ id: raw.id, name: raw.name });
      backup.delete(raw.id);
      continue;
    }
    current.push(expected);
    const next = backup.get(raw.id) ?? null;
    backup.delete(raw.id);
    if (next && serializeProfile(next).content === serializeProfile(expected).content) continue;
    changes.push({ id: raw.id, name: (next ?? expected).name, action: next ? "update" : "delete", expected, next });
  }
  for (const next of backup.values()) {
    changes.push({ id: next.id, name: next.name, action: "create", expected: null, next });
  }
  // 사용자가 확인한 변경과 실제로 적용할 변경이 같은지 비교하는 값이다.
  const token = createHash("sha256")
    .update(
      JSON.stringify([
        id,
        kept.map((profile) => profile.id),
        changes.map(({ expected, next }) => [expected, next].map((p) => p && serializeProfile(p).content)),
      ]),
    )
    .digest("hex");
  return { token, current, changes, kept };
}

const PROFILE_ERRORS = {
  invalid: "unsupported",
  duplicate: "duplicate",
  stale: "stale",
  unverified: "unverified",
} as const;

/** 프로필 ID나 경로가 섞일 수 있는 오류를 고정 문구로 바꾼다. */
async function safely<T>(task: () => Promise<T>): Promise<T> {
  try {
    return await task();
  } catch (error) {
    if (error instanceof ProtectionError) throw error;
    throw new ProtectionError(error instanceof ProfileSyncError ? PROFILE_ERRORS[error.code] : "unknown");
  }
}

export async function registerProtection(server: PluginServerContext, disableAuto?: () => void) {
  const { dataDir } = server;
  const file = join(dataDir, "retention.json");
  let days: RetentionDays = 0;
  let warning: string | null = null;
  try {
    const info = await lstat(file);
    if (!info.isFile() || info.nlink !== 1 || info.size > 1024) throw new ProtectionError("retention");
    days = setRetentionRpc.input.parse(JSON.parse(await readFile(file, "utf8"))).days;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") warning = MESSAGES.retention;
  }

  async function runCleanup() {
    try {
      const deleted = await cleanup(dataDir, days);
      warning = null;
      return { deleted };
    } catch {
      warning = MESSAGES.cleanup;
      throw new ProtectionError("cleanup");
    }
  }

  server.handle(setRetentionRpc, input => withProfileLock(async () => {
    const parsed = setRetentionRpc.input.safeParse(input);
    if (!parsed.success) throw new ProtectionError("retention");
    const temp = file + "." + randomUUID();
    try {
      await writeFile(temp, JSON.stringify(parsed.data), { flag: "wx", mode: 0o600 });
      await rename(temp, file);
    } catch {
      await rm(temp, { force: true }).catch(() => {});
      throw new ProtectionError("retention");
    }
    days = parsed.data.days;
    return runCleanup();
  }));
  server.handle(listBackupsRpc, () => safely(async () => ({ backups: await listBackups(dataDir), days, warning })));
  server.handle(previewRestoreRpc, ({ id }, { paseo }) =>
    safely(async () => {
      const { token, changes, kept } = await planRestore(dataDir, paseo, id);
      return { token, kept, changes: changes.map(({ id, name, action }) => ({ id, name, action })) };
    }),
  );
  server.handle(restoreBackupRpc, ({ id, token }, { paseo }) =>
    // 잠금 거절 문구는 고정값이라 그대로 내보낸다.
    withProfileLock(() => trackApply(dataDir, "restore", () => safely(async () => {
      const plan = await planRestore(dataDir, paseo, id);
      if (plan.token !== token) throw new ProtectionError("stale");
      if (plan.changes.length) await backupProfiles(dataDir, plan.current);
      disableAuto?.();
      if (!plan.changes.length) return { count: 0 };
      await applyProfileChanges(paseo, plan.changes.map(({ id, expected, next }) => ({ id, expected, next })));
      return { count: plan.changes.length };
    }))),
  );

  let pending: Promise<void> | undefined;
  function scheduledCleanup() {
    if (!days || pending) return;
    pending = withProfileLock(runCleanup)
      .then(() => {}, () => { warning = MESSAGES.cleanup; })
      .finally(() => { pending = undefined; });
    return pending;
  }
  await scheduledCleanup();
  const timer = setInterval(scheduledCleanup, DAY);
  return async () => {
    clearInterval(timer);
    await pending;
  };
}
