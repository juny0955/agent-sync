import { defineRpc } from "@getpaseo/plugin";
import { z } from "zod";

// 클라이언트에 그대로 보여도 되는 고정 문구만 둔다. 경로나 프로필 값을 섞지 않는다.
export const PROTECTION_ERROR_MESSAGES = {
  retention: "백업 보존 설정을 확인하거나 저장하지 못했습니다.",
  cleanup: "보존 설정은 저장됐지만 백업 정리를 완료하지 못했습니다. 호스트 권한을 확인하세요.",
  backup: "프로필을 백업하지 못했습니다. 호스트의 저장 공간과 권한을 확인해 주세요.",
  list: "백업 목록을 읽지 못했습니다. 호스트의 권한을 확인해 주세요.",
  missing: "백업을 찾을 수 없습니다. 목록을 새로고침해 주세요.",
  damaged: "백업 파일이 손상되었거나 지원하지 않는 형식입니다.",
  stale: "확인한 뒤 프로필이 변경되었습니다. 변경 내역을 다시 확인해 주세요.",
  unsupported: "이 호스트에 적용할 수 없는 프로필이 있어 복원하지 않았습니다.",
  duplicate: "이 호스트에 ID가 중복된 프로필이 있습니다. Paseo 설정에서 먼저 정리해 주세요.",
  unverified: "저장된 프로필이 백업과 다릅니다. 현재 프로필을 확인해 주세요.",
  unknown: "백업을 처리하지 못했습니다. 현재 프로필을 확인한 뒤 다시 시도해 주세요.",
};

const backupId = z.string().regex(/^\d{13}-[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/);
export const isBackupId = (id: string) => backupId.safeParse(id).success;

const retentionDays = z.literal([0, 7, 30, 90]);
export type RetentionDays = z.infer<typeof retentionDays>;

export const setRetentionRpc = defineRpc({
  name: "backups.retention",
  permissions: ["daemon.manage"],
  input: z.strictObject({ days: retentionDays, confirmed: z.literal(true) }),
  output: z.object({ deleted: z.number().int().nonnegative() }),
});

export const listBackupsRpc = defineRpc({
  name: "backups.list",
  permissions: ["daemon.manage"],
  input: z.object({}),
  // count가 null이면 읽을 수 없는 백업이다.
  output: z.object({
    days: retentionDays,
    warning: z.string().nullable(),
    backups: z.array(z.object({ id: backupId, createdAt: z.number(), count: z.number().int().nullable() })),
  }),
});

export const previewRestoreRpc = defineRpc({
  name: "backups.preview",
  permissions: ["daemon.manage"],
  input: z.object({ id: backupId }),
  output: z.object({
    token: z.string(),
    changes: z.array(z.object({ id: z.string(), name: z.string(), action: z.enum(["create", "update", "delete"]) })),
    // 동기화할 수 없는 데이터가 있어 복원이 건드리지 않는 현재 프로필
    kept: z.array(z.object({ id: z.string(), name: z.string() })),
  }),
});

export const restoreBackupRpc = defineRpc({
  name: "backups.restore",
  permissions: ["daemon.manage"],
  input: z.object({ id: backupId, token: z.string() }),
  output: z.object({ count: z.number().int().nonnegative() }),
});
