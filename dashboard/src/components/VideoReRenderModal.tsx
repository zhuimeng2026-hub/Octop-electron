import { useCallback, useEffect, useRef, useState } from "react";
import { Alert, Button, Input, Modal, Space, Tooltip } from "antd";
import { FolderOpen, RefreshCw } from "lucide-react";
import { useTranslation } from "react-i18next";

import {
  loadCapsuleCinemaEntry,
  reassembleWorkspace,
  resolveWorkspaceDir,
  type CapsuleCinemaEntry,
} from "../api/capsuleCinema";
import { message } from "../utils/antdMessage";
import { getDesktopBridge } from "../utils/desktopBridge";
import ExternalAppPresets from "./ExternalAppPresets";

/**
 * The "re-render video" dialog.
 *
 * It drives the Capsule Cinema MCP server: the studio re-renders a run
 * directory into a final video with `reassemble_workspace`, which re-runs
 * voice, subtitles, music and the final assembly.
 *
 * The studio is a local process, so the call only works from the desktop
 * shell, where the external-application surface lives. When the studio is
 * configured and a run directory is known, opening the dialog starts the
 * render right away — the sidebar entry is the trigger. Otherwise the dialog
 * asks for the missing pieces first.
 */

/** Where the last used run directory is remembered. */
const WORKSPACE_KEY = "octop:capsule-cinema:workspace-dir";

function loadWorkspaceDir(): string {
  try {
    return localStorage.getItem(WORKSPACE_KEY) ?? "";
  } catch {
    return "";
  }
}

function saveWorkspaceDir(value: string): void {
  try {
    localStorage.setItem(WORKSPACE_KEY, value);
  } catch {
    /* The render still works; only the shortcut is lost. */
  }
}

export default function VideoReRenderModal({
  open,
  onClose,
}: {
  open: boolean;
  onClose: () => void;
}) {
  const { t } = useTranslation();
  const [entry, setEntry] = useState<CapsuleCinemaEntry | null>(null);
  const [workspaceDir, setWorkspaceDir] = useState("");
  const [resolving, setResolving] = useState(false);
  const [running, setRunning] = useState(false);
  const [error, setError] = useState("");
  /** Guards the auto-start, so one open never starts two renders. */
  const autoStarted = useRef(false);

  const shellAvailable = Boolean(getDesktopBridge()?.externalApps);

  /** Look the studio up in the shell. */
  const reloadEntry = useCallback(async () => {
    const found = await loadCapsuleCinemaEntry();
    setEntry(found);
    return found;
  }, []);

  // Resolve the studio when the dialog opens. The entry lives in the shell,
  // so it is only known once the bridge answered.
  useEffect(() => {
    if (!open) {
      autoStarted.current = false;
      setError("");
      return;
    }
    let cancelled = false;
    setResolving(true);
    void loadCapsuleCinemaEntry().then((found) => {
      if (cancelled) return;
      setEntry(found);
      setWorkspaceDir((current) => current || loadWorkspaceDir());
      setResolving(false);
    });
    return () => {
      cancelled = true;
    };
  }, [open]);

  const run = useCallback(
    async (target: CapsuleCinemaEntry, dir: string) => {
      const workspace = resolveWorkspaceDir(target, dir);
      if (!workspace) {
        setError(t("videoReRender.workspaceRequired"));
        return;
      }
      setRunning(true);
      setError("");
      try {
        const result = await reassembleWorkspace(target, workspace);
        if (!result) {
          setError(t("videoReRender.notSupported"));
          return;
        }
        if (!result.ok) {
          setError(result.message || t("videoReRender.failed"));
          return;
        }
        saveWorkspaceDir(dir);
        message.success(t("videoReRender.succeeded"));
        onClose();
      } catch (err) {
        setError(err instanceof Error ? err.message : t("videoReRender.failed"));
      } finally {
        setRunning(false);
      }
    },
    [onClose, t],
  );

  // Start as soon as the studio and a run directory are both known.
  useEffect(() => {
    if (!open || running || resolving) return;
    if (!entry || !workspaceDir) return;
    if (autoStarted.current) return;
    autoStarted.current = true;
    void run(entry, workspaceDir);
  }, [entry, open, resolving, run, running, workspaceDir]);

  const handlePickFolder = useCallback(async () => {
    const bridge = getDesktopBridge();
    if (!bridge) {
      message.error(t("externalApps.notSupported"));
      return;
    }
    const picked = await bridge.openDirectoryPicker();
    if (!picked) return;
    setWorkspaceDir(picked);
    setError("");
  }, [t]);

  return (
    <Modal
      open={open}
      onCancel={running ? undefined : onClose}
      maskClosable={!running}
      title={t("videoReRender.title")}
      okText={t("videoReRender.start")}
      cancelText={t("videoReRender.cancel")}
      confirmLoading={running}
      onOk={() => {
        if (entry) void run(entry, workspaceDir);
      }}
      okButtonProps={{ disabled: !entry || !workspaceDir }}
    >
      <Space direction="vertical" size={12} style={{ width: "100%" }}>
        {!shellAvailable ? (
          <Alert type="warning" showIcon message={t("videoReRender.desktopOnly")} />
        ) : null}

        {shellAvailable && !entry && !resolving ? (
          <Alert
            type="info"
            showIcon
            message={t("videoReRender.appMissing")}
            description={t("videoReRender.appMissingHint")}
          />
        ) : null}

        {shellAvailable && !entry && !resolving ? (
          <ExternalAppPresets onConfigured={reloadEntry} />
        ) : null}

        <div>
          <div style={{ marginBottom: 6, fontSize: 13 }}>
            {t("videoReRender.workspaceLabel")}
          </div>
          <Input
            value={workspaceDir}
            onChange={(e) => {
              setWorkspaceDir(e.target.value);
              setError("");
            }}
            placeholder={t("videoReRender.workspacePlaceholder")}
            disabled={running}
            addonAfter={
              <Tooltip title={t("videoReRender.pickFolder")}>
                <Button
                  type="text"
                  size="small"
                  icon={<FolderOpen size={14} />}
                  onClick={() => void handlePickFolder()}
                  disabled={running}
                />
              </Tooltip>
            }
          />
        </div>

        {entry ? (
          <Alert
            type="info"
            showIcon
            message={t("videoReRender.studioFound", {
              name: entry.name,
              path: entry.path,
            })}
          />
        ) : null}

        {error ? (
          <Alert
            type="error"
            showIcon
            closable
            message={error}
            onClose={() => setError("")}
          />
        ) : null}

        <div style={{ fontSize: 12, color: "var(--fn-text-tertiary)" }}>
          <RefreshCw
            size={12}
            style={{ verticalAlign: "-2px", marginRight: 4 }}
            aria-hidden
          />
          {t("videoReRender.hint")}
        </div>
      </Space>
    </Modal>
  );
}
