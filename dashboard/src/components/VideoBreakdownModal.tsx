import { useCallback, useEffect, useState } from "react";
import { Alert, Button, Input, Modal, Progress, Space, Tooltip } from "antd";
import { FolderOpen, ScanLine } from "lucide-react";
import { useTranslation } from "react-i18next";

import {
  getReaVideoJob,
  loadReaVideoEntry,
  startReaVideoBreakdown,
  type ReaVideoEntry,
  type ReaVideoJob,
  type ReaVideoStage,
} from "../api/reaVideo";
import { message } from "../utils/antdMessage";
import { getDesktopBridge } from "../utils/desktopBridge";
import ExternalAppPresets from "./ExternalAppPresets";

/**
 * The "video breakdown" dialog.
 *
 * It drives the rea-video MCP server: the tool breaks a video down shot by
 * shot and reports how each shot was made, plus a remake plan.
 *
 * A breakdown is a background job that runs for minutes, so the dialog polls
 * the job status until it finishes and then shows where the report landed.
 * rea-video is a local tool, so the call only works from the desktop shell.
 */

/** How often the job status is checked while a breakdown runs. */
const POLL_INTERVAL_MS = 5_000;

/**
 * How long the dialog keeps polling without a final answer.
 *
 * A breakdown takes minutes, so the limit is generous. It exists so a job
 * that never reports a terminal state cannot leave the dialog spinning on
 * the progress bar forever — after the limit the dialog says so and lets
 * the user look the job up.
 */
const POLL_DEADLINE_MS = 30 * 60_000;

/** Where the last used video is remembered. */
const VIDEO_KEY = "octop:rea-video:last-video";

/** Locale key of each stage's description, in the order the job reaches them. */
const STAGE_LABEL: Record<ReaVideoStage, string> = {
  probing: "stageProbing",
  scanning: "stageScanning",
  shots: "stageShots",
  frames: "stageFrames",
  stems: "stageStems",
  packaging: "stagePackaging",
  report: "stageReport",
  done: "stageDone",
  failed: "stageFailed",
};

/** `m:ss` for the elapsed-time line, e.g. `1:07`. */
function formatElapsed(ms: number): string {
  const total = Math.max(0, Math.floor(ms / 1000));
  const minutes = Math.floor(total / 60);
  const seconds = total % 60;
  return `${minutes}:${String(seconds).padStart(2, "0")}`;
}

function loadLastVideo(): string {
  try {
    return localStorage.getItem(VIDEO_KEY) ?? "";
  } catch {
    return "";
  }
}

function saveLastVideo(value: string): void {
  try {
    localStorage.setItem(VIDEO_KEY, value);
  } catch {
    /* The breakdown still works; only the shortcut is lost. */
  }
}

