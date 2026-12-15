import { randomUUID } from "node:crypto";
import {
  MAX_TURNS_LIMIT,
  normalizeAlias,
  parseMentions,
  validateAlias,
  type CatalogProvider,
  type MessageView,
  type ParticipantConfig,
  type ParticipantLabels,
  type ParticipantView,
  type RoomSettings,
  type RoomView,
} from "../shared/room";
import type { AgentBridge, AgentInfo, TurnHandle, TurnOutcome } from "./bridge";
import {
  OWNER_LABEL,
  OWNER_VALUE,
  PARTICIPANT_LABEL,
  WORKSPACE_LABEL,
  type Dispatch,
  type Message,
  type MessageAuthor,
  type Participant,
  type RoomState,
  type Run,
} from "./model";
import { CONTEXT_MESSAGE_LIMIT, buildPrompt } from "./prompt";
import type { RoomStore } from "./store";

const MESSAGE_KEEP = 400;
const VIEW_MESSAGES = 200;
const MAX_TEXT = 20_000;

export class RoomError extends Error {}

export interface RoomServiceOptions {
  /** Longest a single participant turn may run before it is marked failed. */
  turnTimeoutMs?: number;
  /** Length of each wait between staleness checks. */
  waitChunkMs?: number;
  /** How long to wait for an interrupted agent to report idle. */
  settleTimeoutMs?: number;
  settlePollMs?: number;
  now?: () => Date;
  log?: (message: string) => void;
}

interface Runtime {
  state: RoomState;
  revision: number;
  persistError: string | null;
  lock: Promise<unknown>;
  draining: boolean;
  /** Aborts the start or wait of the active dispatch when it is stopped. */
  abortActive: (() => void) | null;
  /** Resolves when the active dispatch has finished, including interrupting and settling its agent. */
  activeDone: Promise<void> | null;
  /** Dispatch whose turn this process is still running or settling. */
  executingDispatchId: string | null;
}

interface Started {
  dispatch: Dispatch;
  participant: Participant;
  prompt: string;
}

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function formatDuration(ms: number): string {
  return ms >= 60_000 ? `${Math.round(ms / 60_000)} minutes` : `${Math.max(1, Math.round(ms / 1000))} seconds`;
}

function clone<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T;
}

export function ownershipProblem(info: AgentInfo | null, workspaceId: string, participant: Participant): string | null {
  if (!info) return "Its dedicated agent no longer exists.";
  if (info.archived) return "Its dedicated agent was archived.";
  if (info.workspaceId !== workspaceId) return "Its agent belongs to another workspace.";
  if (
    info.labels[OWNER_LABEL] !== OWNER_VALUE ||
    info.labels[WORKSPACE_LABEL] !== workspaceId ||
    info.labels[PARTICIPANT_LABEL] !== participant.id
  ) {
    return "Its agent is not owned by this room.";
  }
  return null;
}

/** Validates an explicit selection against the live catalog. Nothing is substituted. */
export function resolveConfig(catalog: CatalogProvider[], config: ParticipantConfig): { labels: ParticipantLabels; modelNames: string[] } {
  const provider = catalog.find((entry) => entry.provider === config.provider);
  if (!provider) throw new RoomError(`Provider ${config.provider} is not in the catalog.`);
  if (!provider.available) {
    throw new RoomError(`${provider.label} is unavailable: ${provider.unavailableReason ?? "not ready"}.`);
  }
  const model = provider.models.find((entry) => entry.id === config.model);
  if (!model) throw new RoomError(`${provider.label} does not offer model ${config.model}. Choose a listed model.`);
  let mode: string | null = null;
  if (provider.modes.length > 0) {
    const entry = provider.modes.find((m) => m.id === config.modeId);
    if (!entry) throw new RoomError(`Choose one of the permission modes ${provider.label} reports.`);
    mode = entry.label;
  } else if (config.modeId !== null) {
    throw new RoomError(`${provider.label} does not report permission modes.`);
  }
  let thinking: string | null = null;
  if (config.thinkingOptionId !== null) {
    const entry = model.thinkingOptions.find((t) => t.id === config.thinkingOptionId);
    if (!entry) throw new RoomError(`${model.label} does not offer that thinking option.`);
    thinking = entry.label;
  }
  return { labels: { provider: provider.label, model: model.label, mode, thinking }, modelNames: [model.id, ...model.aliases] };
}

export class RoomService {
  private readonly rooms = new Map<string, Promise<Runtime>>();
  private readonly turnTimeoutMs: number;
  private readonly waitChunkMs: number;
  private readonly settleTimeoutMs: number;
  private readonly settlePollMs: number;
  private readonly now: () => Date;
  private readonly log: (message: string) => void;
  private disposed = false;

  constructor(
    private readonly bridge: AgentBridge,
    private readonly store: RoomStore,
    options: RoomServiceOptions = {},
  ) {
    this.turnTimeoutMs = options.turnTimeoutMs ?? 30 * 60_000;
    this.waitChunkMs = options.waitChunkMs ?? 5 * 60_000;
    this.settleTimeoutMs = options.settleTimeoutMs ?? 30_000;
    this.settlePollMs = options.settlePollMs ?? 500;
    this.now = options.now ?? (() => new Date());
    this.log = options.log ?? (() => {});
  }

