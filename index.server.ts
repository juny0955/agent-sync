import type { PluginServerContext } from "@getpaseo/plugin/server";
import { registerGit } from "./server/git";
import { registerProfiles } from "./server/profiles";

export default function contribute(server: PluginServerContext) {
  registerGit(server);
  registerProfiles(server);
  return () => {};
}
