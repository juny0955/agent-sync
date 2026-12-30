import { defineRpc } from "@getpaseo/plugin";
import { z } from "zod";

export const profileCountRpc = defineRpc({
  name: "profiles.count",
  input: z.object({}),
  output: z.object({ count: z.number().int().nonnegative() }),
});

export const listProfilesRpc = defineRpc({
  name: "profiles.list",
  input: z.object({}),
  output: z.object({
    profiles: z.array(
      z.object({ id: z.string(), name: z.string(), provider: z.string(), model: z.string().optional() }),
    ),
  }),
});
