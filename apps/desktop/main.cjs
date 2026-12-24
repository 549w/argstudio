/* global require, __dirname, process, URL, Response, Headers, Buffer */
/* eslint-disable @typescript-eslint/no-require-imports */
const {
  app,
  BrowserWindow,
  ipcMain,
  net,
  protocol,
  safeStorage,
} = require("electron");
const { createHash, randomUUID } = require("node:crypto");
const { mkdir, readFile, rename, rm, writeFile } = require("node:fs/promises");
const {
  extname,
  isAbsolute,
  join,
  relative,
  resolve,
  sep,
} = require("node:path");
const { pathToFileURL } = require("node:url");

protocol.registerSchemesAsPrivileged([
  {
    scheme: "arg",
    privileges: { standard: true, secure: true, supportFetchAPI: true },
  },
]);

const origin = "arg://workbench";
const mediaTypes = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript",
  ".mjs": "text/javascript",
  ".css": "text/css",
  ".svg": "image/svg+xml",
  ".wasm": "application/wasm",
};
function libraryPath(event, owner) {
  if (
    !event.senderFrame?.url.startsWith(origin + "/") ||
    typeof owner !== "string" ||
    owner.length > 200 ||
    !owner.length
  ) {
    throw new Error("Invalid library request");
  }
  const account = createHash("sha256").update(owner).digest("hex");
  return join(app.getPath("userData"), "libraries", account + ".json");
}

ipcMain.handle("arg:read-library", async (event, owner) => {
  const path = libraryPath(event, owner);
  try {
    return await readFile(path, "utf8");
  } catch (error) {
    if (error.code === "ENOENT") return null;
    throw error;
  }
});

ipcMain.handle("arg:write-library", async (event, owner, content) => {
  const path = libraryPath(event, owner);
  if (typeof content !== "string" || Buffer.byteLength(content) > 75_000_000) {
    throw new Error("Library size exceeds the local limit");
  }
  const directory = join(app.getPath("userData"), "libraries");
  await mkdir(directory, { recursive: true });
  const temp = join(directory, randomUUID() + ".tmp");
  try {
    await writeFile(temp, content, {
      encoding: "utf8",
      flag: "wx",
      flush: true,
    });
    await rename(temp, path);
  } finally {
    await rm(temp, { force: true });
  }
});

function sessionPath(event) {
  if (!event.senderFrame?.url.startsWith(origin + "/"))
    throw new Error("Invalid session request");
  return join(app.getPath("userData"), "session.bin");
}

ipcMain.handle("arg:read-session", async (event) => {
  const path = sessionPath(event);
  try {
    if (!safeStorage.isEncryptionAvailable()) return null;
    return safeStorage.decryptString(await readFile(path));
  } catch {
    return null;
  }
});

ipcMain.handle("arg:write-session", async (event, token) => {
  const path = sessionPath(event);
  if (
    typeof token !== "string" ||
    token.length < 16 ||
    token.length > 512 ||
    !safeStorage.isEncryptionAvailable()
  )
    return false;
  const directory = app.getPath("userData");
  await mkdir(directory, { recursive: true });
  const temp = join(directory, randomUUID() + ".tmp");
  try {
    await writeFile(temp, safeStorage.encryptString(token), {
      flag: "wx",
      mode: 0o600,
    });
    await rename(temp, path);
    return true;
  } finally {
    await rm(temp, { force: true });
  }
});

ipcMain.handle("arg:clear-session", async (event) => {
  const path = sessionPath(event);
  await rm(path, { force: true });
});

function openWindow() {
  const window = new BrowserWindow({
    width: 1460,
    height: 920,
    minWidth: 1000,
    backgroundColor: "#f2f1ed",
    autoHideMenuBar: true,
    webPreferences: {
      preload: join(__dirname, "preload.cjs"),
      contextIsolation: true,
      sandbox: true,
      nodeIntegration: false,
    },
  });
  window.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
  window.webContents.on("will-navigate", (event) => event.preventDefault());
  void window.loadURL(origin + "/index.html");
}

void app.whenReady().then(() => {
  const assets = app.isPackaged
    ? join(process.resourcesPath, "workbench")
    : resolve(__dirname, "../workbench/dist");
  protocol.handle("arg", async (request) => {
    const url = new URL(request.url);
    if (url.host !== "workbench") return new Response(null, { status: 404 });
    if (url.pathname.startsWith("/api/")) {
      const base = process.env.ARG_DESKTOP_API_BASE;
      if (!base) return new Response(null, { status: 503 });
      const target = new URL(base);
      if (
        target.protocol !== "https:" &&
        !["http://127.0.0.1:4310", "http://127.0.0.1:4311"].includes(
          target.origin,
        )
      ) {
        return new Response(null, { status: 503 });
      }
      target.pathname =
        target.pathname.replace(/\/$/, "") + url.pathname.slice(4);
      target.search = url.search;
      return net.fetch(target.toString(), {
        method: request.method,
        headers: request.headers,
        body: request.body ? await request.arrayBuffer() : undefined,
        redirect: "error",
      });
    }
    const file = resolve(assets, "." + decodeURIComponent(url.pathname));
    const local = relative(assets, file);
    if (local === ".." || local.startsWith(".." + sep) || isAbsolute(local)) {
      return new Response(null, { status: 403 });
    }
    const response = await net.fetch(pathToFileURL(file).href);
    const headers = new Headers(response.headers);
    const contentType = mediaTypes[extname(file)];
    if (contentType) headers.set("Content-Type", contentType);
    headers.set(
      "Content-Security-Policy",
      "default-src 'self'; script-src 'self' 'wasm-unsafe-eval'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; worker-src 'self' blob:; connect-src 'self' https: http://127.0.0.1:*;",
    );
    return new Response(response.body, { status: response.status, headers });
  });
  openWindow();
  app.on("activate", () => {
    if (!BrowserWindow.getAllWindows().length) openWindow();
  });
});
app.on("window-all-closed", () => {
  if (process.platform !== "darwin") app.quit();
});
