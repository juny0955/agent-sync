import { registerAuto } from "./server/auto";
import type { PluginServerContext } from "@getpaseo/plugin/server";
import { registerGit } from "./server/git";
import { registerProfiles } from "./server/profiles";
import { backupProfiles, registerProtection } from "./server/protection";
import { registerSync } from "./server/sync";

export default async function contribute(server: PluginServerContext) {
  const auto = await registerAuto(server);
  registerGit(server, auto.changeTarget);
  registerProfiles(server);
  const stopProtection = await registerProtection(server, auto.disable);
  registerSync(server, backupProfiles, auto.success);
  return async () => {
    await Promise.all([auto.dispose(), stopProtection()]);
  };
}