  // ----- loading and persistence -------------------------------------------------------

  /** Loads every saved room so work left pending by an earlier process is marked at once. */
  async recoverAll(): Promise<void> {
    for (const workspaceId of await this.store.workspaceIds()) {
      const rt = await this.runtime(workspaceId);
      if (rt.state.pendingAgents.length > 0) await this.withLock(rt, () => this.checkBarrier(rt, null));
    }
  }

  private runtime(workspaceId: string): Promise<Runtime> {
    let pending = this.rooms.get(workspaceId);
    if (!pending) {
      pending = this.loadRuntime(workspaceId);
      this.rooms.set(workspaceId, pending);
      pending.catch(() => this.rooms.delete(workspaceId));
    }
    return pending;
  }

  private async loadRuntime(workspaceId: string): Promise<Runtime> {
    const { state, warning } = await this.store.load(workspaceId);
    const rt: Runtime = { state, revision: 1, persistError: null, lock: Promise.resolve(), draining: false, abortActive: null, activeDone: null, executingDispatchId: null };
    if (warning) this.addMessage(state, { kind: "system" }, warning);
    // A run in a freshly loaded file belongs to an earlier process. Its outcome is unknown,
    // so it is marked interrupted and never sent again.
    state.pendingAgents ??= [];
    const run = state.run;
    if (run) {
      // The active turn may still be running in the agent: keep it as a barrier, never resend it.
      const active = run.active;
      const participant = active ? state.participants.find((p) => p.id === active.participantId) : undefined;
      if (active && participant?.agentId && !state.pendingAgents.some((e) => e.dispatchId === active.id)) {
        state.pendingAgents.push({
          agentId: participant.agentId,
          participantId: participant.id,
          alias: participant.alias,
          dispatchId: active.id,
          since: this.now().toISOString(),
        });
      }
      const count = run.queue.length + (run.active ? 1 : 0);
      const message = run.active ? state.messages.find((m) => m.id === run.active?.messageId) : undefined;
      if (message && message.status !== "complete" && message.status !== "failed") {
        message.status = "interrupted";
        message.error = "Interrupted by a plugin restart. Not replayed.";
      }
      state.run = null;
      this.addMessage(
        state,
        { kind: "system" },
        `Agent Room restarted. ${count} pending turn${count === 1 ? " was" : "s were"} marked interrupted and will not be replayed.`,
      );
    }
    if (warning || run) await this.persist(rt);
    return rt;
  }

  /** Serializes every room mutation. */
  private withLock<T>(rt: Runtime, task: () => Promise<T>): Promise<T> {
    const result = rt.lock.then(task, task);
    rt.lock = result.catch(() => undefined);
    return result;
  }

  private async persist(rt: Runtime): Promise<boolean> {
    rt.revision += 1;
    try {
      await this.store.save(rt.state);
      rt.persistError = null;
      return true;
    } catch (error) {
      rt.persistError = `Could not save room state: ${errorText(error)}`;
      this.log(rt.persistError);
      return false;
    }
  }

  /**
   * Applies a user-requested change durably. A failed save restores the previous state and
   * rejects, so the user sees the failure and nothing runs on unsaved state.
   */
  private async commit(rt: Runtime, mutate: (state: RoomState) => void): Promise<void> {
    const before = clone(rt.state);
    mutate(rt.state);
    if (!(await this.persist(rt))) {
      rt.state = before;
      throw new RoomError(rt.persistError ?? "Could not save room state.");
    }
  }

  private addMessage(
    state: RoomState,
    author: MessageAuthor,
    text: string,
    extra: Partial<Pick<Message, "status" | "targets" | "error" | "dispatchId">> = {},
  ): Message {
    const message: Message = {
      id: randomUUID(),
      seq: state.nextSeq++,
      at: this.now().toISOString(),
      author,
      text,
      status: extra.status ?? "complete",
      targets: extra.targets ?? [],
      error: extra.error ?? null,
      dispatchId: extra.dispatchId ?? null,
    };
    state.messages.push(message);
    if (state.messages.length > MESSAGE_KEEP) state.messages.splice(0, state.messages.length - MESSAGE_KEEP);
    return message;
  }

  // ----- views -------------------------------------------------------------------------

  async get(workspaceId: string): Promise<RoomView> {
    return this.view(await this.runtime(workspaceId));
  }

