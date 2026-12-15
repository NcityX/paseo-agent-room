import type { Dispatch, Message, Participant, RoomState } from "./model";

export const CONTEXT_MESSAGE_LIMIT = 30;
export const CONTEXT_CHAR_LIMIT = 24_000;
const MESSAGE_CHAR_LIMIT = 6_000;

function authorLabel(message: Message): string {
  if (message.author.kind === "agent") return `@${message.author.alias}`;
  return message.author.kind;
}

function describeParticipant(participant: Participant): string {
  const parts = [participant.labels.provider, participant.labels.model];
  return `@${participant.alias} (${parts.join(", ")})`;
}

function preamble(room: RoomState, self: Participant): string {
  const others = room.participants.filter((p) => p.id !== self.id).map(describeParticipant);
  return [
    `You are @${self.alias} in Agent Room, a shared conversation in this workspace between the user and several AI agents.`,
    others.length > 0 ? `Other participants: ${others.join("; ")}.` : "You are currently the only agent in the room.",
    "Your final reply is posted to the room for everyone. Keep it focused.",
    "To hand a follow-up to another participant, mention them as a standalone @alias. The room limits follow-ups; never mention yourself.",
    "Only the agent currently addressed should change files; coordinate before editing shared files.",
  ].join("\n");
}

function clip(text: string, limit: number): string {
  return text.length <= limit ? text : `${text.slice(0, limit)}\n[truncated ${text.length - limit} characters]`;
}

/** Messages this participant has not received yet, oldest first. Its own replies are excluded. */
export function pendingContext(room: RoomState, self: Participant, upToSeq: number): Message[] {
  return room.messages.filter(
    (message) =>
      message.seq > self.deliveredSeq &&
      message.seq <= upToSeq &&
      message.author.kind !== "system" &&
      message.status === "complete" &&
      !(message.author.kind === "agent" && message.author.participantId === self.id),
  );
}

export function buildPrompt(room: RoomState, self: Participant, dispatch: Dispatch): string {
  const sections: string[] = [];
  if (self.rosterSeen !== room.rosterVersion) sections.push(preamble(room, self));

  const pending = pendingContext(room, self, dispatch.contextUpTo);
  let selected = pending.slice(-CONTEXT_MESSAGE_LIMIT);
  let rendered = selected.map(
    (m) =>
      `[#${m.seq} ${authorLabel(m)}${m.targets.length > 0 ? ` to ${m.targets.map((t) => `@${t}`).join(", ")}` : ""}]\n${clip(m.text, MESSAGE_CHAR_LIMIT)}`,
  );
  while (rendered.length > 1 && rendered.join("\n\n").length > CONTEXT_CHAR_LIMIT) {
    rendered = rendered.slice(1);
    selected = selected.slice(1);
  }
  const omitted = pending.length - selected.length;
  sections.push(
    [
      "New room messages since your last turn:",
      omitted > 0 ? `[${omitted} earlier messages omitted]` : null,
      rendered.length > 0 ? rendered.join("\n\n") : "(none)",
    ]
      .filter((line): line is string => line !== null)
      .join("\n"),
  );

  sections.push(
    dispatch.fromAlias
      ? `@${dispatch.fromAlias} mentioned you. Reply to the room as @${self.alias}.`
      : `Reply to the room as @${self.alias}.`,
  );
  return sections.join("\n\n");
}
