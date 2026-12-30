import { useRpc } from "@getpaseo/plugin/client";
import { SettingsCard, SettingsSelect } from "@getpaseo/plugin/client/ui";
import { useMutation, useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { Text, View } from "react-native";
import { listBackupsRpc, previewRestoreRpc, restoreBackupRpc, setRetentionRpc, type RetentionDays } from "../shared/protection";
import { createUi, operationKey, row, safeErrorText, type PanelProps } from "./ui";

const periods = [0, 7, 30, 90].map(days => ({ value: String(days), label: days ? `${days}일` : "무기한" }));
const ACTION_LABELS = { create: "다시 추가", update: "백업 내용으로 변경", delete: "이 호스트에서 삭제" };

export const backupsKey = (hostId: string) => ["paseo-sync", "backups", hostId];

export function BackupPanel({ theme, hostId, busy, notice, onFinished, autoEnabled }: PanelProps & { autoEnabled: boolean }) {
  const { text, muted, danger, success, heading, button } = createUi(theme);
  const listBackups = useRpc(listBackupsRpc);
  const backups = useQuery({ queryKey: backupsKey(hostId), queryFn: () => listBackups({}) });
  const restoreBackup = useRpc(restoreBackupRpc);
  const mutationKey = operationKey(hostId);
  const preview = useMutation({ mutationKey, mutationFn: useRpc(previewRestoreRpc) });
  const restore = useMutation({
    mutationKey,
    mutationFn: restoreBackup,
    onSuccess: ({ count }) => onFinished({ section: "backup", ok: true, text: `프로필 ${count}개를 복원했습니다.` }),
    onError: (error) =>
      onFinished({
        section: "backup",
        ok: false,
        text: safeErrorText(error, "복원 결과를 확인하지 못했습니다. 현재 프로필을 확인한 뒤 다시 시도하세요."),
      }),
  });
  const [days, setDays] = useState<RetentionDays>();
  const setRetention = useRpc(setRetentionRpc);
  const retention = useMutation({
    mutationKey,
    mutationFn: setRetention,
    onSuccess: ({ deleted }) => onFinished({
      section: "backup", ok: true, text: `보존 설정을 저장했습니다. 백업 ${deleted}개를 삭제했습니다.`,
    }),
    onError: error => onFinished({
      section: "backup", ok: false, text: safeErrorText(error, "보존 설정을 확인하지 못했습니다. 새로고침해 주세요."),
    }),
  });
  const selected = preview.variables?.id;
  const deletions = preview.data?.changes.filter(({ action }) => action === "delete").length ?? 0;

  return (
    <View style={{ gap: 12 }}>
      <View style={row}>
        <Text accessibilityRole="header" style={heading}>이 호스트의 백업</Text>
        {button(backups.isFetching ? "조회 중…" : "새로고침", busy || backups.isFetching, () => {
          preview.reset();
          void backups.refetch();
        }, "quiet")}
      </View>
      {backups.data && (
        <SettingsCard>
          <SettingsSelect label="백업 보존 기간" options={periods} disabled={busy || backups.isFetching}
            value={String(days ?? backups.data.days)}
            onValueChange={value => {
              preview.reset();
              setDays(Number(value) as RetentionDays);
            }} />
        </SettingsCard>
      )}
      {backups.data?.warning && <Text style={danger}>{backups.data.warning}</Text>}
      {days !== undefined && days !== backups.data?.days && (
        <>
          <Text accessibilityLiveRegion="polite" style={days ? danger : muted}>
            {days
              ? `이 호스트에서 ${days}일이 지난 백업을 지금, 플러그인 시작 시, 이후 매일 영구 삭제합니다. 가장 최근의 정상 백업 1개는 남깁니다.`
              : "이 호스트의 백업 자동 삭제를 중지합니다."}
          </Text>
          <View style={row}>
            {button(days ? "삭제에 동의하고 적용" : "무기한 적용", busy || backups.isFetching,
              () => retention.mutate({ days, confirmed: true }), "primary")}
            {button("취소", busy, () => setDays(undefined))}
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
          {safeErrorText(backups.error, "백업 목록을 조회하지 못했습니다. 호스트 연결과 권한을 확인하세요.")}
        </Text>
      )}
      {backups.data?.backups.length === 0 && <Text style={muted}>저장된 백업이 없습니다.</Text>}
      {!!backups.data?.backups.length && (
        <SettingsCard>
          {backups.data.backups.map(({ id, createdAt, count }) => (
            <View key={id} style={{ gap: 10, padding: 14 }}>
              <View style={row}>
                <View style={{ gap: 4 }}>
                  <Text style={text}>{new Date(createdAt).toLocaleString()}</Text>
                  <Text style={count === null ? danger : muted}>{count === null ? "읽을 수 없는 백업" : `프로필 ${count}개`}</Text>
                </View>
                {count !== null && (selected === id && preview.data
                  ? button("검토 닫기", busy, () => preview.reset())
                  : button(selected === id && preview.isPending ? "확인 중…" : "복원 검토", busy, () => preview.mutate({ id })))}
              </View>
              {selected === id && preview.isError && (
                <Text accessibilityLiveRegion="polite" style={danger}>
                  {safeErrorText(preview.error, "복원 내역을 확인하지 못했습니다. 호스트 연결과 권한을 확인하세요.")}
                </Text>
              )}
              {selected === id && preview.data && (
                <>
                  <Text accessibilityLiveRegion="polite" style={text}>
                    {preview.data.changes.length
                      ? `변경 ${preview.data.changes.length}개`
                      : "현재 프로필과 같아 복원할 내용이 없습니다."}
                  </Text>
                  {preview.data.changes.map((change) => (
                    <Text key={change.id} style={change.action === "delete" ? danger : muted}>
                      {change.name}: {ACTION_LABELS[change.action]}
                    </Text>
                  ))}
                  {preview.data.kept.map((profile) => (
                    <Text key={profile.id} style={muted}>
                      {profile.name}: 백업할 수 없는 설정이 있어 그대로 둠
                    </Text>
                  ))}
                  {deletions > 0 && <Text style={danger}>백업에 없는 프로필 {deletions}개가 삭제됩니다.</Text>}
                  {preview.data.changes.length > 0 && (
                    <Text style={muted}>복원은 이 호스트만 바꾸며, 이후 동기화하면 원격에도 반영될 수 있습니다.</Text>
                  )}
                  {autoEnabled && preview.data.changes.length > 0 && (
                    <Text style={text}>복원하면 이 호스트의 자동 동기화가 꺼집니다.</Text>
                  )}
                  {preview.data.changes.length > 0 && (
                    <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 8 }}>
                      {button(restore.isPending ? "복원 중…" : `확인하고 ${preview.data.changes.length}개 복원`, busy, () =>
                        restore.mutate({ id, token: preview.data.token }), "primary",
                      )}
                      {button("취소", busy, () => preview.reset())}
                    </View>
                  )}
                </>
              )}
            </View>
          ))}
        </SettingsCard>
      )}
      <Text style={muted}>동기화 및 복원 직전에 이 호스트에만 저장됩니다.</Text>
    </View>
  );
}
