import { useCallback, useEffect, useState } from "react";
import { Alert, Button, Progress, Space, Typography } from "antd";
import { Download, Loader2 } from "lucide-react";
import { useTranslation } from "react-i18next";

import { getAuthToken } from "../api/request";
import { message } from "../utils/antdMessage";
import { getDesktopBridge } from "../utils/desktopBridge";
import type { ManagedComponentInstallState } from "../utils/desktopBridge";

/**
 * Offer to download a managed component.
 *
 * The video components are too large to ship inside the package, so a fresh
 * install has neither of them. The shell fetches them on demand; this block
 * is the entry point for that, and it also reports the progress of a
 * download that is already running.
 *
 * The shell may not offer this channel at all (an older shell), and the
 * component may already be installed — in both cases this renders nothing,
 * and the caller falls back to the manual configuration block.
 */
export default function ManagedComponentInstall({
  componentId,
  title,
  onInstalled,
}: {
  /** The component id the shell knows, for example `rea-video`. */
  componentId: string;
  /** What the component is for, in the user's language. */
  title: string;
  /** Called after a successful install, so the caller can reload its entry. */
  onInstalled?: () => void;
}) {
  const { t } = useTranslation();
  const shell = getDesktopBridge();
  const bridge = shell?.externalApps;
  const supported = Boolean(
    bridge?.installManaged && bridge?.managedInstallStatus,
  );
  const [state, setState] = useState<ManagedComponentInstallState | null>(null);
  const [busy, setBusy] = useState(false);

  // Poll while a download is running so the bar moves without the caller
  // having to own a timer.
  useEffect(() => {
    if (!supported || state?.state !== "installing") return;
    let cancelled = false;
    const timer = window.setInterval(() => {
      void bridge?.managedInstallStatus?.().then((list) => {
        if (cancelled) return;
        const found = list.find((item) => item.id === componentId);
        if (found) setState(found);
      });
    }, 500);
    return () => {
      cancelled = true;
      window.clearInterval(timer);
    };
  }, [bridge, componentId, state?.state, supported]);

  const install = useCallback(async () => {
    if (!bridge?.installManaged || busy) return;
    setBusy(true);
    setState({
      id: componentId,
      state: "installing",
      progress: 0,
      partId: null,
      errorCode: null,
      message: "",
    });
    try {
      const result = await bridge.installManaged(componentId, getAuthToken());
      setState(result);
      if (result.state === "ready") {
        message.success(t("managedComponent.installed", { name: title }));
        onInstalled?.();
      } else if (result.state === "failed") {
        message.error(result.message || t("managedComponent.failed"));
      }
    } catch (error) {
      setState({
        id: componentId,
        state: "failed",
        progress: null,
        partId: null,
        errorCode: "DOWNLOAD_FAILED",
        message: error instanceof Error ? error.message : String(error),
      });
      message.error(
        error instanceof Error ? error.message : t("managedComponent.failed"),
      );
    } finally {
      setBusy(false);
    }
  }, [bridge, busy, componentId, onInstalled, t, title]);

  if (!supported) return null;

  if (state?.state === "ready") return null;

  const percent =
    state?.progress != null ? Math.round(state.progress * 100) : 0;

  return (
    <Alert
      type="info"
      showIcon
      icon={<Download size={14} />}
      message={t("managedComponent.installTitle", { name: title })}
      description={
        <Space direction="vertical" size={8} style={{ width: "100%" }}>
          <Typography.Text type="secondary" style={{ fontSize: 12 }}>
            {t("managedComponent.installHint")}
          </Typography.Text>
          {state?.state === "installing" && (
            <Progress
              percent={percent}
              size="small"
              status="active"
              format={(value) => `${value}%`}
            />
          )}
          {state?.state === "failed" && (
            <Typography.Text type="danger" style={{ fontSize: 12 }}>
              {state.message || t("managedComponent.failed")}
            </Typography.Text>
          )}
          <Button
            size="small"
            icon={
              state?.state === "installing" ? (
                <Loader2 size={12} />
              ) : (
                <Download size={12} />
              )
            }
            loading={state?.state === "installing"}
            disabled={busy}
            onClick={() => void install()}
          >
            {t("managedComponent.installNow")}
          </Button>
        </Space>
      }
    />
  );
}
