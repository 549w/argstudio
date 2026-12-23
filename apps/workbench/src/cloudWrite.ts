import { computed, ref } from "vue";
import { ApiError, isDefiniteSubmissionRejection } from "./api";

export function useCloudWrite() {
  const summary = ref("");
  const needsRead = ref(false);
  const readFailed = ref(false);
  const uncertain = ref(false);
  const status = computed(() =>
    readFailed.value
      ? `${summary.value}，最新状态加载失败。请刷新。`
      : summary.value,
  );

  function reset() {
    summary.value = "";
    needsRead.value = readFailed.value = uncertain.value = false;
  }

  async function send<T>(
    post: () => Promise<T>,
    describe: (result: T) => string,
    action: string,
    conflict: string,
  ) {
    let result: T;
    reset();
    try {
      result = await post();
    } catch (error) {
      if (error instanceof ApiError && error.status === 409) {
        summary.value = conflict;
      } else if (
        !isDefiniteSubmissionRejection(error) &&
        !(error instanceof ApiError && [401, 403, 404].includes(error.status))
      ) {
        summary.value = `${action}结果未确认，请查询记录并核对后再操作`;
        uncertain.value = true;
      } else throw error;
      needsRead.value = true;
      return;
    }
    summary.value = describe(result);
    needsRead.value = true;
    return result;
  }

  async function read(load: () => Promise<void>) {
    try {
      await load();
      needsRead.value = readFailed.value = false;
      return true;
    } catch (error) {
      readFailed.value = needsRead.value;
      if (
        readFailed.value &&
        !(error instanceof ApiError && [401, 403, 404].includes(error.status))
      )
        return false;
      throw error;
    }
  }

  return { status, needsRead, uncertain, reset, send, read };
}
