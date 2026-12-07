import { withBase } from "../../utils/basePath";
import {
  useState,
  useEffect,
  useRef,
  useCallback,
  type ReactNode,
} from "react";
import { useNavigate, useSearchParams } from "react-router-dom";
import { Button, Checkbox } from "antd";
import { message } from "@/utils/antdMessage";

import { KeyRound } from "lucide-react";
import { useTranslation } from "react-i18next";
import {
  clearAuthToken,
  setAuthToken,
  setRememberLoginPreference,
} from "../../api";
import {
  desktopWechatAutoStartHeld,
  holdDesktopWechatAutoStart,
} from "../../api/desktopSession";
import {
  authApi,
  type LdapStatus,
  type OauthProviderStatus,
} from "../../api/modules/auth";
import { apiErrorMessage } from "../../utils/apiError";
import { applyGuestLocale } from "../../utils/locale";
import { logLoginError, logLoginEvent } from "../../utils/loginLog";
import { useTheme } from "../../context/ThemeContext";
import {
  isSsoPopup,
  isSsoPopupMessage,
  notifySsoOpener,
  openSsoPopup,
  desktopSsoBridge,
} from "../../utils/ssoPopup";
import feishuIcon from "../../assets/channels/feishu.svg";
import dingtalkIcon from "../../assets/channels/dingtalk.svg";
import wecomIcon from "../../assets/channels/wecom.svg";
import wechatIcon from "../../assets/channels/weixin.svg";
import googleIcon from "../../assets/providers/google.svg";
import ForgotPasswordModal from "./ForgotPasswordModal";

function providerLabel(
  provider: OauthProviderStatus,
  t: (key: string, opts?: Record<string, string>) => string,
): string {
  const name = provider.display_name.trim();
  if (name) return name;
  return t(`login.providerKind.${provider.kind}`, {
    defaultValue: provider.kind,
  });
}

function providerIcon(provider: OauthProviderStatus): ReactNode {
  if (provider.kind === "feishu") {
    return (
      <img src={feishuIcon} alt="" width={18} height={18} draggable={false} />
    );
  }
  if (provider.kind === "dingtalk") {
    return (
      <img src={dingtalkIcon} alt="" width={18} height={18} draggable={false} />
    );
  }
  if (provider.kind === "wechat_open") {
    return (
      <img src={wechatIcon} alt="" width={18} height={18} draggable={false} />
    );
  }
  if (provider.kind === "wecom") {
    return (
      <img src={wecomIcon} alt="" width={18} height={18} draggable={false} />
    );
  }
  const name = provider.display_name.trim().toLowerCase();
  if (
    provider.kind === "oidc" &&
    (name === "google" || name.includes("google"))
  ) {
    return (
      <img src={googleIcon} alt="" width={18} height={18} draggable={false} />
    );
  }
  return <KeyRound size={18} />;
}

