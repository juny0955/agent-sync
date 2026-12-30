import { randomUUID } from "node:crypto";
import { lstatSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { PluginServerContext } from "@getpaseo/plugin/server";
import { HISTORY_LIMIT, historyEntry, listHistoryRpc, type HistoryEntry } from "../shared/history";

function readHistory(dataDir: string): HistoryEntry[] {
  const path = join(dataDir, "history.json");
  try {
    const info = lstatSync(path);
    if (!info.isFile() || info.size > 64 * 1024) throw new Error();
    return listHistoryRpc.output.parse(JSON.parse(readFileSync(path, "utf8"))).entries;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return [];
    throw new Error("이 호스트의 동기화 이력을 읽지 못했습니다.");
  }
}

// 호출자는 프로필 잠금을 보유한다. 이력 저장 실패 때문에 이미 적용한 변경을 재시도하지 않는다.
export function recordHistory(dataDir: string, event: Omit<HistoryEntry, "at">) {
  const path = join(dataDir, "history.json");
  const temp = path + "." + randomUUID();
  try {
    const entries = readHistory(dataDir);
    entries.unshift(historyEntry.parse({ ...event, at: Date.now() }));
    writeFileSync(temp, JSON.stringify({ entries: entries.slice(0, HISTORY_LIMIT) }), { mode: 0o600, flag: "wx" });
    renameSync(temp, path);
  } catch {
    try { rmSync(temp, { force: true }); } catch {}
    console.warn("동기화 이력을 저장하지 못했습니다.");
  }
}

export function recordFailure(dataDir: string, source: HistoryEntry["source"], error: unknown) {
  const code = error instanceof Error && "code" in error ? error.code : null;
  const result = code === "stale" ? "stale" : code === "partial" || code === "unverified" ? "unverified" : "error";
  recordHistory(dataDir, { source, result, count: null });
}

export async function trackApply(dataDir: string, source: "manual" | "restore", apply: () => Promise<{ count: number }>) {
  try {
    const result = await apply();
    recordHistory(dataDir, { source, result: "success", count: result.count });
    return result;
  } catch (error) {
    recordFailure(dataDir, source, error);
    throw error;
  }
}

export function registerHistory(server: PluginServerContext) {
  server.handle(listHistoryRpc, async () => ({ entries: readHistory(server.dataDir) }));
}
