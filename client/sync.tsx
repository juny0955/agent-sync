import type { PluginScreenProps } from "@getpaseo/plugin/client";
import { useRpc } from "@getpaseo/plugin/client";
import { Icon, ProviderIcon, ScrollView, SettingsCard } from "@getpaseo/plugin/client/ui";
import { useIsMutating, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useRef, useState } from "react";
import { Pressable, Text, TextInput, View } from "react-native";
import { getAutoSyncRpc } from "../shared/auto";
import { connectGitRpc, getGitSettingsRpc, gitUrlError } from "../shared/git";
import { listProfilesRpc } from "../shared/profiles";
import { AutoPanel } from "./auto-panel";
import { BackupPanel, backupsKey } from "./backup-panel";
import { HistoryPanel, historyKey } from "./history-panel";
import { SyncPanel } from "./sync-panel";
import { createUi, operationKey, row, safeErrorText, type Notice } from "./ui";

const tabs = ["동기화", "프로필", "백업", "설정"] as const;
type Tab = typeof tabs[number];

function shareable(url: string) {
  return !gitUrlError(url) && !/[\p{Cc}\p{Cf}]|%(?:0[\da-f]|1[\da-f]|7f)/iu.test(url);
}

export function SyncScreen(props: PluginScreenProps) {
  // 호스트가 바뀌면 이전 호스트의 입력값과 저장 상태를 버린다.
  return <SyncForm key={props.host.id} {...props} />;
}

