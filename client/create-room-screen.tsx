import { type PluginScreenProps, usePaseo, useRpc } from "@getpaseo/plugin/client";
import { type UseQueryResult, useQuery } from "@tanstack/react-query";
import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import { ActivityIndicator, Pressable, ScrollView, Text, TextInput, View } from "react-native";
import { roomPrepareFolderRpc } from "../shared/create-room";
import {
  CreateRoomFlow,
  MAX_TITLE_LENGTH,
  newIdempotencyKey,
  projectChoices,
  resolveWorkspaceDirectory,
  type CreateRoomState,
  type FolderDraft,
  type ProjectChoice,
} from "./create-room";
import { Button, Notice, Section, errorMessage, type Colors } from "./ui";

// Bounded so the project list scrolls on its own and Create room stays close below it.
const PROJECT_LIST_MAX_HEIGHT = 260;

export type OpenRoomPanel = (workspaceId: string) => void;

type CustomFolder = Extract<FolderDraft, { kind: "project" } | { kind: "path" }>;

/** Remounts per selected host and entry context so no folder, path or callback carries over. */
export function CreateRoomScreen(props: PluginScreenProps & { openRoomPanel: OpenRoomPanel }) {
  return <CreateRoomForm key={`${props.host.id}:${props.params.workspaceId ?? ""}`} {...props} />;
}

function CreateRoomForm({ theme, layout, host, params, navigation, openRoomPanel }: PluginScreenProps & { openRoomPanel: OpenRoomPanel }) {
  const colors = theme.colors;
  const compact = layout.compact;
  const paseo = usePaseo();
  const prepareFolder = useRpc(roomPrepareFolderRpc);
  // Present only when opened by "New Agent Room here"; the directory is a display hint, re-read on Create.
  const context = params.workspaceId
    ? { workspaceId: params.workspaceId, directory: params.directory ?? "", name: params.name || "this workspace" }
    : null;

  // The flow lives as long as this form; it reads the current connection when it runs.
  const latest = useRef({ paseo, prepareFolder, openRoomPanel, hostLabel: host.label });
  latest.current = { paseo, prepareFolder, openRoomPanel, hostLabel: host.label };
  const [flow] = useState(
    () =>
      new CreateRoomFlow(host.id, {
        prepareAutoFolder: async (key) => (await latest.current.prepareFolder({ key })).path,
        resolveWorkspaceDirectory: (workspaceId) =>
          resolveWorkspaceDirectory(latest.current.paseo, workspaceId, latest.current.hostLabel),
        async createWorkspace({ title, source, idempotencyKey }) {
          const workspace = await latest.current.paseo.workspaces.create({ title, source, idempotencyKey });
          return { id: workspace.id, directory: workspace.directory };
        },
        openRoom: (workspaceId) => latest.current.openRoomPanel(workspaceId),
        sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
        newKey: newIdempotencyKey,
      }),
  );
  useEffect(() => {
    flow.activate();
    return () => flow.dispose();
  }, [flow]);
  const state = useSyncExternalStore(
    (listener) => flow.subscribe(listener),
    () => flow.state,
  );

  const [title, setTitle] = useState("");
  const [custom, setCustom] = useState<CustomFolder | null>(null);
  const [path, setPath] = useState("");
  const [search, setSearch] = useState("");

  // The picker is always shown, so registered projects load with the form.
  const projectsQuery = useQuery({
    queryKey: ["agent-room-projects", host.id],
    queryFn: async () => projectChoices((await paseo.projects.list()).projects),
    staleTime: 30_000,
  });
  const projects = projectsQuery.data ?? [];

  const locked = state.phase !== "editing" && state.phase !== "create_failed";
  const errors = state.phase === "editing" ? state.errors : {};
  const defaultFolder: FolderDraft = context ? { kind: "workspace", workspaceId: context.workspaceId } : { kind: "auto" };

  const submit = () => {
    const folder: FolderDraft = custom?.kind === "path" ? { kind: "path", path } : (custom ?? defaultFolder);
    void flow.submit({ title, folder }, projects);
  };
  const edit = (apply: () => void) => {
    apply();
    flow.edited();
  };

  return (
    <ScrollView
      style={{ flex: 1, backgroundColor: colors.surface0 }}
      contentContainerStyle={{ padding: compact ? 16 : 24, gap: compact ? 16 : 20, maxWidth: 720, width: "100%", alignSelf: "center" }}
      keyboardShouldPersistTaps="handled"
    >
      <View style={{ gap: 4 }}>
        <Text accessibilityRole="header" style={{ color: colors.foreground, fontSize: compact ? 18 : 20, fontWeight: "700" }}>
          New Agent Room
        </Text>
        <Text style={{ color: colors.foregroundMuted, fontSize: 13 }}>
          Creates a new local workspace on {host.label} with no agents, then opens its Agent Room. Invite participants from the room.
        </Text>
      </View>

      <Section colors={colors} title="Room name">
        <Field
          colors={colors}
          label="Room name, also used as the workspace title"
          value={title}
          placeholder="Design review"
          editable={!locked}
          error={errors.title}
          maxLength={MAX_TITLE_LENGTH}
          onChangeText={(value) => edit(() => setTitle(value))}
          onSubmitEditing={submit}
        />
      </Section>

      <Section colors={colors} title="Folder">
        <FolderSummary
          colors={colors}
          hostLabel={host.label}
          context={context}
          custom={custom}
          path={path}
          project={custom?.kind === "project" ? projects.find((p) => p.projectId === custom.projectId) : undefined}
        />
        {errors.folder && custom?.kind !== "path" ? (
          <Text accessibilityRole="alert" style={{ color: colors.statusDanger, fontSize: 12 }}>
            {errors.folder}
          </Text>
        ) : null}
        <FolderPicker
          colors={colors}
          hostLabel={host.label}
          context={context}
          locked={locked}
          query={projectsQuery}
          custom={custom}
          path={path}
          search={search}
          pathError={custom?.kind === "path" ? errors.folder : undefined}
          onDefault={() => edit(() => setCustom(null))}
          onChoose={(choice) => edit(() => setCustom(choice))}
          onPath={(value) => edit(() => setPath(value))}
          onSearch={setSearch}
          onSubmit={submit}
        />
      </Section>

      <Status colors={colors} state={state} />

      <Actions
        colors={colors}
        state={state}
        onCreate={submit}
        onReopen={() => void flow.reopen()}
        onOpenWorkspace={
          navigation && (state.phase === "open_failed" || state.phase === "opened")
            ? () => navigation.openWorkspace({ workspaceId: state.created.workspaceId })
            : null
        }
        onStartOver={() => {
          flow.startOver();
          setTitle("");
          setCustom(null);
          setPath("");
          setSearch("");
        }}
      />
    </ScrollView>
  );
}

