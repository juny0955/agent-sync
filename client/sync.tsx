import type { PluginScreenProps } from "@getpaseo/plugin/client";
import { useRpc } from "@getpaseo/plugin/client";
import { ScrollView } from "@getpaseo/plugin/client/ui";
import { useIsMutating, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useRef, useState } from "react";
import { Text, TextInput, View } from "react-native";
import { getAutoSyncRpc } from "../shared/auto";
import { connectGitRpc, getGitSettingsRpc } from "../shared/git";
import { listProfilesRpc } from "../shared/profiles";
import { AutoPanel } from "./auto-panel";
import { BackupPanel, backupsKey } from "./backup-panel";
import { SyncPanel } from "./sync-panel";
import { createUi, operationKey, safeErrorText, type Notice } from "./ui";

export function SyncScreen(props: PluginScreenProps) {
  // 호스트가 바뀌면 이전 호스트의 입력값과 저장 상태를 버린다.
  return <SyncForm key={props.host.id} {...props} />;
}

function SyncForm({ theme, layout, host }: PluginScreenProps) {
  const { colors } = theme;
  const queryClient = useQueryClient();
  const getSettings = useRpc(getGitSettingsRpc);
  const connectGit = useRpc(connectGitRpc);
  const listProfiles = useRpc(listProfilesRpc);

  const settingsKey = ["paseo-sync", "status", host.id];
  const getAuto = useRpc(getAutoSyncRpc);
  const settings = useQuery({
    queryKey: settingsKey,
    queryFn: async () => {
      const [target, auto] = await Promise.all([getSettings({}), getAuto({}).catch(() => null)]);
      return { target, auto };
    },
    refetchInterval: ({ state }) => state.data?.auto?.state === "running" ? 1000 : 5000,
    refetchIntervalInBackground: false,
    refetchOnMount: "always",
    retry: false,
  });
  const target = settings.data?.target;
  const auto = settings.isFetchedAfterMount && !settings.isError ? settings.data?.auto : null;
  const refresh = () => queryClient.invalidateQueries({ queryKey: settingsKey });
  const profilesKey = ["paseo-sync", "profiles", host.id];
  const profiles = useQuery({ queryKey: profilesKey, queryFn: () => listProfiles({}) });

  // null: 사용자가 편집하지 않아 저장값을 그대로 보여주는 상태
  const [urlDraft, setUrlDraft] = useState<string | null>(null);
  const [branchDraft, setBranchDraft] = useState<string | null>(null);
  const url = urlDraft ?? target?.url ?? "";
  const branch = branchDraft ?? (target?.branch || "main");

  // 저장소를 연결하거나 적용이 끝나면 revision을 올려 두 패널의 미리보기를 버린다.
  const [revision, setRevision] = useState(0);
  const [notice, setNotice] = useState<Notice | null>(null);
  const finish = (next: Notice | null) => {
    setNotice(next);
    setRevision((value) => value + 1);
  };
  const refreshLists = () => {
    void queryClient.invalidateQueries({ queryKey: profilesKey });
    void queryClient.invalidateQueries({ queryKey: backupsKey(host.id) });
  };

  // 확인 시각만 바뀌거나 같은 오류로 재시도하는 동안에는 검토 중인 선택을 유지한다.
  const result = auto && auto.state !== "running"
    ? JSON.stringify([target, auto.lastSyncAt, auto.state, auto.message])
    : null;
  const previous = useRef(result);
  useEffect(() => {
    if (auto?.state === "running" && previous.current == null) previous.current = "running";
    if (!result || previous.current === result) return;
    const initial = previous.current == null;
    previous.current = result;
    if (initial) return;
    setRevision((value) => value + 1);
    refreshLists();
  }, [result, auto?.state]);

  const onFinished = (next: Notice) => {
    finish(next);
    refreshLists();
    return refresh();
  };

  const connect = useMutation({
    mutationKey: operationKey(host.id),
    mutationFn: connectGit,
    onSettled: refresh,
    onSuccess: async (saved) => {
      await queryClient.cancelQueries({ queryKey: settingsKey });
      queryClient.setQueryData(settingsKey, { target: saved, auto: null });
      setUrlDraft(null);
      setBranchDraft(null);
      finish(null);
    },
  });
  const operating = useIsMutating({ mutationKey: operationKey(host.id) }) > 0;
  const busy = settings.isLoading || (!settings.isFetchedAfterMount && settings.isFetching) || operating || auto?.state === "running";
  const actionsDisabled = busy || !auto;
  const edited =
    !!target?.url && (url.trim() !== target.url || branch.trim() !== (target.branch || "main"));
  const blocked = !target?.url
    ? "먼저 Git 저장소를 연결해 주세요."
    : edited
      ? "저장하지 않은 연결 설정이 있습니다. 연결을 확인하고 저장한 뒤 동기화해 주세요."
      : null;
  const cannotConnect = busy || !url.trim() || !branch.trim();

  const { text, muted, danger, success, heading, card, button } = createUi(theme);
  const input = {
    color: colors.foreground,
    backgroundColor: colors.surface1,
    borderColor: colors.border,
    borderWidth: 1,
    borderRadius: 8,
    padding: 10,
  };

  const field = (label: string, value: string, onChange: (value: string) => void, placeholder: string) => (
    <View style={{ gap: 4 }}>
      <Text style={muted}>{label}</Text>
      <TextInput
        accessibilityLabel={label}
        autoCapitalize="none"
        autoCorrect={false}
        editable={!busy}
        value={value}
        onChangeText={(next) => {
          connect.reset();
          onChange(next);
        }}
        placeholder={placeholder}
        placeholderTextColor={colors.foregroundMuted}
        style={input}
      />
    </View>
  );

  return (
    <ScrollView
      style={{ flex: 1, backgroundColor: colors.surface0 }}
      contentContainerStyle={{ gap: 24, padding: layout.compact ? 16 : 24, maxWidth: 640 }}
      keyboardShouldPersistTaps="handled"
    >
      <View style={{ gap: 12 }}>
        <Text accessibilityRole="header" style={heading}>
          Git 저장소
        </Text>
        {field("저장소 주소 (HTTPS 또는 SSH)", url, setUrlDraft, "git@github.com:owner/repo.git")}
        <Text style={muted}>주소에 토큰이나 비밀번호를 넣지 마세요.</Text>
        {field("브랜치", branch, setBranchDraft, "main")}
        {edited && <Text style={muted}>새 대상이 저장되면 자동 동기화가 꺼집니다. 그전까지는 기존 설정이 유지됩니다.</Text>}
        {button(connect.isPending ? "확인 중…" : "연결 확인 및 저장", cannotConnect, () =>
          connect.mutate({ url: url.trim(), branch: branch.trim() }),
        )}
        {settings.isLoading && <Text style={muted}>저장값을 불러오는 중…</Text>}
        {settings.isError && (
          <View style={{ gap: 8 }}>
            <Text accessibilityLiveRegion="polite" style={danger}>
              {safeErrorText(settings.error, "저장값을 불러오지 못했습니다. 호스트 연결과 권한을 확인하세요.")}
            </Text>
            {button("저장값 다시 불러오기", settings.isFetching, () => void settings.refetch())}
          </View>
        )}
        {connect.isError && (
          <Text accessibilityLiveRegion="polite" style={danger}>
            {safeErrorText(
              connect.error,
              "연결하거나 저장하지 못했습니다. 주소와 브랜치, 호스트의 Git 인증 설정, 권한을 확인하세요.",
            )}
          </Text>
        )}
        {connect.isSuccess && (
          <Text accessibilityLiveRegion="polite" style={success}>
            연결을 확인하고 저장했습니다. 쓰기 권한은 사전 점검 결과이며, 실제 push가 브랜치 보호 규칙이나 서버 훅을 통과한다고 보장하지는 않습니다.
          </Text>
        )}
      </View>

      {auto && target ? (
        <AutoPanel
          key={JSON.stringify([target, auto.enabled, auto.intervalMinutes])}
          theme={theme}
          hostId={host.id}
          hostLabel={host.label}
          target={target}
          status={auto}
          blocked={blocked}
          busy={busy}
          refresh={refresh}
        />
      ) : (
        <View style={{ gap: 8 }}>
          <Text accessibilityLiveRegion="polite" style={muted}>
            {settings.isFetching ? "자동 동기화 상태 확인 중…" : "자동 동기화 상태를 확인할 수 없어 동기화와 복원을 잠시 막았습니다."}
          </Text>
          {button("상태 다시 확인", settings.isFetching, () => void settings.refetch())}
        </View>
      )}

      <SyncPanel
        key={JSON.stringify(["sync", revision, target])}
        theme={theme}
        hostId={host.id}
        busy={actionsDisabled}
        notice={notice?.section === "sync" ? notice : null}
        onFinished={onFinished}
        blocked={blocked}
        target={{ url: url.trim(), branch: branch.trim() }}
      />

      <View style={{ gap: 8 }}>
        <Text accessibilityRole="header" style={heading}>
          에이전트 프로필{profiles.data ? ` (${profiles.data.profiles.length}개)` : ""}
        </Text>
        <Text style={muted}>
          {host.label} 호스트의 프로필입니다. 편집은 Paseo 설정에서 하세요.
        </Text>
        {button(profiles.isFetching ? "조회 중…" : "새로고침", busy || profiles.isFetching, () => void profiles.refetch())}
        {profiles.isError && (
          <Text accessibilityLiveRegion="polite" style={danger}>
            프로필을 조회하지 못했습니다. 호스트 연결과 설정 조회 권한을 확인하세요.
          </Text>
        )}
        {profiles.data?.profiles.length === 0 && <Text style={muted}>등록된 프로필이 없습니다.</Text>}
        {profiles.data?.profiles.map((profile) => (
          <View key={profile.id} style={card}>
            <Text style={text}>{profile.name}</Text>
            <Text style={muted}>
              {profile.provider}
              {profile.model ? ` · ${profile.model}` : ""}
            </Text>
          </View>
        ))}
      </View>

      <BackupPanel
        key={`backup-${revision}`}
        theme={theme}
        hostId={host.id}
        busy={actionsDisabled}
        autoEnabled={!!auto?.enabled}
        notice={notice?.section === "backup" ? notice : null}
        onFinished={onFinished}
      />
    </ScrollView>
  );
}