  private view(rt: Runtime): RoomView {
    const { state } = rt;
    const run = state.run;
    const alias = (id: string) => state.participants.find((p) => p.id === id)?.alias ?? "removed";
    const participants: ParticipantView[] = state.participants.map((p) => {
      let participantState: ParticipantView["state"] = p.error ? "error" : "ready";
      if (run?.active?.participantId === p.id) {
        participantState = run.active.status === "waiting_permission" ? "waiting_permission" : "running";
      } else if (run?.queue.some((d) => d.participantId === p.id)) {
        participantState = "queued";
      }
      return {
        id: p.id,
        alias: p.alias,
        agentId: p.agentId,
        config: p.config,
        labels: p.labels,
        pendingConfig: p.pendingConfig,
        pendingLabels: p.pendingLabels,
        state: participantState,
        error: p.error,
      };
    });
    const messages: MessageView[] = state.messages.slice(-VIEW_MESSAGES).map((m) => ({
      id: m.id,
      seq: m.seq,
      at: m.at,
      author: m.author,
      text: m.text,
      status: m.status,
      targets: m.targets,
      error: m.error,
    }));
    return {
      workspaceId: state.workspaceId,
      revision: rt.revision,
      settings: state.settings,
      participants,
      messages,
      run: run
        ? {
            id: run.id,
            startedAt: run.startedAt,
            autoFollowup: run.autoFollowup,
            maxTurns: run.maxTurns,
            turnsUsed: run.turnsUsed,
            activeAlias: run.active ? alias(run.active.participantId) : null,
            queuedAliases: run.queue.map((d) => alias(d.participantId)),
          }
        : null,
      blockedBy: this.barrierEntries(rt, null).map((e) => e.alias),
      persistError: rt.persistError,
    };
  }

  async catalog(workspaceId: string, refresh = false): Promise<CatalogProvider[]> {
    const cwd = await this.requireWorkspace(workspaceId);
    return this.bridge.catalog(cwd, refresh);
  }

  private async requireWorkspace(workspaceId: string): Promise<string> {
    const cwd = await this.bridge.workspaceDirectory(workspaceId);
    if (!cwd) throw new RoomError("This workspace no longer exists.");
    return cwd;
  }

  // ----- participants ------------------------------------------------------------------

  private async createOwnedAgent(
    workspaceId: string,
    participant: Pick<Participant, "id" | "alias">,
    config: ParticipantConfig,
    modelNames: readonly string[],
  ): Promise<AgentInfo> {
    const info = await this.bridge.createAgent({
      workspaceId,
      config,
      title: `Room @${participant.alias}`,
      labels: {
        [OWNER_LABEL]: OWNER_VALUE,
        [WORKSPACE_LABEL]: workspaceId,
        [PARTICIPANT_LABEL]: participant.id,
      },
    });
    const problem = ownershipProblem(info, workspaceId, { ...participant } as Participant);
    const substituted = info.model !== null && info.model !== config.model && !modelNames.includes(info.model);
    if (problem || substituted) {
      await this.bridge.archive(info.id).catch(() => undefined);
      throw new RoomError(
        substituted
          ? `The provider started model ${info.model} instead of ${config.model}. The agent was archived; no fallback is used.`
          : `New agent failed validation: ${problem}`,
      );
    }
    return info;
  }

  async addParticipant(workspaceId: string, rawAlias: string, config: ParticipantConfig): Promise<RoomView> {
    const rt = await this.runtime(workspaceId);
    return this.withLock(rt, async () => {
      const alias = normalizeAlias(rawAlias);
      const aliasProblem = validateAlias(alias, rt.state.participants.map((p) => p.alias));
      if (aliasProblem) throw new RoomError(aliasProblem);
      const cwd = await this.requireWorkspace(workspaceId);
      const { labels, modelNames } = resolveConfig(await this.bridge.catalog(cwd, false), config);
      const id = randomUUID();
      const info = await this.createOwnedAgent(workspaceId, { id, alias }, config, modelNames);
      try {
        await this.commit(rt, (state) => {
          state.rosterVersion += 1;
          state.participants.push({
            id,
            alias,
            agentId: info.id,
            config,
            labels,
            pendingConfig: null,
            pendingLabels: null,
            deliveredSeq: Math.max(0, state.nextSeq - 1 - CONTEXT_MESSAGE_LIMIT),
            rosterSeen: 0,
            error: null,
            createdAt: this.now().toISOString(),
          });
          this.addMessage(state, { kind: "system" }, `@${alias} joined (${labels.provider}, ${labels.model}${labels.mode ? `, ${labels.mode}` : ""}).`);
        });
      } catch (error) {
        await this.bridge.archive(info.id).catch(() => undefined);
        throw error;
      }
      return this.view(rt);
    });
  }

  /**
   * Changes a participant's model, mode or thinking. Paseo cannot change these on a live
   * agent, so a new dedicated agent replaces the old one before the participant's next turn.
   * A turn already running keeps its settings.
   */
  async updateParticipant(workspaceId: string, participantId: string, config: ParticipantConfig): Promise<RoomView> {
    const rt = await this.runtime(workspaceId);
    return this.withLock(rt, async () => {
      const participant = this.requireParticipant(rt, participantId);
      const cwd = await this.requireWorkspace(workspaceId);
      const resolved = resolveConfig(await this.bridge.catalog(cwd, false), config);
      const same = JSON.stringify(config) === JSON.stringify(participant.config);
      if (rt.state.run?.active?.participantId === participantId) {
        await this.commit(rt, () => {
          participant.pendingConfig = same ? null : config;
          participant.pendingLabels = same ? null : resolved.labels;
        });
        return this.view(rt);
      }
      if (same && participant.pendingConfig === null) return this.view(rt);
      await this.replaceAgent(rt, participant, config, resolved);
      return this.view(rt);
    });
  }

