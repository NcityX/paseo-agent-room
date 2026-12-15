// State for the New Agent Room screen. No React or React Native imports so it runs under node tests.

export const ROOM_PANEL_ID = "room";
export const NEW_ROOM_SCREEN_ID = "new-room";
export const MAX_TITLE_LENGTH = 120;

export type ProjectChoice = {
  projectId: string;
  name: string;
  rootPath: string;
};

/**
 * What the form targets. `auto` (sidebar and global command) gets a new private folder on Create;
 * `workspace` (the workspace command) uses that workspace's folder as the host reports it on Create.
 */
export type FolderDraft =
  | { kind: "auto" }
  | { kind: "workspace"; workspaceId: string }
  | { kind: "project"; projectId: string }
  | { kind: "path"; path: string };

export type CreateRoomDraft = {
  title: string;
  folder: FolderDraft;
};

export type FieldErrors = { title?: string; folder?: string };

export type FolderPlan =
  | { kind: "auto" }
  | { kind: "workspace"; workspaceId: string }
  | { kind: "directory"; path: string; projectId?: string };

export type FolderSource = "auto" | "workspace" | "custom";

export type CreateRoomRequest = {
  title: string;
  folder: FolderPlan;
};

export type CreateWorkspaceInput = {
  title: string;
  source: { kind: "directory"; path: string; projectId?: string };
  idempotencyKey: string;
};

export type CreatedRoom = {
  hostId: string;
  workspaceId: string;
  title: string;
  /** The created workspace's directory as the daemon reported it, else the requested path. */
  path: string;
  folderSource: FolderSource;
};

export type CreateRoomState =
  | { phase: "editing"; errors: FieldErrors }
  | { phase: "preparing"; folderSource: FolderSource }
  | { phase: "creating"; path: string }
  | { phase: "create_failed"; stage: "folder" | "workspace"; error: string }
  | { phase: "opening"; created: CreatedRoom }
  | { phase: "opened"; created: CreatedRoom }
  | { phase: "open_failed"; created: CreatedRoom; error: string };

export interface CreateRoomDeps {
  /** Daemon-side: returns the private folder derived from this request key, creating it if needed. */
  prepareAutoFolder(key: string): Promise<string>;
  /** Re-reads the workspace on the selected host and returns its current directory. Throws when unavailable. */
  resolveWorkspaceDirectory(workspaceId: string): Promise<string>;
  /** Creates a local (directory) workspace with no agent, terminal or prompt. */
  createWorkspace(input: CreateWorkspaceInput): Promise<{ id: string; directory: string | null }>;
  /** Opens the Agent Room panel in that workspace. Throws while the workspace is not yet known to the app. */
  openRoom(workspaceId: string): void;
  sleep(ms: number): Promise<void>;
  newKey(): string;
}

export const OPEN_ATTEMPTS = 20;
export const OPEN_RETRY_MS = 300;

/** POSIX absolute paths, Windows drive paths and UNC paths. The selected host resolves the path. */
export function isAbsolutePath(path: string): boolean {
  return path.startsWith("/") || /^[A-Za-z]:[\\/]/.test(path) || path.startsWith("\\\\");
}

export function projectChoices(
  projects: readonly { projectId: string; projectDisplayName: string; projectCustomName?: string | null; projectRootPath: string }[],
): ProjectChoice[] {
  const seen = new Set<string>();
  const choices: ProjectChoice[] = [];
  for (const project of projects) {
    if (seen.has(project.projectId) || !project.projectRootPath) continue;
    seen.add(project.projectId);
    choices.push({
      projectId: project.projectId,
      name: project.projectCustomName?.trim() || project.projectDisplayName,
      rootPath: project.projectRootPath,
    });
  }
  return choices.sort((a, b) => a.name.localeCompare(b.name));
}

type RefreshableWorkspaces = {
  workspaces: {
    ref(workspaceId: string): {
      refresh(): Promise<{ workspaceDirectory?: string | null; archivingAt?: string | null } | null>;
    };
  };
};

/** The workspace's own directory (a worktree's path, not its project root), read fresh from the host. */
export async function resolveWorkspaceDirectory(api: RefreshableWorkspaces, workspaceId: string, hostLabel: string): Promise<string> {
  const workspace = await api.workspaces.ref(workspaceId).refresh();
  if (!workspace) throw new Error(`The workspace is no longer available on ${hostLabel}.`);
  if (workspace.archivingAt) throw new Error("The workspace is being archived.");
  // Kept byte for byte: trimming could retarget a folder whose name ends in a space.
  const directory = workspace.workspaceDirectory;
  if (!directory || !directory.trim() || !isAbsolutePath(directory)) throw new Error("The workspace has no available folder.");
  return directory;
}

export function folderSourceOf(plan: FolderPlan): FolderSource {
  return plan.kind === "directory" ? "custom" : plan.kind;
}

export function validateDraft(
  draft: CreateRoomDraft,
  projects: readonly ProjectChoice[],
): { ok: true; request: CreateRoomRequest } | { ok: false; errors: FieldErrors } {
  const errors: FieldErrors = {};
  const title = draft.title.trim();
  if (!title) errors.title = "Enter a room name.";
  else if (title.length > MAX_TITLE_LENGTH) errors.title = `Use at most ${MAX_TITLE_LENGTH} characters.`;

  let folder: FolderPlan | null = null;
  const choice = draft.folder;
  if (choice.kind === "auto") {
    folder = { kind: "auto" };
  } else if (choice.kind === "workspace") {
    if (!choice.workspaceId.trim()) errors.folder = "The workspace is missing. Open this screen from the workspace again.";
    else folder = { kind: "workspace", workspaceId: choice.workspaceId };
  } else if (choice.kind === "project") {
    const project = projects.find((p) => p.projectId === choice.projectId);
    if (!project) errors.folder = "That project is no longer available. Choose another.";
    else folder = { kind: "directory", path: project.rootPath, projectId: project.projectId };
  } else {
    const path = choice.path.trim();
    if (!path) errors.folder = "Enter a folder path.";
    else if (!isAbsolutePath(path)) errors.folder = "Enter an absolute path, such as /path/to/project.";
    else folder = { kind: "directory", path };
  }

  if (errors.title || errors.folder || !folder) return { ok: false, errors };
  return { ok: true, request: { title, folder } };
}

