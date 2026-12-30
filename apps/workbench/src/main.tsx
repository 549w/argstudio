import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import "@arg/ui/styles.css";
import "@arg/workbench-ui/styles.css";
import "./style.css";
import "./styles/redesign.css";
import { App } from "./app/App";
import { WorkbenchProvider } from "./state/WorkbenchContext";
import { createWorkbenchStore } from "./state/workbenchStore";

const store = createWorkbenchStore();

createRoot(document.getElementById("app")!).render(
  <StrictMode>
    <WorkbenchProvider store={store}>
      <App />
    </WorkbenchProvider>
  </StrictMode>,
);
