import { defineTranslations, useRpc, useTranslation } from "@getpaseo/plugin/client";
import { Icon } from "@getpaseo/plugin/client/ui";
import { useMutation } from "@tanstack/react-query";
import { useState } from "react";
import { Text, View } from "react-native";
import type { AutoSyncStatus } from "../shared/auto";
import type { GitSettings } from "../shared/git";
import { applySyncRpc, previewSyncRpc, type SyncChange } from "../shared/sync";
import { dashboard, repositoryLabel, reviewLabel, statuses, syncTime } from "./dashboard";
import { createUi, operationKey, row, safeErrorText, type PanelProps } from "./ui";

type Choice = "local" | "remote";

const messages = defineTranslations({
  resources: {
    en: {
      ...dashboard.en,
      off: "Auto-sync off",
      idle: "Auto-sync on",
      running: "Syncing…",
      conflict: "Profile conflicts",
      deletion: "Pending deletions",
      error: "Auto-sync failed",
      upload: "Upload to remote",
      download: "Download to this host",
      deleteLocal: "Delete from this host",
      deleteRemote: "Delete from remote",
      choose: "Conflict: Local and remote versions differ. Choose which to keep.",
      local: "Keep local: {{name}}",
      remote: "Keep remote: {{name}}",
      localDeleted: "Use local: Delete from remote too",
      remoteDeleted: "Use remote: Delete from this host too",
      previewError: "Couldn’t check for changes. Check the host connection and permissions.",
      synced_one: "Synced {{count}} change.",
      synced_other: "Synced {{count}} changes.",
      saved: "Saved the current state as the sync baseline.",
      applyError: "Couldn’t confirm the sync result. Some changes may have been applied. Review changes again.",
      paused: "Auto-sync paused. Review and apply changes to resume.",
      retry: "Will retry at the next check.",
      last: "Last sync · {{time}}",
      close: "Close review",
      checking: "Checking…",
      manage: "Manage",
      changes_one: "{{count}} change",
      changes_other: "{{count}} changes",
      conflicts_one: "{{count}} conflict",
      conflicts_other: "{{count}} conflicts",
      summary: "{{changes}} ({{conflicts}})",
      empty: "No changes to sync. Apply to save the current state as the baseline for the next comparison.",
      names: "Local name: {{local}} · Remote name: {{remote}}",
      resolveName: "Resolve conflict for {{name}}",
      target: "Destination · {{url}} ({{branch}})",
      warning: "This host creates a backup before applying changes. Anyone with repository access can see system prompts and notes in Git history. Check for sensitive information first.",
      delete_one: "{{count}} profile will be deleted.",
      delete_other: "{{count}} profiles will be deleted.",
      remaining_one: "Resolve {{count}} more conflict to apply changes.",
      remaining_other: "Resolve {{count}} more conflicts to apply changes.",
      applying: "Applying…",
      apply_one: "Confirm and apply {{count}} change",
      apply_other: "Confirm and apply {{count}} changes",
      baseline: "Confirm and save baseline",
    },
    ko: {
      ...dashboard.ko,
      off: "자동 동기화 꺼짐",
      idle: "자동 동기화 켜짐",
      running: "동기화 중…",
      conflict: "프로필 충돌 발생",
      deletion: "삭제 예정 항목 있음",
      error: "자동 동기화 실패",
      upload: "원격에 올리기",
      download: "이 호스트로 가져오기",
      deleteLocal: "이 호스트에서 삭제",
      deleteRemote: "원격에서 삭제",
      choose: "충돌: 로컬과 원격이 다릅니다. 유지할 쪽을 선택하세요.",
      local: "로컬 선택: {{name}}",
      remote: "원격 선택: {{name}}",
      localDeleted: "로컬 선택: 원격에서도 삭제",
      remoteDeleted: "원격 선택: 이 호스트에서도 삭제",
      previewError: "변경 내역을 확인하지 못했습니다. 호스트 연결과 권한을 확인하세요.",
      synced_other: "변경 {{count}}개를 동기화했습니다.",
      saved: "현재 상태를 동기화 기준으로 저장했습니다.",
      applyError: "동기화 결과를 확인하지 못했습니다. 일부만 반영되었을 수 있으니 변경 내역을 다시 확인하세요.",
      paused: "자동 적용 일시정지 · 검토 후 적용하면 재개합니다.",
      retry: "다음 주기에 다시 시도합니다.",
      last: "마지막 동기화 · {{time}}",
      close: "검토 닫기",
      checking: "확인 중…",
      manage: "관리",
      changes_other: "변경 {{count}}개",
      conflicts_other: "충돌 {{count}}개",
      summary: "{{changes}} ({{conflicts}})",
      empty: "동기화 대상에 변경이 없습니다. 적용하면 현재 상태를 다음 비교의 기준으로 저장합니다.",
      names: "로컬 이름: {{local}} · 원격 이름: {{remote}}",
      resolveName: "{{name}} 충돌 해결",
      target: "적용 대상 · {{url}} ({{branch}})",
      warning: "변경 전 이 호스트에 자동 백업합니다. 시스템 프롬프트와 메모가 Git 기록에 남아 저장소 접근자가 볼 수 있으니 민감한 내용이 없는지 확인하세요.",
      delete_other: "프로필 {{count}}개가 삭제됩니다.",
      remaining_other: "충돌 {{count}}개를 더 선택해야 적용할 수 있습니다.",
      applying: "적용 중…",
      apply_other: "확인하고 {{count}}개 적용",
      baseline: "확인하고 기준 저장",
    },
  },
});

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
  const { t, locale } = useTranslation(messages);
  const { text, muted, danger, success, heading, card, divider, button, option } = createUi(theme);
  function choiceLabel({ localName, remoteName }: SyncChange, choice: Choice) {
    if (choice === "local") return localName === null ? t("localDeleted") : t("local", { name: localName });
    return remoteName === null ? t("remoteDeleted") : t("remote", { name: remoteName });
  }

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
        text: safeErrorText(error, t("previewError"), locale),
      }),
  });
  const apply = useMutation({
    mutationKey,
    mutationFn: applySync,
    onSuccess: ({ count }) =>
      onFinished({
        section: "sync",
        ok: true,
        text: count ? t("synced", { count }) : t("saved"),
      }),
    onError: (error) =>
      onFinished({
        section: "sync",
        ok: false,
        text: safeErrorText(error, t("applyError"), locale),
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
  const { icon, color } = statuses[state];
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
            <Text accessibilityRole="header" style={heading}>{t(state)}</Text>
            {paused && <Text style={muted}>{t("paused")}</Text>}
            {state === "error" && (
              <Text style={danger}>{safeErrorText({ message: status.message ?? "" }, "", locale)} {t("retry")}</Text>
            )}
            <Text style={muted}>{t("last", { time: syncTime(lastSyncAt, locale, t) })}</Text>
          </View>
        </View>
        {preview.data
          ? button(t("close"), disabled, () => preview.reset())
          : button(preview.isPending ? t("checking") : reviewLabel(state, t), disabled, () => preview.mutate(target), "primary")}
      </View>
      <View style={[row, divider, { flexWrap: "nowrap", gap: compact ? 6 : 10 }]}>
        <Icon name="BookMarked" size={16} color={colors.foregroundMuted} />
        <Text style={[text, { flex: 1, minWidth: 0 }]} numberOfLines={2}>{repositoryLabel(target.url)}</Text>
        <View style={{ flexDirection: "row", alignItems: "center", gap: 4, borderRadius: 6, padding: 5, backgroundColor: colors.surface2 }}>
          <Icon name="GitBranch" size={13} color={colors.foregroundMuted} />
          <Text style={muted}>{target.branch}</Text>
        </View>
        {button(t("manage"), disabled, manage, "quiet")}
      </View>
      {notice && preview.isIdle && (
        <Text accessibilityLiveRegion="polite" style={notice.ok ? success : danger}>
          {notice.text}
        </Text>
      )}
      {preview.data && (
        <>
          <Text accessibilityLiveRegion="polite" style={text}>
            {conflicts.length
              ? t("summary", {
                  changes: t("changes", { count: changes.length }),
                  conflicts: t("conflicts", { count: conflicts.length }),
                })
              : changes.length ? t("changes", { count: changes.length }) : t("empty")}
          </Text>
          {changes.map((change) => (
            <View key={change.id} style={card}>
              <Text style={[text, { fontWeight: "600" }]}>{change.name}</Text>
              <Text style={isDeletion(change, choices.get(change.id)) ? danger : muted}>{t(change.action === "conflict" ? "choose" : change.action)}</Text>
              {change.action !== "conflict" &&
                change.localName !== null &&
                change.remoteName !== null &&
                change.localName !== change.remoteName && (
                  <Text style={muted}>
                    {t("names", { local: change.localName, remote: change.remoteName })}
                  </Text>
                )}
              {change.action === "conflict" && (
                <View accessibilityRole="radiogroup" accessibilityLabel={t("resolveName", { name: change.name })} style={{ gap: 8, flexDirection: compact ? "column" : "row" }}>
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
            {t("target", { url: target.url, branch: target.branch })}
          </Text>
          <Text style={muted}>
            {t("warning")}
          </Text>
          {deletions > 0 && <Text style={danger}>{t("delete", { count: deletions })}</Text>}
          {unresolved > 0 && <Text style={muted}>{t("remaining", { count: unresolved })}</Text>}
          {button(
            apply.isPending ? t("applying") : changes.length ? t("apply", { count: changes.length }) : t("baseline"),
            disabled || unresolved > 0,
            () => apply.mutate({ token: preview.data.token, resolutions }),
            "primary",
          )}
        </>
      )}
    </View>
  );
}
