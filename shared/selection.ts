import { defineRpc } from "@getpaseo/plugin";
import { z } from "zod";
import { gitSettingsSchema } from "./git";
import { listProfilesRpc } from "./profiles";

// null includes future profiles. An empty list includes none.
const ids = z.array(z.string().min(1)).nullable();
export const selectionSchema = z.object({ ids });
export type Selection = z.infer<typeof ids>;

export const getSelectionRpc = defineRpc({
  name: "selection.get",
  permissions: ["daemon.manage"],
  input: z.object({}),
  output: selectionSchema,
});

export const setSelectionRpc = defineRpc({
  name: "selection.set",
  permissions: ["daemon.manage"],
  input: selectionSchema.extend({ expected: ids }),
  output: selectionSchema,
});

export const listRemoteProfilesRpc = defineRpc({
  name: "selection.remote",
  permissions: ["daemon.manage"],
  input: gitSettingsSchema,
  output: listProfilesRpc.output,
});
