import { defineTranslations, useRpc, useTranslation } from "@getpaseo/plugin/client";
import { Icon, ProviderIcon, SettingsCard } from "@getpaseo/plugin/client/ui";
import { useMutation, useQuery, useQueryClient, type UseQueryResult } from "@tanstack/react-query";
import { useState } from "react";
import { Pressable, Text, View } from "react-native";
import type { listProfilesRpc } from "../shared/profiles";
import type { GitSettings } from "../shared/git";
import { getSelectionRpc, listRemoteProfilesRpc, setSelectionRpc, type Selection } from "../shared/selection";
import { createUi, operationKey, row, safeErrorText, type PanelProps } from "./ui";

const messages = defineTranslations({
  resources: {
    en: {
      host: "This host",
      both: "Host and repository",
      repository: "Repository",
      missing: "Not found",
      title: "Profiles to sync on this host",
      loading: "Loading…",
      refresh: "Refresh",
      selectionError: "Couldn’t load the sync selection. Refresh to try again.",
      all: "All, including new profiles",
      selectedOnly: "Selected only",
      selected: "{{count}} selected · ",
      exclude: "Excluded profiles stay on the host and in the repository.",
      localError: "Couldn’t load local profiles. Check the host connection and permissions.",
      settingsError: "Couldn’t verify the Git settings.",
      remoteError: "Couldn’t list profiles in the repository.",
      localHint: "You can still select local profiles.",
      empty: "No profiles to show.",
      edit: "Edit profiles in Paseo settings.",
      disableAuto: "Saving turns off auto-sync on this host.",
      saveError: "Couldn’t confirm the save. Cancel to check the latest selection.",
      cancel: "Cancel",
      saving: "Saving…",
      save: "Save",
      saved: "Sync selection saved.",
    },
    ko: {
      host: "이 호스트",
      both: "호스트와 저장소",
      repository: "저장소",
      missing: "목록에서 찾을 수 없음",
      title: "이 호스트의 동기화 대상",
      loading: "조회 중…",
      refresh: "새로고침",
      selectionError: "동기화 범위를 불러오지 못했습니다. 새로고침해 주세요.",
      all: "전체 (새 프로필 포함)",
      selectedOnly: "선택한 것만",
      selected: "{{count}}개 선택 · ",
      exclude: "제외해도 호스트와 저장소에서 삭제되지 않습니다.",
      localError: "로컬 프로필을 조회하지 못했습니다. 호스트 연결과 권한을 확인하세요.",
      settingsError: "Git 연결 정보를 확인하지 못했습니다.",
      remoteError: "저장소 목록을 조회하지 못했습니다.",
      localHint: "로컬 프로필은 선택할 수 있습니다.",
      empty: "표시할 프로필이 없습니다.",
      edit: "프로필은 Paseo 설정에서 편집할 수 있습니다.",
      disableAuto: "저장하면 이 호스트의 자동 동기화가 꺼집니다.",
      saveError: "저장 결과를 확인하지 못했습니다. 취소 후 최신 범위를 확인하세요.",
      cancel: "취소",
      saving: "저장 중…",
      save: "저장",
      saved: "동기화 대상을 저장했습니다.",
    },
  },
});

const selectionKey = (hostId: string) => ["paseo-sync", "selection", hostId];

export function useSelection(hostId: string, enabled: boolean) {
  const get = useRpc(getSelectionRpc);
  return useQuery({
    queryKey: selectionKey(hostId),
    queryFn: () => get({}),
    refetchInterval: 5000,
    enabled,
    retry: false,
  });
}

type Profiles = ReturnType<typeof listProfilesRpc.output.parse>;
type Props = Pick<PanelProps, "theme" | "hostId" | "busy"> & {
  profiles: UseQueryResult<Profiles>;
  selection: ReturnType<typeof useSelection>;
  target?: GitSettings;
  settingsError: boolean;
  refresh: () => Promise<void>;
};

