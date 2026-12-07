import { beforeEach, describe, expect, it, vi } from "vitest";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { message } from "@/utils/antdMessage";
import { holdDesktopWechatAutoStart } from "../../api/desktopSession";

/**
 * S2: the login page renders exactly the SSO providers the external backend
 * reports. On desktop, the only enabled WeChat provider can start automatically.
 * Authorization still goes through
 * `desktopSsoBridge().request(kind)` → `exchangeOidcCode(code)` → `/chat`;
 * no self-drawn QR code and no password form may appear.
 */

const navigate = vi.fn();

vi.mock("react-router-dom", () => ({
  useNavigate: () => navigate,
  useSearchParams: () => [new URLSearchParams()],
}));

vi.mock("react-i18next", () => ({
  useTranslation: () => ({
    t: (key: string, opts?: Record<string, string>) =>
      opts?.name ? `${key}:${opts.name}` : key,
  }),
}));

vi.mock("@/utils/antdMessage", () => ({
  message: { error: vi.fn(), success: vi.fn() },
}));

const setAuthToken = vi.fn();
vi.mock("../../api", () => ({
  clearAuthToken: vi.fn(),
  setAuthToken: (token: string, remember?: boolean) =>
    setAuthToken(token, remember),
  setRememberLoginPreference: vi.fn(),
}));

const authApi = {
  getAuthStatus: vi.fn(),
  getOauthStatus: vi.fn(),
  getLdapStatus: vi.fn(),
  exchangeOidcCode: vi.fn(),
  startOauth: vi.fn(),
};
vi.mock("../../api/modules/auth", () => ({ authApi }));

vi.mock("../../utils/locale", () => ({
  applyGuestLocale: vi.fn().mockResolvedValue(undefined),
}));

vi.mock("../../context/ThemeContext", () => ({
  useTheme: () => ({ isDark: false }),
}));

vi.mock("./ForgotPasswordModal", () => ({ default: () => null }));

const WECHAT = {
  kind: "wechat_open",
  enabled: true,
  display_name: "微信",
};

