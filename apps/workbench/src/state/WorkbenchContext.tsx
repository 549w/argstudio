import {
  createContext,
  useContext,
  useSyncExternalStore,
  type ReactNode,
} from "react";
import { createWorkbenchStore } from "./workbenchStore";

export type WorkbenchStore = ReturnType<typeof createWorkbenchStore>;

const WorkbenchContext = createContext<WorkbenchStore | null>(null);

export function WorkbenchProvider({
  store,
  children,
}: {
  store: WorkbenchStore;
  children: ReactNode;
}) {
  return (
    <WorkbenchContext.Provider value={store}>
      {children}
    </WorkbenchContext.Provider>
  );
}

export function useWorkbench(): WorkbenchStore {
  const store = useContext(WorkbenchContext);
  if (!store)
    throw new Error("useWorkbench must be used inside WorkbenchProvider");
  useSyncExternalStore(store.subscribe, store.getVersion, store.getVersion);
  return store;
}

export { createWorkbenchStore };
