import type { CatalogProvider, ParticipantConfig } from "../shared/room";

export interface AgentInfo {
  id: string;
  workspaceId: string | null;
  archived: boolean;
  running: boolean;
  labels: Readonly<Record<string, string>>;
  model: string | null;
}

export interface TurnOutcome {
  status: "idle" | "error" | "permission" | "timeout";
  error: string | null;
  lastMessage: string | null;
}

export interface TurnHandle {
  /** Resolves when the turn finishes, needs attention, or the wait times out. */
  wait(timeoutMs: number): Promise<TurnOutcome>;
  /** True once any event from this turn arrived after the prompt was sent. */
  sawActivity(): boolean;
  close(): void;
}

/**
 * The only surface the room uses to reach Paseo. The production bridge wraps the plugin
 * handler's `PaseoApi`; tests use a synthetic bridge.
 */
export interface AgentBridge {
  /** Absolute workspace directory, or null when the workspace does not exist. */
  workspaceDirectory(workspaceId: string): Promise<string | null>;
  catalog(cwd: string, refresh: boolean): Promise<CatalogProvider[]>;
  createAgent(input: {
    workspaceId: string;
    config: ParticipantConfig;
    title: string;
    labels: Record<string, string>;
  }): Promise<AgentInfo>;
  getAgent(agentId: string): Promise<AgentInfo | null>;
  /**
   * Sends a prompt. Must not send once `signal` is aborted; if the abort lands while the send is
   * in flight the caller interrupts and settles the agent itself.
   */
  startTurn(
    agentId: string,
    text: string,
    onAssistantText: (chunk: string) => void,
    signal: AbortSignal,
  ): Promise<TurnHandle>;
  /** Interrupts the agent's running turn. */
  interrupt(agentId: string): Promise<void>;
  archive(agentId: string): Promise<void>;
}
