import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { parseMentions } from "../shared/room";
import { RoomStore } from "../server/store";
import { OWNER_LABEL } from "../server/model";
import { FakeBridge, alphaConfig, botConfig, deferred, done, settings, setup, until } from "./fake-bridge";

const WS = "ws-1";

async function roomWith(aliases: string[], options: Parameters<typeof setup>[0] = {}) {
  const ctx = await setup(options);
  for (const alias of aliases) await ctx.service.addParticipant(WS, alias, alias.startsWith("bot") ? botConfig : alphaConfig);
  return ctx;
}

async function idle(ctx: Awaited<ReturnType<typeof setup>>) {
  await until(async () => (await ctx.service.get(WS)).run === null, "run to finish");
  return ctx.service.get(WS);
}

describe("mentions", () => {
  it("parses standalone mentions only", () => {
    assert.deepEqual(parseMentions("@a hi @B, and (@c). mail x@y.com, path @d/e"), ["a", "b", "c"]);
    assert.deepEqual(parseMentions("see `@code` and\n```\n@fenced\n```\n> @quoted\n@real"), ["real"]);
  });
});

describe("routing", () => {
  it("sends to everyone without a mention, to named aliases with one, and to all with @all", async () => {
    const ctx = await roomWith(["ann", "bob", "cat"]);
    await ctx.service.send(WS, "hello", settings(6, false));
    await idle(ctx);
    assert.equal(ctx.bridge.turns.length, 3);
    await ctx.service.send(WS, "@bob only you", settings(6, false));
    await idle(ctx);
    assert.equal(ctx.bridge.turns.length, 4);
    assert.equal(ctx.bridge.turns[3]!.agentId, "agent-2");
    await ctx.service.send(WS, "@all again", settings(6, false));
    const view = await idle(ctx);
    assert.equal(ctx.bridge.turns.length, 7);
    assert.deepEqual(view.messages.filter((m) => m.author.kind === "user").map((m) => m.targets), [
      ["ann", "bob", "cat"],
      ["bob"],
      ["ann", "bob", "cat"],
    ]);
  });

  it("rejects unknown aliases without broadcasting or recording the message", async () => {
    const ctx = await roomWith(["ann", "bob"]);
    const before = (await ctx.service.get(WS)).messages.length;
    await assert.rejects(ctx.service.send(WS, "@ann and @nobody", settings()), /Unknown participant @nobody/);
    const view = await ctx.service.get(WS);
    assert.equal(view.messages.length, before);
    assert.equal(view.run, null);
    assert.equal(ctx.bridge.turns.length, 0);
  });

  it("serializes turns: only one participant runs at a time", async () => {
    const ctx = await roomWith(["ann", "bob"]);
    const gate = deferred<ReturnType<typeof done>>();
    ctx.bridge.script = (agentId) => [agentId === "agent-1" ? gate.promise : done("b")];
    await ctx.service.send(WS, "go", settings());
    await until(() => ctx.bridge.turns.length === 1, "first turn");
    await new Promise((r) => setTimeout(r, 30));
    assert.equal(ctx.bridge.turns.length, 1, "second turn must wait for the first");
    assert.equal((await ctx.service.get(WS)).participants.find((p) => p.alias === "bob")!.state, "queued");
    gate.resolve(done("a"));
    await idle(ctx);
    assert.equal(ctx.bridge.turns.length, 2);
  });
});

