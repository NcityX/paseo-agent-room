import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  CreateRoomFlow,
  OPEN_ATTEMPTS,
  isAbsolutePath,
  projectChoices,
  resolveWorkspaceDirectory,
  validateDraft,
  type CreateRoomDeps,
  type CreateRoomDraft,
  type CreateWorkspaceInput,
  type ProjectChoice,
} from "../client/create-room";

const projects: ProjectChoice[] = [{ projectId: "p1", name: "Alpha", rootPath: "/repo/alpha" }];

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

type Overrides = Partial<Pick<CreateRoomDeps, "createWorkspace" | "prepareAutoFolder" | "resolveWorkspaceDirectory">> & { openFailures?: number };

function harness(options: Overrides = {}) {
  const creates: CreateWorkspaceInput[] = [];
  const prepared: string[] = [];
  const resolved: string[] = [];
  const opens: string[] = [];
  let openFailures = options.openFailures ?? 0;
  let keys = 0;
  const deps: CreateRoomDeps = {
    prepareAutoFolder: (key) => {
      prepared.push(key);
      return options.prepareAutoFolder ? options.prepareAutoFolder(key) : Promise.resolve(`/state/workspaces/room-${key}`);
    },
    resolveWorkspaceDirectory: (workspaceId) => {
      resolved.push(workspaceId);
      return options.resolveWorkspaceDirectory ? options.resolveWorkspaceDirectory(workspaceId) : Promise.resolve("/repo/alpha/.worktrees/feature");
    },
    createWorkspace: (input) => {
      creates.push(input);
      return options.createWorkspace ? options.createWorkspace(input) : Promise.resolve({ id: "ws-new", directory: input.source.path });
    },
    openRoom: (workspaceId) => {
      opens.push(workspaceId);
      if (openFailures > 0) {
        openFailures -= 1;
        throw new Error("Plugin panel context is unavailable");
      }
    },
    sleep: () => Promise.resolve(),
    newKey: () => `key-${++keys}`,
  };
  const flow = new CreateRoomFlow("host-a", deps);
  return { flow, creates, prepared, resolved, opens };
}

const autoDraft: CreateRoomDraft = { title: " Design review ", folder: { kind: "auto" } };
const contextDraft: CreateRoomDraft = { title: "Here", folder: { kind: "workspace", workspaceId: "ws-ctx" } };
const projectDraft: CreateRoomDraft = { title: "Design review", folder: { kind: "project", projectId: "p1" } };

describe("new room validation", () => {
  it("accepts POSIX, Windows drive and UNC absolute paths only", () => {
    assert.ok(isAbsolutePath("/path/to/project"));
    assert.ok(isAbsolutePath("C:\\code\\app"));
    assert.ok(isAbsolutePath("\\\\server\\share"));
    assert.ok(!isAbsolutePath("~/project"));
    assert.ok(!isAbsolutePath("project"));
  });

  it("needs only a room name for the default folder", () => {
    const ok = validateDraft(autoDraft, []);
    assert.deepEqual(ok.ok && ok.request, { title: "Design review", folder: { kind: "auto" } });
    const blank = validateDraft({ title: "  ", folder: { kind: "auto" } }, []);
    assert.deepEqual(blank.ok ? null : blank.errors, { title: "Enter a room name." });
  });

  it("checks custom folders against the live project list and absolute paths", () => {
    const fromProject = validateDraft(projectDraft, projects);
    assert.deepEqual(fromProject.ok && fromProject.request.folder, { kind: "directory", path: "/repo/alpha", projectId: "p1" });
    assert.equal(validateDraft({ title: "x", folder: { kind: "project", projectId: "gone" } }, projects).ok, false);
    assert.equal(validateDraft({ title: "x", folder: { kind: "path", path: "repo" } }, projects).ok, false);
    const fromPath = validateDraft({ title: "x", folder: { kind: "path", path: " /srv/rooms/room " } }, projects);
    assert.deepEqual(fromPath.ok && fromPath.request.folder, { kind: "directory", path: "/srv/rooms/room" });
  });

  it("lists each configured project once, by display name", () => {
    const choices = projectChoices([
      { projectId: "b", projectDisplayName: "beta", projectRootPath: "/b" },
      { projectId: "a", projectDisplayName: "alpha", projectCustomName: "Zed", projectRootPath: "/a" },
      { projectId: "b", projectDisplayName: "beta", projectRootPath: "/b" },
    ]);
    assert.deepEqual(choices.map((c) => c.name), ["beta", "Zed"]);
  });
});