function SyncForm({ theme, layout, host, params, openScreen }: PluginScreenProps) {
  const { colors } = theme;
  const [tab, setTab] = useState<Tab>("동기화");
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
  const { repository, fromHost } = params;
  const sharing = repository !== undefined || fromHost !== undefined;
  const valid = !!fromHost && !!repository && shareable(repository);
  const source = fromHost === host.id;
  const loaded = settings.isFetchedAfterMount && !settings.isError && !!target;
  const legacy = !!target && target.branch !== "main";
  const suggestion = valid && !source && loaded && !target.url ? repository : "";
  const url = urlDraft ?? (target?.url || suggestion);
  const clearParams = () => openScreen({ screenId: "sync" });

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
    void queryClient.invalidateQueries({ queryKey: historyKey(host.id) });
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
      setTab("동기화");
      if (sharing) clearParams();
      finish(null);
    },
  });
  const operating = useIsMutating({ mutationKey: operationKey(host.id) }) > 0;
  const busy = settings.isLoading || (!settings.isFetchedAfterMount && settings.isFetching) || operating || auto?.state === "running";
  const actionsDisabled = busy || !auto;
  const edited = !!target?.url && url.trim() !== target.url;
  const active = sharing ? "설정" : tab;
  const connected = !!target?.url && !legacy;
  const editing = !connected || urlDraft !== null || settings.isError;
  const showGit = active === "설정" || (active === "동기화" && (!connected || settings.isError));
  function selectTab(next: Tab) {
    if (sharing) clearParams();
    if (sharing || connected) setUrlDraft(null);
    connect.reset();
    setTab(next);
  }
  const cannotConnect = busy || !url.trim() || (sharing && !loaded);
  const canShare = loaded && !legacy && urlDraft === null && !connect.isError && shareable(target.url);

  function sharingMessage() {
    if (!valid) return "유효하지 않은 저장소 제안입니다.";
    if (source) return "상단에서 다른 호스트를 선택하세요.";
    if (!loaded) return "저장된 연결을 확인해야 합니다.";
    if (!target.url) return "주소를 확인하고 저장하세요. 인증과 자동 동기화 동의는 호스트별로 필요합니다.";
    if (target.url !== repository) return "저장소가 다릅니다. 기존 연결을 유지합니다.";
    return legacy ? "같은 주소입니다. main으로 다시 연결해 주세요." : "이미 같은 저장소에 연결되어 있습니다.";
  }

  const { text, muted, danger, success, heading, card, button } = createUi(theme);
  const padding = layout.compact ? 16 : 24;
  const content = { width: "100%", maxWidth: 760, alignSelf: "center", paddingHorizontal: padding } as const;

  return (
    <View style={{ flex: 1, backgroundColor: colors.surface0 }}>
      <View style={[content, { paddingTop: layout.compact ? 8 : padding, gap: 12 }]}>
        <View style={[row, { flexWrap: "nowrap" }]}>
          {!layout.compact && (
            <>
              <Icon name="RefreshCw" size={20} color={colors.foreground} />
              <Text accessibilityRole="header" style={[heading, { fontSize: theme.fontSize?.xl ?? 20 }]}>Paseo Sync</Text>
            </>
          )}
          <View style={{ flex: 1, flexDirection: "row", alignItems: "center", justifyContent: layout.compact ? "flex-start" : "flex-end", gap: 6 }}>
            <Icon name="Laptop" size={16} color={colors.foregroundMuted} />
            <Text numberOfLines={1} style={[muted, { flexShrink: 1 }]}>{host.label}</Text>
          </View>
        </View>
        <View accessibilityRole="tablist" style={{
          flexDirection: "row", borderBottomWidth: 1, borderColor: colors.border,
          justifyContent: layout.compact ? "space-between" : "flex-start", gap: layout.compact ? 0 : 24,
        }}>
          {tabs.map(name => (
            <Pressable key={name} accessibilityRole="tab" accessibilityState={{ selected: active === name }}
              disabled={operating} onPress={() => { if (active !== name) selectTab(name); }}
              style={{ flexDirection: "row", alignItems: "center", gap: 5, minHeight: 44, minWidth: 44, justifyContent: "center", paddingHorizontal: 3,
                borderBottomWidth: 2, borderColor: active === name ? colors.foreground : "transparent" }}>
              <Text style={[text, active === name ? { fontWeight: "600" } : { color: colors.foregroundMuted }]}>{name}</Text>
              {name === "프로필" && profiles.data && (
                <Text style={[muted, { backgroundColor: colors.surface2, borderRadius: 6, paddingHorizontal: 6, paddingVertical: 2 }]}>
                  {profiles.data.profiles.length}
                </Text>
              )}
            </Pressable>
          ))}
        </View>
      </View>

      <ScrollView key={active} style={{ flex: 1 }} keyboardShouldPersistTaps="handled"
        contentContainerStyle={[content, { gap: 20, paddingVertical: padding }]}>
        {active !== "프로필" && !loaded && (
          settings.isError ? (
            <View style={{ gap: 8 }}>
              <Text accessibilityLiveRegion="polite" style={danger}>
                {safeErrorText(settings.error, "저장값을 불러오지 못했습니다. 호스트 연결과 권한을 확인하세요.")}
              </Text>
              {button("저장값 다시 불러오기", settings.isFetching, () => void settings.refetch())}
            </View>
          ) : <Text style={muted}>저장값을 불러오는 중…</Text>
        )}
        {loaded && !auto && active !== "프로필" && (
          <View style={{ gap: 8 }}>
            <Text accessibilityLiveRegion="polite" style={muted}>
              {settings.isFetching ? "자동 동기화 상태 확인 중…" : "자동 동기화 상태를 확인할 수 없어 동기화와 복원을 잠시 막았습니다."}
            </Text>
            {button("상태 다시 확인", settings.isFetching, () => void settings.refetch())}
          </View>
        )}
        {showGit && (
          <View style={{ gap: 12 }}>
            <Text accessibilityRole="header" style={heading}>{connected ? "Git 저장소" : "Git 저장소 연결"}</Text>
            {sharing && (
              <View style={card}>
                {valid && <Text style={text}>제안 주소: {repository}</Text>}
                <Text style={muted}>{sharingMessage()}</Text>
                {button(!source && loaded && target.url ? "완료" : "취소", connect.isPending, () => selectTab("동기화"))}
              </View>
            )}
            {(loaded || settings.isError) && !(sharing && source) && (editing ? (
              <View style={card}>
                {legacy && <Text style={danger}>기존 브랜치는 지원하지 않습니다. main으로 다시 연결해 주세요.</Text>}
                <Text style={text}>저장소 주소 (HTTPS 또는 SSH)</Text>
                <TextInput
                  accessibilityLabel="저장소 주소 (HTTPS 또는 SSH)"
                  autoCapitalize="none"
                  autoCorrect={false}
                  editable={!busy}
                  value={url}
                  onChangeText={next => {
                    connect.reset();
                    setUrlDraft(next);
                  }}
                  placeholder="git@github.com:owner/repo.git"
                  placeholderTextColor={colors.foregroundMuted}
                  style={[text, { backgroundColor: colors.surface0, borderColor: colors.border, borderWidth: 1, borderRadius: 8, padding: 11 }]}
                />
                <Text style={muted}>main 브랜치만 사용합니다. 주소에 토큰이나 비밀번호를 넣지 마세요.</Text>
                {edited && <Text style={muted}>새 대상이 저장되면 자동 동기화가 꺼집니다. 그전까지는 기존 설정이 유지됩니다.</Text>}
                {connect.isError && (
                  <Text accessibilityLiveRegion="polite" style={danger}>
                    {safeErrorText(connect.error, "연결하거나 저장하지 못했습니다. 주소와 호스트의 Git 인증 설정, 권한을 확인하세요.")}
                  </Text>
                )}
                <View style={row}>
                  {connected && button("취소", busy, () => { setUrlDraft(null); connect.reset(); }, "quiet")}
                  {button(connect.isPending ? "확인 중…" : "연결 확인 및 저장", cannotConnect, () =>
                    connect.mutate({ url: url.trim(), branch: "main" }), "primary")}
                </View>
              </View>
            ) : (
              <View style={card}>
                <View style={row}>
                  <Text style={[text, { flex: 1, minWidth: 0 }]} selectable>{target.url}</Text>
                  {button("변경", busy || sharing, () => setUrlDraft(target.url))}
                </View>
                {!sharing && canShare && (
                  <View style={[row, { borderTopWidth: 1, borderColor: colors.border, paddingTop: 12 }]}>
                    <Text style={[muted, { flexGrow: 1, flexBasis: 210 }]}>공유할 때 저장소 주소가 화면 URL에 포함됩니다.</Text>
                    {button("다른 호스트에서 사용", busy, () =>
                      openScreen({ screenId: "sync", params: { repository: target.url, fromHost: host.id } }))}
                  </View>
                )}
              </View>
            ))}
          </View>
        )}
        {active === "동기화" && !showGit && target && auto && (
          <>
            {connect.isSuccess && <Text accessibilityLiveRegion="polite" style={success}>저장소를 연결했습니다.</Text>}
            <SyncPanel key={JSON.stringify([revision, target])}
              theme={theme} hostId={host.id} busy={busy} status={auto} compact={layout.compact}
              notice={notice?.section === "sync" ? notice : null} onFinished={onFinished}
              target={target} manage={() => selectTab("설정")} />
            <AutoPanel key={JSON.stringify([target, auto.enabled, auto.intervalMinutes])}
              theme={theme} hostId={host.id} target={target} status={auto} busy={busy} refresh={refresh} />
          </>
        )}
        {active === "동기화" && <HistoryPanel theme={theme} hostId={host.id} />}
        {active === "프로필" && (
          <View style={{ gap: 12 }}>
            <View style={row}>
              <Text accessibilityRole="header" style={heading}>에이전트 프로필</Text>
              {button(profiles.isFetching ? "조회 중…" : "새로고침", busy || profiles.isFetching, () => void profiles.refetch(), "quiet")}
            </View>
            {profiles.isError && <Text accessibilityLiveRegion="polite" style={danger}>프로필을 조회하지 못했습니다. 호스트 연결과 설정 조회 권한을 확인하세요.</Text>}
            {profiles.data && (profiles.data.profiles.length === 0 ? <Text style={muted}>등록된 프로필이 없습니다.</Text> : (
              <SettingsCard>
                {profiles.data.profiles.map(profile => (
                  <View key={profile.id} style={{ flexDirection: "row", alignItems: "center", gap: 12, padding: 14 }}>
                    <ProviderIcon provider={profile.provider} hostId={host.id} size={20} color={colors.foreground} />
                    <View style={{ gap: 4, flex: 1, minWidth: 0 }}>
                      <Text style={text}>{profile.name}</Text>
                      <Text style={muted}>{profile.provider}{profile.model ? ` · ${profile.model}` : ""}</Text>
                    </View>
                  </View>
                ))}
              </SettingsCard>
            ))}
            <Text style={muted}>프로필은 Paseo 설정에서 편집할 수 있습니다.</Text>
          </View>
        )}
        {active === "백업" && (
          <BackupPanel key={revision} theme={theme} hostId={host.id} busy={actionsDisabled} autoEnabled={!!auto?.enabled}
            notice={notice?.section === "backup" ? notice : null} onFinished={onFinished} />
        )}
      </ScrollView>
    </View>
  );
}
