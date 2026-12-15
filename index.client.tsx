import type { PluginClientContext, PluginScreenProps } from "@getpaseo/plugin/client";
import { NEW_ROOM_SCREEN_ID, ROOM_PANEL_ID } from "./client/create-room";
import { CreateRoomScreen } from "./client/create-room-screen";
import { RoomPanel } from "./client/room-panel";
import { NewRoomSidebarItem } from "./client/room-sidebar";

export default function contribute(client: PluginClientContext) {
  client.addWorkspacePanel({
    id: ROOM_PANEL_ID,
    title: "Agent Room",
    icon: "MessagesSquare",
    Component: RoomPanel,
  });
  client.addCommandCenterItem({
    id: "open-room",
    title: "Open Agent Room",
    icon: "MessagesSquare",
    keywords: ["room", "group chat", "multi-agent", "participants"],
    context: "workspace",
    onSelect({ openPanel }) {
      openPanel(ROOM_PANEL_ID);
    },
  });

  // This installation's client targets its own host, so the panel opens on the host that created the workspace.
  const openRoomPanel = (workspaceId: string) => client.openPanel(ROOM_PANEL_ID, { workspaceId });
  function NewRoomScreen(props: PluginScreenProps) {
    return <CreateRoomScreen {...props} openRoomPanel={openRoomPanel} />;
  }
  client.addScreen({ id: NEW_ROOM_SCREEN_ID, title: "New Agent Room", Component: NewRoomScreen });
  client.addSidebarHeaderItem({ id: NEW_ROOM_SCREEN_ID, title: "New Agent Room", Component: NewRoomSidebarItem });
  client.addCommandCenterItem({
    id: "new-room",
    title: "New Agent Room",
    icon: "MessageSquarePlus",
    keywords: ["room", "group chat", "multi-agent", "new workspace", "create"],
    context: "global",
    onSelect({ openScreen }) {
      openScreen({ screenId: NEW_ROOM_SCREEN_ID });
    },
  });
  // The only context-aware entry: it names this exact workspace, and the screen re-reads its folder on Create.
  client.addCommandCenterItem({
    id: "new-room-here",
    title: "New Agent Room here",
    icon: "MessageSquarePlus",
    keywords: ["room", "group chat", "multi-agent", "new workspace", "same folder"],
    context: "workspace",
    onSelect({ workspace, openScreen }) {
      openScreen({
        screenId: NEW_ROOM_SCREEN_ID,
        params: { workspaceId: workspace.id, directory: workspace.directory, name: workspace.title || workspace.name },
      });
    },
  });
  return () => {};
}
