import assert from "node:assert/strict";
import { mkdtemp, mkdir, readFile, rm, stat, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, describe, it } from "node:test";
import { WORKSPACE_DIR_ENV, folderName, prepareRoomFolder, workspacesRoot } from "../server/create-room";

let scratch = "";
before(async () => {
  scratch = await mkdtemp(join(tmpdir(), "agent-room-folders-"));
});
after(() => rm(scratch, { recursive: true, force: true }));

describe("automatic room folders", () => {
  it("defaults under the home data directory, separate from transcript state", () => {
    assert.equal(workspacesRoot({}, "/home/u"), "/home/u/.local/share/paseo-agent-room/workspaces");
    assert.equal(workspacesRoot({ [WORKSPACE_DIR_ENV]: "/data/rooms" }, "/home/u"), "/data/rooms");
    assert.equal(workspacesRoot({ [WORKSPACE_DIR_ENV]: "   " }, "/home/u"), "/home/u/.local/share/paseo-agent-room/workspaces");
    assert.throws(() => workspacesRoot({ [WORKSPACE_DIR_ENV]: "rooms" }, "/home/u"), /absolute/);
  });

  it("uses a configured root verbatim, including surrounding spaces", () => {
    assert.equal(workspacesRoot({ [WORKSPACE_DIR_ENV]: "/data/rooms " }, "/home/u"), "/data/rooms ");
    assert.throws(() => workspacesRoot({ [WORKSPACE_DIR_ENV]: " /data/rooms" }, "/home/u"), /absolute/);
  });

  it("derives the folder from a hash of the key, not the raw key", () => {
    assert.match(folderName("agent-room-abc-123"), /^room-[0-9a-f]{24}$/);
    assert.equal(folderName("agent-room-abc-123"), folderName("agent-room-abc-123"));
    assert.notEqual(folderName("agent-room-abc-123"), folderName("agent-room-abc-124"));
  });

  it("creates private folders and returns the same one for the same key", async () => {
    const root = join(scratch, "new-root");
    const first = await prepareRoomFolder("agent-room-key-0001", root);
    assert.equal(first, join(root, folderName("agent-room-key-0001")));
    assert.equal((await stat(first)).mode & 0o777, 0o700);
    assert.equal((await stat(root)).mode & 0o777, 0o700);
    await writeFile(join(first, "notes.txt"), "keep");
    assert.equal(await prepareRoomFolder("agent-room-key-0001", root), first);
    assert.equal(await readFile(join(first, "notes.txt"), "utf8"), "keep");
    assert.notEqual(await prepareRoomFolder("agent-room-key-0002", root), first);
  });

  it("rejects invalid keys and unsafe existing entries", async () => {
    const root = join(scratch, "unsafe");
    await mkdir(root, { recursive: true });
    await assert.rejects(prepareRoomFolder("../../etc", root), /Invalid/);
    await writeFile(join(root, folderName("agent-room-file-0001")), "x");
    await assert.rejects(prepareRoomFolder("agent-room-file-0001", root), /not a plain directory/);
    await symlink(scratch, join(root, folderName("agent-room-link-0001")));
    await assert.rejects(prepareRoomFolder("agent-room-link-0001", root), /not a plain directory/);
    const fileRoot = join(scratch, "file-root");
    await writeFile(fileRoot, "x");
    await assert.rejects(prepareRoomFolder("agent-room-key-0003", fileRoot));
  });
});
