/* global require */
/* eslint-disable @typescript-eslint/no-require-imports */
const { contextBridge, ipcRenderer } = require("electron");

contextBridge.exposeInMainWorld("argDesktop", {
  readLibrary: (owner) => ipcRenderer.invoke("arg:read-library", owner),
  writeLibrary: (owner, content) =>
    ipcRenderer.invoke("arg:write-library", owner, content),
  readPending: (owner) => ipcRenderer.invoke("arg:read-pending", owner),
  listPendingRecords: (owner) => ipcRenderer.invoke("arg:pending-list", owner),
  savePendingRecord: (owner, record) =>
    ipcRenderer.invoke("arg:pending-save", owner, record),
  replacePendingRecord: (owner, record, previousOperationId) =>
    ipcRenderer.invoke(
      "arg:pending-replace",
      owner,
      record,
      previousOperationId,
    ),
  deletePendingRecords: (owner, scope) =>
    ipcRenderer.invoke("arg:pending-delete", owner, scope),
  clearPendingRecords: (owner, windowId) =>
    ipcRenderer.invoke("arg:pending-clear", owner, windowId),
  apiBase: () => ipcRenderer.invoke("arg:api-base"),
  readSession: () => ipcRenderer.invoke("arg:read-session"),
  writeSession: (token) => ipcRenderer.invoke("arg:write-session", token),
  clearSession: () => ipcRenderer.invoke("arg:clear-session"),
  onMenuCommand: (callback) => {
    const listener = (_event, command) => callback(command);
    ipcRenderer.on("arg:menu", listener);
    return () => ipcRenderer.removeListener("arg:menu", listener);
  },
});
