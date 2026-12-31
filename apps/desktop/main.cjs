/* global require, __dirname, process, URL, Response, Headers, Buffer */
/* eslint-disable @typescript-eslint/no-require-imports */
const {
  app,
  BrowserWindow,
  Menu,
  ipcMain,
  net,
  protocol,
  safeStorage,
  session,
  shell,
} = require("electron");
const { createHash, randomUUID } = require("node:crypto");
const { readFileSync } = require("node:fs");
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
const downloadDirectory = process.env.ARG_DESKTOP_DOWNLOAD_DIR
  ? resolve(process.env.ARG_DESKTOP_DOWNLOAD_DIR)
  : null;

protocol.registerSchemesAsPrivileged([
  {
    scheme: "arg",
    privileges: { standard: true, secure: true, supportFetchAPI: true },
  },
]);

const origin = "arg://workbench";
if (process.env.ARG_DESKTOP_USER_DATA) {
  app.setPath("userData", resolve(process.env.ARG_DESKTOP_USER_DATA));
}
if (downloadDirectory) {
  app.setPath("downloads", downloadDirectory);
}
const mediaTypes = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript",
  ".mjs": "text/javascript",
  ".css": "text/css",
  ".svg": "image/svg+xml",
  ".wasm": "application/wasm",
};
function validOwner(owner) {
  return (
    typeof owner === "string" &&
    owner.length > 0 &&
    owner.length <= 200 &&
    !/[\\/\0\p{Cc}]/u.test(owner)
  );
}
function fromRenderer(event) {
  const frame = event.senderFrame;
  return Boolean(
    frame &&
    frame === event.sender.mainFrame &&
    frame.url.startsWith(origin + "/"),
  );
}
function accountFile(event, owner, folder) {
  if (!fromRenderer(event) || !validOwner(owner)) {
    throw new Error("Invalid account storage request");
  }
  const account = createHash("sha256").update(owner).digest("hex");
  return join(app.getPath("userData"), folder, account + ".json");
}
function libraryPath(event, owner) {
  return accountFile(event, owner, "libraries");
}
function pendingPath(event, owner) {
  return accountFile(event, owner, "pending");
}
async function writeAtomic(path, content) {
  const directory = resolve(path, "..");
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
}