describe("incremental context", () => {
  it("sends only unseen messages, never the participant's own reply, and the roster preamble once", async () => {
    const ctx = await roomWith(["ann", "bob"]);
    ctx.bridge.script = (agentId) => [done(`${agentId} says hi`)];
    await ctx.service.send(WS, "first question", settings(6, false));
    await idle(ctx);
    const [annFirst, bobFirst] = ctx.bridge.turns;
    assert.match(annFirst!.prompt, /You are @ann in Agent Room/);
    assert.match(annFirst!.prompt, /first question/);
    assert.match(bobFirst!.prompt, /first question/);

    await ctx.service.send(WS, "@ann second question", settings(6, false));
    await idle(ctx);
    const annSecond = ctx.bridge.turns[2]!;
    assert.doesNotMatch(annSecond.prompt, /You are @ann/, "preamble only once");
    assert.doesNotMatch(annSecond.prompt, /first question/, "already delivered");
    assert.doesNotMatch(annSecond.prompt, /agent-1 says hi/, "own reply excluded");
    assert.match(annSecond.prompt, /agent-2 says hi/, "other participant's reply included");
    assert.match(annSecond.prompt, /second question/);
  });

  it("records one completed reply per dispatch", async () => {
    const ctx = await roomWith(["ann"]);
    await ctx.service.send(WS, "q", settings());
    const view = await idle(ctx);
    const replies = view.messages.filter((m) => m.author.kind === "agent");
    assert.equal(replies.length, 1);
    assert.equal(replies[0]!.status, "complete");
    assert.equal(replies[0]!.text, "reply from agent-1");
  });
});

describe("follow-ups", () => {
  it("dispatches standalone mentions, skips self-mentions, and dedupes a pending recipient", async () => {
    const ctx = await roomWith(["ann", "bob", "cat"]);
    let annTurns = 0;
    ctx.bridge.script = (agentId) => {
      if (agentId === "agent-1" && annTurns++ === 0) return [done("@ann note to self. @bob and @bob please check, also @cat")];
      return [done(`ok from ${agentId}`)];
    };
    await ctx.service.send(WS, "@ann start", settings(6));
    const view = await idle(ctx);
    assert.deepEqual(ctx.bridge.turns.map((t) => t.agentId), ["agent-1", "agent-2", "agent-3"]);
    const annReply = view.messages.find((m) => m.author.kind === "agent" && m.author.alias === "ann")!;
    assert.deepEqual(annReply.targets, ["bob", "cat"]);
    assert.match(ctx.bridge.turns[1]!.prompt, /@ann mentioned you/);
  });

  it("stops at the visible per-send budget and says so", async () => {
    const ctx = await roomWith(["ann", "bob"]);
    ctx.bridge.script = (agentId) => [done(agentId === "agent-1" ? "your turn @bob" : "back to you @ann")];
    await ctx.service.send(WS, "@ann ping-pong", settings(3));
    const view = await idle(ctx);
    assert.equal(ctx.bridge.turns.length, 3);
    assert.ok(view.messages.some((m) => m.author.kind === "system" && /Follow-up limit reached \(3\/3\)/.test(m.text)));
  });

  it("does not dispatch mentions when auto follow-up is off", async () => {
    const ctx = await roomWith(["ann", "bob"]);
    ctx.bridge.script = () => [done("over to @bob")];
    await ctx.service.send(WS, "@ann go", settings(6, false));
    const view = await idle(ctx);
    assert.equal(ctx.bridge.turns.length, 1);
    assert.ok(view.messages.some((m) => /Auto follow-up is off/.test(m.text)));
  });
});