describe("Login page SSO entry (S2)", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    sessionStorage.clear();
    delete (window as unknown as { octopDevSso?: unknown }).octopDevSso;
    authApi.getAuthStatus.mockResolvedValue({ setup_required: false });
    authApi.getLdapStatus.mockResolvedValue({ enabled: false });
    authApi.getOauthStatus.mockResolvedValue({ providers: [WECHAT] });
  });

  it("renders one button per enabled provider from the backend", async () => {
    const { default: LoginPage } = await import("./index");
    render(<LoginPage />);

    expect(
      await screen.findByRole("button", { name: /wechat_open|微信/ }),
    ).toBeInTheDocument();
    expect(screen.getAllByRole("button")).toHaveLength(1);
  });

  it("shows no password form and no self-drawn QR code", async () => {
    const { default: LoginPage } = await import("./index");
    const { container } = render(<LoginPage />);

    await screen.findByRole("button", { name: /wechat_open|微信/ });
    expect(container.querySelector('input[type="password"]')).toBeNull();
    // No QR canvas/svg: the code comes from the provider's own page.
    expect(container.querySelector("canvas")).toBeNull();
  });

  it("starts desktop WeChat automatically, exchanges the code and enters /chat", async () => {
    const request = vi.fn().mockResolvedValue("auth-code-1");
    (window as unknown as { octopDevSso?: unknown }).octopDevSso = { request };
    authApi.exchangeOidcCode.mockResolvedValue({
      access_token: "exchanged-jwt",
    });

    const replace = vi.fn();
    Object.defineProperty(window, "location", {
      configurable: true,
      value: { replace, href: "" },
    });

    const { default: LoginPage } = await import("./index");
    render(<LoginPage />);

    await waitFor(() =>
      expect(authApi.exchangeOidcCode).toHaveBeenCalledWith("auth-code-1"),
    );
    expect(request).toHaveBeenCalledWith("wechat_open");
    expect(request).toHaveBeenCalledOnce();
    expect(setAuthToken).toHaveBeenCalledWith("exchanged-jwt", true);
    expect(replace).toHaveBeenCalledWith(expect.stringContaining("/chat"));

    delete (window as unknown as { octopDevSso?: unknown }).octopDevSso;
  });

  it("surfaces a bridge failure without leaving the page", async () => {
    const request = vi.fn().mockRejectedValue(new Error("denied"));
    (window as unknown as { octopDevSso?: unknown }).octopDevSso = { request };

    const { default: LoginPage } = await import("./index");
    render(<LoginPage />);

    await screen.findByRole("button", { name: /wechat_open|微信/ });
    expect(request).toHaveBeenCalledOnce();
    expect(authApi.exchangeOidcCode).not.toHaveBeenCalled();
    expect(setAuthToken).not.toHaveBeenCalled();
    expect(navigate).not.toHaveBeenCalledWith("/chat", expect.anything());

    delete (window as unknown as { octopDevSso?: unknown }).octopDevSso;
  });

  it("shows authorization status instead of provider buttons during desktop sign-in", async () => {
    const request = vi.fn().mockReturnValue(new Promise(() => {}));
    (window as unknown as { octopDevSso?: unknown }).octopDevSso = {
      request,
    };
    authApi.getOauthStatus.mockResolvedValue({
      providers: [
        WECHAT,
        { kind: "feishu", enabled: true, display_name: "飞书" },
        { kind: "google", enabled: true, display_name: "Google" },
      ],
    });

    const { default: LoginPage } = await import("./index");
    render(<LoginPage />);

    expect(await screen.findByText("login.wechatAuthorizing")).toHaveAttribute(
      "role",
      "status",
    );
    expect(request).toHaveBeenCalledExactlyOnceWith("wechat_open");
    expect(screen.queryAllByRole("button")).toHaveLength(0);

    delete (window as unknown as { octopDevSso?: unknown }).octopDevSso;
  });

  it("does not fabricate a provider when the backend reports none", async () => {
    authApi.getOauthStatus.mockResolvedValue({ providers: [] });

    const { default: LoginPage } = await import("./index");
    render(<LoginPage />);

    await waitFor(() => expect(authApi.getOauthStatus).toHaveBeenCalled());
    expect(
      screen.queryByRole("button", { name: /wechat_open|微信/ }),
    ).toBeNull();
    // Guidance copy instead of a dead button.
    expect(
      screen.getByText(/login\.noProvider|login\.ssoUnavailable/),
    ).toBeTruthy();
  });

  it("offers manual retry without reopening the window after cancellation", async () => {
    // Electron wraps IPC rejections; the old exact `=== "cancelled"` check
    // missed this shape and surfaced a red "Error invoking remote method" toast.
    const wrapped = new Error(
      "Error invoking remote method 'octop:sso:request': SsoError: cancelled",
    );
    const request = vi.fn().mockRejectedValue(wrapped);
    (window as unknown as { octopDevSso?: unknown }).octopDevSso = { request };

    const { default: LoginPage } = await import("./index");
    const firstPage = render(<LoginPage />);
    await screen.findByRole("button", { name: /wechat_open|微信/ });
    firstPage.unmount();
    render(<LoginPage />);
    const retry = await screen.findByRole("button", {
      name: /wechat_open|微信/,
    });

    expect(request).toHaveBeenCalledOnce();
    expect(message.error).not.toHaveBeenCalled();
    expect(authApi.exchangeOidcCode).not.toHaveBeenCalled();
    expect(setAuthToken).not.toHaveBeenCalled();
    await userEvent.click(retry);
    await waitFor(() => expect(request).toHaveBeenCalledTimes(2));

    delete (window as unknown as { octopDevSso?: unknown }).octopDevSso;
  });

  it("shows a localized message for a real desktop SSO failure", async () => {
    const wrapped = new Error(
      "Error invoking remote method 'octop:sso:request': SsoError: timeout",
    );
    const request = vi.fn().mockRejectedValue(wrapped);
    (window as unknown as { octopDevSso?: unknown }).octopDevSso = { request };

    const { default: LoginPage } = await import("./index");
    render(<LoginPage />);
    await waitFor(() => expect(request).toHaveBeenCalledOnce());
    await waitFor(() =>
      expect(message.error).toHaveBeenCalledWith("login.oidcError.state"),
    );

    delete (window as unknown as { octopDevSso?: unknown }).octopDevSso;
  });

  it("waits for a manual sign-in after desktop sign-out", async () => {
    const request = vi.fn();
    (window as unknown as { octopDevSso?: unknown }).octopDevSso = { request };
    holdDesktopWechatAutoStart();

    const { default: LoginPage } = await import("./index");
    render(<LoginPage />);

    expect(
      await screen.findByRole("button", { name: /wechat_open|微信/ }),
    ).toBeEnabled();
    expect(request).not.toHaveBeenCalled();
  });

  it("shows a pending status without presenting an empty-provider state", async () => {
    let resolveStatus!: (value: { setup_required: boolean }) => void;
    authApi.getAuthStatus.mockReturnValue(
      new Promise((resolve) => {
        resolveStatus = resolve;
      }),
    );

    const { default: LoginPage } = await import("./index");
    render(<LoginPage />);

    expect(screen.getByRole("status")).toHaveTextContent(
      "login.authStatusLoading",
    );
    expect(screen.queryByText("login.noProviderEnabled")).toBeNull();
    resolveStatus({ setup_required: false });

    expect(
      await screen.findByRole("button", { name: /wechat_open|微信/ }),
    ).toBeInTheDocument();
  });

  it("shows a retry action after a status request fails and recovers on retry", async () => {
    authApi.getAuthStatus
      .mockRejectedValueOnce(new Error("offline"))
      .mockResolvedValueOnce({ setup_required: false });

    const { default: LoginPage } = await import("./index");
    render(<LoginPage />);

    expect(await screen.findByRole("alert")).toHaveTextContent(
      "login.authStatusFailed",
    );
    await userEvent.click(screen.getByRole("button", { name: "common.retry" }));

    expect(
      await screen.findByRole("button", { name: /wechat_open|微信/ }),
    ).toBeInTheDocument();
    expect(authApi.getAuthStatus).toHaveBeenCalledTimes(2);
  });
});
