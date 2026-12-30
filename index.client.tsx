import type { PluginClientContext, PluginSidebarItemProps } from "@getpaseo/plugin/client";
import { SidebarRow } from "@getpaseo/plugin/client/ui";
import { SyncScreen } from "./client/sync";

function SyncItem({ currentScreen, openScreen }: PluginSidebarItemProps) {
  return (
    <SidebarRow
      icon="RefreshCw"
      active={currentScreen?.screenId === "sync"}
      onPress={() => openScreen({ screenId: "sync" })}
    />
  );
}

export default function contribute(client: PluginClientContext) {
  client.addScreen({ id: "sync", title: "Agent Sync", Component: SyncScreen });
  client.addSidebarHeaderItem({ id: "sync", title: "Agent Sync", Component: SyncItem });
  return () => {};
}
