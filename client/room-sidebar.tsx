import type { PluginSidebarItemProps } from "@getpaseo/plugin/client";
import { SidebarRow } from "@getpaseo/plugin/client/ui";
import { NEW_ROOM_SCREEN_ID } from "./create-room";

export function NewRoomSidebarItem({ currentScreen, openScreen }: PluginSidebarItemProps) {
  return (
    <SidebarRow
      icon="MessageSquarePlus"
      active={currentScreen?.screenId === NEW_ROOM_SCREEN_ID}
      onPress={() => openScreen({ screenId: NEW_ROOM_SCREEN_ID })}
    />
  );
}
