import type { PluginScreenProps } from "@getpaseo/plugin/client";
import { Pressable, Text } from "react-native";
import { GIT_ERROR_MESSAGES, GIT_INPUT_MESSAGES } from "../shared/git";
import { PROTECTION_ERROR_MESSAGES } from "../shared/protection";
import { SYNC_ERROR_MESSAGES } from "../shared/sync";

const KNOWN_ERRORS = [GIT_ERROR_MESSAGES, GIT_INPUT_MESSAGES, SYNC_ERROR_MESSAGES, PROTECTION_ERROR_MESSAGES].flatMap(
  (messages): string[] => Object.values(messages),
);

// 원본 오류에는 주소 등이 섞일 수 있어, 알려진 고정 문구만 골라 보여준다.
export const safeErrorText = (error: Pick<Error, "message">, fallback: string) =>
  KNOWN_ERRORS.find((message) => error.message.endsWith(message)) ?? fallback;

/** 화면의 모든 변경 작업이 공유하는 키. 하나가 실행 중이면 나머지를 막는다. */
export const operationKey = (hostId: string) => ["paseo-sync", "operation", hostId];

export interface Notice {
  section: "sync" | "backup";
  ok: boolean;
  text: string;
}

export interface PanelProps {
  theme: PluginScreenProps["theme"];
  hostId: string;
  busy: boolean;
  notice: Notice | null;
  /** 적용이 끝나거나 실패하면 화면의 미리보기를 모두 버리고 설정과 목록을 다시 조회한다. */
  onFinished: (notice: Notice) => void;
}

export const row = {
  flexDirection: "row", alignItems: "center", justifyContent: "space-between", flexWrap: "wrap", gap: 10,
} as const;

export function createUi({ colors, fontSize }: PluginScreenProps["theme"]) {
  return {
    text: { color: colors.foreground, fontSize: fontSize?.base ?? 14 },
    muted: { color: colors.foregroundMuted, fontSize: fontSize?.sm ?? 13 },
    danger: { color: colors.statusDanger },
    success: { color: colors.statusSuccess },
    heading: { color: colors.foreground, fontSize: fontSize?.lg ?? 16, fontWeight: "600" as const },
    card: { gap: 12, padding: 16, borderRadius: 12, borderWidth: 1, borderColor: colors.border, backgroundColor: colors.surface1 },
    divider: { borderTopWidth: 1, borderColor: colors.border, paddingTop: 12 },
    button: (label: string, disabled: boolean, onPress: () => void, kind: "primary" | "secondary" | "quiet" = "secondary") => (
      <Pressable
        accessibilityRole="button"
        accessibilityState={{ disabled }}
        disabled={disabled}
        onPress={onPress}
        hitSlop={4}
        style={({ pressed }) => ({
          maxWidth: "100%",
          minHeight: 36,
          justifyContent: "center",
          paddingVertical: 8,
          paddingHorizontal: kind === "quiet" ? 4 : 13,
          borderRadius: 8,
          borderWidth: kind === "secondary" ? 1 : 0,
          borderColor: colors.border,
          backgroundColor: kind === "primary" ? colors.accent : kind === "secondary" ? colors.surface2 : "transparent",
          opacity: disabled ? 0.5 : pressed ? 0.7 : 1,
        })}
      >
        <Text style={{
          color: kind === "primary" ? colors.accentForeground : colors.foreground,
          fontSize: fontSize?.sm ?? 13, fontWeight: "500", textAlign: "center",
        }}>{label}</Text>
      </Pressable>
    ),
    option: (label: string, checked: boolean, disabled: boolean, onPress: () => void) => (
      <Pressable
        accessibilityRole="radio"
        accessibilityState={{ checked, disabled }}
        disabled={disabled}
        onPress={onPress}
        style={{
          padding: 12,
          borderRadius: 8,
          borderWidth: 1,
          borderColor: checked ? colors.accent : colors.border,
          backgroundColor: checked ? colors.surface2 : colors.surface1,
          opacity: disabled ? 0.5 : 1,
        }}
      >
        <Text style={{ color: colors.foreground }}>
          {checked ? "● " : "○ "}
          {label}
        </Text>
      </Pressable>
    ),
  };
}
