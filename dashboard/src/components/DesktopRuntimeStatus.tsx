import { Button } from "antd";
import { LoaderCircle, RotateCw, X } from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import styles from "./DesktopRuntimeStatus.module.less";

interface RuntimePart {
  id: string;
  required: boolean;
  state: "pending" | "active" | "done" | "failed";
  received: number;
  total: number;
  errorCode?: string;
}

interface RuntimeSnapshot {
  version: number;
  ready: boolean;
  parts: RuntimePart[];
}

const POLL_MS = 1500;

function percentOf(part: RuntimePart): number {
  if (part.state === "done") return 100;
  if (!part.total || !part.received) return 0;
  return Math.min(99, Math.floor((part.received * 100) / part.total));
}

/**
 * Dashboard top banner for the Electron runtime shard installer.
 *
 * Absent in the browser (no bridge) and silent for background failures: only
 * a shard install started from this session is surfaced, and the user can
 * dismiss it. After completion the banner asks for a shell restart because
 * the running Python process cannot import newly unpacked modules.
 */
export default function DesktopRuntimeStatus() {
  const { t } = useTranslation();
  const [snapshot, setSnapshot] = useState<RuntimeSnapshot | null>(null);
  const [dismissed, setDismissed] = useState(false);
  const [installed, setInstalled] = useState(false);
  const sawWork = useRef(false);

  const poll = useCallback(async () => {
    const bridge = window.octopDesktopRuntime;
    if (!bridge) return;
    try {
      const result = (await bridge.request("parts")) as RuntimeSnapshot;
      if (!result || !Array.isArray(result.parts)) return;
      const active = result.parts.some(
        (part) => part.state === "active" || part.state === "pending",
      );
      if (active) sawWork.current = true;
      setSnapshot(result);
      if (sawWork.current && !active && result.parts.some((part) => part.state === "done")) {
        setInstalled(true);
      }
    } catch {
      // The bridge can be busy during shutdown; leave the last snapshot.
    }
  }, []);

  useEffect(() => {
    if (!window.octopDesktopRuntime) return;
    void poll();
    const timer = window.setInterval(() => void poll(), POLL_MS);
    return () => window.clearInterval(timer);
  }, [poll]);

  if (!snapshot || !window.octopDesktopRuntime || dismissed) return null;

  const active = snapshot.parts.find((part) => part.state === "active");
  const failed = snapshot.parts.filter((part) => part.state === "failed");
  if (!sawWork.current || (!active && failed.length === 0 && !installed)) return null;

  const percent = active ? percentOf(active) : 100;
  const restartable = Boolean(window.octopShell?.restart);

  return (
    <div className={styles.status} role="status">
      {active ? (
        <LoaderCircle className={styles.spinner} size={18} />
      ) : installed ? (
        <RotateCw size={18} />
      ) : (
        <X size={18} />
      )}
      <div className={styles.copy}>
        <strong>
          {active
            ? t("runtimeInstall.installing", { part: active.id })
            : installed
              ? t("runtimeInstall.installed")
              : t("runtimeInstall.failed")}
        </strong>
        <span>
          {active
            ? t("runtimeInstall.progress", { percent })
            : failed.length > 0
              ? failed.map((part) => part.id).join(", ")
              : t("runtimeInstall.restartHint")}
        </span>
      </div>
      {active && (
        <div className={styles.bar} aria-hidden="true">
          <div className={styles.barFill} style={{ width: `${percent}%` }} />
        </div>
      )}
      {installed && restartable && (
        <Button
          size="small"
          type="primary"
          icon={<RotateCw size={14} />}
          onClick={() => window.octopShell?.restart()}
        >
          {t("runtimeInstall.restart")}
        </Button>
      )}
      <Button
        size="small"
        type="text"
        icon={<X size={14} />}
        aria-label={t("common.close")}
        onClick={() => setDismissed(true)}
      />
    </div>
  );
}