describe("stop and stale completions", () => {
  it("stop clears the queue, interrupts only the owned running turn, and ignores its late completion", async () => {
    const ctx = await roomWith(["ann", "bob"]);
    const gate = deferred<ReturnType<typeof done>>();
    ctx.bridge.script = (agentId) => [agentId === "agent-1" ? gate.promise : done("bob")];
    await ctx.service.send(WS, "go", settings());
    await until(() => ctx.bridge.turns.length === 1, "turn start");
    ctx.bridge.turns[0]!.emit("partial ");
    const stopped = await ctx.service.stop(WS);
    assert.equal(stopped.run, null);
    assert.deepEqual(ctx.bridge.interrupts, ["agent-1"]);
    gate.resolve(done("late answer @bob"));
    await new Promise((r) => setTimeout(r, 30));
    const view = await ctx.service.get(WS);
    const reply = view.messages.find((m) => m.author.kind === "agent")!;
    assert.equal(reply.status, "interrupted");
    assert.equal(reply.text, "partial ");
    assert.equal(ctx.bridge.turns.length, 1, "queued bob and the late mention never ran");
    assert.ok(ctx.bridge.turns[0]!.closed);
  });

  it("a new user send cancels the previous chain and its stale completion", async () => {
    const ctx = await roomWith(["ann", "bob"]);
    const gate = deferred<ReturnType<typeof done>>();
    let first = true;
    ctx.bridge.script = () => {
      if (first) {
        first = false;
        return [gate.promise];
      }
      return [done("fresh")];
    };
    await ctx.service.send(WS, "old", settings());
    await until(() => ctx.bridge.turns.length === 1, "old turn");
    await ctx.service.send(WS, "@bob new", settings());
    gate.resolve(done("stale reply @bob"));
    const view = await idle(ctx);
    assert.deepEqual(ctx.bridge.turns.map((t) => t.agentId), ["agent-1", "agent-2"]);
    assert.deepEqual(ctx.bridge.interrupts, ["agent-1"]);
    const replies = view.messages.filter((m) => m.author.kind === "agent");
    assert.deepEqual(replies.map((m) => [m.status, m.text]), [["interrupted", ""], ["complete", "fresh"]]);
    assert.ok(view.messages.some((m) => /Cancelled by a new message/.test(m.text)));
  });

  it("does not interrupt an agent busy with a turn the room did not start", async () => {
    const ctx = await roomWith(["ann"]);
    ctx.bridge.agents.get("agent-1")!.running = true;
    await ctx.service.send(WS, "hi", settings());
    const view = await idle(ctx);
    assert.equal(ctx.bridge.turns.length, 0);
    assert.deepEqual(ctx.bridge.interrupts, []);
    assert.match(view.messages.find((m) => m.author.kind === "agent")!.error ?? "", /busy with a turn started outside the room/);
  });
});

describe("restart", () => {
  it("marks pending work interrupted after a restart and never replays it", async () => {
    const first = await roomWith(["ann", "bob"]);
    first.bridge.script = () => [deferred<ReturnType<typeof done>>().promise];
    await first.service.send(WS, "long task", settings());
    await until(() => first.bridge.turns.length === 1, "turn start");
    await first.service.dispose();

    const bridge = new FakeBridge();
    bridge.agents = first.bridge.agents;
    const second = await setup({ root: first.root, bridge });
    await second.service.recoverAll();
    const view = await second.service.get(WS);
    assert.equal(view.run, null);
    const reply = view.messages.find((m) => m.author.kind === "agent")!;
    assert.equal(reply.status, "interrupted");
    assert.match(reply.error ?? "", /plugin restart/);
    assert.ok(view.messages.some((m) => /2 pending turns were marked interrupted/.test(m.text)));
    await new Promise((r) => setTimeout(r, 30));
    assert.equal(bridge.turns.length, 0, "nothing replayed");

    const reloaded = await new RoomStore(first.root).load(WS);
    assert.equal(reloaded.state.run, null, "recovery persisted");
  });
});

