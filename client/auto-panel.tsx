import { useRpc } from "@getpaseo/plugin/client";
import { useMutation } from "@tanstack/react-query";
import { useState } from "react";
import { Text, View } from "react-native";
import { setAutoSyncRpc, type AutoSyncStatus } from "../shared/auto";
import type { GitSettings } from "../shared/git";
import { createUi, operationKey, safeErrorText, type PanelProps } from "./ui";

const labels = {
  off: "꺼짐",
  idle: "대기 중",
  running: "동기화 중…",
  conflict: "충돌로 전체 자동 적용 일시정지",
  deletion: "삭제 예정 항목이 있어 전체 자동 적용 일시정지",
  error: "자동 동기화 실패",
};

const time = (value: number | null) => value === null ? "기록 없음" : new Date(value).toLocaleString();

type Props = Pick<PanelProps, "theme" | "hostId" | "busy"> & {
  hostLabel: string;
  target: GitSettings;
  status: AutoSyncStatus;
  blocked: string | null;
  refresh: () => Promise<void>;
};

export function AutoPanel({ theme, hostId, hostLabel, busy, target, status, blocked, refresh }: Props) {
  const { text, muted, danger, heading, card, option, button } = createUi(theme);
  const [minutes, setMinutes] = useState(status.intervalMinutes);
  const save = useMutation({
    mutationKey: operationKey(hostId),
    mutationFn: useRpc(setAutoSyncRpc),
    onSettled: refresh,
  });
  const { enabled, state } = status;
  const message = status.message && safeErrorText({ message: status.message }, "");
  const paused = state === "conflict" || state === "deletion";
  const disabled = busy || save.isPending;
  const update = (enable: boolean) =>
    save.mutate({ ...target, enabled: enable, intervalMinutes: enable ? minutes : status.intervalMinutes });

  return (
    <View style={{ gap: 12 }}>
      <Text accessibilityRole="header" style={heading}>자동 동기화</Text>
      <View style={card}>
        <Text style={text}>{hostLabel}{enabled && ` · 켜짐 · ${status.intervalMinutes}분마다`}</Text>
        {!!target.url && <Text style={text}>저장된 대상: {target.url} · 브랜치: {target.branch}</Text>}
        <Text accessibilityLiveRegion="polite" style={paused || state === "error" ? danger : text}>
          {labels[state]}
          {message && ` · ${message}`}
          {paused && " · 아래 수동 동기화에서 변경 내역을 검토하고 적용하면 재개합니다."}
          {state === "error" && " · 다음 주기에 다시 시도합니다."}
        </Text>
        <Text style={muted}>마지막 동기화 성공: {time(status.lastSyncAt)}</Text>
        <Text style={muted}>마지막 자동 확인: {time(status.lastCheckAt)}</Text>
      </View>
      {enabled && button("자동 동기화 끄기", disabled, () => update(false))}
      {save.isError && (
        <Text accessibilityLiveRegion="polite" style={danger}>
          설정 변경 결과를 확인하지 못했습니다. 저장된 대상과 현재 상태를 확인하세요.
        </Text>
      )}
      {blocked ? <Text style={muted}>{blocked}</Text> : (
        <>
          <Text style={text}>자동 확인 간격</Text>
          <View accessibilityRole="radiogroup" accessibilityLabel="자동 확인 간격"
            style={{ flexDirection: "row", flexWrap: "wrap", gap: 8 }}>
            {[1, 5, 15, 30, 60].map((value) => (
              <View key={value}>
                {option(`${value}분`, minutes === value, disabled, () => setMinutes(value))}
              </View>
            ))}
          </View>
          {enabled ? button("간격 저장", disabled || minutes === status.intervalMinutes, () => update(true)) : (
            <>
              <Text style={text}>
                이 호스트와 위 Git 저장소의 변경을 양방향으로 자동 적용합니다. 시스템 프롬프트와 메모도 자동 전송되며
                커밋 기록에 남아 저장소 접근자가 볼 수 있습니다. 민감한 내용이 없는지 확인하세요.
              </Text>
              {button("자동 전송에 동의하고 켜기", disabled, () => update(true))}
            </>
          )}
        </>
      )}
    </View>
  );
}