function FolderSummary({
  colors,
  hostLabel,
  context,
  custom,
  path,
  project,
}: {
  colors: Colors;
  hostLabel: string;
  context: { directory: string; name: string } | null;
  custom: CustomFolder | null;
  path: string;
  project: ProjectChoice | undefined;
}) {
  const shared = "This folder is used directly, so other workspaces using it share the same files.";
  let heading: string;
  let detail: string | null;
  let note: string;
  if (custom?.kind === "project") {
    heading = project ? `Project ${project.name}` : "Selected project";
    detail = project?.rootPath ?? null;
    note = shared;
  } else if (custom?.kind === "path") {
    heading = "Other folder";
    detail = path.trim() || "No path entered yet.";
    note = `${shared} The path is on ${hostLabel}.`;
  } else if (context) {
    heading = `Folder of ${context.name}`;
    detail = context.directory || null;
    note = `${shared} Its current folder is checked again on ${hostLabel} when you press Create.`;
  } else {
    heading = "A new private folder for this room";
    detail = null;
    note = "Created automatically with the room. Choose a project or Other folder below to work in an existing folder.";
  }
  return (
    <View
      accessible
      accessibilityLabel={`Folder: ${heading}${detail ? `, ${detail}` : ""}`}
      style={{ gap: 2, padding: 10, borderRadius: 8, borderWidth: 1, borderColor: colors.border, backgroundColor: colors.surface1 }}
    >
      <Text style={{ color: colors.foregroundMuted, fontSize: 12 }}>Folder</Text>
      <Text numberOfLines={1} style={{ color: colors.foreground, fontSize: 13, fontWeight: "600" }}>
        {heading}
      </Text>
      {detail ? (
        <Text numberOfLines={2} style={{ color: colors.foreground, fontSize: 12 }}>
          {detail}
        </Text>
      ) : null}
      <Text style={{ color: colors.foregroundMuted, fontSize: 12 }}>{note}</Text>
    </View>
  );
}