  /** Caller holds the room lock. */
  private async replaceAgent(
    rt: Runtime,
    participant: Participant,
    config: ParticipantConfig,
    { labels, modelNames }: { labels: ParticipantLabels; modelNames: string[] },
  ): Promise<void> {
    const workspaceId = rt.state.workspaceId;
    const info = await this.createOwnedAgent(workspaceId, participant, config, modelNames);
    const previous = participant.agentId;
    try {
      await this.commit(rt, (state) => {
        participant.agentId = info.id;
        participant.config = config;
        participant.labels = labels;
        participant.pendingConfig = null;
        participant.pendingLabels = null;
        participant.error = null;
        participant.rosterSeen = 0;
        participant.deliveredSeq = Math.max(0, state.nextSeq - 1 - CONTEXT_MESSAGE_LIMIT);
        this.addMessage(state, { kind: "system" }, `@${participant.alias} now uses ${labels.provider}, ${labels.model}${labels.mode ? `, ${labels.mode}` : ""}${labels.thinking ? `, ${labels.thinking}` : ""}.`);
      });
    } catch (error) {
      await this.bridge.archive(info.id).catch(() => undefined);
      throw error;
    }
    if (previous) await this.archiveIfOwned(workspaceId, participant, previous);
  }

  private async archiveIfOwned(workspaceId: string, participant: Participant, agentId: string): Promise<void> {
    try {
      const info = await this.bridge.getAgent(agentId);
      if (info && !info.archived && ownershipProblem(info, workspaceId, participant) === null) {
        await this.bridge.archive(agentId);
      }
    } catch (error) {
      this.log(`archive ${agentId} failed: ${errorText(error)}`);
    }
  }

  async removeParticipant(workspaceId: string, participantId: string): Promise<RoomView> {
    const rt = await this.runtime(workspaceId);
    if (rt.state.run?.active?.participantId === participantId) await this.stop(workspaceId, "removed");
    return this.withLock(rt, async () => {
      const participant = this.requireParticipant(rt, participantId);
      await this.commit(rt, (state) => {
        state.participants = state.participants.filter((p) => p.id !== participantId);
        state.rosterVersion += 1;
        if (state.run) state.run.queue = state.run.queue.filter((d) => d.participantId !== participantId);
        this.addMessage(state, { kind: "system" }, `@${participant.alias} left the room.`);
      });
      if (participant.agentId) await this.archiveIfOwned(workspaceId, participant, participant.agentId);
      return this.view(rt);
    });
  }

  /** Replaces a participant whose agent is missing, archived or failed validation. */
  async recoverParticipant(workspaceId: string, participantId: string): Promise<RoomView> {
    const rt = await this.runtime(workspaceId);
    return this.withLock(rt, async () => {
      const participant = this.requireParticipant(rt, participantId);
      if (rt.state.run?.active?.participantId === participantId) throw new RoomError(`@${participant.alias} is mid-turn. Stop the room first.`);
      const config = participant.pendingConfig ?? participant.config;
      const cwd = await this.requireWorkspace(workspaceId);
      await this.replaceAgent(rt, participant, config, resolveConfig(await this.bridge.catalog(cwd, false), config));
      return this.view(rt);
    });
  }

  private requireParticipant(rt: Runtime, participantId: string): Participant {
    const participant = rt.state.participants.find((p) => p.id === participantId);
    if (!participant) throw new RoomError("That participant is no longer in the room.");
    return participant;
  }

  /** Lifecycle: an owned agent was archived outside the room. */
  async onAgentArchived(agentId: string): Promise<void> {
    for (const pending of this.rooms.values()) {
      const rt = await pending.catch(() => null);
      if (!rt) continue;
      const participant = rt.state.participants.find((p) => p.agentId === agentId);
      if (!participant) continue;
      await this.withLock(rt, async () => {
        if (participant.agentId !== agentId) return;
        participant.error = "Its dedicated agent was archived outside the room. Recreate it to continue.";
        await this.persist(rt);
      });
    }
  }

  // ----- settings, send, stop ----------------------------------------------------------

  async updateSettings(workspaceId: string, settings: RoomSettings): Promise<RoomView> {
    const rt = await this.runtime(workspaceId);
    return this.withLock(rt, async () => {
      await this.commit(rt, (state) => {
        state.settings = { ...settings, maxTurns: Math.min(MAX_TURNS_LIMIT, Math.max(1, settings.maxTurns)) };
      });
      return this.view(rt);
    });
  }

