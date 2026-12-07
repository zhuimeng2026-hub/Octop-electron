import { useEffect, useRef, useState } from "react";
import { useNavigate } from "react-router-dom";
import { useTranslation } from "react-i18next";
import { clearAuthToken, getAuthToken, setAuthToken } from "../api/request";
import { authApi, type OctopUser } from "../api/modules/auth";
import { applyUserLocale } from "../utils/locale";
import { isNetworkFetchError } from "../utils/networkError";
import { logLoginError, logLoginEvent } from "../utils/loginLog";
import { CurrentUserProvider } from "../hooks/useCurrentUser";
import { useTheme } from "../context/ThemeContext";
import BootOfflinePanel from "./BootOfflinePanel";
import BrandLoading from "./BrandLoading";

declare const OCTOP_DEV_SKIP_WECHAT_LOGIN: boolean;
const devLoginEnabled =
  typeof OCTOP_DEV_SKIP_WECHAT_LOGIN === "boolean" &&
  OCTOP_DEV_SKIP_WECHAT_LOGIN;

interface AuthGuardProps {
  children: React.ReactNode;
}

/** `/auth/me` resolved either way — the guard decides what a failure means. */
type MeResult = { ok: true; value: OctopUser } | { ok: false; error: unknown };

function settledMe(): Promise<MeResult> {
  return authApi.me().then(
    (value) => ({ ok: true as const, value }),
    (error: unknown) => ({ ok: false as const, error }),
  );
}

/**
 * Gate every protected route on (a) the initial admin existing and
 * (b) a valid JWT in localStorage. Octop always requires auth — there is
 * no "password protection disabled" mode like finnie had.
 *
 * Always wait for ``/api/setup/status`` (and ``/auth/me`` when a token
 * exists) before mounting children. Optimistic shell render with a stale
 * token would fire ``/api/agents`` / capabilities / update probes and get
 * 503'd by setup lockdown on first boot.
 *
 * When unauthenticated we must NOT render children: MainLayout / AgentProvider
 * would fire authenticated APIs, trip the 401 interceptor, and race the
 * navigate back to ``/login``.
 *
 * When the backend is unreachable (offline / Failed to fetch), show an
 * explicit offline panel with Retry instead of mounting a blank shell.
 *
 * Auth is checked on mount and on explicit offline retry only. Do not put
 * ``navigate`` in the effect deps: under ``BrowserRouter``, React Router's
 * navigate identity changes with the location, which would re-run the gate
 * on every sidebar click and flash a full-page spinner.
 */
export default function AuthGuard({ children }: AuthGuardProps) {
  const navigate = useNavigate();
  const { t } = useTranslation();
  const navigateRef = useRef(navigate);
  navigateRef.current = navigate;

  const [checking, setChecking] = useState(true);
  const [authed, setAuthed] = useState(false);
  const [user, setUser] = useState<OctopUser | null>(null);
  const { bindUser } = useTheme();
  useEffect(() => {
    bindUser(user?.id ?? null);
    return () => bindUser(null);
  }, [user?.id, bindUser]);
  const [offline, setOffline] = useState(false);
  const [retryKey, setRetryKey] = useState(0);
  const [debugLoginFailed, setDebugLoginFailed] = useState(false);

  useEffect(() => {
    let cancelled = false;

    const check = async () => {
      setOffline(false);
      logLoginEvent({ step: "guard.check.start" });
      // /setup/status and /auth/me do not depend on each other, so they run
      // together: the post-login bootstrap then costs one round trip instead
      // of two. The production login spent 2.6 s on /setup/status and
      // another 1.2 s on /auth/me, back to back.
      const meInFlight = getAuthToken() ? settledMe() : null;
      try {
        const status = await authApi.getAuthStatus();
        logLoginEvent({
          step: "guard.status",
          data: {
            setup_required: status.setup_required,
            setup_done: status.setup_done,
            database_bound: status.database_bound,
          },
        });

        // No admin yet → push to setup wizard; drop any leftover JWT from a
        // previous install so background prefetch cannot stampede lockdown.
        if (status.setup_required) {
          clearAuthToken();
          logLoginEvent({ step: "guard.setup_required" });
          if (!cancelled) {
            if (devLoginEnabled) {
              setDebugLoginFailed(true);
            } else {
              navigateRef.current("/setup", { replace: true });
            }
          }
          return;
        }

        if (devLoginEnabled && !cancelled && !getAuthToken()) {
          try {
            const { devLogin } = await import("../api/devLogin");
            const token = await devLogin();
            if (cancelled) return;
            setAuthToken(token, false);
            logLoginEvent({ step: "guard.devLogin.ok" });
          } catch (err) {
            logLoginError("guard.devLogin.failed", err);
            if (!cancelled) setDebugLoginFailed(true);
            return;
          }
        }

        // Setup done. Need a token.
        if (!getAuthToken()) {
          logLoginEvent({ step: "guard.noToken" });
          if (!cancelled) {
            setAuthed(false);
            // Stay on the spinner until navigation away completes.
            navigateRef.current("/login", { replace: true });
          }
          return;
        }

        // Validate the token by hitting /auth/me. On 401 the request.ts
        // interceptor already kicks the user back to /login, so we just
        // need to swallow the throw here.
        const me = await (meInFlight ?? settledMe());
        if (me.ok) {
          try {
            await applyUserLocale(me.value.locale);
          } catch (err) {
            // A locale failure is handled like an auth failure, as before.
            if (cancelled) return;
            logLoginError("guard.me.failed", err);
            setAuthed(false);
            navigateRef.current("/login", { replace: true });
            return;
          }
          logLoginEvent({
            step: "guard.me.ok",
            data: { user: me.value.username, role: me.value.role },
          });
          if (!cancelled) {
            setUser(me.value);
            setAuthed(true);
            setChecking(false);
          }
        } else {
          if (cancelled) return;
          logLoginError("guard.me.failed", me.error);
          if (isNetworkFetchError(me.error)) {
            setOffline(true);
            setChecking(false);
            setAuthed(false);
            return;
          }
          setAuthed(false);
          navigateRef.current("/login", { replace: true });
        }
      } catch (err) {
        if (cancelled) return;
        // Backend unreachable (or setup/status otherwise failed) — do not
        // mount MainLayout with a null user (that produced a blank white
        // shell with no recovery action).
        logLoginError("guard.status.failed", err);
        setOffline(true);
        setChecking(false);
        setAuthed(false);
      }
    };

    void check();
    return () => {
      cancelled = true;
    };
  }, [retryKey]);

  if (offline) {
    return (
      <BootOfflinePanel
        onRetry={() => {
          setChecking(true);
          setAuthed(false);
          setOffline(false);
          setRetryKey((k) => k + 1);
        }}
      />
    );
  }

  if (debugLoginFailed) {
    return (
      <div role="alert" style={{ padding: 32, textAlign: "center" }}>
        {t("login.debugLoginFailed")}
      </div>
    );
  }

  if (checking || !authed) {
    return <BrandLoading viewport />;
  }

  return (
    <CurrentUserProvider user={user} setUser={setUser}>
      {children}
    </CurrentUserProvider>
  );
}
