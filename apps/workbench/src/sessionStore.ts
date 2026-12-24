const sessionKey = "arg.session.token";

function desktopHost() {
  return typeof window === "undefined" ? undefined : window.argDesktop;
}

export async function loadSessionToken(): Promise<string> {
  try {
    const host = desktopHost();
    if (host?.readSession) return (await host.readSession()) ?? "";
    if (typeof sessionStorage === "undefined") return "";
    return sessionStorage.getItem(sessionKey) ?? "";
  } catch {
    return "";
  }
}

export async function saveSessionToken(token: string): Promise<void> {
  try {
    const host = desktopHost();
    if (host?.writeSession) {
      await host.writeSession(token);
      return;
    }
    if (typeof sessionStorage === "undefined") return;
    sessionStorage.setItem(sessionKey, token);
  } catch {
    // Storage may be unavailable; the in-memory session still works.
  }
}

export async function clearSessionToken(): Promise<void> {
  try {
    const host = desktopHost();
    if (host?.clearSession) {
      await host.clearSession();
      return;
    }
    if (typeof sessionStorage === "undefined") return;
    sessionStorage.removeItem(sessionKey);
  } catch {
    // Storage may be unavailable; there is nothing else to clear.
  }
}
