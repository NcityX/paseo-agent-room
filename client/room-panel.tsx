import { type PluginWorkspacePanelProps, useRpc } from "@getpaseo/plugin/client";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useRef, useState } from "react";
import { ScrollView, Text, View } from "react-native";
import {
  roomAddParticipantRpc,
  roomCatalogRpc,
  roomClearRpc,
  roomGetRpc,
  roomRecoverParticipantRpc,
  roomRemoveParticipantRpc,
  roomSendRpc,
  roomSettingsRpc,
  roomStopRpc,
  roomUpdateParticipantRpc,
  type ParticipantConfig,
  type RoomSettings,
  type RoomView,
} from "../shared/room";
import { Composer } from "./composer";
import { ParticipantForm } from "./participant-form";
import { ParticipantCard } from "./participants";
import { Transcript } from "./transcript";
import { Button, Notice, Section, errorMessage } from "./ui";

type FormState = { kind: "closed" } | { kind: "add" } | { kind: "edit"; participantId: string };

export function RoomPanel({ theme, layout, workspaceId, navigation }: PluginWorkspacePanelProps) {
  const colors = theme.colors;
  const compact = layout.compact;
  const queryClient = useQueryClient();
  const roomKey = ["agent-room", workspaceId];

  const getRoom = useRpc(roomGetRpc);
  const getCatalog = useRpc(roomCatalogRpc);
  const addParticipant = useRpc(roomAddParticipantRpc);
  const updateParticipant = useRpc(roomUpdateParticipantRpc);
  const removeParticipant = useRpc(roomRemoveParticipantRpc);
  const recoverParticipant = useRpc(roomRecoverParticipantRpc);
  const sendMessage = useRpc(roomSendRpc);
  const stopRoom = useRpc(roomStopRpc);
  const saveSettings = useRpc(roomSettingsRpc);
  const clearRoom = useRpc(roomClearRpc);

  const room = useQuery({
    queryKey: roomKey,
    queryFn: () => getRoom({ workspaceId }),
    refetchInterval: (query) => (query.state.data?.run ? 800 : 5000),
  });
  const [form, setForm] = useState<FormState>({ kind: "closed" });
  const [refreshCatalog, setRefreshCatalog] = useState(0);
  const catalog = useQuery({
    queryKey: ["agent-room-catalog", workspaceId, refreshCatalog],
    queryFn: () => getCatalog({ workspaceId, refresh: refreshCatalog > 0 }),
    enabled: form.kind !== "closed",
    staleTime: 60_000,
  });

  const [draft, setDraft] = useState("");
  const [notice, setNotice] = useState<string | null>(null);
  // Local settings only while a save is in flight; otherwise the server's value is shown.
  const [settingsDraft, setSettingsDraft] = useState<RoomSettings | null>(null);
  const settingsSeq = useRef(0);
  const [showParticipants, setShowParticipants] = useState(!compact);

  const apply = (view: RoomView) => queryClient.setQueryData(roomKey, view);
  const mutation = useMutation({
    mutationFn: (task: () => Promise<RoomView>) => task(),
    onSuccess: (view) => {
      apply(view);
      setNotice(null);
    },
    onError: (error) => setNotice(errorMessage(error)),
  });
  const run = (task: () => Promise<RoomView>, after?: () => void) =>
    mutation.mutate(task, { onSuccess: () => after?.() });

  const view = room.data;
  const effectiveSettings = settingsDraft ?? view?.settings ?? { autoFollowup: true, maxTurns: 6 };
  const aliases = view?.participants.map((p) => p.alias) ?? [];
  const editing = form.kind === "edit" ? view?.participants.find((p) => p.id === form.participantId) : undefined;

  function changeSettings(next: RoomSettings) {
    const seq = ++settingsSeq.current;
    setSettingsDraft(next);
    saveSettings({ workspaceId, settings: next })
      .then((saved) => {
        apply(saved);
        // Only the newest change hands control back to the server value.
        if (seq === settingsSeq.current) setSettingsDraft(null);
      })
      .catch((error) => {
        setNotice(`Settings were not saved: ${errorMessage(error)}`);
        if (seq === settingsSeq.current) {
          setSettingsDraft(null);
          void queryClient.invalidateQueries({ queryKey: roomKey });
        }
      });
  }

  function submitForm(alias: string, config: ParticipantConfig) {
    if (form.kind === "add") run(() => addParticipant({ workspaceId, alias, config }), () => setForm({ kind: "closed" }));
    else if (form.kind === "edit") {
      run(() => updateParticipant({ workspaceId, participantId: form.participantId, config }), () => setForm({ kind: "closed" }));
    }
  }

  const activeParticipant = view?.run?.activeAlias ? view.participants.find((p) => p.alias === view.run?.activeAlias) : undefined;
  const waitingPermission = activeParticipant?.state === "waiting_permission";
  const status = view?.run
    ? view.run.activeAlias
      ? `@${view.run.activeAlias} ${waitingPermission ? "is waiting for permission" : "is replying"} · turn ${view.run.turnsUsed} of ${view.run.maxTurns}${view.run.queuedAliases.length > 0 ? ` · next ${view.run.queuedAliases.map((a) => `@${a}`).join(", ")}` : ""}`
      : `Starting · ${view.run.turnsUsed} of ${view.run.maxTurns} turns`
    : view && view.blockedBy.length > 0
      ? `Waiting for ${view.blockedBy.map((a) => `@${a}`).join(", ")} to confirm an earlier turn stopped`
      : "Idle";

  const participantsSection = view ? (
    <Section
      colors={colors}
      title={`Participants (${view.participants.length})`}
      right={
        form.kind === "closed" ? (
          <Button colors={colors} compact variant="primary" label="Invite" accessibilityLabel="Invite a participant" onPress={() => setForm({ kind: "add" })} />
        ) : null
      }
    >
      {form.kind !== "closed" ? (
        <ParticipantForm
          key={form.kind === "edit" ? form.participantId : "add"}
          colors={colors}
          compact={compact}
          catalog={catalog.data?.providers}
          catalogLoading={catalog.isFetching}
          catalogError={catalog.error ? errorMessage(catalog.error) : null}
          onRefreshCatalog={() => setRefreshCatalog((n) => n + 1)}
          initial={editing ? { alias: editing.alias, config: editing.pendingConfig ?? editing.config } : undefined}
          takenAliases={aliases}
          busy={mutation.isPending}
          onSubmit={submitForm}
          onCancel={() => setForm({ kind: "closed" })}
        />
      ) : null}
      {view.participants.length === 0 && form.kind === "closed" ? (
        <Text style={{ color: colors.foregroundMuted, fontSize: 13 }}>
          No participants yet. Each one gets its own dedicated agent in this workspace; your existing agents are never used.
        </Text>
      ) : null}
      {view.participants.map((participant) => (
        <ParticipantCard
          key={participant.id}
          colors={colors}
          participant={participant}
          busy={mutation.isPending}
          onEdit={() => setForm({ kind: "edit", participantId: participant.id })}
          onRemove={() => run(() => removeParticipant({ workspaceId, participantId: participant.id }))}
          onRecover={() => run(() => recoverParticipant({ workspaceId, participantId: participant.id }))}
          onOpenAgent={
            navigation && participant.agentId
              ? () => navigation.openAgent({ agentId: participant.agentId! })
              : undefined
          }
        />
      ))}
    </Section>
  ) : null;

  return (
    <View style={{ flex: 1, backgroundColor: colors.surface0 }}>
      <View
        style={{
          flexDirection: "row",
          alignItems: "center",
          gap: 8,
          paddingHorizontal: compact ? 10 : 16,
          paddingVertical: compact ? 8 : 10,
          borderBottomWidth: 1,
          borderBottomColor: colors.border,
        }}
      >
        <View style={{ flex: 1, gap: 2 }}>
          <Text accessibilityRole="header" style={{ color: colors.foreground, fontSize: compact ? 16 : 18, fontWeight: "700" }}>
            Agent Room
          </Text>
          <Text accessibilityLiveRegion="polite" numberOfLines={1} style={{ color: colors.foregroundMuted, fontSize: 12 }}>
            {status}
          </Text>
        </View>
        {waitingPermission && navigation && activeParticipant?.agentId ? (
          <Button
            colors={colors}
            compact
            variant="primary"
            label="Open agent"
            accessibilityLabel={`Open the agent for @${activeParticipant.alias} to answer its permission request`}
            onPress={() => navigation.openAgent({ agentId: activeParticipant.agentId! })}
          />
        ) : null}
        {compact ? (
          <Button
            colors={colors}
            compact
            label={showParticipants ? "Hide people" : `People (${aliases.length})`}
            accessibilityLabel={showParticipants ? "Hide participants" : "Show participants"}
            onPress={() => setShowParticipants((v) => !v)}
          />
        ) : null}
        {view && !view.run && view.messages.length > 0 ? (
          <Button colors={colors} compact label="Clear" accessibilityLabel="Clear the room transcript" onPress={() => run(() => clearRoom({ workspaceId }))} disabled={mutation.isPending} />
        ) : null}
      </View>

      <View style={{ gap: 8, paddingHorizontal: compact ? 8 : 16, paddingTop: notice || view?.persistError || room.error || (view && view.blockedBy.length > 0 && !view.run) ? 8 : 0 }}>
        {room.error ? <Notice colors={colors} tone="danger" text={`Could not load the room: ${errorMessage(room.error)}`} /> : null}
        {view?.persistError ? <Notice colors={colors} tone="danger" text={view.persistError} /> : null}
        {view && view.blockedBy.length > 0 && !view.run ? (
          <Notice
            colors={colors}
            tone="warning"
            text={`${view.blockedBy.map((a) => `@${a}`).join(", ")} may still be running a turn that was interrupted or started before a restart. New messages are refused until it is idle; sending checks again.`}
          />
        ) : null}
        {notice ? <Notice colors={colors} tone="warning" text={notice} onDismiss={() => setNotice(null)} /> : null}
      </View>

      {!view ? (
        <View style={{ flex: 1, alignItems: "center", justifyContent: "center" }}>
          <Text style={{ color: colors.foregroundMuted }}>{room.isLoading ? "Loading room…" : "Room unavailable."}</Text>
        </View>
      ) : (
        <View style={{ flex: 1, flexDirection: compact ? "column" : "row" }}>
          {compact && showParticipants ? (
            <ScrollView style={{ maxHeight: 360, borderBottomWidth: 1, borderBottomColor: colors.border }} contentContainerStyle={{ gap: 8, padding: 8 }}>
              {participantsSection}
            </ScrollView>
          ) : null}
          <View style={{ flex: 1 }}>
            <Transcript colors={colors} messages={view.messages} compact={compact} />
            <Composer
              colors={colors}
              compact={compact}
              draft={draft}
              onDraft={setDraft}
              aliases={aliases}
              settings={effectiveSettings}
              onSettings={changeSettings}
              running={view.run !== null}
              busy={mutation.isPending}
              onSend={() => {
                const text = draft;
                run(() => sendMessage({ workspaceId, text, settings: effectiveSettings }), () => setDraft(""));
              }}
              onStop={() => run(() => stopRoom({ workspaceId }))}
            />
          </View>
          {!compact ? (
            <ScrollView
              style={{ width: 320, flexGrow: 0, borderLeftWidth: 1, borderLeftColor: colors.border }}
              contentContainerStyle={{ gap: 8, padding: 12 }}
            >
              {participantsSection}
            </ScrollView>
          ) : null}
        </View>
      )}
    </View>
  );
}