describe("ownership and membership", () => {
  for (const [name, mutate, pattern] of [
    ["archived", (info: { archived: boolean }) => (info.archived = true), /archived/],
    ["wrong workspace", (info: { workspaceId: string | null }) => (info.workspaceId = "ws-2"), /another workspace/],
    ["missing label", (info: { labels: Record<string, string> }) => (info.labels = { ...info.labels, [OWNER_LABEL]: "someone-else" }), /not owned/],
  ] as const) {
    it(`refuses to dispatch when the agent is ${name}`, async () => {
      const ctx = await roomWith(["ann"]);
      (mutate as (info: never) => void)(ctx.bridge.agents.get("agent-1") as never);
      await ctx.service.send(WS, "hi", settings());
      const view = await idle(ctx);
      assert.equal(ctx.bridge.turns.length, 0);
      const ann = view.participants[0]!;
      assert.equal(ann.state, "error");
      assert.match(ann.error ?? "", pattern);
      await assert.rejects(ctx.service.send(WS, "@ann again", settings()), /needs recovery/);
    });
  }

  it("recovers a participant with a new owned agent and archives only owned agents", async () => {
    const ctx = await roomWith(["ann"]);
    ctx.bridge.agents.get("agent-1")!.archived = true;
    await ctx.service.onAgentArchived("agent-1");
    assert.equal((await ctx.service.get(WS)).participants[0]!.state, "error");
    const view = await ctx.service.recoverParticipant(WS, view0Id(await ctx.service.get(WS)));
    assert.equal(view.participants[0]!.agentId, "agent-2");
    assert.equal(view.participants[0]!.state, "ready");
    assert.deepEqual(ctx.bridge.archived, [], "already-archived agent is not touched again");
  });

  it("keeps rooms separate per workspace", async () => {
    const ctx = await roomWith(["ann"]);
    const other = await ctx.service.get("ws-2");
    assert.equal(other.participants.length, 0);
    await assert.rejects(ctx.service.send("ws-2", "hi", settings()), /Invite a participant first/);
    await assert.rejects(ctx.service.removeParticipant("ws-2", view0Id(await ctx.service.get(WS))), /no longer in the room/);
  });
});

function view0Id(view: { participants: Array<{ id: string }> }) {
  return view.participants[0]!.id;
}

describe("provider selection and failures", () => {
  it("rejects unavailable providers and unlisted models without fallback", async () => {
    const ctx = await setup();
    await assert.rejects(ctx.service.addParticipant(WS, "g", { provider: "gamma", model: "x", modeId: null, thinkingOptionId: null }), /unavailable: Sign in required/);
    await assert.rejects(ctx.service.addParticipant(WS, "a", { ...alphaConfig, model: "a-9" }), /does not offer model a-9/);
    await assert.rejects(ctx.service.addParticipant(WS, "a", { ...alphaConfig, modeId: null }), /permission modes/);
    await assert.rejects(ctx.service.addParticipant(WS, "a", { ...alphaConfig, thinkingOptionId: "max" }), /thinking option/);
    assert.equal(ctx.bridge.created.length, 0);
  });

  it("archives and rejects an agent whose provider substituted the model", async () => {
    const ctx = await setup();
    ctx.bridge.substituteModel = "a-2";
    await assert.rejects(ctx.service.addParticipant(WS, "ann", alphaConfig), /instead of a-1/);
    assert.deepEqual(ctx.bridge.archived, ["agent-1"]);
    assert.equal((await ctx.service.get(WS)).participants.length, 0);
    ctx.bridge.substituteModel = "a-1-2026";
    const view = await ctx.service.addParticipant(WS, "ann", alphaConfig);
    assert.equal(view.participants.length, 1, "a reported alias of the selected model is accepted");
  });

  it("supports bot providers that report no permission modes", async () => {
    const ctx = await setup();
    const view = await ctx.service.addParticipant(WS, "botty", botConfig);
    assert.equal(view.participants[0]!.labels.mode, null);
  });

  it("surfaces provider turn errors and agent creation errors", async () => {
    const ctx = await roomWith(["ann"]);
    ctx.bridge.script = () => [{ status: "error", error: "quota exceeded", lastMessage: null }];
    await ctx.service.send(WS, "hi", settings());
    const view = await idle(ctx);
    const reply = view.messages.find((m) => m.author.kind === "agent")!;
    assert.equal(reply.status, "failed");
    assert.equal(reply.error, "quota exceeded");
    ctx.bridge.failCreate = "provider offline";
    await assert.rejects(ctx.service.addParticipant(WS, "bob", alphaConfig), /provider offline/);
  });

  it("shows waiting for permission, then completes", async () => {
    const ctx = await roomWith(["ann"]);
    const gate = deferred<ReturnType<typeof done>>();
    ctx.bridge.script = () => [{ status: "permission", error: null, lastMessage: null }, gate.promise];
    await ctx.service.send(WS, "edit", settings());
    await until(async () => (await ctx.service.get(WS)).participants[0]!.state === "waiting_permission", "permission state");
    assert.equal((await ctx.service.get(WS)).messages.find((m) => m.author.kind === "agent")!.status, "waiting_permission");
    gate.resolve(done("edited"));
    const view = await idle(ctx);
    assert.equal(view.messages.find((m) => m.author.kind === "agent")!.status, "complete");
  });
});

