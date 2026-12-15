import { Pressable, ScrollView, Text, TextInput, View } from "react-native";
import { MAX_TURNS_LIMIT, parseMentions, type RoomSettings } from "../shared/room";
import { Button, type Colors } from "./ui";

export function Composer({
  colors,
  compact,
  draft,
  onDraft,
  aliases,
  settings,
  onSettings,
  running,
  busy,
  onSend,
  onStop,
}: {
  colors: Colors;
  compact: boolean;
  draft: string;
  onDraft: (text: string) => void;
  aliases: string[];
  settings: RoomSettings;
  onSettings: (settings: RoomSettings) => void;
  running: boolean;
  busy: boolean;
  onSend: () => void;
  onStop: () => void;
}) {
  const mentions = parseMentions(draft);
  const unknown = mentions.filter((m) => m !== "all" && !aliases.includes(m));
  const targets = mentions.length === 0 || mentions.includes("all") ? aliases : mentions.filter((m) => aliases.includes(m));
  const canSend = !busy && draft.trim().length > 0 && aliases.length > 0 && unknown.length === 0;

  function insertMention(alias: string) {
    const spacer = draft.length === 0 || /\s$/.test(draft) ? "" : " ";
    onDraft(`${draft}${spacer}@${alias} `);
  }

  const toggleLabel = settings.autoFollowup ? "On" : "Off";
  return (
    <View style={{ gap: 8, padding: compact ? 8 : 12, borderTopWidth: 1, borderTopColor: colors.border, backgroundColor: colors.surface0 }}>
      {aliases.length > 0 ? (
        <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={{ gap: 6 }}>
          {["all", ...aliases].map((alias) => (
            <Pressable
              key={alias}
              accessibilityRole="button"
              accessibilityLabel={`Insert mention @${alias}`}
              onPress={() => insertMention(alias)}
              style={({ pressed }) => ({
                paddingVertical: 4,
                paddingHorizontal: 8,
                borderRadius: 12,
                borderWidth: 1,
                borderColor: colors.border,
                backgroundColor: colors.surface1,
                opacity: pressed ? 0.7 : 1,
              })}
            >
              <Text style={{ color: colors.foreground, fontSize: 12 }}>@{alias}</Text>
            </Pressable>
          ))}
        </ScrollView>
      ) : null}
      <TextInput
        accessibilityLabel="Message to the room"
        value={draft}
        onChangeText={onDraft}
        multiline
        placeholder={aliases.length > 0 ? "Message the room. No mention sends to everyone." : "Invite a participant to start."}
        placeholderTextColor={colors.foregroundMuted}
        style={{
          color: colors.foreground,
          minHeight: compact ? 56 : 72,
          maxHeight: 180,
          borderWidth: 1,
          borderColor: unknown.length > 0 ? colors.statusDanger : colors.border,
          borderRadius: 8,
          padding: 10,
          backgroundColor: colors.surface1,
          textAlignVertical: "top",
        }}
      />
      {unknown.length > 0 ? (
        <Text style={{ color: colors.statusDanger, fontSize: 12 }}>
          Unknown {unknown.map((u) => `@${u}`).join(", ")}. Fix the mention; the room never broadcasts instead.
        </Text>
      ) : draft.trim().length > 0 && aliases.length > 0 ? (
        <Text style={{ color: colors.foregroundMuted, fontSize: 12 }}>To {targets.map((t) => `@${t}`).join(", ")}</Text>
      ) : null}
      <View style={{ flexDirection: compact ? "column" : "row", gap: 8, alignItems: compact ? "stretch" : "center", justifyContent: "space-between" }}>
        <View style={{ flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: 8 }}>
          <Pressable
            accessibilityRole="switch"
            accessibilityLabel="Automatic follow-ups between agents"
            accessibilityState={{ checked: settings.autoFollowup }}
            onPress={() => onSettings({ ...settings, autoFollowup: !settings.autoFollowup })}
            style={{ flexDirection: "row", alignItems: "center", gap: 6 }}
          >
            <View
              style={{
                width: 34,
                height: 20,
                borderRadius: 10,
                padding: 2,
                backgroundColor: settings.autoFollowup ? colors.accent : colors.surface2,
                borderWidth: 1,
                borderColor: colors.border,
                alignItems: settings.autoFollowup ? "flex-end" : "flex-start",
              }}
            >
              <View style={{ width: 14, height: 14, borderRadius: 7, backgroundColor: settings.autoFollowup ? colors.accentForeground : colors.foregroundMuted }} />
            </View>
            <Text style={{ color: colors.foreground, fontSize: 12 }}>Auto follow-up {toggleLabel}</Text>
          </Pressable>
          <View style={{ flexDirection: "row", alignItems: "center", gap: 4, opacity: settings.autoFollowup ? 1 : 0.5 }}>
            <Text style={{ color: colors.foregroundMuted, fontSize: 12 }}>Max turns</Text>
            <Button
              colors={colors}
              compact
              label="−"
              accessibilityLabel={`Decrease max turns per message, currently ${settings.maxTurns}`}
              disabled={settings.maxTurns <= 1}
              onPress={() => onSettings({ ...settings, maxTurns: settings.maxTurns - 1 })}
            />
            <Text accessibilityLabel={`Max turns per message ${settings.maxTurns}`} style={{ color: colors.foreground, fontSize: 13, minWidth: 20, textAlign: "center" }}>
              {settings.maxTurns}
            </Text>
            <Button
              colors={colors}
              compact
              label="+"
              accessibilityLabel={`Increase max turns per message, currently ${settings.maxTurns}`}
              disabled={settings.maxTurns >= MAX_TURNS_LIMIT}
              onPress={() => onSettings({ ...settings, maxTurns: settings.maxTurns + 1 })}
            />
          </View>
        </View>
        {running ? (
          <Text style={{ color: colors.foregroundMuted, fontSize: 12, flexShrink: 1 }}>
            Follow-up changes apply to your next message. Stop cancels the current run.
          </Text>
        ) : null}
        <View style={{ flexDirection: "row", gap: 8, justifyContent: "flex-end" }}>
          {running ? <Button colors={colors} variant="danger" label="Stop" accessibilityLabel="Stop all room turns" onPress={onStop} /> : null}
          <Button
            colors={colors}
            variant="primary"
            label={running ? "Send (cancels current)" : "Send"}
            accessibilityLabel={running ? "Send and cancel the current chain" : "Send message to the room"}
            disabled={!canSend}
            onPress={onSend}
          />
        </View>
      </View>
    </View>
  );
}