function FolderPicker({
  colors,
  hostLabel,
  context,
  locked,
  query: projectsQuery,
  custom,
  path,
  search,
  pathError,
  onDefault,
  onChoose,
  onPath,
  onSearch,
  onSubmit,
}: {
  colors: Colors;
  hostLabel: string;
  context: { directory: string; name: string } | null;
  locked: boolean;
  query: UseQueryResult<ProjectChoice[]>;
  custom: CustomFolder | null;
  path: string;
  search: string;
  pathError?: string;
  onDefault: () => void;
  onChoose: (choice: CustomFolder) => void;
  onPath: (value: string) => void;
  onSearch: (value: string) => void;
  onSubmit: () => void;
}) {
  const projects = projectsQuery.data ?? [];
  // Every match renders in the scrolling list; validation still checks the complete live project list.
  const query = search.trim().toLowerCase();
  const matches = query
    ? projects.filter((p) => p.name.toLowerCase().includes(query) || p.rootPath.toLowerCase().includes(query))
    : projects;
  const selectedHidden =
    custom?.kind === "project" && !matches.some((p) => p.projectId === custom.projectId);
  const noun = projects.length === 1 ? "project" : "projects";
  const count = query ? `${matches.length} of ${projects.length} ${noun} match.` : `${projects.length} ${noun}.`;

  return (
    <View accessibilityRole="radiogroup" accessibilityLabel={`Folder on ${hostLabel}`} style={{ gap: 8 }}>
      <FolderRow
        colors={colors}
        label={context ? `Folder of ${context.name}` : "New private folder"}
        detail={context ? context.directory || "Checked on Create" : "Created with the room"}
        selected={custom === null}
        disabled={locked}
        onPress={onDefault}
      />
      <FolderRow
        colors={colors}
        label="Other folder"
        detail={`Enter an absolute path on ${hostLabel}`}
        selected={custom?.kind === "path"}
        disabled={locked}
        onPress={() => onChoose({ kind: "path", path })}
      />
      {custom?.kind === "path" ? (
        <Field
          colors={colors}
          label={`Folder path on ${hostLabel}`}
          value={path}
          placeholder="/absolute/path/to/folder"
          editable={!locked}
          error={pathError}
          onChangeText={onPath}
          onSubmitEditing={onSubmit}
        />
      ) : null}

      <View style={{ flexDirection: "row", alignItems: "baseline", justifyContent: "space-between", gap: 8, marginTop: 4 }}>
        <Text style={{ color: colors.foreground, fontSize: 13, fontWeight: "600" }}>Registered projects on {hostLabel}</Text>
        {projects.length > 0 ? (
          <Text accessibilityLiveRegion="polite" style={{ color: colors.foregroundMuted, fontSize: 12 }}>
            {count}
          </Text>
        ) : null}
      </View>
      {projectsQuery.isPending ? (
        <View style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
          <ActivityIndicator color={colors.foregroundMuted} />
          <Text style={{ color: colors.foregroundMuted, fontSize: 13 }}>Loading projects…</Text>
        </View>
      ) : null}
      {projectsQuery.isError ? (
        <View style={{ gap: 8 }}>
          <Notice colors={colors} tone="warning" text={`Could not load projects: ${errorMessage(projectsQuery.error)}`} />
          <View style={{ flexDirection: "row" }}>
            <Button colors={colors} label="Retry" compact onPress={() => void projectsQuery.refetch()} />
          </View>
        </View>
      ) : null}
      {projectsQuery.isSuccess && projects.length === 0 ? (
        <Text style={{ color: colors.foregroundMuted, fontSize: 12 }}>
          No projects are registered on {hostLabel}. Choose Other folder to enter a path.
        </Text>
      ) : null}
      {projects.length > 0 ? (
        <Field
          colors={colors}
          label="Search projects by name or folder"
          value={search}
          placeholder="Project name or folder"
          editable={!locked}
          onChangeText={onSearch}
          onSubmitEditing={() => {}}
        />
      ) : null}
      {selectedHidden ? (
        <Text style={{ color: colors.foregroundMuted, fontSize: 12 }}>
          The selected project is hidden by the search; it stays selected.
        </Text>
      ) : null}
      {query && projects.length > 0 && matches.length === 0 ? (
        <Text style={{ color: colors.foregroundMuted, fontSize: 12 }}>
          No projects match "{search.trim()}". Choose Other folder to enter a path.
        </Text>
      ) : null}
      {matches.length > 0 ? (
        <ScrollView
          nestedScrollEnabled
          keyboardShouldPersistTaps="handled"
          style={{
            maxHeight: PROJECT_LIST_MAX_HEIGHT,
            borderWidth: 1,
            borderColor: colors.border,
            borderRadius: 8,
            backgroundColor: colors.surface1,
          }}
          contentContainerStyle={{ padding: 4, gap: 2 }}
        >
          {matches.map((project) => (
            <FolderRow
              key={project.projectId}
              colors={colors}
              flat
              label={project.name}
              detail={project.rootPath}
              selected={custom?.kind === "project" && custom.projectId === project.projectId}
              disabled={locked}
              onPress={() => onChoose({ kind: "project", projectId: project.projectId })}
            />
          ))}
        </ScrollView>
      ) : null}
    </View>
  );
}