function sameRequest(a: CreateRoomRequest, b: CreateRoomRequest): boolean {
  return a.title === b.title && JSON.stringify(a.folder) === JSON.stringify(b.folder);
}

function message(error: unknown): string {
  if (error instanceof Error) return error.message;
  return String(error);
}

/**
 * One flow per selected host and entry context. Folders and workspaces are touched only from
 * submit(); a created workspace is never created again, only reopened. dispose() drops results
 * of calls still in flight.
 */
export class CreateRoomFlow {
  private current: CreateRoomState = { phase: "editing", errors: {} };
  private listeners = new Set<() => void>();
  private disposed = false;
  private busy = false;
  // Kept after a failure so an identical retry reuses the key: the same automatic folder and a
  // create request the daemon can dedupe.
  private pending: { key: string; request: CreateRoomRequest } | null = null;

  constructor(
    readonly hostId: string,
    private readonly deps: CreateRoomDeps,
  ) {}

  get state(): CreateRoomState {
    return this.current;
  }

  subscribe(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  /** Mounting the form (again) re-enables results; React may unmount and remount in development. */
  activate(): void {
    this.disposed = false;
  }

  /** The form is gone: results of calls still in flight are dropped and no panel opens. */
  dispose(): void {
    this.disposed = true;
  }

  private set(state: CreateRoomState): void {
    if (this.disposed) return;
    this.current = state;
    for (const listener of this.listeners) listener();
  }

  /** Clears field errors after an edit. Never discards a created workspace. */
  edited(): void {
    if (this.current.phase === "editing" && (this.current.errors.title || this.current.errors.folder)) {
      this.set({ phase: "editing", errors: {} });
    }
  }

  async submit(draft: CreateRoomDraft, projects: readonly ProjectChoice[]): Promise<void> {
    if (this.disposed || this.busy) return;
    const phase = this.current.phase;
    if (phase !== "editing" && phase !== "create_failed") return;
    const result = validateDraft(draft, projects);
    if (!result.ok) {
      this.set({ phase: "editing", errors: result.errors });
      return;
    }
    const request = result.request;
    if (!this.pending || !sameRequest(this.pending.request, request)) {
      this.pending = { key: this.deps.newKey(), request };
    }
    const key = this.pending.key;
    const folderSource = folderSourceOf(request.folder);
    this.busy = true;

    let source: CreateWorkspaceInput["source"];
    try {
      source = await this.resolveSource(request.folder, key, folderSource);
    } catch (error) {
      this.busy = false;
      this.set({ phase: "create_failed", stage: "folder", error: message(error) });
      return;
    }
    if (this.disposed) return;

    this.set({ phase: "creating", path: source.path });
    let workspace: { id: string; directory: string | null };
    try {
      workspace = await this.deps.createWorkspace({ title: request.title, source, idempotencyKey: key });
    } catch (error) {
      this.busy = false;
      this.set({ phase: "create_failed", stage: "workspace", error: message(error) });
      return;
    }
    this.pending = null;
    if (this.disposed) return;
    const created: CreatedRoom = {
      hostId: this.hostId,
      workspaceId: workspace.id,
      title: request.title,
      path: workspace.directory || source.path,
      folderSource,
    };
    await this.open(created);
    this.busy = false;
  }

  private async resolveSource(plan: FolderPlan, key: string, folderSource: FolderSource): Promise<CreateWorkspaceInput["source"]> {
    if (plan.kind === "directory") {
      return plan.projectId ? { kind: "directory", path: plan.path, projectId: plan.projectId } : { kind: "directory", path: plan.path };
    }
    this.set({ phase: "preparing", folderSource });
    const path =
      plan.kind === "auto"
        ? await this.deps.prepareAutoFolder(key)
        : await this.deps.resolveWorkspaceDirectory(plan.workspaceId);
    if (!isAbsolutePath(path)) throw new Error(`The host returned a folder that is not an absolute path: ${path}`);
    return { kind: "directory", path };
  }

  /** Opens the room of the workspace this flow already created. Never creates another. */
  async reopen(): Promise<void> {
    if (this.disposed || this.busy) return;
    const state = this.current;
    if (state.phase !== "open_failed" && state.phase !== "opened") return;
    this.busy = true;
    await this.open(state.created);
    this.busy = false;
  }

  /** Starts a new form after a created room. Explicit user action only. */
  startOver(): void {
    if (this.busy) return;
    this.pending = null;
    this.set({ phase: "editing", errors: {} });
  }

  private async open(created: CreatedRoom): Promise<void> {
    this.set({ phase: "opening", created });
    let lastError: unknown = null;
    for (let attempt = 0; attempt < OPEN_ATTEMPTS; attempt += 1) {
      if (this.disposed) return;
      try {
        this.deps.openRoom(created.workspaceId);
        this.set({ phase: "opened", created });
        return;
      } catch (error) {
        lastError = error;
      }
      await this.deps.sleep(OPEN_RETRY_MS);
    }
    this.set({ phase: "open_failed", created, error: message(lastError) });
  }
}

export function newIdempotencyKey(): string {
  return `agent-room-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
}
