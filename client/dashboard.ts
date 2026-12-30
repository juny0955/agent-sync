import type { AutoSyncStatus } from "../shared/auto";

export const statuses = {
  off: { title: "자동 동기화 꺼짐", icon: "Pause", color: "foregroundMuted" },
  idle: { title: "자동 동기화 켜짐", icon: "Check", color: "statusSuccess" },
  running: { title: "동기화 중…", icon: "RefreshCw", color: "foreground" },
  conflict: { title: "프로필 충돌 발생", icon: "TriangleAlert", color: "statusWarning" },
  deletion: { title: "삭제 예정 항목 있음", icon: "TriangleAlert", color: "statusWarning" },
  error: { title: "자동 동기화 실패", icon: "CircleAlert", color: "statusDanger" },
} as const;

export function reviewLabel(state: AutoSyncStatus["state"]) {
  if (state === "conflict") return "충돌 해결";
  if (state === "deletion") return "삭제 내역 검토";
  return "변경 내역 확인";
}

// GitHub 외의 호스트와 포트는 같은 경로의 저장소를 구분할 수 있게 남긴다.
export function repositoryLabel(url: string) {
  return url.replace(/^(?:https|ssh):\/\//i, "").replace(/^[^/@]+@/, "")
    .replace(/^github\.com(?:\/|:(?!\d+\/))/i, "").replace(/\.git$/, "") || url;
}

export function syncTime(timestamp: number | null) {
  if (timestamp === null) return "기록 없음";
  const date = new Date(timestamp);
  const day = date.toDateString() === new Date().toDateString() ? "오늘" : date.toLocaleDateString();
  return `${day} ${date.toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" })}`;
}