/** One full-width radio option: a name and the folder path that tells similar names apart. */
function FolderRow({
  colors,
  label,
  detail,
  selected,
  disabled,
  flat = false,
  onPress,
}: {
  colors: Colors;
  label: string;
  detail: string;
  selected: boolean;
  disabled: boolean;
  flat?: boolean;
  onPress: () => void;
}) {
  return (
    <Pressable
      accessibilityRole="radio"
      accessibilityLabel={`${label}, ${detail}`}
      accessibilityState={{ selected, checked: selected, disabled }}
      disabled={disabled}
      onPress={onPress}
      style={({ pressed }) => ({
        flexDirection: "row",
        alignItems: "center",
        gap: 10,
        minHeight: 44,
        paddingVertical: 6,
        paddingHorizontal: 10,
        borderRadius: flat ? 6 : 8,
        borderWidth: flat ? 0 : 1,
        borderColor: selected ? colors.accent : colors.border,
        backgroundColor: selected ? colors.surface2 : flat ? "transparent" : colors.surface1,
        opacity: disabled ? 0.45 : pressed ? 0.8 : 1,
      })}
    >
      <View
        style={{
          width: 16,
          height: 16,
          borderRadius: 8,
          borderWidth: 2,
          borderColor: selected ? colors.accent : colors.foregroundMuted,
          alignItems: "center",
          justifyContent: "center",
        }}
      >
        {selected ? <View style={{ width: 8, height: 8, borderRadius: 4, backgroundColor: colors.accent }} /> : null}
      </View>
      <View style={{ flex: 1, minWidth: 0 }}>
        <Text numberOfLines={1} style={{ color: colors.foreground, fontSize: 13, fontWeight: selected ? "600" : "400" }}>
          {label}
        </Text>
        <Text numberOfLines={2} style={{ color: colors.foregroundMuted, fontSize: 11 }}>
          {detail}
        </Text>
      </View>
    </Pressable>
  );
}