describe("participant settings", () => {
  it("applies a change made during the participant's turn before its next turn", async () => {
    const ctx = await roomWith(["ann"]);
    const gate = deferred<ReturnType<typeof done>>();
    let n = 0;
    ctx.bridge.script = () => [n++ === 0 ? gate.promise : done("second")];
    await ctx.service.send(WS, "one", settings());
    await until(() => ctx.bridge.turns.length === 1, "turn");
    const id = view0Id(await ctx.service.get(WS));
    const pending = await ctx.service.updateParticipant(WS, id, { ...alphaConfig, model: "a-2", modeId: "full" });
    assert.equal(pending.participants[0]!.pendingLabels?.model, "A-2");
    assert.equal(pending.participants[0]!.agentId, "agent-1", "running turn keeps its agent");
    gate.resolve(done("first"));
    await idle(ctx);
    await ctx.service.send(WS, "two", settings());
    const view = await idle(ctx);
    assert.equal(view.participants[0]!.agentId, "agent-2");
    assert.equal(view.participants[0]!.config.model, "a-2");
    assert.deepEqual(ctx.bridge.archived, ["agent-1"]);
    assert.equal(ctx.bridge.turns[1]!.agentId, "agent-2");
    assert.match(ctx.bridge.turns[1]!.prompt, /You are @ann/, "new agent receives the preamble");
    assert.match(ctx.bridge.turns[1]!.prompt, /one/, "and recent room context");
  });
});

describe("persistence", () => {
  it("rolls back and reports a failed save without dispatching", async () => {
    const ctx = await roomWith(["ann"]);
    const save = ctx.store.save.bind(ctx.store);
    ctx.store.save = async () => {
      throw new Error("disk full");
    };
    await assert.rejects(ctx.service.send(WS, "hi", settings()), /disk full/);
    const view = await ctx.service.get(WS);
    assert.match(view.persistError ?? "", /disk full/);
    assert.equal(view.run, null);
    assert.equal(view.messages.filter((m) => m.author.kind === "user").length, 0);
    assert.equal(ctx.bridge.turns.length, 0);
    ctx.store.save = save;
    await ctx.service.send(WS, "hi", settings());
    assert.equal((await idle(ctx)).persistError, null);
  });

  it("writes atomically and reloads the same room", async () => {
    const ctx = await roomWith(["ann"]);
    await ctx.service.send(WS, "persist me", settings());
    await idle(ctx);
    const loaded = await new RoomStore(ctx.root).load(WS);
    assert.equal(loaded.state.participants[0]!.alias, "ann");
    assert.ok(loaded.state.messages.some((m) => m.text === "persist me"));
  });
});