// All pending-buffer mutations for one account run through this main-process
// queue, so concurrent windows or in-flight IPC calls never interleave a
// read-modify-write cycle.
const pendingQueues = new Map();
function pendingOperation(key, run) {
  const previous = pendingQueues.get(key) ?? Promise.resolve();
  const task = previous.then(run, run);
  const settled = task.then(
    () => undefined,
    () => undefined,
  );
  pendingQueues.set(key, settled);
  return task.finally(() => {
    if (pendingQueues.get(key) === settled) pendingQueues.delete(key);
  });
}
async function readPendingArray(path) {
  let raw;
  try {
    raw = await readFile(path, "utf8");
  } catch (error) {
    if (error.code === "ENOENT") return [];
    throw error;
  }
  const parsed = JSON.parse(raw);
  if (!Array.isArray(parsed)) throw new Error("Invalid pending buffer storage");
  return parsed;
}
async function writePendingArray(path, rows) {
  const content = JSON.stringify(rows);
  if (Buffer.byteLength(content) > 30_000_000)
    throw new Error("Pending buffer exceeds the local limit");
  await writeAtomic(path, content);
}
function validShortString(value, max = 200) {
  return (
    typeof value === "string" &&
    value.length > 0 &&
    value.length <= max &&
    !/[\\/\0\p{Cc}]/u.test(value)
  );
}
function parsePendingRecord(owner, raw) {
  if (
    typeof raw !== "string" ||
    Buffer.byteLength(raw) > 20_000_000 ||
    !validOwner(owner)
  )
    throw new Error("Invalid pending record");
  let record;
  try {
    record = JSON.parse(raw);
  } catch {
    throw new Error("Invalid pending record");
  }
  if (
    !record ||
    typeof record !== "object" ||
    Array.isArray(record) ||
    record.owner !== owner ||
    !validShortString(record.documentId) ||
    !validShortString(record.operationId) ||
    typeof record.baseVersion !== "string" ||
    typeof record.title !== "string" ||
    !record.document ||
    typeof record.document !== "object" ||
    Array.isArray(record.document)
  )
    throw new Error("Invalid pending record");
  if (
    record.windowId !== undefined &&
    (typeof record.windowId !== "string" || record.windowId.length > 200)
  )
    throw new Error("Invalid pending record");
  return record;
}
function parsePendingScope(raw) {
  if (typeof raw !== "string" || raw.length > 4096)
    throw new Error("Invalid pending scope");
  let scope;
  try {
    scope = JSON.parse(raw);
  } catch {
    throw new Error("Invalid pending scope");
  }
  if (
    !scope ||
    typeof scope !== "object" ||
    Array.isArray(scope) ||
    !validShortString(scope.documentId) ||
    (scope.operationId !== undefined && !validShortString(scope.operationId)) ||
    (scope.windowId !== undefined &&
      (typeof scope.windowId !== "string" || !scope.windowId.length))
  )
    throw new Error("Invalid pending scope");
  if (scope.operationId === undefined && scope.windowId === undefined)
    throw new Error("Pending cleanup requires an exact scope");
  return scope;
}
function scopeMatches(record, scope) {
  if (record.documentId !== scope.documentId) return false;
  if (scope.operationId !== undefined)
    return record.operationId === scope.operationId;
  return record.windowId === scope.windowId;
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

ipcMain.handle("arg:read-pending", async (event, owner) => {
  const path = pendingPath(event, owner);
  try {
    return await readFile(path, "utf8");
  } catch (error) {
    if (error.code === "ENOENT") return null;
    throw error;
  }
});

ipcMain.handle("arg:pending-list", async (event, owner) => {
  const path = pendingPath(event, owner);
  return pendingOperation(path, async () => {
    try {
      return await readFile(path, "utf8");
    } catch (error) {
      if (error.code === "ENOENT") return null;
      throw error;
    }
  });
});

ipcMain.handle("arg:pending-save", async (event, owner, raw) => {
  const path = pendingPath(event, owner);
  const record = parsePendingRecord(owner, raw);
  await pendingOperation(path, async () => {
    const existing = await readPendingArray(path);
    const next = [
      record,
      ...existing.filter(
        (item) =>
          !(
            item &&
            item.documentId === record.documentId &&
            item.operationId === record.operationId
          ),
      ),
    ];
    await writePendingArray(path, next);
  });
});

ipcMain.handle(
  "arg:pending-replace",
  async (event, owner, raw, previousOperationId) => {
    const path = pendingPath(event, owner);
    const record = parsePendingRecord(owner, raw);
    if (!validShortString(previousOperationId))
      throw new Error("Invalid pending replacement");
    await pendingOperation(path, async () => {
      const existing = await readPendingArray(path);
      const next = [
        record,
        ...existing.filter(
          (item) =>
            !(
              item &&
              item.documentId === record.documentId &&
              (item.operationId === record.operationId ||
                item.operationId === previousOperationId ||
                (record.windowId && item.windowId === record.windowId))
            ),
        ),
      ];
      await writePendingArray(path, next);
    });
  },
);

ipcMain.handle("arg:pending-delete", async (event, owner, raw) => {
  const path = pendingPath(event, owner);
  const scope = parsePendingScope(raw);
  await pendingOperation(path, async () => {
    const existing = await readPendingArray(path);
    const next = existing.filter((item) => !scopeMatches(item, scope));
    if (next.length !== existing.length) await writePendingArray(path, next);
  });
});

ipcMain.handle("arg:pending-clear", async (event, owner, windowId) => {
  const path = pendingPath(event, owner);
  if (typeof windowId !== "string" || !windowId.length || windowId.length > 200)
    throw new Error("Invalid pending window scope");
  await pendingOperation(path, async () => {
    const existing = await readPendingArray(path);
    const next = existing.filter((item) => item.windowId !== windowId);
    if (next.length !== existing.length) await writePendingArray(path, next);
  });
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
  if (!fromRenderer(event)) throw new Error("Invalid session request");
  return join(app.getPath("userData"), "session.bin");
}

function packagedApiBase() {
  try {
    const file = resolve(process.resourcesPath || "", "api-base.txt");
    const value = readFileSync(file, "utf8").trim();
    return value || null;
  } catch {
    return null;
  }
}

function desktopApiBase() {
  return (
    process.env.ARG_DESKTOP_API_BASE ||
    (app.isPackaged ? packagedApiBase() || "https://arg.example.com/api" : null)
  );
}

ipcMain.handle("arg:api-base", async (event) => {
  if (!fromRenderer(event)) throw new Error("Invalid desktop request");
  const raw = desktopApiBase();
  if (!raw) return null;
  try {
    const url = new URL(raw);
    if (url.protocol !== "https:" && url.protocol !== "http:") return null;
    if (
      url.protocol === "http:" &&
      !["127.0.0.1", "localhost", "[::1]"].includes(url.hostname)
    )
      return null;
    return url.origin;
  } catch {
    return null;
  }
});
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

function sendMenuCommand(command) {
  const window =
    BrowserWindow.getFocusedWindow() ?? BrowserWindow.getAllWindows()[0];
  if (window && !window.isDestroyed())
    window.webContents.send("arg:menu", command);
}

function buildMenu() {
  const template = [
    ...(process.platform === "darwin"
      ? [
          {
            label: app.name,
            submenu: [
              { role: "about" },
              { type: "separator" },
              { role: "hide" },
              { role: "hideOthers" },
              { role: "unhide" },
              { type: "separator" },
              { role: "quit" },
            ],
          },
        ]
      : []),
    {
      label: "文件",
      submenu: [
        {
          label: "保存当前版本",
          accelerator: "CmdOrCtrl+S",
          click: () => sendMenuCommand("save-version"),
        },
        {
          label: "版本历史",
          accelerator: "CmdOrCtrl+Shift+H",
          click: () => sendMenuCommand("version-history"),
        },
        { type: "separator" },
        process.platform === "darwin" ? { role: "close" } : { role: "quit" },
      ],
    },
    {
      label: "编辑",
      submenu: [
        { role: "cut" },
        { role: "copy" },
        { role: "paste" },
        { role: "selectAll" },
      ],
    },
    {
      label: "导航",
      submenu: [
        {
          label: "后退",
          accelerator: "CmdOrCtrl+[",
          click: () => sendMenuCommand("back"),
        },
        {
          label: "前进",
          accelerator: "CmdOrCtrl+]",
          click: () => sendMenuCommand("forward"),
        },
      ],
    },
    {
      label: "窗口",
      submenu:
        process.platform === "darwin"
          ? [{ role: "minimize" }, { role: "zoom" }, { role: "front" }]
          : [{ role: "minimize" }, { role: "close" }],
    },
  ];
  Menu.setApplicationMenu(Menu.buildFromTemplate(template));
}

function openWindow() {
  const window = new BrowserWindow({
    width: 1460,
    height: 920,
    minWidth: 1000,
    backgroundColor: "#f5f5f5",
    autoHideMenuBar: false,
    webPreferences: {
      preload: join(__dirname, "preload.cjs"),
      contextIsolation: true,
      sandbox: true,
      nodeIntegration: false,
    },
  });
  window.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https:\/\//.test(url)) void shell.openExternal(url);
    return { action: "deny" };
  });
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
      const base = desktopApiBase();
      if (!base) return new Response(null, { status: 503 });
      const target = new URL(base);
      if (
        target.protocol !== "https:" &&
        !(
          target.protocol === "http:" &&
          ["127.0.0.1", "localhost", "[::1]"].includes(target.hostname)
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
      "default-src 'self'; script-src 'self' 'wasm-unsafe-eval'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; worker-src 'self' blob:; connect-src 'self' https: http://127.0.0.1:* http://localhost:*;",
    );
    return new Response(response.body, { status: response.status, headers });
  });
  if (downloadDirectory) {
    try {
      session.defaultSession.setDownloadPath(downloadDirectory);
      session.defaultSession.on("will-download", (_event, item) => {
        item.setSavePath(join(downloadDirectory, item.getFilename()));
      });
    } catch {
      /* The default downloads location remains available. */
    }
  }
  buildMenu();
  openWindow();
  app.on("activate", () => {
    if (!BrowserWindow.getAllWindows().length) openWindow();
  });
});
app.on("window-all-closed", () => {
  if (process.platform !== "darwin") app.quit();
});