  async clear(workspaceId: string): Promise<RoomView> {
    const rt = await this.runtime(workspaceId);
    return this.withLock(rt, async () => {
      if (rt.state.run) throw new RoomError("Stop the room before clearing the transcript.");
      await this.commit(rt, (state) => {
        state.messages = [];
        for (const p of state.participants) p.deliveredSeq = state.nextSeq - 1;
        this.addMessage(state, { kind: "system" }, "Transcript cleared. Agents keep their own session history.");
      });
      return this.view(rt);
    });
  }

  async send(workspaceId: string, rawText: string, settings: RoomSettings): Promise<RoomView> {
    const text = rawText.trim();
    if (!text) throw new RoomError("Write a message first.");
    if (text.length > MAX_TEXT) throw new RoomError(`Messages are limited to ${MAX_TEXT} characters.`);
    const rt = await this.runtime(workspaceId);
    const view = await this.withLock(rt, async () => {
      const { state } = rt;
      if (state.participants.length === 0) throw new RoomError("Invite a participant first.");
      const aliases = state.participants.map((p) => p.alias);
      const mentions = parseMentions(text);
      const unknown = mentions.filter((m) => m !== "all" && !aliases.includes(m));
      if (unknown.length > 0) {
        throw new RoomError(`Unknown participant ${unknown.map((u) => `@${u}`).join(", ")}. Nothing was sent.`);
      }
      const targets =
        mentions.length === 0 || mentions.includes("all")
          ? state.participants
          : mentions.map((alias) => state.participants.find((p) => p.alias === alias)!);
      const waiting = await this.checkBarrier(rt, null);
      if (waiting.length > 0) {
        throw new RoomError(
          `${waiting.map((a) => `@${a}`).join(", ")} may still be running an earlier turn that was not confirmed stopped. Nothing was sent; try again when it is idle.`,
        );
      }
      const blocked = targets.filter((p) => p.error);
      if (blocked.length > 0) {
        throw new RoomError(`${blocked.map((p) => `@${p.alias}`).join(", ")} needs recovery before it can receive messages. Nothing was sent.`);
      }
      const maxTurns = Math.min(MAX_TURNS_LIMIT, Math.max(1, settings.maxTurns));
      const previous = state.run;
      await this.commit(rt, (s) => {
        s.settings = { autoFollowup: settings.autoFollowup, maxTurns };
        if (previous) this.cancelRun(s, "Cancelled by a new message.");
        const message = this.addMessage(s, { kind: "user" }, text, { targets: targets.map((p) => p.alias) });
        const runId = randomUUID();
        const run: Run = {
          id: runId,
          startedAt: this.now().toISOString(),
          autoFollowup: settings.autoFollowup,
          maxTurns,
          turnsUsed: targets.length,
          active: null,
          queue: targets.map((p) => ({
            id: randomUUID(),
            runId,
            participantId: p.id,
            reason: "user" as const,
            fromAlias: null,
            status: "queued" as const,
            messageId: null,
            contextUpTo: message.seq,
          })),
        };
        s.run = run;
      });
      if (previous) this.abortActive(rt);
      return this.view(rt);
    });
    // The cancelled turn interrupts and settles its own agent; the new run starts after that.
    void this.drain(rt);
    return view;
  }

  async stop(workspaceId: string, reason: "user" | "removed" = "user"): Promise<RoomView> {
    const rt = await this.runtime(workspaceId);
    let done: Promise<void> | null = null;
    const view = await this.withLock(rt, async () => {
      if (!rt.state.run) return this.view(rt);
      await this.commit(rt, (state) => {
        this.cancelRun(state, reason === "user" ? "Stopped." : "Stopped because the participant left.");
      });
      done = rt.activeDone;
      this.abortActive(rt);
      return this.view(rt);
    });
    // Wait, bounded, for the stopped turn to be interrupted and confirmed idle.
    if (done) await Promise.race([done, delay(this.settleTimeoutMs + 1_000)]);
    return this.get(workspaceId).catch(() => view);
  }

  /** Clears the run inside a commit. The active turn interrupts and settles its own agent. */
  private cancelRun(state: RoomState, note: string): void {
    const run = state.run;
    if (!run) return;
    if (run.active) {
      const message = state.messages.find((m) => m.id === run.active?.messageId);
      if (message && (message.status === "streaming" || message.status === "waiting_permission")) {
        message.status = "interrupted";
        message.error = note;
      }
    }
    const queued = run.queue.length;
    state.run = null;
    this.addMessage(
      state,
      { kind: "system" },
      `${note}${queued > 0 ? ` ${queued} queued turn${queued === 1 ? "" : "s"} cancelled.` : ""}`,
    );
  }

  private abortActive(rt: Runtime): void {
    const abort = rt.abortActive;
    rt.abortActive = null;
    abort?.();
  }

  // ----- dispatch loop -----------------------------------------------------------------

