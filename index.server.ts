import { registerAuto } from "./server/auto";
import type { PluginServerContext } from "@getpaseo/plugin/server";
import { registerGit } from "./server/git";
import { registerHistory } from "./server/history";
import { registerProfiles } from "./server/profiles";
import { backupProfiles, registerProtection } from "./server/protection";
import { registerSync } from "./server/sync";

export default async function contribute(server: PluginServerContext) {
  const auto = await registerAuto(server);
  registerGit(server, auto.changeTarget);
  registerProfiles(server);
  registerHistory(server);
  registerProtection(server, auto.disable);
  registerSync(server, backupProfiles, auto.success);
  return auto.dispose;
}
