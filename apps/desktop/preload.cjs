/* global require */
/* eslint-disable @typescript-eslint/no-require-imports */
const { contextBridge, ipcRenderer } = require("electron");

contextBridge.exposeInMainWorld("argDesktop", {
  readLibrary: (owner) => ipcRenderer.invoke("arg:read-library", owner),
  writeLibrary: (owner, content) =>
    ipcRenderer.invoke("arg:write-library", owner, content),
  readSession: () => ipcRenderer.invoke("arg:read-session"),
  writeSession: (token) => ipcRenderer.invoke("arg:write-session", token),
  clearSession: () => ipcRenderer.invoke("arg:clear-session"),
});
