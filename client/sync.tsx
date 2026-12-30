import type { PluginScreenProps } from "@getpaseo/plugin/client";
import { defineTranslations, useRpc, useTranslation } from "@getpaseo/plugin/client";
import { Icon, ScrollView } from "@getpaseo/plugin/client/ui";
import { useIsMutating, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useRef, useState } from "react";
import { Pressable, Text, TextInput, View } from "react-native";
import { getAutoSyncRpc } from "../shared/auto";
import { connectGitRpc, getGitSettingsRpc, gitUrlError } from "../shared/git";
import { listProfilesRpc } from "../shared/profiles";
import { ProfilePanel, useSelection } from "./profile-panel";
import { AutoPanel } from "./auto-panel";
import { BackupPanel, backupsKey } from "./backup-panel";
import { HistoryPanel, historyKey } from "./history-panel";
import { SyncPanel } from "./sync-panel";
import { createUi, operationKey, row, safeErrorText, type Notice } from "./ui";

const messages = defineTranslations({
  resources: {
    en: {
      sync: "Sync",
      profiles: "Profiles",
      backups: "Backups",
      settings: "Settings",
      invalid: "Invalid repository suggestion.",
      switchHost: "Select another host above.",
      checkConnection: "Check the saved connection first.",
      verify: "Check the URL and save it. Set up Git access and enable automatic sync separately on each host.",
      different: "This host uses a different repository. Its connection will stay unchanged.",
      same: "Same repository. Reconnect using main.",
      already: "Already connected to this repository.",
      loadFailed: "Could not load settings. Check the host connection and permissions.",
      reload: "Reload settings",
      loading: "Loading settings…",
      checkingAuto: "Checking automatic sync…",
      unavailable: "Sync and restore are unavailable until we can check automatic sync.",
      retry: "Check again",
      failed: "Unavailable",
      checking: "Checking…",
      all: "All profiles, including new ones",
      manage: "Manage profiles",
      repo: "Git repository",
      connect: "Connect a Git repository",
      done: "Done",
      cancel: "Cancel",
      legacy: "This branch is no longer supported. Reconnect using main.",
      address: "Repository URL (HTTPS or SSH)",
      main: "Only the main branch is supported. Keep tokens and passwords out of the URL.",
      turnOff: "Saving a new repository turns off automatic sync. Current settings stay active until you save.",
      connectFailed: "Could not connect or save. Check the URL, Git credentials and permissions on this host.",
      save: "Test and save",
      edit: "Edit",
      shareWarning: "Sharing includes the repository address in the screen URL.",
      share: "Use on another host",
      connected: "Repository connected.",
      suggested: "Suggested URL",
      scope: "Sync scope",
      selected_one: "{{count}} profile selected",
      selected_other: "{{count}} profiles selected",
    },
    ko: {
      sync: "동기화",
      profiles: "프로필",
      backups: "백업",
      settings: "설정",
      invalid: "유효하지 않은 저장소 제안입니다.",
      switchHost: "상단에서 다른 호스트를 선택하세요.",
      checkConnection: "저장된 연결을 확인해야 합니다.",
      verify: "주소를 확인하고 저장하세요. 인증과 자동 동기화 동의는 호스트별로 필요합니다.",
      different: "저장소가 다릅니다. 기존 연결을 유지합니다.",
      same: "같은 주소입니다. main으로 다시 연결해 주세요.",
      already: "이미 같은 저장소에 연결되어 있습니다.",
      loadFailed: "저장값을 불러오지 못했습니다. 호스트 연결과 권한을 확인하세요.",
      reload: "저장값 다시 불러오기",
      loading: "저장값을 불러오는 중…",
      checkingAuto: "자동 동기화 상태 확인 중…",
      unavailable: "자동 동기화 상태를 확인할 수 없어 동기화와 복원을 잠시 막았습니다.",
      retry: "상태 다시 확인",
      failed: "조회 실패",
      checking: "확인 중…",
      all: "전체 (새 프로필 포함)",
      manage: "프로필 관리",
      repo: "Git 저장소",
      connect: "Git 저장소 연결",
      done: "완료",
      cancel: "취소",
      legacy: "기존 브랜치는 지원하지 않습니다. main으로 다시 연결해 주세요.",
      address: "저장소 주소 (HTTPS 또는 SSH)",
      main: "main 브랜치만 사용합니다. 주소에 토큰이나 비밀번호를 넣지 마세요.",
      turnOff: "새 대상이 저장되면 자동 동기화가 꺼집니다. 그전까지는 기존 설정이 유지됩니다.",
      connectFailed: "연결하거나 저장하지 못했습니다. 주소와 호스트의 Git 인증 설정, 권한을 확인하세요.",
      save: "연결 확인 및 저장",
      edit: "변경",
      shareWarning: "공유할 때 저장소 주소가 화면 URL에 포함됩니다.",
      share: "다른 호스트에서 사용",
      connected: "저장소를 연결했습니다.",
      suggested: "제안 주소",
      scope: "동기화 대상",
      selected_one: "프로필 {{count}}개 선택",
      selected_other: "프로필 {{count}}개 선택",
    },
  },
});

