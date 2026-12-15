import type { PluginTheme } from "@getpaseo/plugin";
import type { ReactNode } from "react";
import { Pressable, Text, View } from "react-native";

export type Colors = PluginTheme["colors"];

type ButtonVariant = "primary" | "secondary" | "danger";

export function Button({
  colors,
  label,
  accessibilityLabel,
  onPress,
  variant = "secondary",
  disabled = false,
  compact = false,
}: {
  colors: Colors;
  label: string;
  accessibilityLabel?: string;
  onPress: () => void;
  variant?: ButtonVariant;
  disabled?: boolean;
  compact?: boolean;
}) {
  const background =
    variant === "primary" ? colors.accent : variant === "danger" ? colors.statusDanger : colors.surface2;
  const foreground = variant === "secondary" ? colors.foreground : colors.accentForeground;
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={accessibilityLabel ?? label}
      accessibilityState={{ disabled }}
      disabled={disabled}
      onPress={onPress}
      style={({ pressed }) => ({
        paddingVertical: compact ? 6 : 8,
        paddingHorizontal: compact ? 10 : 14,
        minHeight: 32,
        justifyContent: "center",
        borderRadius: 8,
        backgroundColor: background,
        borderWidth: variant === "secondary" ? 1 : 0,
        borderColor: colors.border,
        opacity: disabled ? 0.45 : pressed ? 0.8 : 1,
      })}
    >
      <Text style={{ color: foreground, fontSize: 13, fontWeight: "600", textAlign: "center" }}>{label}</Text>
    </Pressable>
  );
}

export function Chip({
  colors,
  label,
  detail,
  selected,
  disabled = false,
  onPress,
  accessibilityLabel,
}: {
  colors: Colors;
  label: string;
  detail?: string | null;
  selected: boolean;
  disabled?: boolean;
  onPress: () => void;
  accessibilityLabel?: string;
}) {
  return (
    <Pressable
      accessibilityRole="radio"
      accessibilityLabel={accessibilityLabel ?? (detail ? `${label}, ${detail}` : label)}
      accessibilityState={{ selected, disabled }}
      disabled={disabled}
      onPress={onPress}
      style={({ pressed }) => ({
        paddingVertical: 6,
        paddingHorizontal: 10,
        borderRadius: 14,
        borderWidth: 1,
        borderColor: selected ? colors.accent : colors.border,
        backgroundColor: selected ? colors.accent : colors.surface1,
        opacity: disabled ? 0.45 : pressed ? 0.8 : 1,
        maxWidth: 260,
      })}
    >
      <Text numberOfLines={1} style={{ color: selected ? colors.accentForeground : colors.foreground, fontSize: 13 }}>
        {label}
      </Text>
      {detail ? (
        <Text numberOfLines={2} style={{ color: selected ? colors.accentForeground : colors.foregroundMuted, fontSize: 11 }}>
          {detail}
        </Text>
      ) : null}
    </Pressable>
  );
}

export function Badge({ colors, label, tone }: { colors: Colors; label: string; tone: "muted" | "accent" | "success" | "warning" | "danger" }) {
  const color =
    tone === "accent"
      ? colors.accent
      : tone === "success"
        ? colors.statusSuccess
        : tone === "warning"
          ? colors.statusWarning
          : tone === "danger"
            ? colors.statusDanger
            : colors.foregroundMuted;
  return (
    <View style={{ flexDirection: "row", alignItems: "center", gap: 4 }}>
      <View style={{ width: 8, height: 8, borderRadius: 4, backgroundColor: color }} />
      <Text style={{ color: colors.foregroundMuted, fontSize: 12 }}>{label}</Text>
    </View>
  );
}

export function Section({ colors, title, children, right }: { colors: Colors; title: string; children: ReactNode; right?: ReactNode }) {
  return (
    <View style={{ gap: 8 }}>
      <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: 8 }}>
        <Text accessibilityRole="header" style={{ color: colors.foreground, fontSize: 14, fontWeight: "700" }}>
          {title}
        </Text>
        {right}
      </View>
      {children}
    </View>
  );
}

export function Notice({ colors, tone, text, onDismiss }: { colors: Colors; tone: "warning" | "danger"; text: string; onDismiss?: () => void }) {
  const color = tone === "danger" ? colors.statusDanger : colors.statusWarning;
  return (
    <View
      accessibilityRole="alert"
      style={{
        flexDirection: "row",
        alignItems: "center",
        gap: 8,
        padding: 10,
        borderRadius: 8,
        borderWidth: 1,
        borderColor: color,
        backgroundColor: colors.surface1,
      }}
    >
      <Text style={{ color: colors.foreground, flex: 1, fontSize: 13 }}>{text}</Text>
      {onDismiss ? (
        <Pressable accessibilityRole="button" accessibilityLabel="Dismiss message" onPress={onDismiss} hitSlop={8}>
          <Text style={{ color: colors.foregroundMuted, fontSize: 13 }}>Dismiss</Text>
        </Pressable>
      ) : null}
    </View>
  );
}

export function errorMessage(error: unknown): string {
  if (error instanceof Error) return error.message;
  return String(error);
}
