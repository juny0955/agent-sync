import { defineTranslations, useRpc, useTranslation } from "@getpaseo/plugin/client";
import { Icon, SettingsCard, SettingsSelect, SettingsSwitch } from "@getpaseo/plugin/client/ui";
import { useMutation } from "@tanstack/react-query";
import { useState } from "react";
import { Text, View } from "react-native";
import { setAutoSyncRpc, type AutoSyncStatus } from "../shared/auto";
import type { Selection } from "../shared/selection";
import type { GitSettings } from "../shared/git";
import { dashboard, syncTime } from "./dashboard";
import { createUi, operationKey, row, type PanelProps } from "./ui";

const messages = defineTranslations({
  resources: {
    en: {
      ...dashboard.en,
      title: "Auto-sync",
      enable: "Enable auto-sync",
      interval: "Check interval",
      every_one: "Every {{count}} minute",
      every_other: "Every {{count}} minutes",
      all: "Sync all profiles, including new ones, both ways between this host and {{url}}.",
      selected_one: "Sync {{count}} selected profile both ways between this host and {{url}}.",
      selected_other: "Sync {{count}} selected profiles both ways between this host and {{url}}.",
      warning: "System prompts and notes are sent automatically and remain visible to anyone with repository access in the commit history. Check for sensitive information first.",
      cancel: "Cancel",
      confirm: "Agree and enable auto-sync",
      error: "Couldn’t confirm the settings change. Check the saved destination and current status.",
      last: "Last automatic check · {{time}}",
    },
    ko: {
      ...dashboard.ko,
      title: "자동 동기화",
      enable: "자동 동기화 사용",
      interval: "확인 간격",
      every_other: "{{count}}분마다",
      all: "이 호스트와 {{url}} 사이에서 새 프로필을 포함한 전체 프로필을 양방향으로 동기화합니다.",
      selected_other: "이 호스트와 {{url}} 사이에서 선택한 프로필 {{count}}개를 양방향으로 동기화합니다.",
      warning: "시스템 프롬프트와 메모도 자동 전송되며 커밋 기록에 남아 저장소 접근자가 볼 수 있습니다. 민감한 내용이 없는지 확인하세요.",
      cancel: "취소",
      confirm: "자동 전송에 동의하고 켜기",
      error: "설정 변경 결과를 확인하지 못했습니다. 저장된 대상과 현재 상태를 확인하세요.",
      last: "마지막 자동 확인 · {{time}}",
    },
  },
});

type Props = Pick<PanelProps, "theme" | "hostId" | "busy"> & {
  target: GitSettings;
  ids: Selection;
  status: AutoSyncStatus;
  refresh: () => Promise<void>;
};

export function AutoPanel({ theme, hostId, busy, target, ids, status, refresh }: Props) {
  const { t, locale } = useTranslation(messages);
  const { text, muted, danger, heading, card, button } = createUi(theme);
  const [confirming, setConfirming] = useState(false);
  const [minutes, setMinutes] = useState(status.intervalMinutes);
  const intervals = [1, 5, 15, 30, 60].map(count => ({
    value: String(count),
    label: t("every", { count }),
  }));
  const save = useMutation({
    mutationKey: operationKey(hostId),
    mutationFn: useRpc(setAutoSyncRpc),
    onSettled: refresh,
  });
  const { enabled, intervalMinutes, lastCheckAt } = status;
  const disabled = busy || save.isPending;
  const update = (enabled: boolean, interval: number) =>
    save.mutate({ ...target, ids, enabled, intervalMinutes: interval });

  return (
    <View style={{ gap: 12 }}>
      <Text accessibilityRole="header" style={heading}>{t("title")}</Text>
      <SettingsCard>
        <SettingsSwitch label={t("enable")} value={enabled} disabled={disabled || confirming}
          onValueChange={next => next ? setConfirming(true) : update(false, intervalMinutes)} />
        {(enabled || confirming) && (
          <SettingsSelect label={t("interval")} options={intervals} disabled={disabled}
            value={String(enabled ? intervalMinutes : minutes)}
            onValueChange={value => enabled ? update(true, Number(value)) : setMinutes(Number(value))} />
        )}
      </SettingsCard>
      {confirming && (
        <View style={card}>
          <Text style={text}>{ids === null
            ? t("all", { url: target.url })
            : t("selected", { url: target.url, count: ids.length })}</Text>
          <Text style={muted}>
            {t("warning")}
          </Text>
          <View style={row}>
            {button(t("cancel"), disabled, () => setConfirming(false), "quiet")}
            {button(t("confirm"), disabled, () => update(true, minutes), "primary")}
          </View>
        </View>
      )}
      {save.isError && (
        <Text accessibilityLiveRegion="polite" style={danger}>
          {t("error")}
        </Text>
      )}
      <View style={{ flexDirection: "row", alignItems: "center", gap: 6 }}>
        <Icon name="Clock" size={14} color={theme.colors.foregroundMuted} />
        <Text style={[muted, { flexShrink: 1 }]}>{t("last", { time: syncTime(lastCheckAt, locale, t) })}</Text>
      </View>
    </View>
  );
}