export default function VideoBreakdownModal({
  open,
  onClose,
}: {
  open: boolean;
  onClose: () => void;
}) {
  const { t } = useTranslation();
  const [entry, setEntry] = useState<ReaVideoEntry | null>(null);
  const [videoPath, setVideoPath] = useState("");
  const [resolving, setResolving] = useState(false);
  const [job, setJob] = useState<ReaVideoJob | null>(null);
  const [error, setError] = useState("");
  /**
   * True while the start call is in flight.
   *
   * This has to be state, not a ref: the ref guards against a double click
   * without re-rendering, but the button's loading state needs the render.
   */
  const [starting, setStarting] = useState(false);

  const shellAvailable = Boolean(getDesktopBridge()?.externalApps);

  /** Look the tool up in the shell. */
  const reloadEntry = useCallback(async () => {
    const found = await loadReaVideoEntry();
    setEntry(found);
    return found;
  }, []);

  // Resolve the tool when the dialog opens. The entry lives in the shell, so
  // it is only known once the bridge answered.
  useEffect(() => {
    if (!open) {
      setJob(null);
      setError("");
      setStarting(false);
      return;
    }
    let cancelled = false;
    setResolving(true);
    void loadReaVideoEntry().then((found) => {
      if (cancelled) return;
      setEntry(found);
      setVideoPath((current) => current || loadLastVideo());
      setResolving(false);
    });
    return () => {
      cancelled = true;
    };
  }, [open]);

  // Poll the job while it runs. The tool works in the background, so the
  // dialog only has to watch the status and report the outcome.
  useEffect(() => {
    if (!open || !entry || !job) return;
    if (job.status !== "running") return;
    const startedAt = Date.now();
    const timer = window.setInterval(() => {
      void getReaVideoJob(entry, job.id).then((next) => {
        if (!next) return;
        setJob(next);
        if (next.status === "completed") {
          message.success(t("videoBreakdown.succeeded"));
          onClose();
        } else if (next.status === "failed") {
          setError(next.error || t("videoBreakdown.failed"));
        } else if (Date.now() - startedAt > POLL_DEADLINE_MS) {
          // The job never reached a terminal state. Say so instead of
          // leaving the progress bar spinning forever.
          setError(t("videoBreakdown.timedOut", { id: job.id }));
        }
      });
    }, POLL_INTERVAL_MS);
    return () => window.clearInterval(timer);
  }, [entry, job, onClose, open, t]);

  const start = useCallback(async () => {
    if (!entry) return;
    if (starting) return;
    setStarting(true);
    setError("");
    try {
      const started = await startReaVideoBreakdown(entry, videoPath);
      if (!started) {
        setError(t("videoBreakdown.failed"));
        return;
      }
      saveLastVideo(videoPath);
      setJob(started);
    } catch (err) {
      setError(err instanceof Error ? err.message : t("videoBreakdown.failed"));
    } finally {
      setStarting(false);
    }
  }, [entry, starting, t, videoPath]);

  const handlePickFile = useCallback(async () => {
    const bridge = getDesktopBridge();
    if (!bridge) {
      message.error(t("externalApps.notSupported"));
      return;
    }
    const picked = await bridge.openFilePicker();
    if (!picked) return;
    setVideoPath(picked);
    setError("");
  }, [t]);

  const running = job?.status === "running";

  /**
   * A ticking clock, only while a job runs.
   *
   * The bar alone cannot reassure anyone: rea-video reports no percentage, so
   * a still bar is indistinguishable from a hung job. A clock that keeps
   * counting is the cheapest honest evidence that the work is alive.
   */
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!open || !running) return;
    setNow(Date.now());
    const timer = window.setInterval(() => setNow(Date.now()), 1_000);
    return () => window.clearInterval(timer);
  }, [open, running]);

  const elapsed = job?.startedAt ? formatElapsed(now - job.startedAt) : "";
  const stageText = job ? t(`videoBreakdown.${STAGE_LABEL[job.stage]}`) : "";
  const percent = job
    ? job.status === "completed"
      ? 100
      : job.status === "running"
        ? Math.max(job.progress, 5)
        : job.progress
    : 0;

  return (
    <Modal
      open={open}
      onCancel={running ? undefined : onClose}
      maskClosable={!running}
      title={t("videoBreakdown.title")}
      okText={t("videoBreakdown.start")}
      cancelText={t("videoBreakdown.cancel")}
      confirmLoading={starting}
      onOk={() => void start()}
      okButtonProps={{
        disabled: !entry || !videoPath || running,
      }}
    >
      <Space direction="vertical" size={12} style={{ width: "100%" }}>
        {!shellAvailable ? (
          <Alert type="warning" showIcon message={t("videoBreakdown.desktopOnly")} />
        ) : null}

        {shellAvailable && !entry && !resolving ? (
          <Alert
            type="info"
            showIcon
            message={t("videoBreakdown.appMissing")}
            description={t("videoBreakdown.appMissingHint")}
          />
        ) : null}

        {shellAvailable && !entry && !resolving ? (
          <ExternalAppPresets onConfigured={reloadEntry} />
        ) : null}

        <div>
          <div style={{ marginBottom: 6, fontSize: 13 }}>
            {t("videoBreakdown.videoLabel")}
          </div>
          <Input
            value={videoPath}
            onChange={(e) => {
              setVideoPath(e.target.value);
              setError("");
            }}
            placeholder={t("videoBreakdown.videoPlaceholder")}
            disabled={running}
            addonAfter={
              <Tooltip title={t("videoBreakdown.pickFile")}>
                <Button
                  type="text"
                  size="small"
                  icon={<FolderOpen size={14} />}
                  onClick={() => void handlePickFile()}
                  disabled={running}
                />
              </Tooltip>
            }
          />
        </div>

        {job ? (
          <div>
            <Progress
              percent={percent}
              status={
                job.status === "failed"
                  ? "exception"
                  : job.status === "running"
                    ? "active"
                    : "success"
              }
            />
            <div style={{ fontSize: 12, color: "var(--fn-text-tertiary)" }}>
              {job.status === "completed"
                ? t("videoBreakdown.completed", { dir: job.outDir })
                : job.status === "failed"
                  ? t("videoBreakdown.failed")
                  : elapsed
                    ? t("videoBreakdown.stageElapsed", {
                        stage: stageText,
                        time: elapsed,
                        id: job.id,
                      })
                    : t("videoBreakdown.running", { id: job.id })}
            </div>
          </div>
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
          <ScanLine
            size={12}
            style={{ verticalAlign: "-2px", marginRight: 4 }}
            aria-hidden
          />
          {t("videoBreakdown.hint")}
        </div>
      </Space>
    </Modal>
  );
}
