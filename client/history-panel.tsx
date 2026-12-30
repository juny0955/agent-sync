import { useRpc } from "@getpaseo/plugin/client";
import { SettingsCard } from "@getpaseo/plugin/client/ui";
import { useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { Text, View } from "react-native";
import { listHistoryRpc } from "../shared/history";
import { createUi, row, type PanelProps } from "./ui";

const sources = { auto: "자동 동기화", manual: "수동 동기화", restore: "백업 복원" };
const results = {
  success: "완료", conflict: "충돌로 일시정지", deletion: "삭제 검토 대기",
  stale: "변경 감지로 중단", unverified: "적용 결과 확인 필요", error: "실패",
};

export const historyKey = (hostId: string) => ["paseo-sync", "history", hostId];

export function HistoryPanel({ theme, hostId }: Pick<PanelProps, "theme" | "hostId">) {
  const { heading, button, text, muted, danger } = createUi(theme);
  const [limit, setLimit] = useState(0);
  const list = useRpc(listHistoryRpc);
  const history = useQuery({ queryKey: historyKey(hostId), queryFn: () => list({}), enabled: limit > 0 });
  const entries = history.data?.entries ?? [];

  return (
    <View style={{ gap: 10 }}>
      <View style={row}>
        <Text accessibilityRole="header" style={heading}>동기화 이력</Text>
        {button(limit ? "접기" : "이력 보기", false, () => setLimit(limit ? 0 : 10), "quiet")}
      </View>
      {limit > 0 && (
        <>
          {history.isError ? (
            <Text accessibilityLiveRegion="polite" style={danger}>이력을 읽지 못했습니다. 다시 열어 주세요.</Text>
          ) : entries.length === 0 ? (
            <Text style={muted}>{history.isFetching ? "조회 중…" : "이 호스트에 기록된 이력이 없습니다."}</Text>
          ) : (
            <SettingsCard>
              {entries.slice(0, limit).map(({ at, source, result, count }, index) => (
                <View key={index} style={{ padding: 14, gap: 5 }}>
                  <View style={row}>
                    <Text style={text}>{sources[source]}</Text>
                    <Text style={result === "success" ? text : danger}>
                      {results[result]}{count !== null && ` · ${count}개`}
                    </Text>
                  </View>
                  <Text style={muted}>{new Date(at).toLocaleString()}</Text>
                </View>
              ))}
            </SettingsCard>
          )}
          {entries.length > limit && button("더 보기", false, () => setLimit(limit + 10))}
        </>
      )}
    </View>
  );
}
