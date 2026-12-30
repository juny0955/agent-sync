import { useRpc } from "@getpaseo/plugin/client";
import { Icon } from "@getpaseo/plugin/client/ui";
import { useMutation } from "@tanstack/react-query";
import { useState } from "react";
import { Text, View } from "react-native";
import type { AutoSyncStatus } from "../shared/auto";
import type { GitSettings } from "../shared/git";
import { applySyncRpc, previewSyncRpc, type SyncChange } from "../shared/sync";
import { repositoryLabel, reviewLabel, statuses, syncTime } from "./dashboard";
import { createUi, operationKey, row, safeErrorText, type PanelProps } from "./ui";

type Choice = "local" | "remote";

const ACTION_LABELS: Record<SyncChange["action"], string> = {
  upload: "원격에 올리기",
  download: "이 호스트로 가져오기",
  deleteLocal: "이 호스트에서 삭제",
  deleteRemote: "원격에서 삭제",
  conflict: "충돌: 로컬과 원격이 다릅니다. 유지할 쪽을 선택하세요.",
};

function choiceLabel({ localName, remoteName }: SyncChange, choice: Choice): string {
  if (choice === "local") return localName === null ? "로컬 선택: 원격에서도 삭제" : `로컬 선택: ${localName}`;
  return remoteName === null ? "원격 선택: 이 호스트에서도 삭제" : `원격 선택: ${remoteName}`;
}

function isDeletion({ action, localName, remoteName }: SyncChange, choice?: Choice): boolean {
  if (action === "conflict") {
    return (choice === "local" && localName === null) || (choice === "remote" && remoteName === null);
  }
  return action === "deleteLocal" || action === "deleteRemote";
}

