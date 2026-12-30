import { SYNC_ERROR_MESSAGES } from "../shared/sync";

export class ProfileBusyError extends Error {}

let busy = false;

/** 프로필이나 저장소 설정을 바꾸는 작업은 호스트에서 하나만 실행한다. 기다리지 않고 즉시 거절하며, 중첩 호출도 거절된다. */
export async function withProfileLock<T>(task: () => Promise<T>): Promise<T> {
  if (busy) throw new ProfileBusyError(SYNC_ERROR_MESSAGES.busy);
  busy = true;
  try {
    return await task();
  } finally {
    busy = false;
  }
}
