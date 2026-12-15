import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type { PaseoApi } from "@getpaseo/client";
import { PaseoBridge } from "../server/paseo-bridge";

function apiWithRefresh(refresh: () => Promise<unknown>): PaseoApi {
  return { agents: { ref: () => ({ refresh }) } } as unknown as PaseoApi;
}

describe("PaseoBridge.getAgent", () => {
  it("propagates a rejected refresh instead of reporting the agent gone", async () => {
    const bridge = new PaseoBridge(apiWithRefresh(() => Promise.reject(new Error("daemon RPC timed out"))));
    await assert.rejects(bridge.getAgent("agent-1"), /daemon RPC timed out/);
  });

  it("returns null only when Paseo answers without an agent", async () => {
    assert.equal(await new PaseoBridge(apiWithRefresh(async () => null)).getAgent("agent-1"), null);
    assert.equal(await new PaseoBridge(apiWithRefresh(async () => ({ agent: null }))).getAgent("agent-1"), null);
  });

  it("maps a resolved agent snapshot", async () => {
    const agent = { id: "agent-1", workspaceId: "ws-1", archivedAt: null, status: "idle", activeTurn: null, labels: { a: "b" }, model: "m" };
    const info = await new PaseoBridge(apiWithRefresh(async () => ({ agent }))).getAgent("agent-1");
    assert.deepEqual(info, { id: "agent-1", workspaceId: "ws-1", archived: false, running: false, labels: { a: "b" }, model: "m" });
  });
});