export function SyncPanel({
  theme,
  hostId,
  busy,
  notice,
  onFinished,
  status,
  compact,
  manage,
  target,
}: PanelProps & { status: AutoSyncStatus; target: GitSettings; compact: boolean; manage: () => void }) {
  const { text, muted, danger, success, heading, card, divider, button, option } = createUi(theme);
  const [choices, setChoices] = useState<ReadonlyMap<string, Choice>>(new Map());
  const applySync = useRpc(applySyncRpc);
  const mutationKey = operationKey(hostId);
  const preview = useMutation({
    mutationKey,
    mutationFn: useRpc(previewSyncRpc),
    onMutate: () => setChoices(new Map()),
    // 다른 곳에서 저장소를 바꿨을 수 있어, 부모가 설정을 다시 조회하고 오류는 그 뒤에도 남긴다.
    onError: (error) =>
      onFinished({
        section: "sync",
        ok: false,
        text: safeErrorText(error, "변경 내역을 확인하지 못했습니다. 호스트 연결과 권한을 확인하세요."),
      }),
  });
  const apply = useMutation({
    mutationKey,
    mutationFn: applySync,
    onSuccess: ({ count }) =>
      onFinished({
        section: "sync",
        ok: true,
        text: count ? `변경 ${count}개를 동기화했습니다.` : "현재 상태를 동기화 기준으로 저장했습니다.",
      }),
    onError: (error) =>
      onFinished({
        section: "sync",
        ok: false,
        text: safeErrorText(
          error,
          "동기화 결과를 확인하지 못했습니다. 일부만 반영되었을 수 있으니 변경 내역을 다시 확인하세요.",
        ),
      }),
  });

  const changes = preview.data?.changes ?? [];
  const conflicts = changes.filter(({ action }) => action === "conflict");
  const resolutions = conflicts.flatMap(({ id }) => {
    const choice = choices.get(id);
    return choice ? [{ id, choice }] : [];
  });
  const unresolved = conflicts.length - resolutions.length;
  const deletions = changes.filter((change) => isDeletion(change, choices.get(change.id))).length;
  const disabled = busy || preview.isPending || apply.isPending;
  const { state, lastSyncAt } = status;
  const { title, icon, color } = statuses[state];
  const paused = state === "conflict" || state === "deletion";
  const { colors } = theme;
  const accent = colors[color];

  return (
    <View style={[card, (paused || state === "error") && { borderColor: accent }]}>
      <View style={compact ? { gap: 14 } : row}>
        <View style={{ flexDirection: "row", gap: 12, alignItems: "center", flexGrow: 1, flexShrink: 1 }}>
          <View style={{ padding: 9, borderRadius: 24, backgroundColor: colors.surface2 }}>
            <Icon name={icon} size={21} color={accent} />
          </View>
          <View style={{ flexShrink: 1, gap: 4 }} accessibilityLiveRegion="polite">
            <Text accessibilityRole="header" style={heading}>{title}</Text>
            {paused && <Text style={muted}>자동 적용 일시정지 · 검토 후 적용하면 재개합니다.</Text>}
            {state === "error" && (
              <Text style={danger}>{safeErrorText({ message: status.message ?? "" }, "")} 다음 주기에 다시 시도합니다.</Text>
            )}
            <Text style={muted}>마지막 동기화 · {syncTime(lastSyncAt)}</Text>
          </View>
        </View>
        {preview.data
          ? button("검토 닫기", disabled, () => preview.reset())
          : button(preview.isPending ? "확인 중…" : reviewLabel(state), disabled, () => preview.mutate(target), "primary")}
      </View>
      <View style={[row, divider, { flexWrap: "nowrap", gap: compact ? 6 : 10 }]}>
        <Icon name="BookMarked" size={16} color={colors.foregroundMuted} />
        <Text style={[text, { flex: 1, minWidth: 0 }]} numberOfLines={2}>{repositoryLabel(target.url)}</Text>
        <View style={{ flexDirection: "row", alignItems: "center", gap: 4, borderRadius: 6, padding: 5, backgroundColor: colors.surface2 }}>
          <Icon name="GitBranch" size={13} color={colors.foregroundMuted} />
          <Text style={muted}>{target.branch}</Text>
        </View>
        {button("관리", disabled, manage, "quiet")}
      </View>
      {notice && preview.isIdle && (
        <Text accessibilityLiveRegion="polite" style={notice.ok ? success : danger}>
          {notice.text}
        </Text>
      )}
      {preview.data && (
        <>
          <Text accessibilityLiveRegion="polite" style={text}>
            {changes.length
              ? `변경 ${changes.length}개${conflicts.length ? ` (충돌 ${conflicts.length}개)` : ""}`
              : "동기화 대상에 변경이 없습니다. 적용하면 현재 상태를 다음 비교의 기준으로 저장합니다."}
          </Text>
          {changes.map((change) => (
            <View key={change.id} style={card}>
              <Text style={[text, { fontWeight: "600" }]}>{change.name}</Text>
              <Text style={isDeletion(change, choices.get(change.id)) ? danger : muted}>{ACTION_LABELS[change.action]}</Text>
              {change.action !== "conflict" &&
                change.localName !== null &&
                change.remoteName !== null &&
                change.localName !== change.remoteName && (
                  <Text style={muted}>
                    로컬 이름: {change.localName} · 원격 이름: {change.remoteName}
                  </Text>
                )}
              {change.action === "conflict" && (
                <View accessibilityRole="radiogroup" accessibilityLabel={`${change.name} 충돌 해결`} style={{ gap: 8, flexDirection: compact ? "column" : "row" }}>
                  {(["local", "remote"] as const).map((choice) => (
                    <View key={choice} style={!compact && { flex: 1 }}>
                      {option(choiceLabel(change, choice), choices.get(change.id) === choice, disabled, () =>
                        setChoices((previous) => new Map(previous).set(change.id, choice)),
                      )}
                    </View>
                  ))}
                </View>
              )}
            </View>
          ))}
          <Text style={text}>
            적용 대상 · {target.url} ({target.branch})
          </Text>
          <Text style={muted}>
            변경 전 이 호스트에 자동 백업합니다. 시스템 프롬프트와 메모가 Git 기록에 남아 저장소 접근자가 볼 수 있으니 민감한 내용이 없는지 확인하세요.
          </Text>
          {deletions > 0 && <Text style={danger}>프로필 {deletions}개가 삭제됩니다.</Text>}
          {unresolved > 0 && <Text style={muted}>충돌 {unresolved}개를 더 선택해야 적용할 수 있습니다.</Text>}
          {button(
            apply.isPending ? "적용 중…" : changes.length ? `확인하고 ${changes.length}개 적용` : "확인하고 기준 저장",
            disabled || unresolved > 0,
            () => apply.mutate({ token: preview.data.token, resolutions }),
            "primary",
          )}
        </>
      )}
    </View>
  );
}