describe("turn lifecycle safety", () => {
  const timeout = { status: "timeout" as const, error: null, lastMessage: null };

  it("interrupts a timed-out turn and confirms it idle before the next participant starts", async () => {
    const ctx = await roomWith(["ann", "bob"], { turnTimeoutMs: 120 });
    ctx.bridge.script = (agentId) => (agentId === "agent-1" ? [timeout] : [done("bob done")]);
    await ctx.service.send(WS, "go", settings());
    const view = await idle(ctx);
    const ann = view.messages.find((m) => m.author.kind === "agent" && m.author.alias === "ann")!;
    assert.equal(ann.status, "failed");
    assert.match(ann.error ?? "", /No reply within .* interrupted/);
    assert.deepEqual(ctx.bridge.interrupts, ["agent-1"]);
    assert.deepEqual(ctx.bridge.turns.map((t) => t.agentId), ["agent-1", "agent-2"]);
    assert.deepEqual(ctx.bridge.violations, []);
  });

  it("never sends a turn whose start was cancelled before the send", async () => {
    const ctx = await roomWith(["ann", "bob"]);
    const gate = deferred<void>();
    ctx.bridge.beforeSend = gate.promise;
    await ctx.service.send(WS, "go", settings());
    await until(() => ctx.bridge.starts.length === 1, "start entered");
    await ctx.service.stop(WS);
    gate.resolve();
    await new Promise((r) => setTimeout(r, 40));
    assert.deepEqual(ctx.bridge.sends, []);
    assert.deepEqual(ctx.bridge.interrupts, []);
    assert.equal(ctx.bridge.starts.length, 1, "queued bob never started");
  });

  it("interrupts a send that landed after Stop/new send and only then starts the next turn", async () => {
    const ctx = await roomWith(["ann", "bob"]);
    const landing = deferred<void>();
    ctx.bridge.duringSend = landing.promise;
    ctx.bridge.script = (agentId) => (agentId === "agent-1" ? [deferred<ReturnType<typeof done>>().promise] : [done("bob fresh")]);
    await ctx.service.send(WS, "@ann old", settings());
    await until(() => ctx.bridge.sends.length === 1, "send in flight");
    // The native send has not landed: the agent still reports idle, so the new send cannot interrupt it yet.
    await ctx.service.send(WS, "@bob new", settings());
    assert.deepEqual(ctx.bridge.interrupts, []);
    ctx.bridge.duringSend = Promise.resolve();
    landing.resolve();
    const view = await idle(ctx);
    assert.deepEqual(ctx.bridge.interrupts, ["agent-1"], "late-landing turn was interrupted");
    assert.deepEqual(ctx.bridge.turns.map((t) => t.agentId), ["agent-1", "agent-2"]);
    assert.deepEqual(ctx.bridge.violations, []);
    assert.equal(ctx.bridge.agents.get("agent-1")!.running, false);
    const replies = view.messages.filter((m) => m.author.kind === "agent");
    assert.deepEqual(replies.map((m) => [m.author.kind === "agent" && m.author.alias, m.status]), [["ann", "interrupted"], ["bob", "complete"]]);
  });

  it("blocks the room while an interrupted agent does not confirm it stopped", async () => {
    const ctx = await roomWith(["ann", "bob"], { turnTimeoutMs: 120 });
    ctx.bridge.stubborn = true;
    ctx.bridge.script = (agentId) => (agentId === "agent-1" ? [timeout] : [done("bob done")]);
    await ctx.service.send(WS, "go", settings());
    let view = await idle(ctx);
    assert.deepEqual(ctx.bridge.turns.map((t) => t.agentId), ["agent-1"], "bob never ran beside a live ann");
    assert.match(view.messages.find((m) => m.author.kind === "agent")!.error ?? "", /did not confirm that its turn stopped/);
    assert.ok(view.messages.some((m) => /Waiting for @ann to stop/.test(m.text)));

    await assert.rejects(ctx.service.send(WS, "@bob now", settings()), /@ann may still be running an earlier turn/);
    assert.equal(ctx.bridge.turns.length, 1, "still blocked");
    assert.deepEqual((await ctx.service.get(WS)).blockedBy, ["ann"]);

    ctx.bridge.agents.get("agent-1")!.running = false;
    await ctx.service.send(WS, "@bob now", settings());
    await idle(ctx);
    assert.deepEqual(ctx.bridge.turns.map((t) => t.agentId), ["agent-1", "agent-2"]);
    assert.deepEqual(ctx.bridge.violations, []);
  });

  it("does not record a finished turn without observed activity as a reply", async () => {
    const ctx = await roomWith(["ann"]);
    ctx.bridge.activity = false;
    ctx.bridge.script = () => [done("reply from an earlier turn")];
    await ctx.service.send(WS, "hi", settings());
    const reply = (await idle(ctx)).messages.find((m) => m.author.kind === "agent")!;
    assert.equal(reply.status, "failed");
    assert.match(reply.error ?? "", /no activity from this turn/);
    assert.notEqual(reply.text, "reply from an earlier turn");
  });

  it("fails a turn that finishes without any reply", async () => {
    const ctx = await roomWith(["ann"]);
    ctx.bridge.script = () => [{ status: "idle", error: null, lastMessage: null }];
    await ctx.service.send(WS, "hi", settings());
    const reply = (await idle(ctx)).messages.find((m) => m.author.kind === "agent")!;
    assert.equal(reply.status, "failed");
    assert.match(reply.error ?? "", /without a reply/);
  });
});

