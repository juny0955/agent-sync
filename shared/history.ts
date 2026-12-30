import { defineRpc } from "@getpaseo/plugin";
import { z } from "zod";

export const HISTORY_LIMIT = 100;
export const historyEntry = z.strictObject({
  at: z.number().int().nonnegative().max(8_640_000_000_000_000),
  source: z.enum(["manual", "auto", "restore"]),
  result: z.enum(["success", "conflict", "deletion", "stale", "unverified", "error"]),
  count: z.number().int().nonnegative().nullable(),
});
export type HistoryEntry = z.infer<typeof historyEntry>;

export const listHistoryRpc = defineRpc({
  name: "history.list",
  permissions: ["daemon.manage"],
  input: z.object({}),
  output: z.object({ entries: z.array(historyEntry).max(HISTORY_LIMIT) }),
});