describe("workspace context", () => {
  const api = (snapshot: { workspaceDirectory?: string | null; archivingAt?: string | null; projectRootPath?: string } | null) => ({
    workspaces: { ref: (id: string) => ({ refresh: async () => (id === "ws-ctx" ? snapshot : null) }) },
  });

  it("uses the refreshed workspace directory, a worktree path rather than its project root", async () => {
    const dir = await resolveWorkspaceDirectory(
      api({ workspaceDirectory: "/repo/alpha/.worktrees/feature", projectRootPath: "/repo/alpha" }),
      "ws-ctx",
      "Mac",
    );
    assert.equal(dir, "/repo/alpha/.worktrees/feature");
  });

  it("keeps the daemon's directory exactly, including a trailing space", async () => {
    const dir = await resolveWorkspaceDirectory(api({ workspaceDirectory: "/srv/project-space " }), "ws-ctx", "Mac");
    assert.equal(dir, "/srv/project-space ");
  });

  it("fails visibly for a missing, archiving or folderless workspace", async () => {
    await assert.rejects(resolveWorkspaceDirectory(api(null), "ws-ctx", "Mac"), /no longer available on Mac/);
    await assert.rejects(resolveWorkspaceDirectory(api({ workspaceDirectory: "/x", archivingAt: "now" }), "ws-ctx", "Mac"), /archived/);
    await assert.rejects(resolveWorkspaceDirectory(api({ workspaceDirectory: "" }), "ws-ctx", "Mac"), /no available folder/);
    await assert.rejects(resolveWorkspaceDirectory(api({ workspaceDirectory: "  " }), "ws-ctx", "Mac"), /no available folder/);
  });
});