describe("durable active-agent barrier", () => {
  it("records the barrier on disk before the send leaves", async () => {
    const ctx = await roomWith(["ann"]);
    const landing = deferred<void>();
    ctx.bridge.duringSend = landing.promise;
    await ctx.service.send(WS, "hi", settings());
    await until(() => ctx.bridge.sends.length === 1, "send in flight");
    const onDisk = await new RoomStore(ctx.root).load(WS);
    assert.deepEqual(onDisk.state.pendingAgents.map((e) => e.alias), ["ann"]);
    landing.resolve();
    await idle(ctx);
    assert.deepEqual((await new RoomStore(ctx.root).load(WS)).state.pendingAgents, [], "cleared after a clean finish");
  });

  it("keeps blocking after a reload while A runs, and lets B start only once A is confirmed idle", async () => {
    const first = await roomWith(["ann", "bob"]);
    first.bridge.script = () => [deferred<ReturnType<typeof done>>().promise];
    await first.service.send(WS, "@ann long task", settings());
    await until(() => first.bridge.agents.get("agent-1")!.running, "ann running");
    await first.service.dispose();

    const bridge = new FakeBridge();
    bridge.agents = first.bridge.agents;
    const second = await setup({ root: first.root, bridge });
    await second.service.recoverAll();
    let view = await second.service.get(WS);
    assert.deepEqual(view.blockedBy, ["ann"]);
    await assert.rejects(second.service.send(WS, "@bob go", settings()), /@ann may still be running an earlier turn/);
    assert.deepEqual(bridge.sends, [], "nothing sent and nothing replayed");
    assert.deepEqual(bridge.interrupts, [], "the room does not guess about an unknown turn");

    bridge.agents.get("agent-1")!.running = false;
    await second.service.send(WS, "@bob go", settings());
    view = await until(async () => (await second.service.get(WS)).run === null, "bob done").then(() => second.service.get(WS));
    assert.deepEqual(bridge.sends, ["agent-2"]);
    assert.deepEqual(view.blockedBy, []);
    assert.deepEqual(bridge.violations, []);
  });

  it("clears the barrier at startup when the recovered agent is already idle", async () => {
    const first = await roomWith(["ann"]);
    first.bridge.script = () => [deferred<ReturnType<typeof done>>().promise];
    await first.service.send(WS, "task", settings());
    await until(() => first.bridge.sends.length === 1, "sent");
    await first.service.dispose();
    first.bridge.agents.get("agent-1")!.running = false;

    const bridge = new FakeBridge();
    bridge.agents = first.bridge.agents;
    const second = await setup({ root: first.root, bridge });
    await second.service.recoverAll();
    assert.deepEqual((await second.service.get(WS)).blockedBy, []);
    assert.deepEqual((await new RoomStore(first.root).load(WS)).state.pendingAgents, []);
  });

  it("a barrier left by an unconfirmed stop survives a restart", async () => {
    const first = await roomWith(["ann", "bob"], { turnTimeoutMs: 120 });
    first.bridge.stubborn = true;
    first.bridge.script = () => [{ status: "timeout", error: null, lastMessage: null }];
    await first.service.send(WS, "@ann go", settings());
    await idle(first);
    await first.service.dispose();

    const bridge = new FakeBridge();
    bridge.agents = first.bridge.agents;
    const second = await setup({ root: first.root, bridge });
    await second.service.recoverAll();
    assert.deepEqual((await second.service.get(WS)).blockedBy, ["ann"]);
    await assert.rejects(second.service.send(WS, "@bob go", settings()), /may still be running/);
  });

  it("sends nothing and leaves no barrier when recording the turn start fails", async () => {
    const ctx = await roomWith(["ann"]);
    const save = ctx.store.save.bind(ctx.store);
    let calls = 0;
    ctx.store.save = async (state) => {
      calls += 1;
      if (calls === 2) throw new Error("disk full");
      return save(state);
    };
    await ctx.service.send(WS, "hi", settings());
    let view = await idle(ctx);
    assert.deepEqual(ctx.bridge.sends, []);
    const reply = view.messages.find((m) => m.author.kind === "agent")!;
    assert.equal(reply.status, "failed");
    assert.match(reply.error ?? "", /disk full/);
    assert.deepEqual(view.blockedBy, []);
    ctx.store.save = save;
    await ctx.service.send(WS, "again", settings());
    view = await idle(ctx);
    assert.deepEqual(ctx.bridge.sends, ["agent-1"]);
    assert.equal(view.persistError, null);
  });
});

