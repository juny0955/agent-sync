import assert from "node:assert/strict";
import { test } from "node:test";
import { dashboard, repositoryLabel, reviewLabel, syncTime } from "../client/dashboard";

test("동기화 요약에서 GitHub 주소를 줄이고 자체 호스트와 포트는 구분한다", () => {
  for (const url of ["https://github.com/org/repo.git", "git@github.com:org/repo.git", "ssh://git@github.com/org/repo"]) {
    assert.equal(repositoryLabel(url), "org/repo");
  }
  assert.equal(repositoryLabel("ssh://git@host.test:2222/org/repo.git"), "host.test:2222/org/repo");
  assert.equal(repositoryLabel("https://github.com:8443/org/repo.git"), "github.com:8443/org/repo");
  assert.equal(repositoryLabel("https://host.test/group/sub/repo.git"), "host.test/group/sub/repo");
});

const ko = (key: keyof typeof dashboard.ko) => dashboard.ko[key];

test("일시정지 원인에 맞는 검토 동작을 표시한다", () => {
  assert.equal(reviewLabel("conflict"), "Resolve conflicts");
  assert.equal(reviewLabel("deletion"), "Review deletions");
  assert.equal(reviewLabel("idle"), "Review changes");
  assert.equal(reviewLabel("conflict", ko), "충돌 해결");
  assert.equal(reviewLabel("deletion", ko), "삭제 내역 검토");
  assert.equal(reviewLabel("idle", ko), "변경 내역 확인");
});

test("확인 기록과 날짜 및 시간을 언어에 맞게 표시한다", () => {
  assert.equal(syncTime(null), "Never");
  assert.equal(syncTime(null, "ko-KR", ko), "기록 없음");
  assert.match(syncTime(Date.now()), /^Today /);
  assert.match(syncTime(Date.now(), "ko-KR", ko), /^오늘 /);
  const date = new Date(0);
  for (const locale of ["en-GB", "ko-KR"]) {
    const time = date.toLocaleTimeString(locale, { hour: "numeric", minute: "2-digit" });
    assert.equal(syncTime(0, locale), `${date.toLocaleDateString(locale)} ${time}`);
  }
});
