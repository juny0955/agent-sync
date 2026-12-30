import { useRpc } from "@getpaseo/plugin/client";
import { useMutation } from "@tanstack/react-query";
import { useState } from "react";
import { Text, View } from "react-native";
import type { GitSettings } from "../shared/git";
import { applySyncRpc, previewSyncRpc, type SyncChange } from "../shared/sync";
import { createUi, operationKey, safeErrorText, type PanelProps } from "./ui";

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

/** `blocked`는 동기화할 수 없는 이유, `target`은 화면에 표시된 저장소다. 연결 설정이 바뀌면 부모가 key로 이 패널을 새로 만든다. */
export function SyncPanel({
  theme,
  hostId,
  busy,
  notice,
  onFinished,
  blocked,
  target,
}: PanelProps & { blocked: string | null; target: GitSettings }) {
  const { text, muted, danger, success, heading, card, button, option } = createUi(theme);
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
  const disabled = busy || blocked !== null;

  return (
    <View style={{ gap: 12 }}>
      <Text accessibilityRole="header" style={heading}>
        동기화
      </Text>
      <Text style={muted}>
        변경 내역을 확인하고 적용할 때만 동기화합니다. 적용 전에 이 호스트의 프로필을 자동으로 백업합니다.
      </Text>
      {blocked && <Text style={muted}>{blocked}</Text>}
      {button(preview.isPending ? "확인 중…" : "변경 내역 확인", disabled, () => preview.mutate(target))}
      {notice && preview.isIdle && (
        <Text accessibilityLiveRegion="polite" style={notice.ok ? success : danger}>
          {notice.text}
        </Text>
      )}
      {preview.data && !blocked && (
        <>
          <Text accessibilityLiveRegion="polite" style={text}>
            {changes.length
              ? `변경 ${changes.length}개${conflicts.length ? ` (충돌 ${conflicts.length}개)` : ""}`
              : "양쪽 프로필이 같습니다. 적용하면 현재 상태를 다음 비교의 기준으로 저장합니다."}
          </Text>
          {changes.map((change) => (
            <View key={change.id} style={card}>
              <Text style={text}>{change.name}</Text>
              <Text style={isDeletion(change) ? danger : muted}>{ACTION_LABELS[change.action]}</Text>
              {change.action !== "conflict" &&
                change.localName !== null &&
                change.remoteName !== null &&
                change.localName !== change.remoteName && (
                  <Text style={muted}>
                    로컬 이름: {change.localName} · 원격 이름: {change.remoteName}
                  </Text>
                )}
              {change.action === "conflict" && (
                <View accessibilityRole="radiogroup" accessibilityLabel={`${change.name} 충돌 해결`} style={{ gap: 8 }}>
                  {(["local", "remote"] as const).map((choice) => (
                    <View key={choice}>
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
            적용할 저장소: {target.url} · 브랜치: {target.branch}
          </Text>
          <Text style={muted}>
            적용하면 시스템 프롬프트와 메모를 포함한 프로필 내용이 Git 저장소로 전송되고 커밋 기록에 남을 수 있습니다. 비공개
            저장소라도 접근 권한이 있는 사람은 볼 수 있으니 민감한 내용이 없는지 확인하세요.
          </Text>
          {deletions > 0 && <Text style={danger}>프로필 {deletions}개가 삭제됩니다.</Text>}
          {unresolved > 0 && <Text style={muted}>충돌 {unresolved}개를 더 선택해야 적용할 수 있습니다.</Text>}
          {button(
            apply.isPending ? "적용 중…" : changes.length ? `확인하고 ${changes.length}개 적용` : "확인하고 기준 저장",
            disabled || unresolved > 0,
            () => apply.mutate({ token: preview.data.token, resolutions }),
          )}
        </>
      )}
    </View>
  );
}