describe("new room flow", () => {
  it("touches nothing before an explicit valid submit", async () => {
    const h = harness();
    await h.flow.submit({ title: "", folder: { kind: "auto" } }, []);
    assert.deepEqual([h.prepared.length, h.creates.length], [0, 0]);
    assert.equal(h.flow.state.phase, "editing");
  });

  it("prepares a private folder from the request key and creates the workspace there", async () => {
    const h = harness();
    await h.flow.submit(autoDraft, []);
    assert.deepEqual(h.prepared, ["key-1"]);
    assert.deepEqual(h.creates, [
      { title: "Design review", source: { kind: "directory", path: "/state/workspaces/room-key-1" }, idempotencyKey: "key-1" },
    ]);
    assert.deepEqual(h.opens, ["ws-new"]);
    const state = h.flow.state;
    assert.deepEqual(state.phase === "opened" && state.created, {
      hostId: "host-a",
      workspaceId: "ws-new",
      title: "Design review",
      path: "/state/workspaces/room-key-1",
      folderSource: "auto",
    });
  });

  it("records the directory the daemon reports for the created workspace", async () => {
    const h = harness({ createWorkspace: async () => ({ id: "ws-9", directory: "/private/state/room-key-1" }) });
    await h.flow.submit(autoDraft, []);
    const state = h.flow.state;
    assert.equal(state.phase === "opened" && state.created.path, "/private/state/room-key-1");
  });

  it("reuses the key and folder after a preparation or create failure of the same request", async () => {
    let failPrepare = true;
    let failCreate = true;
    const h = harness({
      prepareAutoFolder: async (key) => {
        if (failPrepare) throw new Error("permission denied");
        return `/state/workspaces/room-${key}`;
      },
      createWorkspace: async (input) => {
        if (failCreate) throw new Error("daemon offline");
        return { id: "ws-2", directory: input.source.path };
      },
    });
    await h.flow.submit(autoDraft, []);
    assert.deepEqual(h.flow.state, { phase: "create_failed", stage: "folder", error: "permission denied" });
    assert.equal(h.creates.length, 0);
    failPrepare = false;
    await h.flow.submit(autoDraft, []);
    assert.deepEqual(h.flow.state, { phase: "create_failed", stage: "workspace", error: "daemon offline" });
    failCreate = false;
    await h.flow.submit(autoDraft, []);
    assert.deepEqual(h.prepared, ["key-1", "key-1", "key-1"]);
    assert.deepEqual(h.creates.map((c) => [c.idempotencyKey, c.source.path]), [
      ["key-1", "/state/workspaces/room-key-1"],
      ["key-1", "/state/workspaces/room-key-1"],
    ]);
    assert.equal(h.flow.state.phase, "opened");
  });

  it("uses a new key when the request changes after a failure", async () => {
    let fail = true;
    const h = harness({
      createWorkspace: async (input) => {
        if (fail) throw new Error("daemon offline");
        return { id: "ws-3", directory: input.source.path };
      },
    });
    await h.flow.submit(autoDraft, []);
    fail = false;
    await h.flow.submit({ ...autoDraft, title: "Other" }, []);
    assert.deepEqual(h.prepared, ["key-1", "key-2"]);
  });

  it("creates in the exact refreshed directory of the workspace context", async () => {
    const h = harness();
    await h.flow.submit(contextDraft, []);
    assert.deepEqual(h.resolved, ["ws-ctx"]);
    assert.equal(h.prepared.length, 0);
    assert.deepEqual(h.creates[0]!.source, { kind: "directory", path: "/repo/alpha/.worktrees/feature" });
    const state = h.flow.state;
    assert.equal(state.phase === "opened" && state.created.folderSource, "workspace");
  });

  it("does not fall back to another folder when the workspace context fails", async () => {
    const h = harness({ resolveWorkspaceDirectory: async () => Promise.reject(new Error("The workspace is no longer available on Mac.")) });
    await h.flow.submit(contextDraft, []);
    assert.deepEqual(h.flow.state, { phase: "create_failed", stage: "folder", error: "The workspace is no longer available on Mac." });
    assert.deepEqual([h.prepared.length, h.creates.length], [0, 0]);
  });

  it("uses an explicit custom folder as given", async () => {
    const h = harness();
    await h.flow.submit(projectDraft, projects);
    assert.deepEqual([h.prepared.length, h.resolved.length], [0, 0]);
    assert.deepEqual(h.creates[0]!.source, { kind: "directory", path: "/repo/alpha", projectId: "p1" });
  });

  it("ignores duplicate submits while preparing or creating", async () => {
    const pending = deferred<{ id: string; directory: string | null }>();
    const h = harness({ createWorkspace: () => pending.promise });
    const first = h.flow.submit(autoDraft, []);
    await h.flow.submit(autoDraft, []);
    await new Promise((resolve) => setImmediate(resolve));
    await h.flow.submit(autoDraft, []);
    assert.deepEqual([h.prepared.length, h.creates.length], [1, 1]);
    pending.resolve({ id: "ws-1", directory: null });
    await first;
    await h.flow.submit(autoDraft, []);
    assert.equal(h.creates.length, 1, "a created room is never created again");
  });

  it("retries opening while the app learns the workspace", async () => {
    const h = harness({ openFailures: 3 });
    await h.flow.submit(autoDraft, []);
    assert.equal(h.opens.length, 4);
    assert.equal(h.flow.state.phase, "opened");
  });

  it("offers reopening the same workspace when opening fails, without creating another", async () => {
    const h = harness({ openFailures: OPEN_ATTEMPTS });
    await h.flow.submit(autoDraft, []);
    const state = h.flow.state;
    assert.equal(state.phase, "open_failed");
    assert.equal(state.phase === "open_failed" && state.created.workspaceId, "ws-new");
    await h.flow.submit(autoDraft, []);
    await h.flow.reopen();
    assert.deepEqual([h.prepared.length, h.creates.length], [1, 1]);
    assert.equal(h.opens.at(-1), "ws-new");
    assert.equal(h.flow.state.phase, "opened");
  });

  it("drops late results after the form is disposed, such as a host change", async () => {
    const folder = deferred<string>();
    const h = harness({ prepareAutoFolder: () => folder.promise });
    const run = h.flow.submit(autoDraft, []);
    h.flow.dispose();
    folder.resolve("/state/workspaces/late");
    await run;
    assert.deepEqual([h.creates.length, h.opens.length], [0, 0]);
  });
});
