import { defineRpc } from "@getpaseo/plugin";
import { z } from "zod";
import { selectionSchema } from "./selection";
import { gitSettingsSchema } from "./git";

export const intervalMinutesSchema = z.union([
  z.literal(1), z.literal(5), z.literal(15), z.literal(30), z.literal(60),
]);
const status = z.object({
  enabled: z.boolean(),
  intervalMinutes: z.number(),
  state: z.enum(["off", "idle", "running", "conflict", "deletion", "error"]),
  lastSyncAt: z.number().nullable(),
  lastCheckAt: z.number().nullable(),
  message: z.string().nullable(),
});
export type AutoSyncStatus = z.infer<typeof status>;

export const getAutoSyncRpc = defineRpc({
  name: "auto.get",
  permissions: ["daemon.manage"],
  input: z.object({}),
  output: status,
});

export const setAutoSyncRpc = defineRpc({
  name: "auto.set",
  permissions: ["daemon.manage"],
  input: gitSettingsSchema.extend({ ids: selectionSchema.shape.ids, enabled: z.boolean(), intervalMinutes: z.number() }),
  output: status,
});
