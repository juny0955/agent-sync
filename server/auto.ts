import { randomUUID } from "node:crypto";
import { readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { PluginServerContext } from "@getpaseo/plugin/server";
import { z } from "zod";
import { getAutoSyncRpc, intervalMinutesSchema, setAutoSyncRpc, type AutoSyncStatus } from "../shared/auto";
import { gitSettingsSchema, type GitSettings } from "../shared/git";
import { selectionSchema } from "../shared/selection";
import { SYNC_ERROR_MESSAGES } from "../shared/sync";
import { ProfileSyncError } from "./profiles";
import { GitError, MESSAGES as gitMessages, readGitSettings, validateGitSettings } from "./git";
import { recordFailure, recordHistory } from "./history";
import { ProfileBusyError, withProfileLock } from "./operation";
import { backupProfiles } from "./protection";
import { applySync, previewSync, readSelection, SyncError } from "./sync";

// A daemon notification has one text body shared by all connected apps.
const messages = {
  conflict: "Auto-sync paused. Resolve conflicts in Sync. · 동기화 탭에서 충돌을 해결하세요.",
  deletion: "Auto-sync paused. Review deletions in Sync. · 동기화 탭에서 삭제 내역을 검토하세요.",
  error: "Auto-sync failed. Retrying at the next check. · 자동 동기화 실패로 다음 주기에 다시 시도합니다.",
};
const schema = z.object({
  target: gitSettingsSchema,
  ids: selectionSchema.shape.ids.default(null),
  enabled: z.boolean(),
  intervalMinutes: intervalMinutesSchema,
  pause: z.enum(["conflict", "deletion"]).nullable(),
  lastSyncAt: z.number().int().nonnegative().nullable(),
  lastCheckAt: z.number().int().nonnegative().nullable(),
});
type Settings = z.infer<typeof schema>;
const defaults = (target: GitSettings): Settings => ({
  target, ids: null, enabled: false, intervalMinutes: 5, pause: null, lastSyncAt: null, lastCheckAt: null,
});

export async function registerAuto(server: PluginServerContext) {
  const { dataDir } = server;
  const file = join(dataDir, "auto.json");
  const initial = await readGitSettings(dataDir).catch(() => ({ url: "", branch: "main" }));
  let settings = defaults(initial);
  let running = false;
  let failure: string | null = null;
  let stopped = false;
  let timer: NodeJS.Timeout | undefined;
  let pending: Promise<void> | undefined;

  function matches({ url, branch }: GitSettings) {
    return settings.target.url === url && settings.target.branch === branch;
  }

  function save(next: Settings) {
    const temp = file + "." + randomUUID();
    try {
      writeFileSync(temp, JSON.stringify(next), { mode: 0o600 });
      renameSync(temp, file);
      settings = next;
    } catch {
      try { rmSync(temp, { force: true }); } catch {}
      throw new Error("자동 동기화 설정을 저장하지 못했습니다.");
    }
  }

  function status(): AutoSyncStatus {
    const { enabled, intervalMinutes, lastSyncAt, lastCheckAt, pause } = settings;
    const state = !enabled ? "off" : running ? "running" : pause ?? (failure ? "error" : "idle");
    const message = state === "error" ? failure : state === "conflict" || state === "deletion" ? messages[state] : null;
    return { enabled, intervalMinutes, lastSyncAt, lastCheckAt, state, message };
  }

  function schedule() {
    clearTimeout(timer);
    if (stopped || !settings.enabled || settings.pause) return;
    const scheduled = setTimeout(() => {
      if (stopped || !settings.enabled || settings.pause || timer !== scheduled) return;
      pending = withProfileLock(check).catch((error: unknown) => {
        if (!(error instanceof ProfileBusyError)) report(error);
      }).finally(schedule);
      return pending;
    }, settings.intervalMinutes * 60_000);
    timer = scheduled;
  }

  function changeTarget(target: GitSettings) {
    if (matches(target) && (target.branch === "main" || !settings.enabled)) return;
    save({ ...defaults(target), intervalMinutes: settings.intervalMinutes });
    failure = null;
    schedule();
  }

  function report(error: unknown) {
    const message = error instanceof GitError ? gitMessages[error.code]
      : error instanceof SyncError ? SYNC_ERROR_MESSAGES[error.code]
      : error instanceof ProfileSyncError ? SYNC_ERROR_MESSAGES.unsupported : messages.error;
    if (failure !== message) notify("error");
    failure = message;
  }

  async function notify(reason: keyof typeof messages) {
    if (stopped) return;
    try {
      await server.notifications.send({
        title: "Paseo Sync", body: messages[reason], key: "auto-" + reason,
        open: { type: "screen", screenId: "sync" },
      });
    } catch {
      // 알림 전송 실패가 동기화 결과를 바꾸지 않는다.
    }
  }

  function success() {
    failure = null;
    settings = { ...settings, pause: null, lastSyncAt: Date.now() };
    if (!running) {
      schedule();
      try {
        save(settings);
      } catch (error) {
        // 수동 적용은 이미 완료됐다. 상태 기록 실패로 재적용을 유도하지 않는다.
        report(error);
      }
    }
  }

  async function check() {
    running = true;
    settings.lastCheckAt = Date.now();
    try {
      changeTarget(await readGitSettings(dataDir));
      if (!settings.enabled || stopped) return;
      if (JSON.stringify(settings.ids) !== JSON.stringify(await readSelection(dataDir))) throw new SyncError("selection_stale");
      const { token, changes } = await previewSync(dataDir, server.paseo, settings.target, true);
      if (stopped) return;
      const pause = changes.some(c => c.action === "conflict") ? "conflict"
        : changes.some(c => c.action === "deleteLocal" || c.action === "deleteRemote") ? "deletion" : null;
      if (pause) {
        settings.pause = pause;
        recordHistory(dataDir, { source: "auto", result: pause, count: changes.length });
        notify(pause);
      } else if (changes.length) {
        await applySync(dataDir, server.paseo, backupProfiles, { token, resolutions: [] }, settings.target);
        recordHistory(dataDir, { source: "auto", result: "success", count: changes.length });
        success();
      } else {
        failure = null;
      }
    } catch (error) {
      recordFailure(dataDir, "auto", error);
      report(error);
    } finally {
      running = false;
      if (settings.enabled) save(settings);
    }
  }

  try {
    settings = schema.parse(JSON.parse(readFileSync(file, "utf8")));
    changeTarget(initial);
  } catch {
    settings = defaults(initial);
  }
  schedule();
  server.handle(getAutoSyncRpc, status);
  server.handle(setAutoSyncRpc, input => withProfileLock(async () => {
    const interval = intervalMinutesSchema.safeParse(input.intervalMinutes);
    if (!interval.success) throw new GitError("input");
    const target = await readGitSettings(dataDir);
    changeTarget(target);
    if (input.url !== target.url || input.branch !== target.branch) throw new SyncError("stale");
    if (input.branch !== "main") throw new GitError("input");
    if (input.enabled && !matches(await validateGitSettings(dataDir, target))) throw new GitError("input");
    const ids = input.ids ?? null;
    if (input.enabled && JSON.stringify(ids) !== JSON.stringify(await readSelection(dataDir))) throw new SyncError("selection_stale");
    save({ ...settings, ids, enabled: input.enabled, intervalMinutes: interval.data });
    failure = null;
    schedule();
    return status();
  }));

  return {
    changeTarget, success,
    disable() {
      if (settings.enabled || settings.pause) save({ ...settings, enabled: false, pause: null });
      schedule();
    },
    async dispose() {
      stopped = true;
      clearTimeout(timer);
      await pending;
    },
  };
}
