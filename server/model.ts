import type {
  MessageStatus,
  ParticipantConfig,
  ParticipantLabels,
  RoomSettings,
} from "../shared/room";
import { MAX_TURNS_DEFAULT } from "../shared/room";

export const STATE_VERSION = 1;
export const OWNER_LABEL = "paseo-agent-room.owner";
export const WORKSPACE_LABEL = "paseo-agent-room.workspace";
export const PARTICIPANT_LABEL = "paseo-agent-room.participant";
export const OWNER_VALUE = "paseo-agent-room";

export interface Participant {
  id: string;
  alias: string;
  agentId: string | null;
  config: ParticipantConfig;
  labels: ParticipantLabels;
  pendingConfig: ParticipantConfig | null;
  pendingLabels: ParticipantLabels | null;
  /** Highest room seq this participant's agent has received. */
  deliveredSeq: number;
  /** Roster version last described to this participant's agent. */
  rosterSeen: number;
  error: string | null;
  createdAt: string;
}

export type MessageAuthor =
  | { kind: "user" }
  | { kind: "system" }
  | { kind: "agent"; participantId: string; alias: string };

export interface Message {
  id: string;
  seq: number;
  at: string;
  author: MessageAuthor;
  text: string;
  status: MessageStatus;
  /** Aliases this message addressed. */
  targets: string[];
  error: string | null;
  dispatchId: string | null;
}

export interface Dispatch {
  id: string;
  runId: string;
  participantId: string;
  reason: "user" | "mention";
  fromAlias: string | null;
  status: "queued" | "running" | "waiting_permission";
  messageId: string | null;
  contextUpTo: number;
}

export interface Run {
  id: string;
  startedAt: string;
  autoFollowup: boolean;
  maxTurns: number;
  turnsUsed: number;
  queue: Dispatch[];
  active: Dispatch | null;
}

/**
 * A room-owned agent whose turn may still be running: recorded durably before each send and
 * cleared only when the turn ends cleanly or the agent is confirmed idle. Survives restarts.
 */
export interface PendingAgent {
  agentId: string;
  participantId: string;
  alias: string;
  dispatchId: string;
  since: string;
}

export interface RoomState {
  version: typeof STATE_VERSION;
  workspaceId: string;
  nextSeq: number;
  rosterVersion: number;
  settings: RoomSettings;
  participants: Participant[];
  messages: Message[];
  run: Run | null;
  pendingAgents: PendingAgent[];
}

export function emptyRoom(workspaceId: string): RoomState {
  return {
    version: STATE_VERSION,
    workspaceId,
    nextSeq: 1,
    rosterVersion: 1,
    settings: { autoFollowup: true, maxTurns: MAX_TURNS_DEFAULT },
    participants: [],
    messages: [],
    run: null,
    pendingAgents: [],
  };
}
