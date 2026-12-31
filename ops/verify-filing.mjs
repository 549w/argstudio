// Standalone release check. Chrome communicates over private pipes, never a public debug port.
import { spawn } from "node:child_process";
import { createServer } from "node:http";
import { readFile, realpath, mkdtemp, rm } from "node:fs/promises";
import { join, sep, extname } from "node:path";
import { tmpdir } from "node:os";
import { once } from "node:events";
import { setTimeout as sleep } from "node:timers/promises";
import { pathToFileURL } from "node:url";

const types = {
  ".js": "text/javascript",
  ".mjs": "text/javascript",
  ".css": "text/css",
  ".html": "text/html; charset=utf-8",
  ".svg": "image/svg+xml",
  ".woff2": "font/woff2",
};
async function preview(dir) {
  const root = await realpath(dir);
  const server = createServer(async (req, res) => {
    try {
      const pathname = new URL(req.url, "http://localhost").pathname;
      const file = await realpath(
        join(
          root,
          pathname === "/" ? "index.html" : decodeURIComponent(pathname),
        ),
      );
      if (!file.startsWith(root + sep)) throw Error();
      const body = await readFile(file);
      res.writeHead(200, {
        "Content-Type": types[extname(file)] ?? "application/octet-stream",
        "Cache-Control": "no-store",
        "Content-Security-Policy":
          "default-src 'self' data: blob:; style-src 'self' 'unsafe-inline'; connect-src 'self'; frame-src 'none'",
      });
      res.end(body);
    } catch {
      res.writeHead(404);
      res.end();
    }
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  return server;
}
function protocol(child) {
  const requests = new Map();
  let seq = 0,
    tail = "";
  child.stdio[4].setEncoding("utf8");
  child.stdio[4].on("data", (chunk) => {
    const frames = (tail + chunk).split("\0");
    tail = frames.pop();
    for (const frame of frames) {
      const response = JSON.parse(frame);
      requests.get(response.id)?.(response);
      requests.delete(response.id);
    }
  });
  child.stdio[3].on("error", () => {});
  return (method, params = {}, sessionId) =>
    new Promise((resolve, reject) => {
      const id = ++seq;
      const timer = setTimeout(
        () => reject(Error("Chrome response timeout")),
        8000,
      );
      requests.set(id, (res) => {
        clearTimeout(timer);
        if (res.error) reject(Error("Chrome command failed"));
        else resolve(res.result);
      });
      child.stdio[3].write(
        JSON.stringify({ id, method, params, sessionId }) + "\0",
      );
    });
}
function visibleFiling(expected) {
  const links = [
    ...document.querySelectorAll(
      'a.statusbar-beian,a[href^="https://beian.miit.gov.cn"]',
    ),
  ];
  const link = links[0];
  if (
    links.length !== 1 ||
    link.innerText.trim() !== expected ||
    link.href !== "https://beian.miit.gov.cn/" ||
    !link.relList.contains("noopener") ||
    !link.relList.contains("noreferrer")
  )
    return false;
  if (document.body.innerText.split(expected).length !== 2) return false;
  const box = link.getBoundingClientRect();
  return (
    box.width > 0 &&
    box.height > 0 &&
    link.checkVisibility({ opacityProperty: true, visibilityProperty: true }) &&
    link.contains(
      document.elementFromPoint(
        box.left + box.width / 2,
        box.top + box.height / 2,
      ),
    )
  );
}
export async function checkRenderedFiling(dir, expected) {
  if (!expected?.trim()) throw Error("Missing expected filing");
  const server = await preview(dir);
  const profile = await mkdtemp(join(tmpdir(), "arg-filing-"));
  const binary =
    process.env.CHROME_PATH ||
    (process.platform === "darwin"
      ? "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome"
      : "chromium");
  const chrome = spawn(
    binary,
    [
      "--headless=new",
      "--disable-background-networking",
      "--disable-gpu",
      "--no-first-run",
      "--no-default-browser-check",
      "--remote-debugging-pipe",
      "--user-data-dir=" + profile,
      "about:blank",
    ],
    { stdio: ["ignore", "ignore", "ignore", "pipe", "pipe"] },
  );
  try {
    await once(chrome, "spawn");
    const send = protocol(chrome);
    const { targetId } = await send("Target.createTarget", {
      url: "about:blank",
    });
    const { sessionId } = await send("Target.attachToTarget", {
      targetId,
      flatten: true,
    });
    const origin = "http://127.0.0.1:" + server.address().port;
    const expression =
      "(" + visibleFiling.toString() + ")(" + JSON.stringify(expected) + ")";
    for (const route of ["/", "#/tasks", "#/library"]) {
      await send(
        "Page.navigate",
        { url: route === "/" ? origin + "/" : origin + "/" + route },
        sessionId,
      );
      let stable = 0;
      for (let i = 0; i < 40 && stable < 3; i++) {
        await sleep(150);
        const { result } = await send(
          "Runtime.evaluate",
          { expression, returnByValue: true },
          sessionId,
        );
        stable = result?.value === true ? stable + 1 : 0;
      }
      if (stable < 3)
        throw Error("No unique visible official filing link on " + route);
    }
  } finally {
    server.close();
    server.closeAllConnections();
    if (chrome.pid && chrome.exitCode === null && chrome.signalCode === null) {
      const closed = once(chrome, "close");
      chrome.kill();
      const timer = setTimeout(() => chrome.kill("SIGKILL"), 2500);
      await closed;
      clearTimeout(timer);
    }
    await rm(profile, { recursive: true, force: true, maxRetries: 3 });
  }
}
if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(process.argv[1]).href
) {
  try {
    await checkRenderedFiling(process.argv[2], process.argv[3]);
    console.log("Browser filing check passed");
  } catch {
    console.error(
      "Browser filing check failed. Check Chrome and the visible footer.",
    );
    process.exitCode = 1;
  }
}
