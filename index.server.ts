import type { PluginHandlerContext, PluginServerContext } from "@getpaseo/plugin/server";
import { prepareRoomFolder } from "./server/create-room";
import { RoomService } from "./server/orchestrator";
import { PaseoBridge } from "./server/paseo-bridge";
import { RoomStore } from "./server/store";
import {
  roomAddParticipantRpc,
  roomCatalogRpc,
  roomClearRpc,
  roomGetRpc,
  roomRecoverParticipantRpc,
  roomRemoveParticipantRpc,
  roomSendRpc,
  roomSettingsRpc,
  roomStopRpc,
  roomUpdateParticipantRpc,
} from "./shared/room";
import { roomPrepareFolderRpc } from "./shared/create-room";

type PaseoApi = PluginHandlerContext["paseo"];

export default function contribute(server: PluginServerContext) {
  const store = new RoomStore();
  let service: RoomService | null = null;
  const log = (message: string) => console.error(`[agent-room] ${message}`);

  // Handlers and hooks share the subprocess's one PaseoApi; the service binds to it on first use.
  const room = (paseo: PaseoApi): RoomService => {
    if (!service) {
      service = new RoomService(new PaseoBridge(paseo), store, { log });
      service.recoverAll().catch((error) => log(`recovery failed: ${String(error)}`));
    }
    return service;
  };

  server.handle(roomGetRpc, ({ workspaceId }, { paseo }) => room(paseo).get(workspaceId));
  server.handle(roomCatalogRpc, async ({ workspaceId, refresh }, { paseo }) => ({
    providers: await room(paseo).catalog(workspaceId, refresh ?? false),
  }));
  server.handle(roomAddParticipantRpc, ({ workspaceId, alias, config }, { paseo }) =>
    room(paseo).addParticipant(workspaceId, alias, config),
  );
  server.handle(roomUpdateParticipantRpc, ({ workspaceId, participantId, config }, { paseo }) =>
    room(paseo).updateParticipant(workspaceId, participantId, config),
  );
  server.handle(roomRemoveParticipantRpc, ({ workspaceId, participantId }, { paseo }) =>
    room(paseo).removeParticipant(workspaceId, participantId),
  );
  server.handle(roomRecoverParticipantRpc, ({ workspaceId, participantId }, { paseo }) =>
    room(paseo).recoverParticipant(workspaceId, participantId),
  );
  server.handle(roomSendRpc, ({ workspaceId, text, settings }, { paseo }) =>
    room(paseo).send(workspaceId, text, settings),
  );
  server.handle(roomStopRpc, ({ workspaceId }, { paseo }) => room(paseo).stop(workspaceId));
  server.handle(roomSettingsRpc, ({ workspaceId, settings }, { paseo }) =>
    room(paseo).updateSettings(workspaceId, settings),
  );
  server.handle(roomClearRpc, ({ workspaceId }, { paseo }) => room(paseo).clear(workspaceId));
  // Runs only from an explicit Create in the New Agent Room screen.
  server.handle(roomPrepareFolderRpc, async ({ key }) => ({ path: await prepareRoomFolder(key) }));

  // Early notice when a participant's agent is archived elsewhere; dispatch re-validates anyway.
  server.on("agent.archived", async ({ agent }, { paseo }) => {
    await room(paseo).onAgentArchived(agent.id);
  });

  return async () => {
    await service?.dispose();
  };
}