const tabs = ["sync", "profiles", "backups", "settings"] as const;
type Tab = typeof tabs[number];

function shareable(url: string) {
  return !gitUrlError(url) && !/[\p{Cc}\p{Cf}]|%(?:0[\da-f]|1[\da-f]|7f)/iu.test(url);
}

export function SyncScreen(props: PluginScreenProps) {
  // 호스트가 바뀌면 이전 호스트의 입력값과 저장 상태를 버린다.
  return <SyncForm key={props.host.id} {...props} />;
}

function SyncForm({ theme, layout, host, params, openScreen }: PluginScreenProps) {
  const { t, locale } = useTranslation(messages);
  const { colors } = theme;
  const [tab, setTab] = useState<Tab>("sync");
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
  useEffect(() => setNotice(null), [locale]);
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
      setTab("sync");
      if (sharing) clearParams();
      finish(null);
    },
  });
  const operating = useIsMutating({ mutationKey: operationKey(host.id) }) > 0;
  const busy = settings.isLoading || (!settings.isFetchedAfterMount && settings.isFetching) || operating || auto?.state === "running";
  const actionsDisabled = busy || !auto;
  const edited = !!target?.url && url.trim() !== target.url;
  const active = sharing ? "settings" : tab;
  const selection = useSelection(host.id, active === "sync" || active === "profiles");
  const ids = selection.data?.ids;
  const connected = !!target?.url && !legacy;
  const editing = !connected || urlDraft !== null || settings.isError;
  const showGit = active === "settings" || (active === "sync" && (!connected || settings.isError));
  function selectTab(next: Tab) {
    if (sharing) clearParams();
    if (sharing || connected) setUrlDraft(null);
    connect.reset();
    setTab(next);
  }
  const cannotConnect = busy || !url.trim() || (sharing && !loaded);
  const canShare = loaded && !legacy && urlDraft === null && !connect.isError && shareable(target.url);

  function sharingMessage() {
    if (!valid) return t("invalid");
    if (source) return t("switchHost");
    if (!loaded) return t("checkConnection");
    if (!target.url) return t("verify");
    if (target.url !== repository) return t("different");
    return legacy ? t("same") : t("already");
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
              <Text accessibilityRole="header" style={[heading, { fontSize: theme.fontSize?.xl ?? 20 }]}>Agent Sync</Text>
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
              <Text style={[text, active === name ? { fontWeight: "600" } : { color: colors.foregroundMuted }]}>{t(name)}</Text>
              {name === "profiles" && profiles.data && (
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
        {active !== "profiles" && !loaded && (
          settings.isError ? (
            <View style={{ gap: 8 }}>
              <Text accessibilityLiveRegion="polite" style={danger}>
                {safeErrorText(settings.error, t("loadFailed"), locale)}
              </Text>
              {button(t("reload"), settings.isFetching, () => void settings.refetch())}
            </View>
          ) : <Text style={muted}>{t("loading")}</Text>
        )}
        {loaded && !auto && active !== "profiles" && (
          <View style={{ gap: 8 }}>
            <Text accessibilityLiveRegion="polite" style={muted}>
              {settings.isFetching ? t("checkingAuto") : t("unavailable")}
            </Text>
            {button(t("retry"), settings.isFetching, () => void settings.refetch())}
          </View>
        )}
        {active === "sync" && (
          <View style={[card, row]}>
            <Text style={[text, { flexGrow: 1 }]}>{t("scope")} · {selection.isError ? t("failed") :
              ids === undefined ? t("checking") : ids === null ? t("all") : t("selected", { count: ids.length })}</Text>
            {button(t("manage"), operating, () => selectTab("profiles"), "quiet")}
          </View>
        )}
        {showGit && (
          <View style={{ gap: 12 }}>
            <Text accessibilityRole="header" style={heading}>{connected ? t("repo") : t("connect")}</Text>
            {sharing && (
              <View style={card}>
                {valid && <Text style={text}>{t("suggested")} {repository}</Text>}
                <Text style={muted}>{sharingMessage()}</Text>
                {button(!source && loaded && target.url ? t("done") : t("cancel"), connect.isPending, () => selectTab("sync"))}
              </View>
            )}
            {(loaded || settings.isError) && !(sharing && source) && (editing ? (
              <View style={card}>
                {legacy && <Text style={danger}>{t("legacy")}</Text>}
                <Text style={text}>{t("address")}</Text>
                <TextInput
                  accessibilityLabel={t("address")}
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
                <Text style={muted}>{t("main")}</Text>
                {edited && <Text style={muted}>{t("turnOff")}</Text>}
                {connect.isError && (
                  <Text accessibilityLiveRegion="polite" style={danger}>
                    {safeErrorText(connect.error, t("connectFailed"), locale)}
                  </Text>
                )}
                <View style={row}>
                  {connected && button(t("cancel"), busy, () => { setUrlDraft(null); connect.reset(); }, "quiet")}
                  {button(connect.isPending ? t("checking") : t("save"), cannotConnect, () =>
                    connect.mutate({ url: url.trim(), branch: "main" }), "primary")}
                </View>
              </View>
            ) : (
              <View style={card}>
                <View style={row}>
                  <Text style={[text, { flex: 1, minWidth: 0 }]} selectable>{target.url}</Text>
                  {button(t("edit"), busy || sharing, () => setUrlDraft(target.url))}
                </View>
                {!sharing && canShare && (
                  <View style={[row, { borderTopWidth: 1, borderColor: colors.border, paddingTop: 12 }]}>
                    <Text style={[muted, { flexGrow: 1, flexBasis: 210 }]}>{t("shareWarning")}</Text>
                    {button(t("share"), busy, () =>
                      openScreen({ screenId: "sync", params: { repository: target.url, fromHost: host.id } }))}
                  </View>
                )}
              </View>
            ))}
          </View>
        )}
        {active === "sync" && !showGit && target && auto && (
          <>
            {connect.isSuccess && <Text accessibilityLiveRegion="polite" style={success}>{t("connected")}</Text>}
            <SyncPanel key={JSON.stringify([revision, target, ids])}
              theme={theme} hostId={host.id} busy={busy} status={auto} compact={layout.compact}
              notice={notice?.section === "sync" ? notice : null} onFinished={onFinished}
              target={target} manage={() => selectTab("settings")} />
            <AutoPanel key={JSON.stringify([target, auto.enabled, auto.intervalMinutes, ids])}
              theme={theme} hostId={host.id} target={target} status={auto} ids={ids ?? null}
              busy={busy || (!auto.enabled && (selection.isError || ids === undefined || ids?.length === 0))}
              refresh={refresh} />
          </>
        )}
        {active === "sync" && <HistoryPanel theme={theme} hostId={host.id} />}
        {active === "profiles" && (
          <ProfilePanel theme={theme} hostId={host.id} busy={busy} selection={selection}
            profiles={profiles} target={loaded && connected ? target : undefined}
            settingsError={settings.isError} refresh={refresh} />
        )}
        {active === "backups" && (
          <BackupPanel key={revision} theme={theme} hostId={host.id} busy={actionsDisabled} autoEnabled={!!auto?.enabled}
            notice={notice?.section === "backup" ? notice : null} onFinished={onFinished} />
        )}
      </ScrollView>
    </View>
  );
}
