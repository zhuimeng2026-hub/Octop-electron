import { beforeEach, describe, expect, it, vi } from "vitest";
import { render, screen, waitFor } from "@testing-library/react";

/**
 * D7 (PRD §4.3) at the consumer end: AuthGuard is where the debug sign-in is
 * attempted, and the contract is "test backend only, never fall back".
 *
 * A failed debug sign-in must show the failure copy and stay on the spinner —
 * pushing the user to /login on a developer machine pointed at a loopback test
 * instance would mean a WeChat scan no backend there can answer.
 */

const navigate = vi.fn();
vi.mock("react-router-dom", () => ({
  useNavigate: () => navigate,
}));

vi.mock("../api/modules/auth", () => ({
  authApi: {
    getAuthStatus: vi.fn(),
    me: vi.fn(),
  },
}));

vi.mock("../utils/locale", () => ({
  applyUserLocale: vi.fn(),
}));

vi.mock("../hooks/useCurrentUser", () => ({
  CurrentUserProvider: ({ children }: { children: React.ReactNode }) => (
    <div data-testid="authed">{children}</div>
  ),
}));

vi.mock("../context/ThemeContext", () => ({
  useTheme: () => ({ bindUser: vi.fn() }),
}));

vi.mock("./BootOfflinePanel", () => ({
  default: () => <div data-testid="offline" />,
}));

vi.mock("./BrandLoading", () => ({
  default: () => <div data-testid="loading" />,
}));

const devLogin = vi.fn();
vi.mock("../api/devLogin", () => ({
  devLogin: () => devLogin(),
}));

const DEV_SKIP_FLAG = "OCTOP_DEV_SKIP_WECHAT_LOGIN";

function setDebugLogin(enabled: boolean): void {
  (globalThis as unknown as Record<string, unknown>)[DEV_SKIP_FLAG] = enabled;
}

async function loadGuard(): Promise<{
  default: (props: { children: React.ReactNode }) => React.JSX.Element | null;
  setAuthToken: (token: string, remember?: boolean) => void;
}> {
  const [{ default: AuthGuard }, request] = await Promise.all([
    import("./AuthGuard"),
    import("../api/request"),
  ]);
  return { default: AuthGuard, setAuthToken: request.setAuthToken };
}

describe("AuthGuard debug login (D7)", () => {
  let authApi: typeof import("../api/modules/auth").authApi;

  beforeEach(async () => {
    vi.resetModules();
    vi.clearAllMocks();
    localStorage.clear();
    sessionStorage.clear();
    authApi = (await import("../api/modules/auth")).authApi;
  });

  it("signs in without a scan when the switch is on and the test backend answers", async () => {
    setDebugLogin(true);
    vi.mocked(authApi.getAuthStatus).mockResolvedValue({
      setup_required: false,
    } as never);
    devLogin.mockResolvedValue("debug-jwt");
    vi.mocked(authApi.me).mockResolvedValue({ id: 7, locale: "zh" } as never);

    const { default: AuthGuard, setAuthToken } = await loadGuard();
    setAuthToken("");

    render(<AuthGuard>app</AuthGuard>);

    await waitFor(() =>
      expect(screen.getByTestId("authed")).toBeInTheDocument(),
    );
    expect(devLogin).toHaveBeenCalledOnce();
    expect(authApi.me).toHaveBeenCalledOnce();
    expect(navigate).not.toHaveBeenCalled();
  });

  it("stores the debug token in sessionStorage, never in localStorage", async () => {
    setDebugLogin(true);
    vi.mocked(authApi.getAuthStatus).mockResolvedValue({
      setup_required: false,
    } as never);
    devLogin.mockResolvedValue("debug-jwt");
    vi.mocked(authApi.me).mockResolvedValue({ id: 7, locale: "zh" } as never);

    const { default: AuthGuard, setAuthToken } = await loadGuard();
    setAuthToken("");

    render(<AuthGuard>app</AuthGuard>);

    await waitFor(() =>
      expect(screen.getByTestId("authed")).toBeInTheDocument(),
    );
    expect(sessionStorage.getItem("auth_token")).toBe("debug-jwt");
    expect(localStorage.getItem("auth_token")).toBeNull();
  });

  it("shows the failure copy and does not fall back to /login", async () => {
    setDebugLogin(true);
    vi.mocked(authApi.getAuthStatus).mockResolvedValue({
      setup_required: false,
    } as never);
    devLogin.mockRejectedValue(new Error("debug login rejected"));

    const { default: AuthGuard, setAuthToken } = await loadGuard();
    setAuthToken("");

    render(<AuthGuard>app</AuthGuard>);

    // The i18n bundle is not mounted here, so the key itself is the assertion —
    // what matters is that the alert renders instead of a redirect.
    await waitFor(() =>
      expect(screen.getByRole("alert")).toHaveTextContent(
        "login.debugLoginFailed",
      ),
    );
    expect(navigate).not.toHaveBeenCalled();
    expect(authApi.me).not.toHaveBeenCalled();
  });

  it("does not call the debug endpoint when the switch is off", async () => {
    setDebugLogin(false);
    vi.mocked(authApi.getAuthStatus).mockResolvedValue({
      setup_required: false,
    } as never);

    const { default: AuthGuard, setAuthToken } = await loadGuard();
    setAuthToken("");

    render(<AuthGuard>app</AuthGuard>);

    await waitFor(() =>
      expect(navigate).toHaveBeenCalledWith("/login", expect.anything()),
    );
    expect(devLogin).not.toHaveBeenCalled();
  });

  it("sends an ordinary user with a token straight to /auth/me", async () => {
    setDebugLogin(false);
    vi.mocked(authApi.getAuthStatus).mockResolvedValue({
      setup_required: false,
    } as never);
    vi.mocked(authApi.me).mockResolvedValue({ id: 3, locale: "zh" } as never);

    const { default: AuthGuard, setAuthToken } = await loadGuard();
    setAuthToken("user-jwt");

    render(<AuthGuard>app</AuthGuard>);

    await waitFor(() =>
      expect(screen.getByTestId("authed")).toBeInTheDocument(),
    );
    expect(authApi.me).toHaveBeenCalledOnce();
    expect(devLogin).not.toHaveBeenCalled();
  });
});
