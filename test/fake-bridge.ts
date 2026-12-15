import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { AgentBridge, AgentInfo, TurnHandle, TurnOutcome } from "../server/bridge";
import { RoomService } from "../server/orchestrator";
import { RoomStore } from "../server/store";
import type { CatalogProvider, ParticipantConfig } from "../shared/room";

export interface Turn {
  agentId: string;
  prompt: string;
  /** Outcomes returned by successive wait() calls; the last one repeats. */
  outcomes: Array<Promise<TurnOutcome> | TurnOutcome>;
  waits: number;
  emit: (chunk: string) => void;
  closed: boolean;
}

export function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((r) => (resolve = r));
  return { promise, resolve };
}

export const done = (lastMessage: string): TurnOutcome => ({ status: "idle", error: null, lastMessage });

export function catalog(): CatalogProvider[] {
  const option = (id: string, isDefault = false) => ({ id, label: id.toUpperCase(), description: null, isDefault });
  return [
    {
      provider: "alpha",
      label: "Alpha",
      description: null,
      status: "ready",
      enabled: true,
      available: true,
      unavailableReason: null,
      defaultModeId: "ask",
      modes: [option("ask", true), option("full")],
      models: [
        { ...option("a-1", true), aliases: ["a-1-2026"], thinkingOptions: [option("low"), option("high")], defaultThinkingOptionId: "low" },
        { ...option("a-2"), aliases: [], thinkingOptions: [], defaultThinkingOptionId: null },
      ],
    },
    {
      provider: "beta-bot",
      label: "Beta Bot",
      description: null,
      status: "ready",
      enabled: true,
      available: true,
      unavailableReason: null,
      defaultModeId: null,
      modes: [],
      models: [{ ...option("b-1", true), aliases: [], thinkingOptions: [], defaultThinkingOptionId: null }],
    },
    {
      provider: "gamma",
      label: "Gamma",
      description: null,
      status: "error",
      enabled: true,
      available: false,
      unavailableReason: "Sign in required",
      defaultModeId: null,
      modes: [],
      models: [],
    },
  ];
}

export class FakeBridge implements AgentBridge {
  agents = new Map<string, AgentInfo>();
  turns: Turn[] = [];
  interrupts: string[] = [];
  archived: string[] = [];
  created: ParticipantConfig[] = [];
  /** Decides the outcome sequence of each new turn. */
  script: (agentId: string, prompt: string) => Turn["outcomes"] = (agentId) => [done(`reply from ${agentId}`)];
  substituteModel: string | null = null;
  failCreate: string | null = null;
  workspaces = new Set(["ws-1", "ws-2"]);
  /** Gates around the native send; tests replace them to delay a start. */
  beforeSend: Promise<void> = Promise.resolve();
  duringSend: Promise<void> = Promise.resolve();
  starts: string[] = [];
  sends: string[] = [];
  /** Whether turns report observed activity. */
  activity = true;
  /** When true, interrupt() does not stop the agent. */
  stubborn = false;
  /** Agents whose lookup rejects, as a transient daemon RPC failure would. */
  failLookup = new Set<string>();
  /** Times a room agent started while another room agent was running. */
  violations: string[] = [];
  private counter = 0;

  async workspaceDirectory(workspaceId: string) {
    return this.workspaces.has(workspaceId) ? `/srv/workspaces/${workspaceId}` : null;
  }

  async catalog() {
    return catalog();
  }

  async createAgent(input: Parameters<AgentBridge["createAgent"]>[0]): Promise<AgentInfo> {
    if (this.failCreate) throw new Error(this.failCreate);
    this.created.push(input.config);
    const info: AgentInfo = {
      id: `agent-${++this.counter}`,
      workspaceId: input.workspaceId,
      archived: false,
      running: false,
      labels: { ...input.labels },
      model: this.substituteModel ?? input.config.model,
    };
    this.agents.set(info.id, info);
    return { ...info };
  }

  async getAgent(agentId: string) {
    if (this.failLookup.has(agentId)) throw new Error(`lookup of ${agentId} failed`);
    const info = this.agents.get(agentId);
    return info ? { ...info } : null;
  }

  async startTurn(agentId: string, prompt: string, onText: (chunk: string) => void, signal: AbortSignal): Promise<TurnHandle> {
    // Models the native path: subscription setup, then a send whose effect can land late.
    this.starts.push(agentId);
    await this.beforeSend;
    if (signal.aborted) throw new Error("Turn cancelled before it was sent.");
    this.sends.push(agentId);
    const turn: Turn = { agentId, prompt, outcomes: this.script(agentId, prompt), waits: 0, emit: onText, closed: false };
    this.turns.push(turn);
    await this.duringSend;
    const info = this.agents.get(agentId)!;
    for (const [id, other] of this.agents) {
      if (id !== agentId && other.running) this.violations.push(`${agentId} started while ${id} was running`);
    }
    info.running = true;
    return {
      wait: async () => {
        const index = Math.min(turn.waits, turn.outcomes.length - 1);
        turn.waits += 1;
        const outcome = await turn.outcomes[index]!;
        if (outcome.status === "idle" || outcome.status === "error") info.running = false;
        return outcome;
      },
      sawActivity: () => this.activity,
      close: () => {
        turn.closed = true;
      },
    };
  }

  async interrupt(agentId: string) {
    this.interrupts.push(agentId);
    const info = this.agents.get(agentId);
    if (info && !this.stubborn) info.running = false;
  }

  async archive(agentId: string) {
    this.archived.push(agentId);
    const info = this.agents.get(agentId);
    if (info) info.archived = true;
  }

}

export async function setup(options: { root?: string; bridge?: FakeBridge; turnTimeoutMs?: number } = {}) {
  const root = options.root ?? (await mkdtemp(join(tmpdir(), "agent-room-test-")));
  const bridge = options.bridge ?? new FakeBridge();
  const store = new RoomStore(root);
  const service = new RoomService(bridge, store, {
    waitChunkMs: 50,
    turnTimeoutMs: options.turnTimeoutMs ?? 10_000,
    settleTimeoutMs: 200,
    settlePollMs: 10,
  });
  return { root, bridge, store, service };
}

export const settings = (maxTurns = 6, autoFollowup = true) => ({ autoFollowup, maxTurns });

export const alphaConfig: ParticipantConfig = { provider: "alpha", model: "a-1", modeId: "ask", thinkingOptionId: null };
export const botConfig: ParticipantConfig = { provider: "beta-bot", model: "b-1", modeId: null, thinkingOptionId: null };

export async function until(predicate: () => boolean | Promise<boolean>, label = "condition", timeoutMs = 2000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (!(await predicate())) {
    if (Date.now() > deadline) throw new Error(`Timed out waiting for ${label}`);
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
}
