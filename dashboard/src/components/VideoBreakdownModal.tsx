import { useCallback, useEffect, useState } from "react";
import { Alert, Button, Input, Modal, Progress, Space, Typography } from "antd";
import { FolderOpen, ScanLine } from "lucide-react";
import { useTranslation } from "react-i18next";

import { useCurrentUser } from "../hooks/useCurrentUser";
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

const POLL_INTERVAL_MS = 5_000;
const POLL_DEADLINE_MS = 30 * 60_000;
const VIDEO_KEY = "octop:rea-video:last-video";
const JOB_KEY = "octop:rea-video:last-job";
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
type SavedJob = {
  entry: ReaVideoEntry;
  job: ReaVideoJob;
  videoPath: string;
  deadlineAt: number;
};

function formatElapsed(ms: number): string {
  const total = Math.max(0, Math.floor(ms / 1000));
  return `${Math.floor(total / 60)}:${String(total % 60).padStart(2, "0")}`;
}
function storageGet(key: string): string {
  try {
    return localStorage.getItem(key) ?? "";
  } catch {
    return "";
  }
}
function storageSet(key: string, value: string): void {
  try {
    localStorage.setItem(key, value);
  } catch {
    /* optional persistence */
  }
}
function readJob(key: string): SavedJob | null {
  try {
    const value = JSON.parse(storageGet(key)) as SavedJob;
    return value?.entry &&
      value?.job &&
      typeof value.job.id === "string" &&
      typeof value.deadlineAt === "number"
      ? value
      : null;
  } catch {
    return null;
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
  const user = useCurrentUser();
  const storageSuffix = user?.id ?? "anonymous";
  const jobKey = `${JOB_KEY}:${storageSuffix}`;
  const videoKey = `${VIDEO_KEY}:${storageSuffix}`;
  const [entry, setEntry] = useState<ReaVideoEntry | null>(null);
  const [videoPath, setVideoPath] = useState("");
  const [resolving, setResolving] = useState(false);
  const [saved, setSaved] = useState<SavedJob | null>(null);
  const [error, setError] = useState("");
  const [starting, setStarting] = useState(false);
  const [now, setNow] = useState(Date.now());
  const [report, setReport] = useState<{
    path: string;
    filename: string;
  } | null>(null);
  const [retry, setRetry] = useState(0);
  const shell = getDesktopBridge();
  const shellAvailable = Boolean(shell?.externalApps);
  const job = saved?.job ?? null;

  const persist = useCallback(
    (next: SavedJob | null) => {
      setSaved(next);
      if (next) storageSet(jobKey, JSON.stringify(next));
      else {
        try {
          localStorage.removeItem(jobKey);
        } catch {
          /* optional persistence */
        }
      }
    },
    [jobKey],
  );
  const reloadEntry = useCallback(async () => {
    const found = await loadReaVideoEntry();
    setEntry(found);
    return found;
  }, []);

  useEffect(() => {
    if (!open) return;
    let cancelled = false;
    setResolving(true);
    setError("");
    setReport(null);
    setVideoPath(storageGet(videoKey));
    const restored = readJob(jobKey);
    persist(restored);
    void loadReaVideoEntry()
      .then((found) => {
        if (cancelled) return;
        setEntry(found);
        setResolving(false);
      })
      .catch(() => {
        if (!cancelled) setResolving(false);
      });
    return () => {
      cancelled = true;
    };
  }, [open, jobKey, videoKey, persist]);

  // A single timeout schedules a single request; slow calls never overlap.
  // Closing the modal does not stop the background job watcher.
  useEffect(() => {
    if (!saved || saved.job.status !== "running") return;
    let cancelled = false;
    const jobId = saved.job.id;
    const poll = async () => {
      if (cancelled) return;
      if (Date.now() >= saved.deadlineAt) {
        setError(t("videoBreakdown.timedOut", { id: jobId }));
        return;
      }
      try {
        const latestEntry = entry ?? saved.entry;
        const next = await getReaVideoJob(latestEntry, jobId);
        if (cancelled) return;
        if (Date.now() >= saved.deadlineAt) {
          setError(t("videoBreakdown.timedOut", { id: jobId }));
          return;
        }
        if (next) {
          setSaved((current) => {
            if (!current || current.job.id !== jobId) return current;
            const updated = { ...current, entry: latestEntry, job: next };
            storageSet(jobKey, JSON.stringify(updated));
            return updated;
          });
          setError("");
          if (next.status === "completed")
            message.success(t("videoBreakdown.succeeded"));
          else if (next.status === "failed")
            setError(next.error || t("videoBreakdown.failed"));
          if (next.status !== "running") return;
        } else {
          setError(t("videoBreakdown.statusUnavailable"));
        }
      } catch {
        if (!cancelled) setError(t("videoBreakdown.statusUnavailable"));
      }
      if (!cancelled) window.setTimeout(() => void poll(), POLL_INTERVAL_MS);
    };
    const timer = window.setTimeout(() => void poll(), POLL_INTERVAL_MS);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [saved, entry, jobKey, t, retry]);

  useEffect(() => {
    if (!saved || saved.job.status !== "running") return;
    const timer = window.setInterval(() => setNow(Date.now()), 1_000);
    return () => window.clearInterval(timer);
  }, [saved?.job.status, saved?.job.id]);

  const start = useCallback(async () => {
    if (!entry || starting || !videoPath) return;
    setStarting(true);
    setError("");
    setReport(null);
    try {
      const started = await startReaVideoBreakdown(entry, videoPath);
      if (!started) {
        setError(t("videoBreakdown.failed"));
        return;
      }
      storageSet(videoKey, videoPath);
      persist({
        entry,
        job: started,
        videoPath,
        deadlineAt: Date.now() + POLL_DEADLINE_MS,
      });
    } catch (err) {
      setError(err instanceof Error ? err.message : t("videoBreakdown.failed"));
    } finally {
      setStarting(false);
    }
  }, [entry, persist, starting, t, videoKey, videoPath]);

  const pickFile = useCallback(async () => {
    if (!shell) {
      message.error(t("externalApps.notSupported"));
      return;
    }
    try {
      const picked = await shell.openFilePicker();
      if (picked) {
        setVideoPath(picked);
        storageSet(videoKey, picked);
        setError("");
      }
    } catch {
      setError(t("videoBreakdown.filePickFailed"));
    }
  }, [shell, t, videoKey]);

  const openResult = async (action: "report" | "folder") => {
    if (!saved) return;
    if (!shell?.reaVideoResult) {
      setError(t("videoBreakdown.resultOpenFailed"));
      return;
    }
    try {
      const result = await shell.reaVideoResult.open(
        saved.entry.id,
        saved.job.id,
        saved.job.outDir,
        action === "report" ? report?.path : undefined,
        action,
      );
      if (!result) setError(t("videoBreakdown.resultMissing"));
      else if (action === "report" && typeof result === "object")
        setReport(result);
    } catch {
      setError(t("videoBreakdown.resultOpenFailed"));
    }
  };

  const running = job?.status === "running";
  const completed = job?.status === "completed";
  const elapsed =
    job && saved
      ? formatElapsed(
          now - (job.startedAt ?? saved.deadlineAt - POLL_DEADLINE_MS),
        )
      : "";
  const stageText = job ? t(`videoBreakdown.${STAGE_LABEL[job.stage]}`) : "";
  const percent = job?.status === "completed" ? 100 : job?.progress;
  const summary = job?.summary?.trim();

  return (
    <Modal
      open={open}
      onCancel={onClose}
      maskClosable
      title={t("videoBreakdown.title")}
      footer={completed ? null : undefined}
      okText={t("videoBreakdown.start")}
      cancelText={t("videoBreakdown.cancel")}
      confirmLoading={starting}
      onOk={() => void start()}
      okButtonProps={{ disabled: !entry || !videoPath || running || resolving }}
    >
      <Space direction="vertical" size={12} style={{ width: "100%" }}>
        {!shellAvailable && (
          <Alert
            type="warning"
            showIcon
            message={t("videoBreakdown.desktopOnly")}
          />
        )}
        {shellAvailable && !entry && !resolving && (
          <>
            <Alert
              type="info"
              showIcon
              message={t("videoBreakdown.appMissing")}
              description={t("videoBreakdown.appMissingHint")}
            />
            <ExternalAppPresets onConfigured={reloadEntry} />
          </>
        )}

        {completed ? (
          <>
            <Typography.Title level={4} style={{ margin: 0 }}>
              {t("videoBreakdown.resultTitle")}
            </Typography.Title>
            <Typography.Text strong>
              {saved?.videoPath.split(/[\\/]/).pop()}
            </Typography.Text>
            {summary ? (
              <Typography.Paragraph
                style={{ whiteSpace: "pre-wrap", marginBottom: 0 }}
              >
                {summary}
              </Typography.Paragraph>
            ) : (
              <Typography.Text type="secondary">
                {t("videoBreakdown.summaryUnavailable")}
              </Typography.Text>
            )}
            <Space wrap>
              <Button type="primary" onClick={() => void openResult("report")}>
                {t("videoBreakdown.openReport")}
                {report ? ` · ${report.filename}` : ""}
              </Button>
              <Button
                icon={<FolderOpen size={14} />}
                onClick={() => void openResult("folder")}
              >
                {t("videoBreakdown.openFolder")}
              </Button>
              <Button
                onClick={() => {
                  persist(null);
                  setVideoPath("");
                  setError("");
                  setReport(null);
                }}
              >
                {t("videoBreakdown.anotherVideo")}
              </Button>
            </Space>
          </>
        ) : (
          <>
            <div>
              <div style={{ marginBottom: 6, fontSize: 13 }}>
                {t("videoBreakdown.videoLabel")}
              </div>
              <Space.Compact style={{ width: "100%" }}>
                <Input
                  readOnly
                  value={videoPath ? videoPath.split(/[\\/]/).pop() : ""}
                  placeholder={t("videoBreakdown.videoPlaceholder")}
                />
                <Button
                  icon={<FolderOpen size={14} />}
                  onClick={() => void pickFile()}
                >
                  {t("videoBreakdown.pickFile")}
                </Button>
              </Space.Compact>
            </div>
            {job && (
              <div style={{ width: "100%" }}>
                <Progress
                  percent={percent}
                  showInfo={percent !== undefined}
                  status={
                    job.status === "failed"
                      ? "exception"
                      : running
                      ? "active"
                      : "success"
                  }
                />
                <div style={{ fontSize: 12, color: "var(--fn-text-tertiary)" }}>
                  {running
                    ? t("videoBreakdown.stageElapsed", {
                        stage: stageText,
                        time: elapsed,
                        id: job.id,
                      })
                    : job.status === "failed"
                    ? t("videoBreakdown.failed")
                    : t("videoBreakdown.completed", { dir: job.outDir })}
                </div>
                {error && (
                  <Button
                    type="link"
                    onClick={() => {
                      setError("");
                      setSaved((current) => {
                        if (!current || current.job.id !== job.id)
                          return current;
                        const updated = {
                          ...current,
                          deadlineAt: Date.now() + POLL_DEADLINE_MS,
                        };
                        storageSet(jobKey, JSON.stringify(updated));
                        return updated;
                      });
                      setRetry((value) => value + 1);
                    }}
                  >
                    {t("videoBreakdown.retryQuery")}
                  </Button>
                )}
              </div>
            )}
          </>
        )}

        {error && (
          <Alert
            type="error"
            showIcon
            closable
            message={error}
            onClose={() => setError("")}
          />
        )}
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