  private async drain(rt: Runtime): Promise<void> {
    if (rt.draining || this.disposed) return;
    rt.draining = true;
    try {
      while (!this.disposed) {
        const started = await this.withLock(rt, () => this.startNext(rt));
        if (started === "idle") break;
        if (started === "skip") continue;
        await this.execute(rt, started);
      }
    } catch (error) {
      this.log(`drain failed: ${errorText(error)}`);
    } finally {
      rt.draining = false;
    }
    // A send that arrived while this loop was finishing found it still draining.
    const run = rt.state.run;
    if (!this.disposed && run && !run.active && run.queue.length > 0) void this.drain(rt);
  }

  /** Caller holds the lock. Moves the next queued dispatch to active and persists it before sending. */
  private async startNext(rt: Runtime): Promise<Started | "idle" | "skip"> {
    const { state } = rt;
    const run = state.run;
    if (!run || run.active) return "idle";
    const dispatch = run.queue.shift();
    if (!dispatch) {
      state.run = null;
      await this.persist(rt);
      return "idle";
    }
    const participant = state.participants.find((p) => p.id === dispatch.participantId);
    if (!participant) {
      await this.persist(rt);
      return "skip";
    }
    if (participant.pendingConfig) {
      try {
        const cwd = await this.requireWorkspace(state.workspaceId);
        const resolved = resolveConfig(await this.bridge.catalog(cwd, false), participant.pendingConfig);
        await this.replaceAgent(rt, participant, participant.pendingConfig, resolved);
      } catch (error) {
        participant.pendingConfig = null;
        participant.pendingLabels = null;
        participant.error = `Settings change failed: ${errorText(error)}`;
        this.addMessage(state, { kind: "system" }, `@${participant.alias} was skipped. ${participant.error}`);
        await this.persist(rt);
        return "skip";
      }
    }
    const message = this.addMessage(state, { kind: "agent", participantId: participant.id, alias: participant.alias }, "", {
      status: "streaming",
      dispatchId: dispatch.id,
    });
    dispatch.status = "running";
    dispatch.messageId = message.id;
    run.active = dispatch;
    if (participant.agentId) {
      state.pendingAgents.push({
        agentId: participant.agentId,
        participantId: participant.id,
        alias: participant.alias,
        dispatchId: dispatch.id,
        since: this.now().toISOString(),
      });
    }
    const prompt = buildPrompt(state, participant, dispatch);
    if (!(await this.persist(rt))) {
      // Never send work whose start (and barrier) could not be recorded.
      state.pendingAgents = state.pendingAgents.filter((e) => e.dispatchId !== dispatch.id);
      message.status = "failed";
      message.error = rt.persistError;
      run.active = null;
      return "skip";
    }
    return { dispatch, participant, prompt };
  }

  private isCurrent(rt: Runtime, dispatch: Dispatch): boolean {
    return rt.state.run?.id === dispatch.runId && rt.state.run.active?.id === dispatch.id;
  }

  private messageFor(rt: Runtime, dispatch: Dispatch): Message | undefined {
    return rt.state.messages.find((m) => m.id === dispatch.messageId);
  }

  private async execute(rt: Runtime, { dispatch, participant, prompt }: Started): Promise<void> {
    const workspaceId = rt.state.workspaceId;
    const agentId = participant.agentId;
    const controller = new AbortController();
    const abort = () => controller.abort();
    const abortPromise = new Promise<"aborted">((resolve) => {
      controller.signal.addEventListener("abort", () => resolve("aborted"), { once: true });
    });
    rt.abortActive = abort;
    let markDone!: () => void;
    const done = new Promise<void>((resolve) => (markDone = resolve));
    rt.activeDone = done;
    rt.executingDispatchId = dispatch.id;
    try {
      await this.runAndSettle(rt, dispatch, participant, prompt, agentId, workspaceId, controller, abortPromise, abort);
    } finally {
      if (rt.activeDone === done) rt.activeDone = null;
      if (rt.executingDispatchId === dispatch.id) rt.executingDispatchId = null;
      markDone();
    }
  }