function Field({
  colors,
  label,
  value,
  placeholder,
  editable,
  error,
  maxLength,
  onChangeText,
  onSubmitEditing,
}: {
  colors: Colors;
  label: string;
  value: string;
  placeholder: string;
  editable: boolean;
  error?: string;
  maxLength?: number;
  onChangeText: (value: string) => void;
  onSubmitEditing: () => void;
}) {
  return (
    <View style={{ gap: 4 }}>
      <Text style={{ color: colors.foregroundMuted, fontSize: 12 }}>{label}</Text>
      <TextInput
        accessibilityLabel={label}
        accessibilityState={{ disabled: !editable }}
        value={value}
        placeholder={placeholder}
        placeholderTextColor={colors.foregroundMuted}
        editable={editable}
        maxLength={maxLength}
        autoCapitalize="none"
        autoCorrect={false}
        onChangeText={onChangeText}
        onSubmitEditing={onSubmitEditing}
        style={{
          color: colors.foreground,
          backgroundColor: colors.surface1,
          borderWidth: 1,
          borderColor: error ? colors.statusDanger : colors.border,
          borderRadius: 8,
          paddingHorizontal: 10,
          paddingVertical: 8,
          fontSize: 14,
          opacity: editable ? 1 : 0.6,
        }}
      />
      {error ? (
        <Text accessibilityRole="alert" style={{ color: colors.statusDanger, fontSize: 12 }}>
          {error}
        </Text>
      ) : null}
    </View>
  );
}

function Status({ colors, state }: { colors: Colors; state: CreateRoomState }) {
  switch (state.phase) {
    case "preparing":
      return (
        <Progress
          colors={colors}
          text={state.folderSource === "workspace" ? "Checking the workspace folder…" : "Preparing the room folder…"}
        />
      );
    case "creating":
      return <Progress colors={colors} text={`Creating workspace in ${state.path}…`} />;
    case "opening":
      return <Progress colors={colors} text={`Workspace "${state.created.title}" created. Opening Agent Room…`} />;
    case "create_failed":
      return (
        <Notice
          colors={colors}
          tone="danger"
          text={`${state.stage === "folder" ? "Could not prepare the folder" : "Could not create the workspace"}: ${state.error}`}
        />
      );
    case "open_failed":
      return (
        <Notice
          colors={colors}
          tone="warning"
          text={`Workspace "${state.created.title}" was created at ${state.created.path}, but Agent Room did not open: ${state.error}`}
        />
      );
    case "opened":
      return (
        <Text accessibilityRole="alert" style={{ color: colors.foreground, fontSize: 13 }}>
          Agent Room opened in "{state.created.title}" at {state.created.path}.
        </Text>
      );
    case "editing":
      return null;
  }
}

function Progress({ colors, text }: { colors: Colors; text: string }) {
  return (
    <View accessibilityRole="progressbar" accessibilityLabel={text} style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
      <ActivityIndicator color={colors.accent} />
      <Text style={{ color: colors.foreground, fontSize: 13 }}>{text}</Text>
    </View>
  );
}

function Actions({
  colors,
  state,
  onCreate,
  onReopen,
  onOpenWorkspace,
  onStartOver,
}: {
  colors: Colors;
  state: CreateRoomState;
  onCreate: () => void;
  onReopen: () => void;
  onOpenWorkspace: (() => void) | null;
  onStartOver: () => void;
}) {
  const row = { flexDirection: "row" as const, flexWrap: "wrap" as const, gap: 8 };
  if (state.phase === "open_failed" || state.phase === "opened") {
    return (
      <View style={row}>
        <Button
          colors={colors}
          variant="primary"
          label="Open Agent Room"
          accessibilityLabel={`Open Agent Room in ${state.created.title}`}
          onPress={onReopen}
        />
        {onOpenWorkspace ? <Button colors={colors} label="Open workspace" onPress={onOpenWorkspace} /> : null}
        <Button colors={colors} label="New room" accessibilityLabel="Start another new room" onPress={onStartOver} />
      </View>
    );
  }
  const busy = state.phase === "preparing" || state.phase === "creating" || state.phase === "opening";
  return (
    <View style={row}>
      <Button
        colors={colors}
        variant="primary"
        label={busy ? "Creating…" : state.phase === "create_failed" ? "Try again" : "Create room"}
        accessibilityLabel={state.phase === "create_failed" ? "Try creating the room again" : "Create room"}
        disabled={busy}
        onPress={onCreate}
      />
    </View>
  );
}
