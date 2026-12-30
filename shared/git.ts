import { defineRpc } from "@getpaseo/plugin";
import { z } from "zod";

// 클라이언트에 그대로 보여도 되는 고정 문구만 둔다. URL이나 stderr를 섞지 않는다.
export const GIT_ERROR_MESSAGES = {
  input: "입력값이 올바르지 않습니다.",
  settings: "저장된 Git 설정을 읽을 수 없습니다. 저장소를 다시 연결해 주세요.",
  missing_git: "호스트에 Git이 설치되어 있지 않습니다.",
  timeout: "Git 서버 응답 시간이 초과되었습니다. 네트워크를 확인한 뒤 다시 시도해 주세요.",
  host_key: "SSH 호스트 키를 확인할 수 없습니다. 호스트에서 known_hosts를 확인해 주세요.",
  auth: "Git 인증에 실패했습니다. 호스트의 자격 증명 또는 SSH 키를 확인해 주세요.",
  permission: "저장소에 쓸 권한이 없습니다. 계정 권한과 브랜치 보호 설정을 확인해 주세요.",
  not_found: "저장소를 찾을 수 없거나 접근 권한이 없습니다. URL을 확인해 주세요.",
  branch: "원격 저장소에 main 브랜치가 없습니다.",
  tls: "Git 서버의 TLS 인증서를 확인할 수 없습니다.",
  network: "Git 서버에 연결할 수 없습니다. 주소와 네트워크를 확인해 주세요.",
  conflict: "로컬 변경과 원격 변경이 충돌합니다. 로컬 작업은 그대로 보존했습니다.",
  checkout: "로컬 저장소가 준비되지 않았습니다. 먼저 원격 변경을 가져와 주세요.",
  unknown: "Git 작업에 실패했습니다. 호스트의 Git 설정을 확인해 주세요.",
};
export const GIT_INPUT_MESSAGES = {
  url_required: "저장소 URL을 입력해 주세요.",
  url_credentials: "URL에 자격 증명을 넣을 수 없습니다. 호스트의 기존 Git 인증을 사용해 주세요.",
  url_invalid: "HTTPS 또는 SSH 저장소 URL을 입력해 주세요.",
  branch_invalid: "main 브랜치만 지원합니다. 저장소를 다시 연결해 주세요.",
};

const HOST = String.raw`(?:[A-Za-z0-9][A-Za-z0-9.-]*|\[[0-9A-Fa-f:]+\])`;
const USER = String.raw`[A-Za-z0-9_][A-Za-z0-9_.-]*`;
const HTTPS_URL = new RegExp(String.raw`^https://${HOST}(?::\d{1,5})?/[^?#]+$`, "i");
const SSH_URL = new RegExp(String.raw`^ssh://(?:${USER}@)?${HOST}(?::\d{1,5})?/[^?#]+$`, "i");
const SCP_URL = new RegExp(String.raw`^${USER}@${HOST}:[^-:][^?#]*$`);

export function gitUrlError(url: string): string | null {
  if (!url) return GIT_INPUT_MESSAGES.url_required;
  if (/^https:\/\/[^/]*@/i.test(url) || /^ssh:\/\/[^/@]*:[^/]*@/i.test(url)) {
    return GIT_INPUT_MESSAGES.url_credentials;
  }
  if (url.length > 2048 || /[\s\\\x00-\x1f\x7f]/.test(url) || ![HTTPS_URL, SSH_URL, SCP_URL].some((p) => p.test(url))) {
    return GIT_INPUT_MESSAGES.url_invalid;
  }
  return null;
}

export const gitSettingsSchema = z.object({ url: z.string(), branch: z.string() });
export type GitSettings = z.infer<typeof gitSettingsSchema>;

export const getGitSettingsRpc = defineRpc({
  name: "git.settings.get",
  permissions: ["daemon.manage"],
  input: z.object({}),
  output: gitSettingsSchema,
});

export const connectGitRpc = defineRpc({
  name: "git.connect",
  permissions: ["daemon.manage"],
  input: gitSettingsSchema,
  output: gitSettingsSchema,
});