  private async runAndSettle(
    rt: Runtime,
    dispatch: Dispatch,
    participant: Participant,
    prompt: string,
    agentId: string | null,
    workspaceId: string,
    controller: AbortController,
    abortPromise: Promise<"aborted">,
    abort: () => void,
  ): Promise<void> {
    let handle: TurnHandle | null = null;
    /** True once the prompt may have reached the agent; from then on an unclean end must be settled. */
    let sendAttempted = false;
    let streamed = "";
    let reply: string | null = null;
    let failure: string | null = null;
    // Early returns leave only this attempt; the settling below always runs.
    const attempt = async (): Promise<void> => {
      try {
        if (!agentId) throw new RoomError("It has no dedicated agent.");
        if (!(await this.barrierClearFor(rt, dispatch))) return;
        const info = await this.bridge.getAgent(agentId);
        const problem = ownershipProblem(info, workspaceId, participant);
        if (problem) {
          await this.withLock(rt, async () => {
            participant.error = problem;
          });
          throw new RoomError(problem);
        }
        if (info?.running) throw new RoomError("Its agent is busy with a turn started outside the room. It was not interrupted.");
        if (controller.signal.aborted || !this.isCurrent(rt, dispatch)) return;

        sendAttempted = true;
        handle = await this.bridge.startTurn(
          agentId,
          prompt,
          (chunk) => {
            if (controller.signal.aborted || !this.isCurrent(rt, dispatch)) return;
            streamed = chunk.startsWith(streamed) ? chunk : streamed + chunk;
            const message = this.messageFor(rt, dispatch);
            if (message && message.status !== "interrupted") {
              message.text = streamed;
              rt.revision += 1;
            }
          },
          controller.signal,
        );
        if (controller.signal.aborted) return;

        const started = Date.now();
        let outcome: TurnOutcome | "aborted";
        for (;;) {
          outcome = await Promise.race([handle.wait(this.waitChunkMs), abortPromise]);
          if (outcome === "aborted" || !this.isCurrent(rt, dispatch)) return;
          if (outcome.status === "permission") {
            await this.withLock(rt, async () => {
              if (!this.isCurrent(rt, dispatch)) return;
              dispatch.status = "waiting_permission";
              const message = this.messageFor(rt, dispatch);
              if (message) message.status = "waiting_permission";
              await this.persist(rt);
            });
            continue;
          }
          if (outcome.status === "timeout") {
            if (Date.now() - started < this.turnTimeoutMs) continue;
            throw new RoomError(`No reply within ${formatDuration(this.turnTimeoutMs)}. The turn was interrupted.`);
          }
          break;
        }
        if (outcome.status === "error") throw new RoomError(outcome.error ?? "The provider reported an error.");
        // A finished wait only counts when this turn was observed; a last message alone could
        // belong to an earlier turn.
        if (!handle.sawActivity() && !streamed) {
          throw new RoomError("The agent reported finished, but no activity from this turn was observed. Nothing was recorded as its reply.");
        }
        reply = outcome.lastMessage ?? (streamed || null);
        if (reply === null) throw new RoomError("The turn finished without a reply.");
      } catch (error) {
        if (!controller.signal.aborted) failure = errorText(error);
      } finally {
        handle?.close();
        if (rt.abortActive === abort) rt.abortActive = null;
      }
    };
    await attempt();

    // Before another turn may start, a turn that did not end cleanly must be interrupted and
    // confirmed idle, so two room agents never work in the workspace at once. Its barrier entry
    // stays on disk until then, so a restart or plugin unload cannot lose it.
    const unclean = controller.signal.aborted || failure !== null;
    let release = !sendAttempted || !unclean;
    if (agentId && sendAttempted && unclean) {
      if (this.disposed) return;
      release = await this.settle(rt, participant, agentId);
      if (!release) {
        const note = `@${participant.alias} did not confirm that its turn stopped. Nothing else will run until it does.`;
        failure = failure ? `${failure} ${note}` : note;
        await this.withLock(rt, async () => {
          if (rt.state.run && rt.state.run.id !== dispatch.runId) {
            this.cancelRun(rt.state, note);
            await this.persist(rt);
          }
        });
      }
    }
    // From here this process no longer owns the outcome: a remaining entry blocks every send.
    if (rt.executingDispatchId === dispatch.id) rt.executingDispatchId = null;
    if (release) {
      await this.withLock(rt, async () => {
        rt.state.pendingAgents = rt.state.pendingAgents.filter((e) => e.dispatchId !== dispatch.id);
        await this.persist(rt);
      });
    }
    if (controller.signal.aborted) return;
    if (failure !== null) await this.finish(rt, dispatch, participant, streamed, failure);
    else await this.finish(rt, dispatch, participant, reply ?? "", null);
    if (!release) {
      await this.withLock(rt, async () => {
        if (!rt.state.run) return;
        this.cancelRun(rt.state, `Waiting for @${participant.alias} to stop.`);
        await this.persist(rt);
      });
    }
  }

  /** Interrupts an owned agent if it is running and waits until it reports idle. */
  private async settle(rt: Runtime, participant: Participant, agentId: string): Promise<boolean> {
    const deadline = Date.now() + this.settleTimeoutMs;
    let interrupted = false;
    for (;;) {
      let info: AgentInfo | null = null;
      try {
        info = await this.bridge.getAgent(agentId);
      } catch (error) {
        this.log(`settle ${agentId}: ${errorText(error)}`);
      }
      if (info && !info.running) return true;
      if (!info || ownershipProblem(info, rt.state.workspaceId, participant) !== null) {
        // Not ours any more, or unreadable: the room cannot interrupt it and cannot prove it idle.
        if (info === null && Date.now() < deadline) {
          await delay(this.settlePollMs);
          continue;
        }
        return info === null ? false : !info.running;
      }
      if (!interrupted) {
        interrupted = true;
        try {
          await this.bridge.interrupt(agentId);
        } catch (error) {
          this.log(`interrupt ${agentId}: ${errorText(error)}`);
        }
        continue;
      }
      if (Date.now() >= deadline) return false;
      await delay(this.settlePollMs);
    }
  }

  /** Barrier entries not owned by the turn this process is currently running or settling. */
  private barrierEntries(rt: Runtime, ownDispatchId: string | null) {
    return rt.state.pendingAgents.filter((e) => e.dispatchId !== ownDispatchId && e.dispatchId !== rt.executingDispatchId);
  }

