import { useRef } from "react";
import { ScrollView, Text, View } from "react-native";
import type { MessageView } from "../shared/room";
import { Badge, type Colors } from "./ui";

const STATUS_LABEL: Record<Exclude<MessageView["status"], "complete">, { label: string; tone: "accent" | "warning" | "danger" | "muted" }> = {
  streaming: { label: "Replying", tone: "accent" },
  waiting_permission: { label: "Waiting for permission", tone: "warning" },
  interrupted: { label: "Interrupted", tone: "muted" },
  failed: { label: "Failed", tone: "danger" },
};

function authorName(message: MessageView): string {
  if (message.author.kind === "agent") return `@${message.author.alias}`;
  return message.author.kind === "user" ? "You" : "Room";
}

function time(at: string): string {
  const date = new Date(at);
  return Number.isNaN(date.getTime()) ? "" : date.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
}

function MessageRow({ colors, message, compact }: { colors: Colors; message: MessageView; compact: boolean }) {
  if (message.author.kind === "system") {
    return (
      <Text accessibilityLabel={`Room note: ${message.text}`} style={{ color: colors.foregroundMuted, fontSize: 12, textAlign: "center", paddingVertical: 2 }}>
        {message.text}
      </Text>
    );
  }
  const status = message.status === "complete" ? null : STATUS_LABEL[message.status];
  const fromUser = message.author.kind === "user";
  const body = message.text || (message.status === "streaming" ? "Thinking…" : "");
  return (
    <View
      accessibilityLabel={`${authorName(message)}${message.targets.length > 0 ? ` to ${message.targets.map((t) => `@${t}`).join(", ")}` : ""}${status ? `, ${status.label}` : ""}: ${body}`}
      style={{
        gap: 4,
        padding: compact ? 10 : 12,
        borderRadius: 10,
        borderWidth: 1,
        borderColor: colors.border,
        backgroundColor: fromUser ? colors.surface2 : colors.surface1,
        alignSelf: fromUser ? "flex-end" : "stretch",
        maxWidth: fromUser && !compact ? "85%" : "100%",
      }}
    >
      <View style={{ flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: 8 }}>
        <Text style={{ color: colors.foreground, fontWeight: "700", fontSize: 13 }}>{authorName(message)}</Text>
        {message.targets.length > 0 ? (
          <Text style={{ color: colors.foregroundMuted, fontSize: 12 }}>to {message.targets.map((t) => `@${t}`).join(", ")}</Text>
        ) : null}
        <Text style={{ color: colors.foregroundMuted, fontSize: 11 }}>{time(message.at)}</Text>
        {status ? <Badge colors={colors} label={status.label} tone={status.tone} /> : null}
      </View>
      {body ? (
        <Text selectable style={{ color: message.text ? colors.foreground : colors.foregroundMuted, fontSize: 14, lineHeight: 20 }}>
          {body}
        </Text>
      ) : null}
      {message.error ? <Text style={{ color: message.status === "failed" ? colors.statusDanger : colors.foregroundMuted, fontSize: 12 }}>{message.error}</Text> : null}
    </View>
  );
}

export function Transcript({ colors, messages, compact }: { colors: Colors; messages: MessageView[]; compact: boolean }) {
  const scroll = useRef<ScrollView>(null);
  const nearBottom = useRef(true);
  return (
    <ScrollView
      ref={scroll}
      accessibilityLabel="Room transcript"
      style={{ flex: 1 }}
      contentContainerStyle={{ gap: 8, padding: compact ? 8 : 12, flexGrow: 1 }}
      onScroll={({ nativeEvent }) => {
        const { contentOffset, contentSize, layoutMeasurement } = nativeEvent;
        nearBottom.current = contentOffset.y + layoutMeasurement.height >= contentSize.height - 80;
      }}
      scrollEventThrottle={100}
      onContentSizeChange={() => {
        if (nearBottom.current) scroll.current?.scrollToEnd({ animated: false });
      }}
    >
      {messages.length === 0 ? (
        <View style={{ flex: 1, justifyContent: "center", alignItems: "center", gap: 6, padding: 24 }}>
          <Text style={{ color: colors.foreground, fontSize: 15, fontWeight: "600" }}>No messages yet</Text>
          <Text style={{ color: colors.foregroundMuted, fontSize: 13, textAlign: "center" }}>
            Invite participants, then send a message. A message without a mention goes to everyone; use @alias or @all to choose.
          </Text>
        </View>
      ) : (
        messages.map((message) => <MessageRow key={message.id} colors={colors} message={message} compact={compact} />)
      )}
    </ScrollView>
  );
}
