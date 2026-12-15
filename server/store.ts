import { createHash, randomUUID } from "node:crypto";
import { mkdir, open, readdir, readFile, rename, rm } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import { STATE_VERSION, emptyRoom, type RoomState } from "./model";

export function defaultStateRoot(env: NodeJS.ProcessEnv = process.env): string {
  return env.AGENT_ROOM_STATE_DIR || join(homedir(), ".local", "state", "paseo-agent-room");
}

export interface LoadResult {
  state: RoomState;
  /** Set when an unreadable file was moved aside and a fresh room started. */
  warning: string | null;
}

/** Plugin-private room state: one JSON file per workspace, replaced atomically. */
export class RoomStore {
  constructor(readonly root: string = defaultStateRoot()) {}

  private fileFor(workspaceId: string): string {
    const digest = createHash("sha256").update(workspaceId).digest("hex").slice(0, 32);
    return join(this.root, "rooms", `${digest}.json`);
  }

  async load(workspaceId: string): Promise<LoadResult> {
    const file = this.fileFor(workspaceId);
    let raw: string;
    try {
      raw = await readFile(file, "utf8");
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") {
        return { state: emptyRoom(workspaceId), warning: null };
      }
      throw error;
    }
    try {
      const parsed = JSON.parse(raw) as RoomState;
      if (parsed.version !== STATE_VERSION || parsed.workspaceId !== workspaceId) {
        throw new Error(`unexpected version or workspace in ${file}`);
      }
      return { state: parsed, warning: null };
    } catch (error) {
      const aside = `${file}.unreadable-${Date.now()}`;
      await rename(file, aside);
      return {
        state: emptyRoom(workspaceId),
        warning: `Saved room state was unreadable (${(error as Error).message}); it was kept at ${aside} and a new room started.`,
      };
    }
  }

  async save(state: RoomState): Promise<void> {
    const file = this.fileFor(state.workspaceId);
    await mkdir(join(this.root, "rooms"), { recursive: true, mode: 0o700 });
    const temp = `${file}.${process.pid}.${randomUUID()}.tmp`;
    const handle = await open(temp, "w", 0o600);
    try {
      await handle.writeFile(JSON.stringify(state));
      await handle.sync();
    } finally {
      await handle.close();
    }
    try {
      await rename(temp, file);
    } catch (error) {
      await rm(temp, { force: true });
      throw error;
    }
  }

  /** Workspace IDs of every saved room. */
  async workspaceIds(): Promise<string[]> {
    let names: string[];
    try {
      names = await readdir(join(this.root, "rooms"));
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return [];
      throw error;
    }
    const ids: string[] = [];
    for (const name of names) {
      if (!name.endsWith(".json")) continue;
      try {
        const parsed = JSON.parse(await readFile(join(this.root, "rooms", name), "utf8")) as RoomState;
        if (typeof parsed.workspaceId === "string") ids.push(parsed.workspaceId);
      } catch {
        // load() reports unreadable files when that workspace is opened.
      }
    }
    return ids;
  }
}