  /**
   * Caller holds the lock. Clears entries whose agent is confirmed idle, gone or archived and
   * returns the aliases that may still be running. An unreadable agent stays blocked.
   */
  private async checkBarrier(rt: Runtime, ownDispatchId: string | null): Promise<string[]> {
    const waiting: string[] = [];
    const cleared = new Set<string>();
    for (const entry of this.barrierEntries(rt, ownDispatchId)) {
      let info: AgentInfo | null;
      try {
        info = await this.bridge.getAgent(entry.agentId);
      } catch {
        waiting.push(entry.alias);
        continue;
      }
      if (!info || info.archived || !info.running) cleared.add(entry.dispatchId);
      else waiting.push(entry.alias);
    }
    if (cleared.size > 0) {
      rt.state.pendingAgents = rt.state.pendingAgents.filter((e) => !cleared.has(e.dispatchId));
      await this.persist(rt);
    }
    return waiting;
  }

  /** Blocks a dispatch while any other room-owned agent may still be running. */
  private async barrierClearFor(rt: Runtime, dispatch: Dispatch): Promise<boolean> {
    return this.withLock(rt, async () => {
      const waiting = await this.checkBarrier(rt, dispatch.id);
      if (waiting.length === 0) return true;
      if (this.isCurrent(rt, dispatch)) {
        this.cancelRun(
          rt.state,
          `${waiting.map((a) => `@${a}`).join(", ")} may still be running an earlier turn. Nothing was sent; try again when it is idle.`,
        );
        await this.persist(rt);
      }
      return false;
    });
  }

  /** Records the outcome of the active dispatch unless it was stopped or superseded. */
  private async finish(rt: Runtime, dispatch: Dispatch, participant: Participant, text: string, error: string | null): Promise<void> {
    await this.withLock(rt, async () => {
      if (!this.isCurrent(rt, dispatch)) return;
      const { state } = rt;
      const run = state.run!;
      const message = this.messageFor(rt, dispatch);
      run.active = null;
      if (!message || message.status === "complete") {
        await this.persist(rt);
        return;
      }
      message.text = text;
      if (error) {
        message.status = "failed";
        message.error = error;
        await this.persist(rt);
        return;
      }
      message.status = "complete";
      message.error = null;
      participant.deliveredSeq = Math.max(participant.deliveredSeq, dispatch.contextUpTo);
      participant.rosterSeen = state.rosterVersion;
      this.queueFollowups(state, run, participant, message);
      await this.persist(rt);
    });
  }

  private queueFollowups(state: RoomState, run: Run, author: Participant, message: Message): void {
    const mentions = parseMentions(message.text).filter((alias) => alias !== author.alias);
    if (mentions.length === 0) return;
    const others = state.participants.filter((p) => p.id !== author.id);
    const recipients = mentions.includes("all")
      ? others
      : mentions.flatMap((alias) => others.filter((p) => p.alias === alias));
    const unknown = mentions.filter((m) => m !== "all" && !others.some((p) => p.alias === m));
    message.targets = recipients.map((p) => p.alias);
    const notes: string[] = [];
    if (unknown.length > 0) notes.push(`Ignored unknown mention ${unknown.map((u) => `@${u}`).join(", ")}.`);
    if (!run.autoFollowup) {
      if (recipients.length > 0) notes.push(`Auto follow-up is off, so ${recipients.map((p) => `@${p.alias}`).join(", ")} was not asked to reply.`);
    } else {
      const overBudget: string[] = [];
      for (const recipient of recipients) {
        if (recipient.error) {
          notes.push(`@${recipient.alias} needs recovery and was not asked to reply.`);
          continue;
        }
        const queued = run.queue.find((d) => d.participantId === recipient.id);
        if (queued) {
          // Already waiting: give it this handoff too, without a second turn or budget use.
          queued.contextUpTo = Math.max(queued.contextUpTo, message.seq);
          queued.fromAlias ??= author.alias;
          continue;
        }
        if (run.turnsUsed >= run.maxTurns) {
          overBudget.push(`@${recipient.alias}`);
          continue;
        }
        run.turnsUsed += 1;
        run.queue.push({
          id: randomUUID(),
          runId: run.id,
          participantId: recipient.id,
          reason: "mention",
          fromAlias: author.alias,
          status: "queued",
          messageId: null,
          contextUpTo: message.seq,
        });
      }
      if (overBudget.length > 0) {
        notes.push(`Follow-up limit reached (${run.turnsUsed}/${run.maxTurns}). Not sent to ${overBudget.join(", ")}.`);
      }
    }
    if (notes.length > 0) this.addMessage(state, { kind: "system" }, notes.join(" "));
  }

  async dispose(): Promise<void> {
    this.disposed = true;
    for (const pending of this.rooms.values()) {
      const rt = await pending.catch(() => null);
      if (rt) this.abortActive(rt);
    }
  }
}
