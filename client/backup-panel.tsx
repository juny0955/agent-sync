import { defineTranslations, useRpc, useTranslation } from "@getpaseo/plugin/client";
import { SettingsCard, SettingsSelect } from "@getpaseo/plugin/client/ui";
import { useMutation, useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { Text, View } from "react-native";
import { listBackupsRpc, previewRestoreRpc, restoreBackupRpc, setRetentionRpc, type RetentionDays } from "../shared/protection";
import { createUi, operationKey, row, safeErrorText, type PanelProps } from "./ui";

const messages = defineTranslations({
  resources: {
    en: {
      days: "{{days}} days",
      forever: "Forever",
      create: "Add back",
      update: "Replace with backup version",
      delete: "Delete from this host",
      restored_one: "Restored {{count}} profile.",
      restored_other: "Restored {{count}} profiles.",
      restoreError: "Couldn’t confirm the restore. Check your profiles before trying again.",
      saved_one: "Retention saved. Deleted {{count}} backup.",
      saved_other: "Retention saved. Deleted {{count}} backups.",
      retentionError: "Couldn’t verify retention settings. Refresh to try again.",
      title: "Backups on this host",
      loading: "Loading…",
      refresh: "Refresh",
      retention: "Keep backups for",
      warning: "Check backup retention and cleanup on this host.",
      cleanup: "Backups older than {{days}} days will be permanently deleted from this host now, at plugin startup, and daily. The latest valid backup will be kept.",
      stop: "This stops automatic backup deletion on this host.",
      apply: "Allow deletion and apply",
      keep: "Keep forever",
      cancel: "Cancel",
      listError: "Couldn’t list backups. Check the host connection and permissions.",
      empty: "No backups saved.",
      unreadable: "Unreadable backup",
      profiles_one: "{{count}} profile",
      profiles_other: "{{count}} profiles",
      close: "Close preview",
      checking: "Checking…",
      review: "Preview restore",
      previewError: "Couldn’t preview the restore. Check the host connection and permissions.",
      changes_one: "{{count}} change",
      changes_other: "{{count}} changes",
      unchanged: "Profiles already match. Nothing to restore.",
      kept: "Kept because some settings can’t be backed up",
      deletions_one: "{{count}} profile missing from the backup will be deleted.",
      deletions_other: "{{count}} profiles missing from the backup will be deleted.",
      scope: "Restoring only changes this host. A later sync may update the repository.",
      disableAuto: "Restoring turns off auto-sync on this host.",
      restoring: "Restoring…",
      confirm_one: "Confirm and restore {{count}} profile",
      confirm_other: "Confirm and restore {{count}} profiles",
      hint: "Backups are saved only on this host just before each sync or restore.",
    },
    ko: {
      days: "{{days}}일",
      forever: "무기한",
      create: "다시 추가",
      update: "백업 내용으로 변경",
      delete: "이 호스트에서 삭제",
      restored_other: "프로필 {{count}}개를 복원했습니다.",
      restoreError: "복원 결과를 확인하지 못했습니다. 현재 프로필을 확인한 뒤 다시 시도하세요.",
      saved_other: "보존 설정을 저장했습니다. 백업 {{count}}개를 삭제했습니다.",
      retentionError: "보존 설정을 확인하지 못했습니다. 새로고침해 주세요.",
      title: "이 호스트의 백업",
      loading: "조회 중…",
      refresh: "새로고침",
      retention: "백업 보존 기간",
      warning: "이 호스트의 백업 보존 설정과 정리 상태를 확인하세요.",
      cleanup: "이 호스트에서 {{days}}일이 지난 백업을 지금, 플러그인 시작 시, 이후 매일 영구 삭제합니다. 가장 최근의 정상 백업 1개는 남깁니다.",
      stop: "이 호스트의 백업 자동 삭제를 중지합니다.",
      apply: "삭제에 동의하고 적용",
      keep: "무기한 적용",
      cancel: "취소",
      listError: "백업 목록을 조회하지 못했습니다. 호스트 연결과 권한을 확인하세요.",
      empty: "저장된 백업이 없습니다.",
      unreadable: "읽을 수 없는 백업",
      profiles_other: "프로필 {{count}}개",
      close: "검토 닫기",
      checking: "확인 중…",
      review: "복원 검토",
      previewError: "복원 내역을 확인하지 못했습니다. 호스트 연결과 권한을 확인하세요.",
      changes_other: "변경 {{count}}개",
      unchanged: "현재 프로필과 같아 복원할 내용이 없습니다.",
      kept: "백업할 수 없는 설정이 있어 그대로 둠",
      deletions_other: "백업에 없는 프로필 {{count}}개가 삭제됩니다.",
      scope: "복원은 이 호스트만 바꾸며, 이후 동기화하면 원격에도 반영될 수 있습니다.",
      disableAuto: "복원하면 이 호스트의 자동 동기화가 꺼집니다.",
      restoring: "복원 중…",
      confirm_other: "확인하고 {{count}}개 복원",
      hint: "동기화 및 복원 직전에 이 호스트에만 저장됩니다.",
    },
  },
});

export const backupsKey = (hostId: string) => ["paseo-sync", "backups", hostId];

export function BackupPanel({ theme, hostId, busy, notice, onFinished, autoEnabled }: PanelProps & { autoEnabled: boolean }) {
  const { text, muted, danger, success, heading, button } = createUi(theme);
  const { t, locale } = useTranslation(messages);
  const periods = [0, 7, 30, 90].map(days => ({
    value: String(days), label: days ? t("days", { days }) : t("forever"),
  }));
  const listBackups = useRpc(listBackupsRpc);
  const backups = useQuery({ queryKey: backupsKey(hostId), queryFn: () => listBackups({}) });
  const restoreBackup = useRpc(restoreBackupRpc);
  const mutationKey = operationKey(hostId);
  const preview = useMutation({ mutationKey, mutationFn: useRpc(previewRestoreRpc) });
  const restore = useMutation({
    mutationKey,
    mutationFn: restoreBackup,
    onSuccess: ({ count }) => onFinished({ section: "backup", ok: true, text: t("restored", { count }) }),
    onError: (error) =>
      onFinished({
        section: "backup",
        ok: false,
        text: safeErrorText(error, t("restoreError"), locale),
      }),
  });
  const [days, setDays] = useState<RetentionDays>();
  const setRetention = useRpc(setRetentionRpc);
  const retention = useMutation({
    mutationKey,
    mutationFn: setRetention,
    onSuccess: ({ deleted }) => onFinished({
      section: "backup", ok: true, text: t("saved", { count: deleted }),
    }),
    onError: error => onFinished({
      section: "backup", ok: false, text: safeErrorText(error, t("retentionError"), locale),
    }),
  });
  const selected = preview.variables?.id;
  const deletions = preview.data?.changes.filter(({ action }) => action === "delete").length ?? 0;

  return (
    <View style={{ gap: 12 }}>
      <View style={row}>
        <Text accessibilityRole="header" style={heading}>{t("title")}</Text>
        {button(backups.isFetching ? t("loading") : t("refresh"), busy || backups.isFetching, () => {
          preview.reset();
          void backups.refetch();
        }, "quiet")}
      </View>
      {backups.data && (
        <SettingsCard>
          <SettingsSelect label={t("retention")} options={periods} disabled={busy || backups.isFetching}
            value={String(days ?? backups.data.days)}
            onValueChange={value => {
              preview.reset();
              setDays(Number(value) as RetentionDays);
            }} />
        </SettingsCard>
      )}
      {backups.data?.warning && <Text style={danger}>{safeErrorText({ message: backups.data.warning }, t("warning"), locale)}</Text>}
      {days !== undefined && days !== backups.data?.days && (
        <>
          <Text accessibilityLiveRegion="polite" style={days ? danger : muted}>
            {days
              ? t("cleanup", { days })
              : t("stop")}
          </Text>
          <View style={row}>
            {button(days ? t("apply") : t("keep"), busy || backups.isFetching,
              () => retention.mutate({ days, confirmed: true }), "primary")}
            {button(t("cancel"), busy, () => setDays(undefined))}
          </View>
        </>
      )}
      {notice && preview.isIdle && (
        <Text accessibilityLiveRegion="polite" style={notice.ok ? success : danger}>
          {notice.text}
        </Text>
      )}
      {backups.isError && (
        <Text accessibilityLiveRegion="polite" style={danger}>
          {safeErrorText(backups.error, t("listError"), locale)}
        </Text>
      )}
      {backups.data?.backups.length === 0 && <Text style={muted}>{t("empty")}</Text>}
      {!!backups.data?.backups.length && (
        <SettingsCard>
          {backups.data.backups.map(({ id, createdAt, count }) => (
            <View key={id} style={{ gap: 10, padding: 14 }}>
              <View style={row}>
                <View style={{ gap: 4 }}>
                  <Text style={text}>{new Date(createdAt).toLocaleString(locale)}</Text>
                  <Text style={count === null ? danger : muted}>{count === null ? t("unreadable") : t("profiles", { count })}</Text>
                </View>
                {count !== null && (selected === id && preview.data
                  ? button(t("close"), busy, () => preview.reset())
                  : button(selected === id && preview.isPending ? t("checking") : t("review"), busy, () => preview.mutate({ id })))}
              </View>
              {selected === id && preview.isError && (
                <Text accessibilityLiveRegion="polite" style={danger}>
                  {safeErrorText(preview.error, t("previewError"), locale)}
                </Text>
              )}
              {selected === id && preview.data && (
                <>
                  <Text accessibilityLiveRegion="polite" style={text}>
                    {preview.data.changes.length
                      ? t("changes", { count: preview.data.changes.length })
                      : t("unchanged")}
                  </Text>
                  {preview.data.changes.map((change) => (
                    <Text key={change.id} style={change.action === "delete" ? danger : muted}>
                      {change.name}: {t(change.action)}
                    </Text>
                  ))}
                  {preview.data.kept.map((profile) => (
                    <Text key={profile.id} style={muted}>
                      {profile.name}: {t("kept")}
                    </Text>
                  ))}
                  {deletions > 0 && <Text style={danger}>{t("deletions", { count: deletions })}</Text>}
                  {preview.data.changes.length > 0 && (
                    <Text style={muted}>{t("scope")}</Text>
                  )}
                  {autoEnabled && preview.data.changes.length > 0 && (
                    <Text style={text}>{t("disableAuto")}</Text>
                  )}
                  {preview.data.changes.length > 0 && (
                    <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 8 }}>
                      {button(restore.isPending ? t("restoring") : t("confirm", { count: preview.data.changes.length }), busy, () =>
                        restore.mutate({ id, token: preview.data.token }), "primary",
                      )}
                      {button(t("cancel"), busy, () => preview.reset())}
                    </View>
                  )}
                </>
              )}
            </View>
          ))}
        </SettingsCard>
      )}
      <Text style={muted}>{t("hint")}</Text>
    </View>
  );
}
