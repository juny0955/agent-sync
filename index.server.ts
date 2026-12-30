import type { PluginServerContext } from "@getpaseo/plugin/server";
import { registerGit } from "./server/git";
import { registerProfiles } from "./server/profiles";
import { backupProfiles, registerProtection } from "./server/protection";
import { registerSync } from "./server/sync";

export default function contribute(server: PluginServerContext) {
  registerGit(server);
  registerProfiles(server);
  registerProtection(server);
  registerSync(server, backupProfiles);
  return () => {};
}
