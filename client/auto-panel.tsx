import { useRpc } from "@getpaseo/plugin/client";
import { Icon, SettingsCard, SettingsSelect, SettingsSwitch } from "@getpaseo/plugin/client/ui";
import { useMutation } from "@tanstack/react-query";
import { useState } from "react";
import { Text, View } from "react-native";
import { setAutoSyncRpc, type AutoSyncStatus } from "../shared/auto";
import type { Selection } from "../shared/selection";
import type { GitSettings } from "../shared/git";
import { syncTime } from "./dashboard";
import { createUi, operationKey, row, type PanelProps } from "./ui";

const intervals = [1, 5, 15, 30, 60].map(minutes => ({ value: String(minutes), label: `${minutes}분마다` }));

type Props = Pick<PanelProps, "theme" | "hostId" | "busy"> & {
  target: GitSettings;
  ids: Selection;
  status: AutoSyncStatus;
  refresh: () => Promise<void>;
};

export function AutoPanel({ theme, hostId, busy, target, ids, status, refresh }: Props) {
  const { text, muted, danger, heading, card, button } = createUi(theme);
  const [confirming, setConfirming] = useState(false);
  const [minutes, setMinutes] = useState(status.intervalMinutes);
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
      <Text accessibilityRole="header" style={heading}>자동 동기화</Text>
      <SettingsCard>
        <SettingsSwitch label="자동 동기화 사용" value={enabled} disabled={disabled || confirming}
          onValueChange={next => next ? setConfirming(true) : update(false, intervalMinutes)} />
        {(enabled || confirming) && (
          <SettingsSelect label="확인 간격" options={intervals} disabled={disabled}
            value={String(enabled ? intervalMinutes : minutes)}
            onValueChange={value => enabled ? update(true, Number(value)) : setMinutes(Number(value))} />
        )}
      </SettingsCard>
      {confirming && (
        <View style={card}>
          <Text style={text}>이 호스트와 {target.url} 사이에서 {ids === null ? "새 프로필을 포함한 전체 프로필" : `선택한 프로필 ${ids.length}개`}을 양방향으로 동기화합니다.</Text>
          <Text style={muted}>
            시스템 프롬프트와 메모도 자동 전송되며 커밋 기록에 남아 저장소 접근자가 볼 수 있습니다. 민감한 내용이 없는지 확인하세요.
          </Text>
          <View style={row}>
            {button("취소", disabled, () => setConfirming(false), "quiet")}
            {button("자동 전송에 동의하고 켜기", disabled, () => update(true, minutes), "primary")}
          </View>
        </View>
      )}
      {save.isError && (
        <Text accessibilityLiveRegion="polite" style={danger}>
          설정 변경 결과를 확인하지 못했습니다. 저장된 대상과 현재 상태를 확인하세요.
        </Text>
      )}
      <View style={{ flexDirection: "row", alignItems: "center", gap: 6 }}>
        <Icon name="Clock" size={14} color={theme.colors.foregroundMuted} />
        <Text style={[muted, { flexShrink: 1 }]}>마지막 자동 확인 · {syncTime(lastCheckAt)}</Text>
      </View>
    </View>
  );
}
