import { defineRpc } from "@getpaseo/plugin";
import { z } from "zod";
import { gitSettingsSchema } from "./git";

// 클라이언트에 그대로 보여도 되는 고정 문구만 둔다. 주소나 프로필 내용을 섞지 않는다.
export const SYNC_ERROR_MESSAGES = {
  busy: "다른 동기화, 복구 또는 저장소 연결 작업이 진행 중입니다. 완료된 뒤 다시 시도해 주세요.",
  stale: "미리보기 이후 설정이나 프로필이 변경되었습니다. 다시 미리보기를 실행해 주세요.",
  selection: "이 호스트의 동기화 대상 설정을 읽거나 저장하지 못했습니다. 설정 파일과 권한을 확인해 주세요.",
  selection_stale: "동기화 대상이 변경되었습니다. 새로고침 후 다시 선택해 주세요.",
  resolution: "충돌한 프로필마다 로컬 또는 원격 중 하나를 선택해 주세요.",
  local: "동기화할 수 없는 로컬 프로필이 있습니다. 민감한 정보나 지원하지 않는 설정이 있는지 확인해 주세요.",
  remote: "원격 저장소의 profiles 폴더에 올바르지 않은 파일이 있습니다. 저장소를 확인해 주세요.",
  backup: "프로필을 백업하지 못해 동기화를 중단했습니다. 변경된 내용은 없습니다.",
  too_large: "프로필 전체 크기가 동기화 한도(8 MiB)를 넘습니다. 프로필 내용을 줄여 주세요.",
  unsupported: "이 호스트에 적용할 수 없는 프로필이 있습니다. 이전 형식의 프로바이더 설정을 확인해 주세요.",
  partial: "동기화를 끝내지 못했습니다. 일부 변경이 이미 반영되었을 수 있으니 다시 미리보기를 실행해 주세요.",
  unknown: "동기화에 실패했습니다. 다시 미리보기를 실행해 주세요.",
};

export const syncChangeSchema = z.object({
  id: z.string(),
  name: z.string(),
  action: z.enum(["upload", "download", "deleteLocal", "deleteRemote", "conflict"]),
  /** 해당 쪽에 프로필이 없으면 null이다. */
  localName: z.string().nullable(),
  remoteName: z.string().nullable(),
});
export type SyncChange = z.infer<typeof syncChangeSchema>;

/** 입력은 화면에 보이는 저장소다. 저장된 설정과 다르면 stale로 거부한다. */
export const previewSyncRpc = defineRpc({
  name: "sync.preview",
  permissions: ["daemon.manage"],
  input: gitSettingsSchema,
  output: z.object({ token: z.string(), changes: z.array(syncChangeSchema) }),
});

/** 모든 conflict에 선택이 하나씩 있어야 한다. 변경이 없을 때 적용하면 현재 상태를 기준으로 기록한다. */
export const applySyncRpc = defineRpc({
  name: "sync.apply",
  permissions: ["daemon.manage"],
  input: z.object({
    token: z.string(),
    resolutions: z.array(z.object({ id: z.string(), choice: z.enum(["local", "remote"]) })),
  }),
  output: z.object({ count: z.number().int().nonnegative() }),
});
