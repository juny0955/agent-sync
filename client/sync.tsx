import type { PluginScreenProps } from "@getpaseo/plugin/client";
import { useRpc } from "@getpaseo/plugin/client";
import { ScrollView } from "@getpaseo/plugin/client/ui";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { Pressable, Text, TextInput, View } from "react-native";
import { connectGitRpc, getGitSettingsRpc, GIT_ERROR_MESSAGES, GIT_INPUT_MESSAGES } from "../shared/git";
import { listProfilesRpc } from "../shared/profiles";

const KNOWN_GIT_ERRORS = [...Object.values(GIT_ERROR_MESSAGES), ...Object.values(GIT_INPUT_MESSAGES)];

// 원본 오류에는 주소 등이 섞일 수 있어, 알려진 고정 문구만 골라 보여준다.
const gitErrorText = (error: Error, fallback: string) =>
  KNOWN_GIT_ERRORS.find((message) => error.message.endsWith(message)) ?? fallback;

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

  const settingsKey = ["paseo-sync", "git", host.id];
  const settings = useQuery({ queryKey: settingsKey, queryFn: () => getSettings({}) });
  const profiles = useQuery({ queryKey: ["paseo-sync", "profiles", host.id], queryFn: () => listProfiles({}) });

  // null: 사용자가 편집하지 않아 저장값을 그대로 보여주는 상태
  const [urlDraft, setUrlDraft] = useState<string | null>(null);
  const [branchDraft, setBranchDraft] = useState<string | null>(null);
  const url = urlDraft ?? settings.data?.url ?? "";
  const branch = branchDraft ?? (settings.data?.branch || "main");

  const connect = useMutation({
    mutationFn: connectGit,
    onSuccess: async (saved) => {
      await queryClient.cancelQueries({ queryKey: settingsKey });
      queryClient.setQueryData(settingsKey, saved);
      setUrlDraft(null);
      setBranchDraft(null);
    },
  });
  const busy = settings.isLoading || connect.isPending;
  const cannotConnect = busy || !url.trim() || !branch.trim();

  const text = { color: colors.foreground };
  const muted = { color: colors.foregroundMuted };
  const danger = { color: colors.statusDanger };
  const heading = { color: colors.foreground, fontSize: theme.fontSize?.lg ?? 18, fontWeight: "600" as const };
  const input = {
    color: colors.foreground,
    backgroundColor: colors.surface1,
    borderColor: colors.border,
    borderWidth: 1,
    borderRadius: 8,
    padding: 10,
  };

  const button = (label: string, disabled: boolean, onPress: () => void) => (
    <Pressable
      accessibilityRole="button"
      accessibilityState={{ disabled }}
      disabled={disabled}
      onPress={onPress}
      style={{
        alignSelf: "flex-start",
        paddingVertical: 10,
        paddingHorizontal: 14,
        borderRadius: 8,
        backgroundColor: colors.accent,
        opacity: disabled ? 0.5 : 1,
      }}
    >
      <Text style={{ color: colors.accentForeground }}>{label}</Text>
    </Pressable>
  );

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
        {button(connect.isPending ? "확인 중…" : "연결 확인 및 저장", cannotConnect, () =>
          connect.mutate({ url: url.trim(), branch: branch.trim() }),
        )}
        {settings.isLoading && <Text style={muted}>저장값을 불러오는 중…</Text>}
        {settings.isError && (
          <View style={{ gap: 8 }}>
            <Text accessibilityLiveRegion="polite" style={danger}>
              {gitErrorText(settings.error, "저장값을 불러오지 못했습니다. 호스트 연결과 권한을 확인하세요.")}
            </Text>
            {button("저장값 다시 불러오기", settings.isFetching, () => void settings.refetch())}
          </View>
        )}
        {connect.isError && (
          <Text accessibilityLiveRegion="polite" style={danger}>
            {gitErrorText(
              connect.error,
              "연결하거나 저장하지 못했습니다. 주소와 브랜치, 호스트의 Git 인증 설정, 권한을 확인하세요.",
            )}
          </Text>
        )}
        {connect.isSuccess && (
          <Text accessibilityLiveRegion="polite" style={{ color: colors.statusSuccess }}>
            연결을 확인하고 저장했습니다. 쓰기 권한은 사전 점검 결과이며, 실제 push가 브랜치 보호 규칙이나 서버 훅을 통과한다고 보장하지는 않습니다.
          </Text>
        )}
        <Text style={muted}>동기화 기능은 아직 지원하지 않습니다.</Text>
      </View>

      <View style={{ gap: 8 }}>
        <Text accessibilityRole="header" style={heading}>
          에이전트 프로필{profiles.data ? ` (${profiles.data.profiles.length}개)` : ""}
        </Text>
        <Text style={muted}>
          {host.label} 호스트의 프로필입니다. 편집은 Paseo 설정에서 하세요.
        </Text>
        {button(profiles.isFetching ? "조회 중…" : "새로고침", profiles.isFetching, () => void profiles.refetch())}
        {profiles.isError && (
          <Text accessibilityLiveRegion="polite" style={danger}>
            프로필을 조회하지 못했습니다. 호스트 연결과 설정 조회 권한을 확인하세요.
          </Text>
        )}
        {profiles.data?.profiles.length === 0 && <Text style={muted}>등록된 프로필이 없습니다.</Text>}
        {profiles.data?.profiles.map((profile) => (
          <View
            key={profile.id}
            style={{ padding: 10, borderRadius: 8, borderWidth: 1, borderColor: colors.border }}
          >
            <Text style={text}>{profile.name}</Text>
            <Text style={muted}>
              {profile.provider}
              {profile.model ? ` · ${profile.model}` : ""}
            </Text>
          </View>
        ))}
      </View>
    </ScrollView>
  );
}