export function ProfilePanel({ theme, hostId, busy, profiles, selection, target, settingsError, refresh }: Props) {
  const { text, muted, danger, success, heading, card, button, option } = createUi(theme);
  const { t, locale } = useTranslation(messages);
  const client = useQueryClient();
  const listRemote = useRpc(listRemoteProfilesRpc);
  const remote = useQuery({
    queryKey: ["paseo-sync", "remote-profiles", hostId, target],
    queryFn: () => listRemote(target!),
    enabled: !!target,
    refetchOnMount: "always",
    refetchOnWindowFocus: false,
    retry: false,
  });
  const [draft, setDraft] = useState<{ ids: Selection; expected: Selection }>();
  const save = useMutation({
    mutationKey: operationKey(hostId),
    mutationFn: useRpc(setSelectionRpc),
    onSuccess: async saved => {
      await client.cancelQueries({ queryKey: selectionKey(hostId) });
      client.setQueryData(selectionKey(hostId), saved);
      setDraft(undefined);
    },
    onError: () => selection.refetch(),
    onSettled: refresh,
  });
  const ids = (draft ?? selection.data)?.ids;
  const selected = new Set(ids);
  const disabled = busy || save.isPending || selection.isError || ids === undefined;
  function edit(next: Selection) {
    if (!selection.data) return;
    save.reset();
    const expected = draft ? draft.expected : selection.data.ids;
    const unchanged = next === expected || (next && expected && next.length === expected.length &&
      next.every(id => expected.includes(id)));
    setDraft(unchanged ? undefined : { ids: next, expected });
  }
  const items = new Map((profiles.data?.profiles ?? []).map(p => [p.id, { ...p, source: t("host") }]));
  for (const p of remote.data?.profiles ?? []) {
    const local = items.get(p.id);
    if (local) local.source = t("both");
    else items.set(p.id, { ...p, source: t("repository") });
  }
  for (const id of new Set([...(draft?.expected ?? []), ...selected])) {
    if (!items.has(id)) items.set(id, { id, name: id, provider: "", source: t("missing") });
  }
  const fetching = profiles.isFetching || remote.isFetching || selection.isFetching;
  function reload() {
    void profiles.refetch();
    void selection.refetch();
    if (target) void remote.refetch();
    if (settingsError) void refresh();
  }

  return (
    <View style={{ gap: 12 }}>
      <View style={row}>
        <Text accessibilityRole="header" style={heading}>{t("title")}</Text>
        {button(fetching ? t("loading") : t("refresh"), busy || fetching, reload, "quiet")}
      </View>
      {selection.isError && <Text style={danger}>{t("selectionError")}</Text>}
      <View style={card}>
        <View style={row}>
          {option(t("all"), ids === null, disabled, () => ids !== null && edit(null))}
          {option(t("selectedOnly"), Array.isArray(ids), disabled, () => ids === null && edit(draft?.expected ?? []))}
        </View>
        <Text style={muted}>{Array.isArray(ids) && t("selected", { count: ids.length })}{t("exclude")}</Text>
      </View>
      {profiles.isError && <Text style={danger}>{t("localError")}</Text>}
      {settingsError && <Text style={danger}>{t("settingsError")}</Text>}
      {remote.isError && <Text style={danger}>{safeErrorText(remote.error, t("remoteError"), locale)} {t("localHint")}</Text>}
      {items.size ? (
        <SettingsCard>
          {Array.from(items.values(), ({ id, name, provider, model, source }) => {
            const checked = ids === null || selected.has(id);
            const locked = disabled || !ids;
            return (
              <Pressable key={id} accessibilityRole="checkbox" accessibilityState={{ checked, disabled: locked }}
                disabled={locked} onPress={() => ids && edit(checked ? ids.filter(value => value !== id) : [...ids, id])}
                style={{ flexDirection: "row", alignItems: "center", gap: 12, padding: 14 }}>
                {!!provider && <ProviderIcon provider={provider} hostId={hostId} size={20} color={theme.colors.foreground} />}
                <View style={{ gap: 4, flex: 1, minWidth: 0 }}>
                  <Text style={text}>{name}</Text>
                  <Text style={muted}>{[source, provider, model].filter(Boolean).join(" · ")}</Text>
                </View>
                <View style={{ width: 20, height: 20, alignItems: "center", justifyContent: "center", borderRadius: 5,
                  borderWidth: 1, borderColor: checked ? theme.colors.accent : theme.colors.foregroundMuted,
                  backgroundColor: checked ? theme.colors.accent : "transparent" }}>
                  {checked && <Icon name="Check" size={15} color={theme.colors.accentForeground} />}
                </View>
              </Pressable>
            );
          })}
        </SettingsCard>
      ) : !fetching && !profiles.isError && <Text style={muted}>{t("empty")}</Text>}
      <Text style={muted}>{t("edit")}</Text>
      {draft && (
        <View style={card}>
          <Text style={text}>{t("disableAuto")}</Text>
          {save.isError && <Text accessibilityLiveRegion="polite" style={danger}>{safeErrorText(save.error, t("saveError"), locale)}</Text>}
          <View style={row}>
            {button(t("cancel"), save.isPending, () => { save.reset(); setDraft(undefined); }, "quiet")}
            {button(save.isPending ? t("saving") : t("save"), disabled, () => save.mutate(draft), "primary")}
          </View>
        </View>
      )}
      {save.isSuccess && <Text accessibilityLiveRegion="polite" style={success}>{t("saved")}</Text>}
    </View>
  );
}
