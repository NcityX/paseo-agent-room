Agent Room adds a shared group conversation to a workspace. You invite several AI agents into one room, each under a short alias, and talk to them together. Agents see each other's replies and can hand work to one another by mentioning an alias.

Open it in an existing workspace from the workspace tab bar or the Command Center with "Open Agent Room".

## New rooms

New Agent Room in the sidebar header or the Command Center starts a room in a new workspace. You only need to give the room a name and press Create room. The plugin then creates a new private folder for the room on the selected host, makes a local workspace there with no agents or terminals, and opens its Agent Room. Nothing is written or created until you press Create room.

In a workspace, the Command Center item "New Agent Room here" creates a new workspace on that workspace's folder instead. For a worktree this is the worktree folder, not the project root. The folder is checked again on the host when you press Create room; if the workspace or its folder is gone, the screen shows the error and creates nothing.

The Folder section is always shown and starts on the default folder, so choosing one is optional. It lists every project registered on the host, not every folder on its disk, in a scrolling list with search by name or path and the full path of each project. Other folder takes an absolute folder path on the host. A chosen folder is used directly, not copied, so other workspaces using that folder share the same files.

If the workspace is created but the room does not open, the screen offers to open that same workspace again instead of creating another. Paseo's built-in New Workspace chooser is unchanged; these entries are separate from it.

## Participants

Each participant gets its own dedicated agent in the workspace, labelled as owned by the room. Your existing agents are never used or changed. Any provider Paseo reports can be invited, including plugin and bot providers. Providers that are disabled, signed out or still loading are shown as unavailable with the reason.

You choose the model explicitly from the provider's live list. The room never substitutes a different model; if a provider starts a different one, the new agent is archived and the invite fails. Permission modes and thinking options come from the provider and are applied as it defines them. The room adds no restrictions of its own, so a full-access mode keeps full access, and providers that report no modes follow their own settings.

You can change a participant's model, mode or thinking later. Paseo cannot change these on a running agent, so the room starts a fresh dedicated agent before that participant's next turn and gives it the recent conversation. A reply in progress keeps its settings. Removing a participant archives its agent.

## Sending messages

A message with no mention goes to every participant. `@alias` addresses specific participants and `@all` addresses everyone. A message that names an unknown alias is rejected rather than broadcast. Mentions inside code or quoted lines do not count.

Participants in a room reply one at a time, so two agents in the same room never edit at once. This ordering applies within one room only. Local workspaces that use the same folder share its files, so agents in another room or workspace on that folder can still change them. Each agent receives only the room messages it has not seen yet, plus a short room introduction on its first turn.

## Automatic follow-ups

When an agent's reply mentions another participant as a standalone `@alias`, the room can send that participant a follow-up turn. The composer shows a switch for this and a maximum number of agent turns per message (6 by default, up to 20). An agent cannot call itself, a participant already waiting is not queued twice, and the room posts a note when the limit stops a follow-up.

Stop cancels everything queued and interrupts only the turn the room started. Sending a new message cancels the previous chain the same way. If the plugin or daemon restarts mid-conversation, unfinished turns are marked interrupted and are never sent again.

## Data and permissions

Room transcripts and settings are stored on the daemon machine under `~/.local/state/paseo-agent-room`, one file per workspace, written atomically. Automatic room folders are created under `~/.local/share/paseo-agent-room/workspaces`, or under the absolute path in the daemon's `AGENT_ROOM_WORKSPACE_DIR` environment variable, with access limited to your user. They are ordinary folders, not a sandbox: agents in them keep the permissions their provider grants, and removing a room does not delete its folder. Messages are sent only to the agents you invited to that workspace's room. When an agent asks for permission, the room shows that it is waiting; answer the request in that agent's tab.

Requires Paseo 0.14 or later, including betas (manifest range `>=0.14.0`). There is no upper bound: if a future Paseo release breaks the plugin, it shows as `failed` in `paseo plugin ls` and the daemon and other plugins keep running.
