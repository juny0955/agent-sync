import { useRpc } from "@getpaseo/plugin/client";
import { Icon, ProviderIcon, SettingsCard } from "@getpaseo/plugin/client/ui";
import { useMutation, useQuery, useQueryClient, type UseQueryResult } from "@tanstack/react-query";
import { useState } from "react";
import { Pressable, Text, View } from "react-native";
import type { listProfilesRpc } from "../shared/profiles";
import type { GitSettings } from "../shared/git";
import { getSelectionRpc, listRemoteProfilesRpc, setSelectionRpc, type Selection } from "../shared/selection";
import { createUi, operationKey, row, safeErrorText, type PanelProps } from "./ui";

const selectionKey = (hostId: string) => ["paseo-sync", "selection", hostId];

export function useSelection(hostId: string, tab: string) {
  const get = useRpc(getSelectionRpc);
  return useQuery({
    queryKey: selectionKey(hostId),
    queryFn: () => get({}),
    refetchInterval: 5000,
    enabled: tab === "동기화" || tab === "프로필",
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
  const items = new Map((profiles.data?.profiles ?? []).map(p => [p.id, { ...p, source: "이 호스트" }]));
  for (const p of remote.data?.profiles ?? []) {
    const local = items.get(p.id);
    if (local) local.source = "호스트와 저장소";
    else items.set(p.id, { ...p, source: "저장소" });
  }
  for (const id of new Set([...(draft?.expected ?? []), ...selected])) {
    if (!items.has(id)) items.set(id, { id, name: id, provider: "", source: "목록에서 찾을 수 없음" });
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
        <Text accessibilityRole="header" style={heading}>이 호스트의 동기화 대상</Text>
        {button(fetching ? "조회 중…" : "새로고침", busy || fetching, reload, "quiet")}
      </View>
      {selection.isError && <Text style={danger}>동기화 범위를 불러오지 못했습니다. 새로고침해 주세요.</Text>}
      <View style={card}>
        <View style={row}>
          {option("전체 (새 프로필 포함)", ids === null, disabled, () => ids !== null && edit(null))}
          {option("선택한 것만", Array.isArray(ids), disabled, () => ids === null && edit(draft?.expected ?? []))}
        </View>
        <Text style={muted}>{Array.isArray(ids) && `${ids.length}개 선택 · `}제외해도 호스트와 저장소에서 삭제되지 않습니다.</Text>
      </View>
      {profiles.isError && <Text style={danger}>로컬 프로필을 조회하지 못했습니다. 호스트 연결과 권한을 확인하세요.</Text>}
      {settingsError && <Text style={danger}>Git 연결 정보를 확인하지 못했습니다.</Text>}
      {remote.isError && <Text style={danger}>{safeErrorText(remote.error, "저장소 목록을 조회하지 못했습니다.")} 로컬 프로필은 선택할 수 있습니다.</Text>}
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
      ) : !fetching && !profiles.isError && <Text style={muted}>표시할 프로필이 없습니다.</Text>}
      <Text style={muted}>프로필은 Paseo 설정에서 편집할 수 있습니다.</Text>
      {draft && (
        <View style={card}>
          <Text style={text}>저장하면 이 호스트의 자동 동기화가 꺼집니다.</Text>
          {save.isError && <Text accessibilityLiveRegion="polite" style={danger}>{safeErrorText(save.error, "저장 결과를 확인하지 못했습니다. 취소 후 최신 범위를 확인하세요.")}</Text>}
          <View style={row}>
            {button("취소", save.isPending, () => { save.reset(); setDraft(undefined); }, "quiet")}
            {button(save.isPending ? "저장 중…" : "저장", disabled, () => save.mutate(draft), "primary")}
          </View>
        </View>
      )}
      {save.isSuccess && <Text accessibilityLiveRegion="polite" style={success}>동기화 대상을 저장했습니다.</Text>}
    </View>
  );
}
