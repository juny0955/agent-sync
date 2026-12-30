import assert from "node:assert/strict";
import { test } from "node:test";
import { repositoryLabel, reviewLabel, syncTime } from "../client/dashboard";

test("동기화 요약에서 GitHub 주소를 줄이고 자체 호스트와 포트는 구분한다", () => {
  for (const url of ["https://github.com/org/repo.git", "git@github.com:org/repo.git", "ssh://git@github.com/org/repo"]) {
    assert.equal(repositoryLabel(url), "org/repo");
  }
  assert.equal(repositoryLabel("ssh://git@host.test:2222/org/repo.git"), "host.test:2222/org/repo");
  assert.equal(repositoryLabel("https://github.com:8443/org/repo.git"), "github.com:8443/org/repo");
  assert.equal(repositoryLabel("https://host.test/group/sub/repo.git"), "host.test/group/sub/repo");
});

test("일시정지 원인에 맞는 검토 동작을 표시한다", () => {
  assert.equal(reviewLabel("conflict"), "충돌 해결");
  assert.equal(reviewLabel("deletion"), "삭제 내역 검토");
  assert.equal(reviewLabel("idle"), "변경 내역 확인");
});

test("확인 기록이 없거나 오늘인 경우를 구분한다", () => {
  assert.equal(syncTime(null), "기록 없음");
  assert.match(syncTime(Date.now()), /^오늘 /);
  assert.ok(syncTime(0).includes(new Date(0).toLocaleDateString()));
});