export default function LoginPage() {
  const { t } = useTranslation();
  const { isDark } = useTheme();
  const navigate = useNavigate();
  const [searchParams] = useSearchParams();
  const [remember, setRemember] = useState(true);
  const [providers, setProviders] = useState<OauthProviderStatus[]>([]);
  const [ldap, setLdap] = useState<LdapStatus | null>(null);
  const [ssoLoadingKind, setSsoLoadingKind] = useState<string | null>(null);
  const [showForgotHelp, setShowForgotHelp] = useState(false);

  useEffect(() => {
    void applyGuestLocale();
  }, []);

  const [authQuery, setAuthQuery] = useState<"loading" | "failed" | "ready">(
    "loading",
  );
  const authRequestId = useRef(0);

  const loadAuthOptions = useCallback(async () => {
    const requestId = ++authRequestId.current;
    setAuthQuery("loading");
    try {
      const status = await authApi.getAuthStatus();
      if (requestId !== authRequestId.current) return;
      if (status.setup_required) {
        clearAuthToken();
        navigate("/setup", { replace: true });
        return;
      }
      // OAuth controls whether the page can offer sign-in. LDAP is supplemental
      // guidance, so it must not delay the available provider buttons.
      const oauth = await authApi.getOauthStatus();
      if (requestId !== authRequestId.current) return;
      const desktopSso = desktopSsoBridge();
      setProviders(
        oauth.providers.filter(
          (item) =>
            item.enabled && (!desktopSso || item.kind === "wechat_open"),
        ),
      );
      setAuthQuery("ready");
      void authApi.getLdapStatus().then(
        (next) => {
          if (requestId === authRequestId.current) setLdap(next);
        },
        () => {
          if (requestId === authRequestId.current) setLdap(null);
        },
      );
    } catch {
      if (requestId === authRequestId.current) setAuthQuery("failed");
    }
  }, [navigate]);

  useEffect(() => {
    void loadAuthOptions();
    return () => {
      authRequestId.current += 1;
    };
  }, [loadAuthOptions]);

  useEffect(() => {
    const code = searchParams.get("oidc_error");
    if (!code) return;
    if (notifySsoOpener({ ok: false, error: code })) return;
    if (desktopSsoBridge()) holdDesktopWechatAutoStart();
    message.error(
      t(`login.oidcError.${code}`, {
        defaultValue: t("login.oidcError.generic"),
      }),
    );
    navigate("/login", { replace: true });
  }, [navigate, searchParams, t]);

  useEffect(() => {
    const onMessage = (event: MessageEvent) => {
      if (!isSsoPopupMessage(event, window.location.origin) || !event.data.ok) {
        if (
          isSsoPopupMessage(event, window.location.origin) &&
          !event.data.ok
        ) {
          setSsoLoadingKind(null);
          const code = event.data.error || "generic";
          message.error(
            t(`login.oidcError.${code}`, {
              defaultValue: t("login.oidcError.generic"),
            }),
          );
        }
        return;
      }
      if (event.data.access_token) {
        setAuthToken(event.data.access_token, event.data.remember ?? true);
      }
      // The redirect arrives as an internal path ("/chat"); a hard navigation
      // bypasses the router's basename, so the deployment sub-path must be
      // applied here or a sub-path deployment lands outside it (404).
      window.location.replace(withBase(event.data.redirect || "/chat"));
    };
    window.addEventListener("message", onMessage);
    return () => window.removeEventListener("message", onMessage);
  }, [t]);

  const onSso = useCallback(
    async (kind: string) => {
      setSsoLoadingKind(kind);
      setRememberLoginPreference(remember);
      const desktop = desktopSsoBridge();
      logLoginEvent({
        step: "sso.start",
        data: { kind, desktop: Boolean(desktop) },
      });
      if (desktop) {
        holdDesktopWechatAutoStart();
        try {
          const code = await desktop.request(kind);
          logLoginEvent({ step: "sso.desktop.code" });
          const exchanged = await authApi.exchangeOidcCode(code);
          setAuthToken(exchanged.access_token, remember);
          logLoginEvent({ step: "sso.token.set", data: { kind, remember } });
          window.location.replace(withBase("/chat"));
          return;
        } catch (err) {
          const raw = err instanceof Error ? err.message : String(err ?? "");
          logLoginError("sso.desktop.failed", err, { kind, raw });
          // Electron wraps IPC rejections as
          // "Error invoking remote method 'octop:sso:request': SsoError: cancelled".
          // Match the wrapped code too, otherwise a normal window close is shown
          // as a red error instead of silently resetting the button.
          const ssoCode = /SsoError:\s*([A-Za-z]+)/.exec(raw)?.[1] ?? "";
          if (ssoCode !== "cancelled" && raw !== "cancelled") {
            const key =
              ssoCode === "timeout"
                ? "state"
                : ssoCode === "start"
                ? "generic"
                : ssoCode || "generic";
            message.error(
              t(`login.oidcError.${key}`, {
                defaultValue: apiErrorMessage(
                  err,
                  t("login.oidcStartFailed"),
                  t,
                ),
              }),
            );
          }
          setSsoLoadingKind(null);
          return;
        }
      }
      let popup: Window | null = null;
      if (kind !== "oidc") {
        popup = openSsoPopup();
      }
      try {
        const { authorization_url } = await authApi.startOauth(kind, "/chat");
        logLoginEvent({ step: "sso.authorization_url" });
        if (kind === "oidc") {
          window.location.href = authorization_url;
          return;
        }
        if (popup && !popup.closed) {
          popup.location.href = authorization_url;
          const timer = window.setInterval(() => {
            if (!popup || popup.closed) {
              window.clearInterval(timer);
              setSsoLoadingKind((current) =>
                current === kind ? null : current,
              );
            }
          }, 400);
        } else {
          popup?.close();
          logLoginError(
            "sso.popup.blocked",
            new Error("popup blocked or closed"),
            { kind },
          );
          message.error(t("account.ssoPopupBlocked"));
          setSsoLoadingKind(null);
        }
      } catch (err) {
        popup?.close();
        logLoginError("sso.start.failed", err, { kind });
        message.error(apiErrorMessage(err, t("login.oidcStartFailed"), t));
        setSsoLoadingKind(null);
      }
    },
    [remember, t],
  );

  const desktopWechat =
    Boolean(desktopSsoBridge()) &&
    authQuery === "ready" &&
    providers.length === 1 &&
    providers[0].kind === "wechat_open";
  const launchDesktopWechat =
    desktopWechat &&
    !desktopWechatAutoStartHeld() &&
    !searchParams.has("oidc_error");
  const waitingForWechat =
    desktopWechat && (launchDesktopWechat || ssoLoadingKind === "wechat_open");

  useEffect(() => {
    if (launchDesktopWechat && !desktopWechatAutoStartHeld())
      void onSso("wechat_open");
  }, [launchDesktopWechat, onSso]);

  if (isSsoPopup() && searchParams.get("oidc_error")) {
    return null;
  }

  return (
    <div
      style={{
        minHeight: "100dvh",
        boxSizing: "border-box",
        display: "flex",
        alignItems: "center",
        justifyContent: "center",
        padding:
          "max(24px, env(safe-area-inset-top, 0px)) max(16px, env(safe-area-inset-right, 0px)) max(24px, env(safe-area-inset-bottom, 0px)) max(16px, env(safe-area-inset-left, 0px))",
        background: "var(--fn-bg-layout)",
        transition: "background var(--fn-transition)",
      }}
    >
      <div
        style={{
          width: "100%",
          maxWidth: 360,
          padding: "48px 32px 40px",
          background: "var(--fn-bg-elevated)",
          borderRadius: 16,
          boxShadow: "0 8px 32px rgba(0,0,0,0.08)",
          border: "1px solid var(--fn-border-primary)",
          display: "flex",
          flexDirection: "column",
          alignItems: "center",
          gap: 20,
          margin: "0 16px",
        }}
      >
        <img
          src={
            isDark
              ? withBase("/logo_horizontal_white.png")
              : withBase("/logo_horizontal_dark.png")
          }
          alt="Octop"
          style={{
            height: 48,
            width: "auto",
            maxWidth: 260,
            objectFit: "contain",
            display: "block",
          }}
        />

        <h2
          style={{
            fontSize: 20,
            fontWeight: 600,
            color: "var(--fn-text-primary)",
            margin: 0,
            textAlign: "center",
          }}
        >
          {t("login.title")}
        </h2>

        {ldap?.enabled && (
          <p
            style={{
              margin: 0,
              marginTop: -8,
              width: "100%",
              fontSize: 12,
              lineHeight: 1.5,
              color: "var(--fn-text-tertiary)",
              textAlign: "center",
            }}
          >
            {t("login.ldapHint", {
              name: ldap.display_name.trim() || t("adminSso.ldap.kind"),
            })}
          </p>
        )}

        {authQuery === "loading" && (
          <p
            role="status"
            style={{ margin: 0, color: "var(--fn-text-tertiary)" }}
          >
            {t("login.authStatusLoading")}
          </p>
        )}
        {authQuery === "failed" && (
          <div role="alert" style={{ width: "100%", textAlign: "center" }}>
            <p>{t("login.authStatusFailed")}</p>
            <Button onClick={() => void loadAuthOptions()}>
              {t("common.retry")}
            </Button>
          </div>
        )}

        {waitingForWechat && (
          <p
            role="status"
            style={{ margin: 0, color: "var(--fn-text-tertiary)" }}
          >
            {t("login.wechatAuthorizing")}
          </p>
        )}

        {!waitingForWechat &&
          providers.map((provider) => (
            <Button
              key={provider.kind}
              size="large"
              block
              icon={providerIcon(provider)}
              loading={ssoLoadingKind === provider.kind}
              onClick={() => void onSso(provider.kind)}
              style={{ borderRadius: 10, height: 44, fontWeight: 500 }}
            >
              {t("login.oidcWith", { name: providerLabel(provider, t) })}
            </Button>
          ))}

        {!waitingForWechat && providers.length > 0 ? (
          <Checkbox
            checked={remember}
            onChange={(e) => setRemember(e.target.checked)}
            style={{
              margin: 0,
              fontSize: 13,
              color: "var(--fn-text-tertiary)",
            }}
          >
            {t("login.remember")}
          </Checkbox>
        ) : authQuery === "ready" && providers.length === 0 ? (
          <p
            style={{
              margin: 0,
              width: "100%",
              fontSize: 13,
              lineHeight: 1.5,
              color: "var(--fn-text-tertiary)",
              textAlign: "center",
            }}
          >
            {t("login.noProviderEnabled")}
          </p>
        ) : null}

        {/* This login page only offers third-party SSO. When no SSO provider is
            configured at all, the local account is the only way in, so keep the
            CLI password-reset hint reachable — but only in that state, so a
            normal SSO login keeps the password-free page it has today. */}
        {authQuery === "ready" && providers.length === 0 && (
          <button
            type="button"
            data-testid="login-forgot-password-toggle"
            onClick={() => setShowForgotHelp(true)}
            style={{
              margin: 0,
              padding: 0,
              border: "none",
              background: "none",
              cursor: "pointer",
              fontSize: 13,
              lineHeight: 1.5,
              color: "var(--fn-text-tertiary)",
              textDecoration: "underline",
            }}
          >
            {t("login.forgotPassword", "忘记密码？")}
          </button>
        )}
      </div>

      <ForgotPasswordModal
        open={showForgotHelp}
        onClose={() => setShowForgotHelp(false)}
      />
    </div>
  );
}
