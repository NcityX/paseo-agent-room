import type { PluginHandlerContext } from "@getpaseo/plugin/server";
import type { CatalogProvider } from "../shared/room";
import type { AgentBridge, AgentInfo, TurnHandle } from "./bridge";

// Derive SDK types from the public plugin contract; a packed plugin has no local client package.
type PaseoApi = PluginHandlerContext["paseo"];
type AgentRef = ReturnType<PaseoApi["agents"]["ref"]>;
type PaseoAgent = NonNullable<ReturnType<AgentRef["current"]>>;
type PaseoAgentTimelineEvent = Parameters<Parameters<AgentRef["timeline"]["subscribe"]>[0]>[0];

type SnapshotEntry = Awaited<ReturnType<PaseoApi["providers"]["snapshot"]>>["entries"][number];

function toInfo(agent: PaseoAgent | null): AgentInfo | null {
  if (!agent) return null;
  return {
    id: agent.id,
    workspaceId: agent.workspaceId ?? null,
    archived: Boolean(agent.archivedAt),
    running: agent.status === "running" || Boolean(agent.activeTurn),
    labels: agent.labels ?? {},
    model: agent.model ?? null,
  };
}

export function toCatalogProvider(entry: SnapshotEntry): CatalogProvider {
  const models = (entry.models ?? [])
    .filter((model) => model.isSelectable !== false)
    .map((model) => ({
      id: model.id,
      label: model.label || model.id,
      description: model.description ?? null,
      isDefault: Boolean(model.isDefault),
      aliases: model.aliases ?? [],
      thinkingOptions: (model.thinkingOptions ?? []).map((option) => ({
        id: option.id,
        label: option.label || option.id,
        description: option.description ?? null,
        isDefault: Boolean(option.isDefault),
      })),
      defaultThinkingOptionId: model.defaultThinkingOptionId ?? null,
    }));
  const enabled = entry.enabled !== false;
  let unavailableReason: string | null = null;
  if (!enabled) unavailableReason = "Disabled in Paseo provider settings";
  else if (entry.status !== "ready") unavailableReason = entry.error || `Provider is ${entry.status}`;
  else if (models.length === 0) unavailableReason = "No selectable models reported";
  return {
    provider: entry.provider,
    label: entry.label || entry.provider,
    description: entry.description ?? null,
    status: entry.status,
    enabled,
    available: unavailableReason === null,
    unavailableReason,
    defaultModeId: entry.defaultModeId ?? null,
    modes: (entry.modes ?? []).map((mode) => ({
      id: mode.id,
      label: mode.label || mode.id,
      description: mode.description ?? null,
      isDefault: mode.id === entry.defaultModeId,
    })),
    models,
  };
}

function assistantText(event: PaseoAgentTimelineEvent): string | null {
  if (!("event" in event)) return null;
  const inner = event.event as { type: string; item?: { type: string; text?: string } };
  if (inner.type !== "timeline" || inner.item?.type !== "assistant_message") return null;
  return typeof inner.item.text === "string" ? inner.item.text : null;
}

/** Production bridge over the plugin handler's PaseoApi. No raw provider access. */
export class PaseoBridge implements AgentBridge {
  constructor(private readonly paseo: PaseoApi) {}

  async workspaceDirectory(workspaceId: string): Promise<string | null> {
    const handle = this.paseo.workspaces.ref(workspaceId);
    const workspace = await handle.refresh().catch(() => null);
    if (!workspace) return null;
    return handle.directory ?? (workspace as { workspaceDirectory?: string }).workspaceDirectory ?? workspace.projectRootPath ?? null;
  }

  async catalog(cwd: string, refresh: boolean): Promise<CatalogProvider[]> {
    if (refresh) await this.paseo.providers.refresh({ cwd });
    const snapshot = await this.paseo.providers.waitForReady({ cwd, timeoutMs: 15_000 }).catch(() =>
      this.paseo.providers.snapshot({ cwd }),
    );
    return snapshot.entries.map(toCatalogProvider);
  }

  async createAgent(input: Parameters<AgentBridge["createAgent"]>[0]): Promise<AgentInfo> {
    const handle = await this.paseo.workspaces.ref(input.workspaceId).agents.create({
      config: {
        provider: `${input.config.provider}/${input.config.model}`,
        ...(input.config.modeId ? { modeId: input.config.modeId } : {}),
        ...(input.config.thinkingOptionId ? { thinkingOptionId: input.config.thinkingOptionId } : {}),
      },
      title: input.title,
      labels: input.labels,
    });
    const refreshed = await handle.refresh();
    const info = toInfo(refreshed?.agent ?? handle.current());
    if (!info) throw new Error("Paseo did not return the created agent.");
    return info;
  }

  async getAgent(agentId: string): Promise<AgentInfo | null> {
    // A failed lookup rejects; null means Paseo answered and has no such agent. Callers must not
    // treat an unknown state as idle.
    const result = await this.paseo.agents.ref(agentId).refresh();
    return toInfo(result?.agent ?? null);
  }

  async startTurn(
    agentId: string,
    text: string,
    onAssistantText: (chunk: string) => void,
    signal: AbortSignal,
  ): Promise<TurnHandle> {
    const ref = this.paseo.agents.ref(agentId);
    let sent = false;
    let activity = false;
    const subscription = ref.timeline.subscribe((event) => {
      if (!sent || !("event" in event)) return;
      activity = true;
      const chunk = assistantText(event);
      if (chunk) onAssistantText(chunk);
    });
    let closed = false;
    const close = () => {
      if (closed) return;
      closed = true;
      subscription();
    };
    try {
      await subscription.ready;
      if (signal.aborted) throw new Error("Turn cancelled before it was sent.");
      sent = true;
      await ref.send(text);
    } catch (error) {
      close();
      throw error;
    }
    return {
      wait: (timeoutMs) => ref.waitForFinish(timeoutMs),
      sawActivity: () => activity,
      close,
    };
  }

  async interrupt(agentId: string): Promise<void> {
    // The 0.14 SDK exposes no cancel; reload reopens the session and interrupts the running turn.
    await this.paseo.agents.ref(agentId).reload();
  }

  async archive(agentId: string): Promise<void> {
    await this.paseo.agents.ref(agentId).archive();
  }
}
