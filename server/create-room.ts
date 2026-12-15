import { createHash } from "node:crypto";
import { constants } from "node:fs";
import { access, lstat, mkdir, stat } from "node:fs/promises";
import { homedir } from "node:os";
import { isAbsolute, join } from "node:path";
import { CREATE_KEY_PATTERN } from "../shared/create-room";

export const WORKSPACE_DIR_ENV = "AGENT_ROOM_WORKSPACE_DIR";

/** Parent of the automatic room folders. Separate from the transcript state directory. */
export function workspacesRoot(env: NodeJS.ProcessEnv = process.env, home: string = homedir()): string {
  // A blank value means unset; any other value is used verbatim.
  const configured = env[WORKSPACE_DIR_ENV];
  if (configured !== undefined && configured.trim()) {
    if (!isAbsolute(configured)) throw new Error(`${WORKSPACE_DIR_ENV} must be an absolute path.`);
    return configured;
  }
  return join(home, ".local", "share", "paseo-agent-room", "workspaces");
}

export function folderName(key: string): string {
  return `room-${createHash("sha256").update(key).digest("hex").slice(0, 24)}`;
}

/**
 * Returns the folder for one create request, creating it (mode 0700) on first use. The same key
 * always maps to the same folder, so a retried request reuses it; existing contents are kept.
 */
export async function prepareRoomFolder(key: string, root: string = workspacesRoot()): Promise<string> {
  if (!CREATE_KEY_PATTERN.test(key)) throw new Error("Invalid create request key.");
  await mkdir(root, { recursive: true, mode: 0o700 });
  if (!(await stat(root)).isDirectory()) throw new Error(`Room folder parent is not a directory: ${root}`);

  const path = join(root, folderName(key));
  try {
    await mkdir(path, { mode: 0o700 });
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
  }
  const info = await lstat(path);
  if (info.isSymbolicLink() || !info.isDirectory()) throw new Error(`Room folder is not a plain directory: ${path}`);
  try {
    await access(path, constants.R_OK | constants.W_OK | constants.X_OK);
  } catch {
    throw new Error(`Room folder is not readable and writable: ${path}`);
  }
  return path;
}
