import { type ReactNode, useMemo, useState } from "react";
import { ScrollView, Text, TextInput, View } from "react-native";
import {
  normalizeAlias,
  validateAlias,
  type CatalogProvider,
  type ParticipantConfig,
} from "../shared/room";
import { Button, Chip, type Colors } from "./ui";

export interface ParticipantFormProps {
  colors: Colors;
  compact: boolean;
  catalog: CatalogProvider[] | undefined;
  catalogLoading: boolean;
  catalogError: string | null;
  onRefreshCatalog: () => void;
  /** Present when editing an existing participant. */
  initial?: { alias: string; config: ParticipantConfig };
  takenAliases: string[];
  busy: boolean;
  onSubmit: (alias: string, config: ParticipantConfig) => void;
  onCancel: () => void;
}

function ChipRow({ children, compact }: { children: ReactNode; compact: boolean }) {
  if (compact) {
    return (
      <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={{ gap: 6 }}>
        {children}
      </ScrollView>
    );
  }
  return <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 6 }}>{children}</View>;
}

export function ParticipantForm(props: ParticipantFormProps) {
  const { colors, compact, catalog, initial } = props;
  const editing = initial !== undefined;
  const [alias, setAlias] = useState(initial?.alias ?? "");
  const [providerId, setProviderId] = useState<string | null>(initial?.config.provider ?? null);
  const [modelId, setModelId] = useState<string | null>(initial?.config.model ?? null);
  const [modeId, setModeId] = useState<string | null>(initial?.config.modeId ?? null);
  const [thinkingId, setThinkingId] = useState<string | null>(initial?.config.thinkingOptionId ?? null);

  const provider = useMemo(() => catalog?.find((p) => p.provider === providerId) ?? null, [catalog, providerId]);
  const model = provider?.models.find((m) => m.id === modelId) ?? null;
  const normalized = normalizeAlias(alias);
  const aliasProblem = editing ? null : alias.length === 0 ? null : validateAlias(normalized, props.takenAliases);
  const modeMissing = provider !== null && provider.modes.length > 0 && !provider.modes.some((m) => m.id === modeId);
  const canSubmit =
    !props.busy &&
    provider !== null &&
    provider.available &&
    model !== null &&
    !modeMissing &&
    (editing || (normalized.length > 0 && aliasProblem === null));

  const label = { color: colors.foregroundMuted, fontSize: 12, fontWeight: "600" as const };
  const hint = { color: colors.foregroundMuted, fontSize: 12 };

  function chooseProvider(next: CatalogProvider) {
    setProviderId(next.provider);
    setModelId(null);
    setThinkingId(null);
    // Preselect the provider's reported default mode visibly; the user can change it.
    setModeId(next.modes.length > 0 ? (next.defaultModeId ?? null) : null);
    if (!editing && alias.length === 0) setAlias(normalizeAlias(next.provider).replace(/[^a-z0-9_-]/g, "").slice(0, 24));
  }

  return (
    <View
      accessibilityLabel={editing ? `Edit settings for @${initial.alias}` : "Invite a participant"}
      style={{ gap: 10, padding: 12, borderRadius: 10, borderWidth: 1, borderColor: colors.border, backgroundColor: colors.surface1 }}
    >
      <Text style={{ color: colors.foreground, fontSize: 14, fontWeight: "700" }}>
        {editing ? `Settings for @${initial.alias}` : "Invite a participant"}
      </Text>

      {!editing ? (
        <View style={{ gap: 4 }}>
          <Text style={label}>Alias</Text>
          <TextInput
            accessibilityLabel="Participant alias"
            value={alias}
            onChangeText={setAlias}
            autoCapitalize="none"
            autoCorrect={false}
            placeholder="reviewer"
            placeholderTextColor={colors.foregroundMuted}
            style={{
              color: colors.foreground,
              borderWidth: 1,
              borderColor: aliasProblem ? colors.statusDanger : colors.border,
              borderRadius: 8,
              paddingHorizontal: 10,
              paddingVertical: 8,
              backgroundColor: colors.surface0,
            }}
          />
          {aliasProblem ? <Text style={{ color: colors.statusDanger, fontSize: 12 }}>{aliasProblem}</Text> : null}
        </View>
      ) : null}

      <View style={{ gap: 4 }}>
        <View style={{ flexDirection: "row", justifyContent: "space-between", alignItems: "center" }}>
          <Text style={label}>Provider</Text>
          <Button colors={colors} compact label="Refresh" accessibilityLabel="Refresh provider catalog" onPress={props.onRefreshCatalog} disabled={props.catalogLoading} />
        </View>
        {props.catalogError ? <Text style={{ color: colors.statusDanger, fontSize: 12 }}>{props.catalogError}</Text> : null}
        {props.catalogLoading && !catalog ? <Text style={hint}>Loading providers…</Text> : null}
        <ChipRow compact={compact}>
          {(catalog ?? []).map((entry) => (
            <Chip
              key={entry.provider}
              colors={colors}
              label={entry.label}
              detail={entry.available ? null : entry.unavailableReason}
              selected={entry.provider === providerId}
              disabled={!entry.available}
              onPress={() => chooseProvider(entry)}
              accessibilityLabel={entry.available ? `Provider ${entry.label}` : `Provider ${entry.label}, unavailable: ${entry.unavailableReason ?? "not ready"}`}
            />
          ))}
        </ChipRow>
      </View>

      {provider ? (
        <View style={{ gap: 4 }}>
          <Text style={label}>Model (required)</Text>
          <ChipRow compact={compact}>
            {provider.models.map((entry) => (
              <Chip
                key={entry.id}
                colors={colors}
                label={entry.label}
                detail={entry.label === entry.id ? null : entry.id}
                selected={entry.id === modelId}
                onPress={() => {
                  setModelId(entry.id);
                  setThinkingId(null);
                }}
                accessibilityLabel={`Model ${entry.label}`}
              />
            ))}
          </ChipRow>
        </View>
      ) : null}

      {provider ? (
        <View style={{ gap: 4 }}>
          <Text style={label}>Permission mode</Text>
          {provider.modes.length > 0 ? (
            <ChipRow compact={compact}>
              {provider.modes.map((entry) => (
                <Chip
                  key={entry.id}
                  colors={colors}
                  label={entry.label}
                  detail={entry.isDefault ? "Provider default" : null}
                  selected={entry.id === modeId}
                  onPress={() => setModeId(entry.id)}
                  accessibilityLabel={`Permission mode ${entry.label}${entry.isDefault ? ", provider default" : ""}`}
                />
              ))}
            </ChipRow>
          ) : (
            <Text style={hint}>{provider.label} reports no permission modes. Its own settings decide what it may do.</Text>
          )}
          <Text style={hint}>The room applies this mode as the provider defines it and adds no restrictions of its own.</Text>
        </View>
      ) : null}

      {model && model.thinkingOptions.length > 0 ? (
        <View style={{ gap: 4 }}>
          <Text style={label}>Thinking</Text>
          <ChipRow compact={compact}>
            <Chip colors={colors} label="Model default" selected={thinkingId === null} onPress={() => setThinkingId(null)} accessibilityLabel="Thinking: model default" />
            {model.thinkingOptions.map((entry) => (
              <Chip
                key={entry.id}
                colors={colors}
                label={entry.label}
                selected={entry.id === thinkingId}
                onPress={() => setThinkingId(entry.id)}
                accessibilityLabel={`Thinking ${entry.label}`}
              />
            ))}
          </ChipRow>
        </View>
      ) : null}

      {editing ? (
        <Text style={hint}>Saving starts a new dedicated agent for this participant before its next turn. A reply in progress keeps its current settings.</Text>
      ) : null}

      <View style={{ flexDirection: "row", gap: 8, justifyContent: "flex-end" }}>
        <Button colors={colors} label="Cancel" onPress={props.onCancel} />
        <Button
          colors={colors}
          variant="primary"
          label={props.busy ? "Saving…" : editing ? "Save settings" : "Invite"}
          accessibilityLabel={editing ? `Save settings for @${initial.alias}` : "Invite participant"}
          disabled={!canSubmit}
          onPress={() => {
            if (!provider || !model) return;
            props.onSubmit(editing ? initial.alias : normalized, {
              provider: provider.provider,
              model: model.id,
              modeId: provider.modes.length > 0 ? modeId : null,
              thinkingOptionId: thinkingId,
            });
          }}
        />
      </View>
    </View>
  );
}