describe("barrier under lookup failure", () => {
  it("keeps the barrier when the agent lookup fails during recovery and send, and clears it once the agent is known gone", async () => {
    const first = await roomWith(["ann", "bob"]);
    first.bridge.script = () => [deferred<ReturnType<typeof done>>().promise];
    await first.service.send(WS, "@ann long task", settings());
    await until(() => first.bridge.agents.get("agent-1")!.running, "ann running");
    await first.service.dispose();

    const bridge = new FakeBridge();
    bridge.agents = first.bridge.agents;
    bridge.failLookup.add("agent-1");
    const second = await setup({ root: first.root, bridge });
    await second.service.recoverAll();
    assert.deepEqual((await second.service.get(WS)).blockedBy, ["ann"]);
    assert.equal((await new RoomStore(first.root).load(WS)).state.pendingAgents.length, 1, "kept on disk");
    await assert.rejects(second.service.send(WS, "@bob go", settings()), /@ann may still be running/);
    assert.deepEqual(bridge.sends, [], "bob never dispatched");
    assert.equal((await new RoomStore(first.root).load(WS)).state.pendingAgents.length, 1);

    // Control: once Paseo answers that the agent no longer exists, the barrier clears.
    bridge.failLookup.clear();
    bridge.agents.delete("agent-1");
    await second.service.send(WS, "@bob go", settings());
    await until(async () => (await second.service.get(WS)).run === null, "bob done");
    assert.deepEqual(bridge.sends, ["agent-2"]);
    assert.deepEqual((await new RoomStore(first.root).load(WS)).state.pendingAgents, []);
  });
});

describe("queued recipient handoff", () => {
  it("merges a newer handoff into an already-queued recipient without another turn", async () => {
    const ctx = await roomWith(["ann", "bob"]);
    ctx.bridge.script = (agentId) => [done(agentId === "agent-1" ? "@bob please verify the parser change" : "verified")];
    await ctx.service.send(WS, "review this", settings(6));
    const view = await idle(ctx);
    assert.deepEqual(ctx.bridge.turns.map((t) => t.agentId), ["agent-1", "agent-2"]);
    const bobPrompt = ctx.bridge.turns[1]!.prompt;
    assert.match(bobPrompt, /please verify the parser change/, "bob sees ann's handoff");
    assert.match(bobPrompt, /@ann mentioned you/);
    const run = view.messages.filter((m) => m.author.kind === "agent");
    assert.equal(run.length, 2, "no duplicate dispatch");
    assert.ok(!view.messages.some((m) => /Follow-up limit/.test(m.text)));
  });
});
