import { useState } from "react";
import { Text, View } from "react-native";
import type { ParticipantView } from "../shared/room";
import { Badge, Button, type Colors } from "./ui";

const STATE_LABEL: Record<ParticipantView["state"], string> = {
  ready: "Ready",
  queued: "Queued",
  running: "Replying",
  waiting_permission: "Needs permission",
  error: "Needs recovery",
};

const STATE_TONE = {
  ready: "success",
  queued: "muted",
  running: "accent",
  waiting_permission: "warning",
  error: "danger",
} as const;

export function ParticipantCard({
  colors,
  participant,
  busy,
  onEdit,
  onRemove,
  onRecover,
  onOpenAgent,
}: {
  colors: Colors;
  participant: ParticipantView;
  busy: boolean;
  onEdit: () => void;
  onRemove: () => void;
  onRecover: () => void;
  /** Opens the participant's dedicated agent; absent on hosts without navigation. */
  onOpenAgent?: () => void;
}) {
  const [confirming, setConfirming] = useState(false);
  const { labels } = participant;
  const detail = [labels.mode ?? "No permission modes reported", labels.thinking ? `Thinking: ${labels.thinking}` : null]
    .filter(Boolean)
    .join(" · ");
  return (
    <View
      accessibilityLabel={`@${participant.alias}, ${labels.provider} ${labels.model}, ${STATE_LABEL[participant.state]}`}
      style={{ gap: 6, padding: 10, borderRadius: 10, borderWidth: 1, borderColor: colors.border, backgroundColor: colors.surface1 }}
    >
      <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: 8 }}>
        <Text style={{ color: colors.foreground, fontSize: 14, fontWeight: "700" }}>@{participant.alias}</Text>
        <Badge colors={colors} label={STATE_LABEL[participant.state]} tone={STATE_TONE[participant.state]} />
      </View>
      <Text style={{ color: colors.foreground, fontSize: 13 }} numberOfLines={1}>
        {labels.provider} · {labels.model}
      </Text>
      <Text style={{ color: colors.foregroundMuted, fontSize: 12 }}>{detail}</Text>
      {participant.pendingLabels ? (
        <Text style={{ color: colors.statusWarning, fontSize: 12 }}>
          Next turn: {participant.pendingLabels.model}
          {participant.pendingLabels.mode ? `, ${participant.pendingLabels.mode}` : ""}
          {participant.pendingLabels.thinking ? `, ${participant.pendingLabels.thinking}` : ""}
        </Text>
      ) : null}
      {participant.state === "waiting_permission" ? (
        <Text style={{ color: colors.statusWarning, fontSize: 12 }}>
          {onOpenAgent
            ? "Waiting for permission. Answer it in the agent."
            : `Waiting for permission. Open the agent "Room @${participant.alias}" to answer it.`}
        </Text>
      ) : null}
      {participant.error ? <Text style={{ color: colors.statusDanger, fontSize: 12 }}>{participant.error}</Text> : null}
      <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 6 }}>
        {participant.state === "waiting_permission" && onOpenAgent ? (
          <Button
            colors={colors}
            compact
            variant="primary"
            label="Open agent"
            accessibilityLabel={`Open the agent for @${participant.alias} to answer its permission request`}
            onPress={onOpenAgent}
          />
        ) : null}
        {participant.error ? (
          <Button colors={colors} compact variant="primary" label="Recreate agent" accessibilityLabel={`Recreate agent for @${participant.alias}`} onPress={onRecover} disabled={busy} />
        ) : null}
        <Button colors={colors} compact label="Settings" accessibilityLabel={`Edit settings for @${participant.alias}`} onPress={onEdit} disabled={busy} />
        {confirming ? (
          <>
            <Button
              colors={colors}
              compact
              variant="danger"
              label="Confirm remove"
              accessibilityLabel={`Confirm removing @${participant.alias} and archiving its agent`}
              onPress={() => {
                setConfirming(false);
                onRemove();
              }}
              disabled={busy}
            />
            <Button colors={colors} compact label="Keep" accessibilityLabel={`Keep @${participant.alias}`} onPress={() => setConfirming(false)} />
          </>
        ) : (
          <Button colors={colors} compact label="Remove" accessibilityLabel={`Remove @${participant.alias}`} onPress={() => setConfirming(true)} disabled={busy} />
        )}
      </View>
    </View>
  );
}
