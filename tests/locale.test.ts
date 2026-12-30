import assert from "node:assert/strict";
import { test } from "node:test";
import { safeErrorText } from "../client/errors";
import { GIT_ERROR_MESSAGES, GIT_INPUT_MESSAGES } from "../shared/git";
import { PROTECTION_ERROR_MESSAGES } from "../shared/protection";
import { SYNC_ERROR_MESSAGES } from "../shared/sync";

test("known RPC errors use the app language without exposing raw server details", () => {
  for (const group of [GIT_ERROR_MESSAGES, GIT_INPUT_MESSAGES, PROTECTION_ERROR_MESSAGES, SYNC_ERROR_MESSAGES]) {
    for (const message of Object.values(group)) {
      const error = new Error("private-host: " + message);
      assert.equal(safeErrorText(error, "", "ko-KR"), message);
      const english = safeErrorText(error, "", "en");
      assert.match(english, /[a-z]/);
      assert.doesNotMatch(english, /private-host|[가-힣]/);
      assert.equal(safeErrorText(error, "", "fr"), english);
    }
  }
  assert.equal(safeErrorText(new Error("secret"), "Try again", "en"), "Try again");
});
