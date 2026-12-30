import { useCallback, useMemo, useRef, useState } from "react";
import { ApiError, isDefiniteSubmissionRejection } from "../api";

type CloudWriteState = {
  summary: string;
  needsRead: boolean;
  readFailed: boolean;
  uncertain: boolean;
};

export function useCloudWrite() {
  const [state, setState] = useState<CloudWriteState>({
    summary: "",
    needsRead: false,
    readFailed: false,
    uncertain: false,
  });
  const stateRef = useRef(state);
  stateRef.current = state;

  const update = useCallback((patch: Partial<CloudWriteState>) => {
    stateRef.current = { ...stateRef.current, ...patch };
    setState(stateRef.current);
  }, []);

  const reset = useCallback(() => {
    update({
      summary: "",
      needsRead: false,
      readFailed: false,
      uncertain: false,
    });
  }, [update]);

  const send = useCallback(
    async <T,>(
      post: () => Promise<T>,
      describe: (result: T) => string,
      action: string,
      conflict: string,
    ): Promise<T | undefined> => {
      reset();
      let result: T;
      try {
        result = await post();
      } catch (error) {
        if (error instanceof ApiError && error.status === 409) {
          update({ summary: conflict, needsRead: true });
        } else if (
          !isDefiniteSubmissionRejection(error) &&
          !(error instanceof ApiError && [401, 403, 404].includes(error.status))
        ) {
          update({
            summary: `${action}结果未确认，请查询记录并核对后再操作`,
            uncertain: true,
            needsRead: true,
          });
        } else throw error;
        return undefined;
      }
      update({ summary: describe(result), needsRead: true });
      return result;
    },
    [reset, update],
  );

  const read = useCallback(
    async (load: () => Promise<void>) => {
      try {
        await load();
        update({ needsRead: false, readFailed: false });
        return true;
      } catch (error) {
        const failed = stateRef.current.needsRead;
        if (failed) update({ readFailed: true });
        if (
          failed &&
          !(error instanceof ApiError && [401, 403, 404].includes(error.status))
        )
          return false;
        throw error;
      }
    },
    [update],
  );

  const status = state.readFailed
    ? `${state.summary}，最新状态加载失败。请刷新。`
    : state.summary;

  return useMemo(
    () => ({
      status,
      needsRead: state.needsRead,
      uncertain: state.uncertain,
      reset,
      send,
      read,
    }),
    [status, state.needsRead, state.uncertain, reset, send, read],
  );
}
