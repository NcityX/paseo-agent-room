import { defineRpc } from "@getpaseo/plugin";
import { z } from "zod";

export const MAX_TURNS_DEFAULT = 6;
export const MAX_TURNS_LIMIT = 20;
export const ALIAS_PATTERN = /^[a-z][a-z0-9_-]{0,23}$/;
export const RESERVED_ALIASES = new Set(["all", "user", "room", "system", "everyone"]);

const workspaceInput = z.object({ workspaceId: z.string().min(1) });

export const participantConfigSchema = z.object({
  provider: z.string().min(1),
  model: z.string().min(1),
  modeId: z.string().min(1).nullable(),
  thinkingOptionId: z.string().min(1).nullable(),
});
export type ParticipantConfig = z.infer<typeof participantConfigSchema>;

export const participantLabelsSchema = z.object({
  provider: z.string(),
  model: z.string(),
  mode: z.string().nullable(),
  thinking: z.string().nullable(),
});
export type ParticipantLabels = z.infer<typeof participantLabelsSchema>;

export const participantStateSchema = z.enum(["ready", "queued", "running", "waiting_permission", "error"]);

export const participantViewSchema = z.object({
  id: z.string(),
  alias: z.string(),
  agentId: z.string().nullable(),
  config: participantConfigSchema,
  labels: participantLabelsSchema,
  pendingConfig: participantConfigSchema.nullable(),
  pendingLabels: participantLabelsSchema.nullable(),
  state: participantStateSchema,
  error: z.string().nullable(),
});
export type ParticipantView = z.infer<typeof participantViewSchema>;

export const messageStatusSchema = z.enum([
  "complete",
  "streaming",
  "waiting_permission",
  "interrupted",
  "failed",
]);
export type MessageStatus = z.infer<typeof messageStatusSchema>;

export const messageViewSchema = z.object({
  id: z.string(),
  seq: z.number().int(),
  at: z.string(),
  author: z.discriminatedUnion("kind", [
    z.object({ kind: z.literal("user") }),
    z.object({ kind: z.literal("system") }),
    z.object({ kind: z.literal("agent"), participantId: z.string(), alias: z.string() }),
  ]),
  text: z.string(),
  status: messageStatusSchema,
  targets: z.array(z.string()),
  error: z.string().nullable(),
});
export type MessageView = z.infer<typeof messageViewSchema>;

export const settingsSchema = z.object({
  autoFollowup: z.boolean(),
  maxTurns: z.number().int().min(1).max(MAX_TURNS_LIMIT),
});
export type RoomSettings = z.infer<typeof settingsSchema>;

export const runViewSchema = z.object({
  id: z.string(),
  startedAt: z.string(),
  autoFollowup: z.boolean(),
  maxTurns: z.number().int(),
  turnsUsed: z.number().int(),
  activeAlias: z.string().nullable(),
  queuedAliases: z.array(z.string()),
});
export type RunView = z.infer<typeof runViewSchema>;

export const roomViewSchema = z.object({
  workspaceId: z.string(),
  revision: z.number().int(),
  settings: settingsSchema,
  participants: z.array(participantViewSchema),
  messages: z.array(messageViewSchema),
  run: runViewSchema.nullable(),
  /** Aliases whose earlier turn is not yet confirmed stopped; new turns wait for them. */
  blockedBy: z.array(z.string()),
  persistError: z.string().nullable(),
});
export type RoomView = z.infer<typeof roomViewSchema>;

const optionSchema = z.object({
  id: z.string(),
  label: z.string(),
  description: z.string().nullable(),
  isDefault: z.boolean(),
});
export type CatalogOption = z.infer<typeof optionSchema>;

export const catalogProviderSchema = z.object({
  provider: z.string(),
  label: z.string(),
  description: z.string().nullable(),
  status: z.string(),
  enabled: z.boolean(),
  available: z.boolean(),
  unavailableReason: z.string().nullable(),
  defaultModeId: z.string().nullable(),
  modes: z.array(optionSchema),
  models: z.array(
    optionSchema.extend({
      aliases: z.array(z.string()),
      thinkingOptions: z.array(optionSchema),
      defaultThinkingOptionId: z.string().nullable(),
    }),
  ),
});
export type CatalogProvider = z.infer<typeof catalogProviderSchema>;
export type CatalogModel = CatalogProvider["models"][number];

export const roomGetRpc = defineRpc({
  name: "room.get",
  input: workspaceInput,
  output: roomViewSchema,
});

export const roomCatalogRpc = defineRpc({
  name: "room.catalog",
  input: workspaceInput.extend({ refresh: z.boolean().optional() }),
  output: z.object({ providers: z.array(catalogProviderSchema) }),
});

export const roomAddParticipantRpc = defineRpc({
  name: "room.participant.add",
  input: workspaceInput.extend({ alias: z.string(), config: participantConfigSchema }),
  output: roomViewSchema,
});

export const roomUpdateParticipantRpc = defineRpc({
  name: "room.participant.update",
  input: workspaceInput.extend({ participantId: z.string(), config: participantConfigSchema }),
  output: roomViewSchema,
});

export const roomRemoveParticipantRpc = defineRpc({
  name: "room.participant.remove",
  input: workspaceInput.extend({ participantId: z.string() }),
  output: roomViewSchema,
});

export const roomRecoverParticipantRpc = defineRpc({
  name: "room.participant.recover",
  input: workspaceInput.extend({ participantId: z.string() }),
  output: roomViewSchema,
});

export const roomSendRpc = defineRpc({
  name: "room.send",
  input: workspaceInput.extend({ text: z.string(), settings: settingsSchema }),
  output: roomViewSchema,
});

export const roomStopRpc = defineRpc({
  name: "room.stop",
  input: workspaceInput,
  output: roomViewSchema,
});

export const roomSettingsRpc = defineRpc({
  name: "room.settings",
  input: workspaceInput.extend({ settings: settingsSchema }),
  output: roomViewSchema,
});

export const roomClearRpc = defineRpc({
  name: "room.clear",
  input: workspaceInput,
  output: roomViewSchema,
});

/** Removes fenced code, inline code and quoted lines so examples do not count as mentions. */
function stripNonProse(text: string): string {
  return text
    .replace(/```[\s\S]*?(```|$)/g, " ")
    .replace(/`[^`\n]*`/g, " ")
    .split("\n")
    .filter((line) => !line.trimStart().startsWith(">"))
    .join("\n");
}

/**
 * Standalone mentions only: `@alias` preceded by start, whitespace or opening punctuation and
 * followed by end, whitespace or punctuation. `name@host` and `@alias/path` are not mentions.
 */
export function parseMentions(text: string): string[] {
  const found: string[] = [];
  const pattern = /(^|[\s([{"'])@([A-Za-z][A-Za-z0-9_-]*)(?=$|[\s.,!?;:)\]}"'])/g;
  for (const match of stripNonProse(text).matchAll(pattern)) {
    const alias = match[2]!.toLowerCase();
    if (!found.includes(alias)) found.push(alias);
  }
  return found;
}

export function normalizeAlias(alias: string): string {
  return alias.trim().replace(/^@/, "").toLowerCase();
}

export function validateAlias(alias: string, taken: readonly string[]): string | null {
  if (!ALIAS_PATTERN.test(alias)) {
    return "Alias must start with a letter and use 1-24 lowercase letters, digits, - or _.";
  }
  if (RESERVED_ALIASES.has(alias)) return `@${alias} is reserved.`;
  if (taken.includes(alias)) return `@${alias} is already in this room.`;
  return null;
}
