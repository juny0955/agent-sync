import type { AutoSyncStatus } from "../shared/auto";

export const statuses = {
  off: { icon: "Pause", color: "foregroundMuted" },
  idle: { icon: "Check", color: "statusSuccess" },
  running: { icon: "RefreshCw", color: "foreground" },
  conflict: { icon: "TriangleAlert", color: "statusWarning" },
  deletion: { icon: "TriangleAlert", color: "statusWarning" },
  error: { icon: "CircleAlert", color: "statusDanger" },
} as const;

export const dashboard = {
  en: { review: "Review changes", resolve: "Resolve conflicts", deletions: "Review deletions", today: "Today", never: "Never" },
  ko: { review: "변경 내역 확인", resolve: "충돌 해결", deletions: "삭제 내역 검토", today: "오늘", never: "기록 없음" },
};

const english = (key: keyof typeof dashboard.en) => dashboard.en[key];

export function reviewLabel(state: AutoSyncStatus["state"], t = english) {
  if (state === "conflict") return t("resolve");
  if (state === "deletion") return t("deletions");
  return t("review");
}

// GitHub 외의 호스트와 포트는 같은 경로의 저장소를 구분할 수 있게 남긴다.
export function repositoryLabel(url: string) {
  return url.replace(/^(?:https|ssh):\/\//i, "").replace(/^[^/@]+@/, "")
    .replace(/^github\.com(?:\/|:(?!\d+\/))/i, "").replace(/\.git$/, "") || url;
}

export function syncTime(timestamp: number | null, locale = "en", t = english) {
  if (timestamp === null) return t("never");
  const date = new Date(timestamp);
  const day = date.toDateString() === new Date().toDateString() ? t("today") : date.toLocaleDateString(locale);
  return `${day} ${date.toLocaleTimeString(locale, { hour: "numeric", minute: "2-digit" })}`;
}
