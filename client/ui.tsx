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

export function createUi({ colors, fontSize }: PluginScreenProps["theme"]) {
  return {
    text: { color: colors.foreground },
    muted: { color: colors.foregroundMuted },
    danger: { color: colors.statusDanger },
    success: { color: colors.statusSuccess },
    heading: { color: colors.foreground, fontSize: fontSize?.lg ?? 18, fontWeight: "600" as const },
    card: { gap: 8, padding: 10, borderRadius: 8, borderWidth: 1, borderColor: colors.border },
    button: (label: string, disabled: boolean, onPress: () => void) => (
      <Pressable
        accessibilityRole="button"
        accessibilityState={{ disabled }}
        disabled={disabled}
        onPress={onPress}
        style={{
          alignSelf: "flex-start",
          paddingVertical: 10,
          paddingHorizontal: 14,
          borderRadius: 8,
          backgroundColor: colors.accent,
          opacity: disabled ? 0.5 : 1,
        }}
      >
        <Text style={{ color: colors.accentForeground }}>{label}</Text>
      </Pressable>
    ),
    option: (label: string, checked: boolean, disabled: boolean, onPress: () => void) => (
      <Pressable
        accessibilityRole="radio"
        accessibilityState={{ checked, disabled }}
        disabled={disabled}
        onPress={onPress}
        style={{
          padding: 10,
          borderRadius: 8,
          borderWidth: 1,
          borderColor: checked ? colors.accent : colors.border,
          backgroundColor: colors.surface1,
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
