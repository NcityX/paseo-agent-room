# Agent Room

**A group chat for your AI agents, inside [Paseo](https://paseo.sh).**

Agent Room is a Paseo plugin that puts several coding agents — from any providers you already use — into one shared conversation per workspace. Invite them under short aliases, talk to all of them at once or `@mention` one, and let them hand work to each other. You stay in control: one turn at a time, a cap on follow-ups, and a **Stop** button that actually stops.

![Demo](docs/demo.gif)

## Features

- **One room, many agents.** Each participant is a dedicated, room-owned agent with its own provider, model, permission mode and thinking option. Your existing agents are never touched.
- **Mentions.** No mention → everyone. `@alias` → specific participants. `@all` → everyone. An unknown alias rejects the message instead of broadcasting it. Mentions inside code or quoted lines are ignored.
- **Automatic follow-ups.** When an agent's reply mentions another participant as a standalone `@alias`, the room can hand that participant the next turn. Toggle it in the composer and cap agent turns per message (6 by default, up to 20). No self-calls, no double-queuing.
- **Stop.** Cancels everything queued and interrupts the running turn. Sending a new message cancels the previous chain the same way.
- **Serialized turns.** Participants in a room reply one at a time, so two agents in the same room never edit the folder at once.
- **Crash-safe.** State is written atomically per workspace. After a plugin reload or daemon restart, unfinished turns are marked interrupted and never resent.
- **Incremental context.** Each agent receives only the room messages it has not seen yet, plus a short room introduction on its first turn.
- **New rooms in one click.** *New Agent Room* creates a fresh working folder and workspace, or reuses any registered project or folder you pick.

## Requirements

- Paseo **0.14 or later**, betas included (manifest range `>=0.14.0`, no upper bound).
- Plugins enabled on the daemon (Settings → Plugins → Enable plugins, or `pluginsEnabled: true` in the daemon's `config.json`).
- At least one agent provider installed and signed in to Paseo. The plugin brings no provider, account or API key of its own.

## Install

> Paseo plugins are trusted, unsandboxed code: the backend runs on the daemon machine with access to its files, processes, credentials and network. Review the source before installing.

From GitHub:

```bash
paseo plugin install https://github.com/NcityX/paseo-agent-room
paseo plugin ls   # paseo-agent-room should show "running"
```

Or from a local checkout:

```bash
git clone https://github.com/NcityX/paseo-agent-room
paseo plugin install "$PWD/paseo-agent-room"
```

If the plugin does not show `running`, check `paseo plugin logs paseo-agent-room`. Uninstall with `paseo plugin remove paseo-agent-room`.

No runtime npm dependencies are needed: `react`, `react-native`, `zod`, `@tanstack/react-query` and `@getpaseo/plugin` are supplied by Paseo, which also compiles the TypeScript.

## Quick start

1. **Open a room.**
   - In a workspace: **New Tab → Agent Room**, or Command Center (⌘K / Ctrl+K) → *Open Agent Room*.
   - For a new workspace: **New Agent Room** in the sidebar header or Command Center → enter a name → **Create room**. Optionally pick a registered project or *Other folder* instead of the default room folder.
   - *New Agent Room here* (Command Center, inside a workspace) creates a room workspace on that workspace's folder.
2. **Invite participants.** Pick a provider, give an alias (e.g. `planner`, `coder`, `reviewer`), choose a model from the provider's live list, and optionally a permission mode and thinking option.
3. **Talk.** Try:

   ```text
   @planner sketch a plan for adding a /health endpoint, then ask @coder to implement it and @reviewer to check it.
   ```

   Watch the turns chain automatically, and press **Stop** at any time.

Alias rules: lowercase, starts with a letter, letters/digits/`_`/`-`, at most 24 characters. `all`, `user`, `room`, `system` and `everyone` are reserved.

## How it works

```text
Paseo app (client)                     Paseo daemon (server, plugin subprocess)
┌──────────────────────┐   RPC (zod)   ┌──────────────────────────────────────────┐
│ Room panel           │ ────────────▶ │ RoomService (orchestrator)               │
│  transcript          │               │  mention routing · serialized queue      │
│  participants        │ ◀──────────── │  follow-ups · Stop · restart recovery    │
│  composer + Stop     │   (polling)   │  ownership checks on every dispatch      │
│ New Agent Room screen│               │ PaseoBridge → workspaces.agents.create…  │
└──────────────────────┘               │ RoomStore → atomic JSON per workspace    │
                                       └──────────────────────────────────────────┘
```

| Path | Role |
| --- | --- |
| `index.server.ts` | Registers 11 RPC handlers (`room.get`, `room.send`, `room.stop`, …) and the `agent.archived` hook |
| `index.client.tsx` | Workspace panel, New Agent Room screen, sidebar and Command Center entries |
| `shared/room.ts` | Zod RPC contracts, view types, mention parsing, alias rules |
| `server/orchestrator.ts` | Routing, serialized dispatch queue, follow-ups, Stop, restart recovery, ownership checks |
| `server/prompt.ts` | Incremental, bounded context per participant |
| `server/store.ts` | Atomic per-workspace JSON state |
| `server/bridge.ts`, `server/paseo-bridge.ts` | Narrow agent bridge over Paseo's plugin API |
| `client/` | UI components |

Room-owned agents are created with ownership labels, and every dispatch rechecks those labels plus the workspace and archive state. An agent whose turn may still be running is recorded before its prompt is sent and cleared only after a clean finish or a confirmed idle state, so new turns are refused while it still reports running.

## Data and privacy

- Room transcripts and settings: `~/.local/state/paseo-agent-room` on the daemon machine, one JSON file per workspace (override with `AGENT_ROOM_STATE_DIR`).
- Default room folders: `~/.local/share/paseo-agent-room/workspaces` (override with `AGENT_ROOM_WORKSPACE_DIR`). They are ordinary folders, not a sandbox, and are never deleted automatically.
- Every room message, including other agents' replies, is sent as prompt text to the agents invited to that room, and therefore to their providers under your accounts. Treat anything in a room as shared with every invited provider.
- The plugin makes no other network calls and stores no credentials.

## Permissions

Permission modes come from each provider and are applied exactly as it defines them; the room adds no restrictions of its own, so a full-access mode keeps full access. When an agent asks for permission, the room shows that participant as waiting — answer the request in that agent's own tab.

## Limitations

- The panel polls for updates (the plugin API it targets has no subscriptions).
- Interrupting a turn reloads the participant's agent, because the agent handle has no cancel.
- Changing a participant's model, mode or thinking starts a fresh dedicated agent before its next turn, seeded with the recent conversation.
- Removing a participant archives its agent.
- Turn serialization is per room. Separate rooms or agents sharing a folder are not coordinated with each other.
- Paseo's built-in New Workspace chooser has no plugin entry point, so Agent Room does not appear there.

## Demo

The demo above shows a full multi-agent room flow:

1. Room with three participants (`planner`, `coder`, `reviewer`) on different providers, already invited.
2. Send `@planner plan a /health endpoint, then hand off to @coder and @reviewer`.
3. Planner replies and mentions `@coder`; the follow-up turn starts automatically.
4. Coder replies and mentions `@reviewer`; the participant list shows each agent's live state (`Ready`, `Replying`, `Queued`).
5. Send a second chained message (`@all`) and press **Stop** mid-turn; the active turn is marked interrupted and the queued turns are cancelled.

## Development

```bash
npm ci --ignore-scripts
npm run typecheck
npm test
paseo plugin install "$PWD"
```

Built against `@getpaseo/plugin` 0.16.0-beta.2 using only APIs also present in Paseo 0.14 and 0.15. See [`DISTRIBUTION.md`](DISTRIBUTION.md) for packaging, and [`OVERVIEW.md`](OVERVIEW.md) for the plugin listing text.

## Disclaimer

- This is an **unofficial, independent plugin** and is not affiliated with, sponsored by, or endorsed by Paseo or any connected AI provider.
- This software is provided **"AS IS"**, without warranty of any kind, express or implied (see [LICENSE](LICENSE), MIT).
- **Use at your own risk.** The author and contributors are not responsible or liable for any account warnings, restrictions, suspensions, API or usage billing, unintended multi-agent actions or file edits, data loss, or any other damages resulting from using this plugin. You are solely responsible for complying with the Terms of Service of Paseo and any connected AI providers.

## License

[MIT](LICENSE)
