import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("./config", () => ({
  getApiUrl: (path: string) => `/api${path}`,
}));

vi.mock("../i18n", () => ({
  default: { language: "zh" },
}));

/**
 * A desktop session must survive its JWT expiring: the shell holds a device
 * credential, so the 401 path renews once and retries instead of landing on a
 * login screen the user could never fill in.
 */

function tokenExpiredResponse(): Response {
  return new Response(
    JSON.stringify({ error: { code: "TOKEN_EXPIRED", message: "expired" } }),
    { status: 401, headers: { "content-type": "application/json" } },
  );
}

function okResponse(body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status: 200,
    headers: { "content-type": "application/json" },
  });
}

function tokenFor(uname: string): string {
  const payload = btoa(JSON.stringify({ sub: "1", uname }))
    .replace(/\+/g, "-")
    .replace(/\//g, "_")
    .replace(/=+$/, "");
  return `h.${payload}.s`;
}

interface Bridge {
  register: ReturnType<typeof vi.fn>;
  renew: ReturnType<typeof vi.fn>;
  revoke: ReturnType<typeof vi.fn>;
}

function installBridge(renewedToken: string | null): Bridge {
  const session = {
    register: vi.fn().mockResolvedValue(true),
    renew: vi
      .fn()
      .mockResolvedValue(
        renewedToken ? { access_token: renewedToken, expires_in: 86400 } : null,
      ),
    revoke: vi.fn().mockResolvedValue(true),
  };
  (globalThis as unknown as { octopDesktop: unknown }).octopDesktop = {
    session,
  };
  return session;
}

describe("desktop device session", () => {
  const replace = vi.fn();
  let fetchMock: ReturnType<typeof vi.fn>;
  let mod: typeof import("./request");

  beforeEach(async () => {
    vi.resetModules();
    localStorage.clear();
    sessionStorage.clear();
    replace.mockClear();
    delete (globalThis as unknown as { octopDesktop?: unknown }).octopDesktop;
    Object.defineProperty(window, "location", {
      configurable: true,
      value: { pathname: "/chat", replace },
    });
    fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
    mod = await import("./request");
  });

  it("renews an expired local session and retries once", async () => {
    const renewed = tokenFor("local");
    const session = installBridge(renewed);
    mod.setAuthToken(tokenFor("local"));
    fetchMock
      .mockResolvedValueOnce(tokenExpiredResponse())
      .mockResolvedValueOnce(okResponse({ items: [] }));

    await expect(mod.request("/agents")).resolves.toEqual({ items: [] });

    expect(session.renew).toHaveBeenCalledOnce();
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(mod.getAuthToken()).toBe(renewed);
    expect(replace).not.toHaveBeenCalled();
    // The retry must carry the new token, not the stale one.
    const retryInit = fetchMock.mock.calls[1][1] as RequestInit;
    expect((retryInit.headers as Record<string, string>).Authorization).toBe(
      `Bearer ${renewed}`,
    );
  });

  it("does not renew a password account into the desktop session", async () => {
    const session = installBridge(tokenFor("local"));
    mod.setAuthToken(tokenFor("admin"));
    fetchMock.mockResolvedValue(tokenExpiredResponse());

    await expect(mod.request("/agents")).rejects.toThrow();
    expect(session.renew).not.toHaveBeenCalled();
    expect(replace).toHaveBeenCalledWith("/login");
  });

  it("registers the device credential for the local account only", async () => {
    const session = installBridge("unused");
    const localToken = tokenFor("local");
    mod.setAuthToken(localToken);
    // A Response body can only be read once, so give each call a fresh one.
    fetchMock.mockImplementation(() =>
      Promise.resolve(okResponse({ ok: true })),
    );

    await mod.request("/agents");
    await mod.request("/agent-groups");

    expect(session.register).toHaveBeenCalledOnce();
    expect(session.register).toHaveBeenCalledWith(localToken);

    session.register.mockClear();
    mod.setAuthToken(tokenFor("admin"));
    await mod.request("/settings");
    expect(session.register).not.toHaveBeenCalled();
  });

  it("falls through to the login path when there is no bridge", async () => {
    mod.setAuthToken("stale-token");
    fetchMock.mockResolvedValue(tokenExpiredResponse());

    await expect(mod.request("/agents")).rejects.toThrow();
    expect(fetchMock).toHaveBeenCalledOnce();
    expect(mod.getAuthToken()).toBe("");
    expect(replace).toHaveBeenCalledWith("/login");
  });

  it("sends a WeChat SSO user to /login instead of asking the shell to renew", async () => {
    // An external-backend user has `uname` of their own account, never "local":
    // there is no device credential to trade, so the 401 must end at the login
    // page where SSO can run again.
    const session = installBridge(tokenFor("wechat-user"));
    mod.setAuthToken(tokenFor("wechat-user"));
    fetchMock.mockResolvedValue(tokenExpiredResponse());

    await expect(mod.request("/agents")).rejects.toThrow();

    expect(session.renew).not.toHaveBeenCalled();
    expect(fetchMock).toHaveBeenCalledOnce();
    expect(mod.getAuthToken()).toBe("");
    expect(replace).toHaveBeenCalledWith("/login");
  });

  it("never sends the credential to a non-loopback backend", async () => {
    // S7: the shell refuses device sessions against `https://ocbot...` before
    // any request leaves the machine, so a local account on the external
    // backend sees exactly the same "no renewal" outcome and lands on /login.
    const session = installBridge(null);
    mod.setAuthToken(tokenFor("local"));
    fetchMock.mockResolvedValue(tokenExpiredResponse());

    await expect(mod.request("/agents")).rejects.toThrow();

    expect(session.renew).toHaveBeenCalledOnce();
    expect(fetchMock).toHaveBeenCalledOnce();
    expect(
      fetchMock.mock.calls.every(
        (call) => !String(call[0]).includes("/api/auth/device/"),
      ),
    ).toBe(true);
    expect(mod.getAuthToken()).toBe("");
    expect(replace).toHaveBeenCalledWith("/login");
  });

  it("does not retry a rejected login", async () => {
    const session = installBridge("renewed-token");
    const unauthorized = new Response(
      JSON.stringify({ error: { code: "AUTH_FAILED", message: "bad" } }),
      { status: 401, headers: { "content-type": "application/json" } },
    );
    fetchMock.mockResolvedValue(unauthorized);

    await expect(
      mod.request("/auth/login", { method: "POST", body: "{}" }),
    ).rejects.toThrow();
    expect(session.renew).not.toHaveBeenCalled();
    expect(fetchMock).toHaveBeenCalledOnce();
  });
});
