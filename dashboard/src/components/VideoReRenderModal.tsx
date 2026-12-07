import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  Alert,
  Button,
  Checkbox,
  Input,
  Modal,
  Popconfirm,
  Select,
  Space,
  Tooltip,
  Typography,
} from "antd";
import { FolderOpen, RefreshCw } from "lucide-react";
import { useTranslation } from "react-i18next";

import {
  isWorkspaceInsideStudio,
  listCapsuleShots,
  listCapsuleWorkspaces,
  isCapsuleWorkspacePath,
  loadCapsuleCinemaEntry,
  reassembleWorkspace,
  repairScene,
  resolveWorkspaceDir,
  unwrapCapsuleCinemaResult,
  type CapsuleCinemaEntry,
} from "../api/capsuleCinema";
import { message } from "../utils/antdMessage";
import {
  getDesktopBridge,
  type LocalRemakeEditorAction,
} from "../utils/desktopBridge";
import { report as reportRendererError } from "../utils/rendererErrorReporter";
import type {
  CapsuleShotInfo,
  CapsuleWorkspaceInfo,
} from "../utils/desktopBridge";
import { useCurrentUser } from "../hooks/useCurrentUser";
import ExternalAppPresets from "./ExternalAppPresets";
import LocalRemakeEditor from "./LocalRemakeEditor";
import ManagedComponentInstall from "./ManagedComponentInstall";
import CapsuleEditDialog, { type CapsuleEditDraft } from "./CapsuleEditDialog";
import CapsuleAgentPanel, { type CapsuleAgentShot } from "./CapsuleAgentPanel";

const RESULT_KEY = "octop:capsule-cinema:last-result";
const LEGACY_WORKSPACE_KEY = "octop:capsule-cinema:workspace-dir";

/**
 * Where the breakdown dialog leaves the workspace it handed over.
 *
 * The two dialogs are siblings, so the handoff passes through storage rather
 * than through props: whichever entry opened the breakdown, the re-render
 * dialog finds the workspace the same way.
 */
const HANDOFF_WORKSPACE_KEY = "octop:capsule-cinema:handoff-workspace";

type RenderResult = {
  appId: string;
  workspaceDir: string;
  path: string;
  filename: string;
  completedAt: number;
  fingerprint: string;
};
type CheckedResult = RenderResult & {
  size: number;
  modifiedAt: number;
  playbackUrl: string;
};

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
    /* keep current session usable */
  }
}
function storageRemove(key: string): void {
  try {
    localStorage.removeItem(key);
  } catch {
    /* keep current session usable */
  }
}
function outputPathFrom(result: unknown): string | undefined {
  if (!result || typeof result !== "object") return;
  const outer = result as Record<string, unknown>;
  const data =
    outer.data && typeof outer.data === "object"
      ? (outer.data as Record<string, unknown>)
      : {};
  for (const value of [
    data.output_path,
    data.output,
    data.path,
    data.video_path,
    data.final_video,
    outer.output_path,
    outer.output,
    outer.path,
  ]) {
    if (typeof value === "string" && value.trim()) return value.trim();
  }
}
function readSavedResult(key: string): RenderResult | null {
  try {
    const parsed = JSON.parse(storageGet(key)) as RenderResult;
    return parsed &&
      typeof parsed.appId === "string" &&
      typeof parsed.workspaceDir === "string" &&
      typeof parsed.path === "string" &&
      typeof parsed.completedAt === "number" &&
      typeof parsed.fingerprint === "string"
      ? parsed
      : null;
  } catch {
    return null;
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
  const user = useCurrentUser();
  const workspaceKey = `octop:capsule-cinema:workspace-dir:${
    user?.id ?? "anonymous"
  }`;
  const resultKey = `${RESULT_KEY}:${user?.id ?? "anonymous"}`;
  const [entry, setEntry] = useState<CapsuleCinemaEntry | null>(null);
  const [workspaceDir, setWorkspaceDir] = useState("");
  const [workspaces, setWorkspaces] = useState<CapsuleWorkspaceInfo[]>([]);
  const [shots, setShots] = useState<CapsuleShotInfo[]>([]);
  const [shotId, setShotId] = useState<number | null>(null);
  const [shotImagePrompt, setShotImagePrompt] = useState("");
  const [shotVideoPrompt, setShotVideoPrompt] = useState("");
  const [skipImage, setSkipImage] = useState(false);
  const [repairing, setRepairing] = useState(false);
  const [remakeWorkspace, setRemakeWorkspace] = useState("");
  const [editorTarget, setEditorTarget] = useState<{
    appId: string;
    jobId: string;
    outDir: string;
    capsuleAppId: string;
  } | null>(null);
  const [resolving, setResolving] = useState(false);
  const [capsuleEditOpen, setCapsuleEditOpen] = useState(false);
  const [agentDraft, setAgentDraft] = useState<CapsuleEditDraft | null>(null);
  const [agentShotId, setAgentShotId] = useState("");
  const [running, setRunning] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [savedResult, setSavedResult] = useState<RenderResult | null>(null);
  const [checkedResult, setCheckedResult] = useState<CheckedResult | null>(
    null,
  );
  const [isPrevious, setIsPrevious] = useState(false);
  const videoRef = useRef<HTMLVideoElement>(null);
  const shell = getDesktopBridge();
  const shellAvailable = Boolean(shell?.externalApps);

  const reloadEntry = useCallback(async () => {
    const found = await loadCapsuleCinemaEntry();
    setEntry(found);
    if (found) setWorkspaces(await listCapsuleWorkspaces(found));
    return found;
  }, []);

  /**
   * Remember the chosen workspace.
   *
   * The path is only kept when the studio could actually work with it, so a
   * directory another tool owns never comes back and fails the next time.
   */
  const rememberWorkspace = useCallback(
    (value: string) => {
      if (!value) {
        storageRemove(workspaceKey);
        storageRemove(LEGACY_WORKSPACE_KEY);
        return;
      }
      storageSet(workspaceKey, value);
      storageSet(LEGACY_WORKSPACE_KEY, value);
    },
    [workspaceKey],
  );

  /**
   * Apply a workspace choice only when the studio can actually use it.
   *
   * The old flow accepted any path here and refused it only when the user
   * pressed "start", so picking a breakdown folder from another tool looked
   * like a render failure. Validate at the point of choice instead: a path
   * outside `<studio>/output/` never becomes the current selection or a
   * remembered one.
   */
  const selectWorkspace = useCallback(
    (value: string) => {
      if (value && entry && !isWorkspaceInsideStudio(entry, value)) {
        setNotice("");
        setError(t("videoReRender.workspaceOutsideOutput"));
        return;
      }
      setWorkspaceDir(value);
      rememberWorkspace(value);
      setError("");
      setNotice("");
    },
    [entry, rememberWorkspace, t],
  );

  /**
   * The workspaces the user can pick from.
   *
   * Only the ones the shell found inside the studio's output tree are
   * offered, so a pick always works. A remembered path that is not in the
   * list stays selectable — the studio may have been moved since — but it
   * is marked, so it is never silently treated as a fresh choice.
   *
   * The picker is only shown when the shell found workspaces. Including the
   * current text as an option while the user types would swap the free-text
   * field for a select mid-keystroke, so validation on blur would never fire.
   */
  const workspaceOptions = useMemo(() => {
    const options = workspaces.map((item) => ({
      value: item.path,
      label: item.hasVideo
        ? item.name
        : `${item.name}${t("videoReRender.workspaceNoVideo")}`,
    }));
    const known = new Set(options.map((option) => option.value));
    if (workspaceDir && !known.has(workspaceDir)) {
      options.push({ value: workspaceDir, label: workspaceDir });
    }
    return options;
  }, [t, workspaceDir, workspaces]);

  useEffect(() => {
    if (!open) return;
    let cancelled = false;
    setEditorTarget(null);
    setRemakeWorkspace("");
    setResolving(true);
    const saved = readSavedResult(resultKey);
    setSavedResult(saved);
    // A workspace the breakdown dialog handed over wins over the remembered
    // one: it is the fresh result of the work the user just finished.
    const handedOver = storageGet(HANDOFF_WORKSPACE_KEY);
    const remembered =
      handedOver ||
      storageGet(workspaceKey) ||
      storageGet(LEGACY_WORKSPACE_KEY);
    setWorkspaceDir(remembered);
    setCheckedResult(null);
    setIsPrevious(Boolean(saved));
    setNotice("");
    setError("");
    void loadCapsuleCinemaEntry()
      .then(async (found) => {
        if (cancelled) return;
        setEntry(found);
        // The entry being absent is a normal state (the studio is not
        // installed yet); a *throw* is not, and the silent catch below used
        // to swallow it without a trace.
        reportRendererError(
          "error",
          found
            ? new Error(`[video-re-render] entry resolved id=${found.id}`)
            : new Error("[video-re-render] no capsule-cinema entry configured"),
        );
        if (found) setWorkspaces(await listCapsuleWorkspaces(found));
        // A remembered path that the studio could never work with — a
        // breakdown folder left behind by another tool — is dropped here
        // instead of being offered and then refused.
        if (
          remembered &&
          found &&
          !isWorkspaceInsideStudio(found, remembered)
        ) {
          storageRemove(workspaceKey);
          storageRemove(LEGACY_WORKSPACE_KEY);
          if (!cancelled) {
            setWorkspaceDir("");
            setNotice(
              t("videoReRender.workspaceDropped", {
                path: remembered,
                root: `${found.path
                  .replace(/\\/g, "/")
                  .replace(/\/+$/, "")}/output`,
              }),
            );
          }
        }
        if (saved && shell?.rerenderResult) {
          const checked = await shell.rerenderResult.resolve(
            saved.appId,
            saved.workspaceDir,
            saved.path,
            0,
            { expectedFingerprint: saved.fingerprint },
          );
          if (!cancelled && checked) {
            setCheckedResult({ ...saved, ...checked });
            setIsPrevious(true);
          }
        }
        if (!cancelled) setResolving(false);
      })
      .catch((err: unknown) => {
        reportRendererError("error", err);
        if (!cancelled) setResolving(false);
      });
    return () => {
      cancelled = true;
    };
  }, [open, resultKey, shell, workspaceKey]);

  const workspace = entry ? resolveWorkspaceDir(entry, workspaceDir) : "";
  const remakeAvailable = Boolean(
    shell?.reaVideoResult?.findRemakeWorkspace &&
      shell.reaVideoResult.localRemake,
  );
  const isRemake =
    remakeAvailable && Boolean(workspace && remakeWorkspace === workspace);

  /**
   * Load the shots of the selected workspace.
   *
   * The studio regenerates one shot at a time, so the page has to know which
   * shots the workspace holds before it can offer to repair one. A workspace
   * that is not a studio workspace has no shots, and the list stays empty.
   */
  useEffect(() => {
    if (!open || !entry || !workspace) {
      setShots([]);
      return;
    }
    let cancelled = false;
    void listCapsuleShots(entry, workspace).then((found) => {
      if (cancelled) return;
      setShots(found);
      setShotId((current) =>
        found.some((shot) => shot.id === current)
          ? current
          : found[0]?.id ?? null,
      );
    });
    return () => {
      cancelled = true;
    };
  }, [entry, open, workspace]);

  const selectedShot = shots.find((shot) => shot.id === shotId) ?? null;

  /**
   * Pre-fill the prompt fields with the shot's own prompts.
   *
   * The studio reuses the storyboard's prompt when none is passed, so the
   * fields show what will actually be generated and stay editable.
   */
  useEffect(() => {
    if (!selectedShot) {
      setShotImagePrompt("");
      setShotVideoPrompt("");
      return;
    }
    setShotImagePrompt(selectedShot.imagePrompt);
    setShotVideoPrompt(selectedShot.videoPrompt);
  }, [selectedShot]);

  /**
   * Regenerate one shot of the workspace.
   *
   * This calls the studio's paid providers, so it is a separate action from
   * the free re-assembly: the user picks the shot, optionally edits the
   * prompts, and confirms.
   */
  const repair = useCallback(async () => {
    if (!entry || !workspace || shotId === null || repairing) return;
    setRepairing(true);
    setError("");
    setNotice("");
    try {
      const result = await repairScene(entry, {
        workspaceDir: workspace,
        sceneId: shotId,
        imagePrompt: shotImagePrompt.trim() || undefined,
        videoPrompt: shotVideoPrompt.trim() || undefined,
        skipImage,
      });
      const outcome = unwrapCapsuleCinemaResult(result);
      if (!outcome) {
        setError(t("videoReRender.repairFailed"));
        return;
      }
      if (!outcome.ok) {
        setError(outcome.error || t("videoReRender.repairFailed"));
        return;
      }
      setNotice(t("videoReRender.repairDone"));
      // The shot now points at a new clip, so the list is re-read.
      setShots(await listCapsuleShots(entry, workspace));
    } catch (err) {
      reportRendererError("error", err);
      setError(
        err instanceof Error ? err.message : t("videoReRender.repairFailed"),
      );
    } finally {
      setRepairing(false);
    }
  }, [
    entry,
    repairing,
    shotId,
    shotImagePrompt,
    shotVideoPrompt,
    skipImage,
    t,
    workspace,
  ]);

  useEffect(() => {
    if (
      !open ||
      !entry ||
      !workspace ||
      !remakeAvailable ||
      !isCapsuleWorkspacePath(entry, workspace)
    )
      return;
    let active = true;
    const timer = window.setTimeout(() => {
      void shell?.rerenderResult
        ?.checkWorkspace?.(entry.id, workspace)
        .then((status) => {
          if (active)
            setRemakeWorkspace(status === "planningOnly" ? workspace : "");
        })
        .catch(() => {
          if (active) setRemakeWorkspace("");
        });
    }, 150);
    return () => {
      active = false;
      window.clearTimeout(timer);
    };
  }, [open, entry, workspace, shell, remakeAvailable]);

  const requestLocalRemake = useCallback(
    async (request: LocalRemakeEditorAction) => {
      const bridge = shell?.reaVideoResult;
      if (!editorTarget || !bridge?.localRemake)
        return { status: "missingProject" } as const;
      const { appId, jobId, outDir, capsuleAppId } = editorTarget;
      return bridge.localRemake(appId, jobId, outDir, request, capsuleAppId);
    },
    [editorTarget, shell],
  );

  const run = useCallback(async () => {
    if (!entry || running) return;
    const workspace = resolveWorkspaceDir(entry, workspaceDir);
    if (!workspace) {
      setError(t("videoReRender.workspaceRequired"));
      return;
    }
    if (!isCapsuleWorkspacePath(entry, workspace)) {
      setNotice("");
      setError(t("videoReRender.workspaceOutsideOutput"));
      return;
    }
    const resultBridge = getDesktopBridge()?.rerenderResult;
    const startedAt = Date.now();
    setRunning(true);
    setIsPrevious(Boolean(checkedResult));
    setError("");
    setNotice("");
    const refreshPrevious = async () => {
      if (!checkedResult || !resultBridge) return;
      const stillValid = await resultBridge
        .resolve(
          checkedResult.appId,
          checkedResult.workspaceDir,
          checkedResult.path,
          0,
          {
            expectedFingerprint: checkedResult.fingerprint,
          },
        )
        .catch(() => null);
      setCheckedResult(stillValid ? { ...checkedResult, ...stillValid } : null);
    };
    try {
      const workspaceStatus = await resultBridge?.checkWorkspace?.(
        entry.id,
        workspace,
      );
      if (workspaceStatus === "planningOnly" && remakeAvailable) {
        const target = await shell?.reaVideoResult?.findRemakeWorkspace?.(
          entry.id,
          workspace,
        );
        if (target) setEditorTarget({ ...target, capsuleAppId: entry.id });
        else setError(t("videoBreakdown.localRemake.missingProject"));
        return;
      }
      if (workspaceStatus && workspaceStatus !== "ready") {
        setError(t(`videoReRender.workspace.${workspaceStatus}`));
        return;
      }
      reportRendererError(
        "error",
        new Error(
          `[video-re-render] run start entry=${entry.id} workspace=${workspace}`,
        ),
      );
      const baseline = await resultBridge?.resolve(
        entry.id,
        workspace,
        undefined,
        0,
        { baselineOnly: true },
      );
      const result = await reassembleWorkspace(entry, workspace);
      if (!result) {
        reportRendererError(
          "error",
          new Error(
            `[video-re-render] reassemble returned no result entry=${entry.id}`,
          ),
        );
        await refreshPrevious();
        setError(t("videoReRender.notSupported"));
        return;
      }
      if (!result.ok) {
        reportRendererError(
          "error",
          new Error(
            `[video-re-render] reassemble failed entry=${entry.id} message=${
              result.message ?? ""
            }`,
          ),
        );
        await refreshPrevious();
        setError(result.message || t("videoReRender.failed"));
        return;
      }
      // The studio's own verdict decides whether the render happened. The
      // bridge only reports the transport, and the studio reports a failed
      // render with `ok: false` inside a successful call — reading the
      // transport flag alone made a failed render look like a finished one.
      const outcome = unwrapCapsuleCinemaResult(result);
      if (!outcome) {
        await refreshPrevious();
        setError(t("videoReRender.notSupported"));
        return;
      }
      if (!outcome.ok) {
        await refreshPrevious();
        setError(outcome.error || t("videoReRender.failed"));
        return;
      }
      rememberWorkspace(workspaceDir);
      if (!resultBridge) {
        setNotice(t("videoReRender.previewUnavailable"));
        return;
      }
      const outputPath = outputPathFrom(result);
      const checked = await resultBridge.resolve(
        entry.id,
        workspace,
        outputPath,
        startedAt,
        { baselineFingerprint: baseline?.fingerprint },
      );
      if (!checked) {
        await refreshPrevious();
        setNotice(t("videoReRender.outputMissing"));
        return;
      }
      const next: RenderResult = {
        appId: entry.id,
        workspaceDir: workspace,
        path: checked.path,
        filename: checked.filename,
        completedAt: Date.now(),
        fingerprint: checked.fingerprint,
      };
      storageSet(resultKey, JSON.stringify(next));
      setSavedResult(next);
      setCheckedResult({ ...next, ...checked });
      setIsPrevious(false);
      message.success(t("videoReRender.succeeded"));
    } catch (err) {
      reportRendererError("error", err);
      await refreshPrevious();
      setError(err instanceof Error ? err.message : t("videoReRender.failed"));
    } finally {
      setRunning(false);
    }
  }, [
    checkedResult,
    entry,
    remakeAvailable,
    resultKey,
    running,
    shell,
    t,
    workspaceDir,
    workspaceKey,
  ]);

  const handlePickFolder = useCallback(async () => {
    if (!shell) {
      message.error(t("externalApps.notSupported"));
      return;
    }
    try {
      const picked = await shell.openDirectoryPicker();
      reportRendererError(
        "error",
        new Error(`[video-re-render] folder picked=${picked ?? "<cancelled>"}`),
      );
      if (picked) selectWorkspace(picked);
    } catch (err) {
      reportRendererError("error", err);
      message.error(t("videoReRender.failed"));
    }
  }, [selectWorkspace, shell, t]);

  const doResultAction = async (action: "play" | "reveal") => {
    if (!checkedResult || !shell?.rerenderResult) return;
    try {
      await shell.rerenderResult.open(
        checkedResult.appId,
        checkedResult.workspaceDir,
        checkedResult.path,
        action,
      );
    } catch {
      setError(t("videoReRender.fileActionFailed"));
    }
  };
  const playInline = async () => {
    const video = videoRef.current;
    if (!video) return;
    try {
      await video.play();
    } catch {
      await doResultAction("play");
    }
  };

  if (open && editorTarget) {
    return <LocalRemakeEditor request={requestLocalRemake} onClose={onClose} />;
  }
  if (open && capsuleEditOpen && entry && workspace) {
    return (
      <CapsuleEditDialog
        appId={entry.id}
        workspaceDir={workspace}
        initialDraft={agentDraft ?? undefined}
        onClose={() => {
          setCapsuleEditOpen(false);
          setAgentDraft(null);
        }}
      />
    );
  }

  return (
    <Modal
      open={open}
      onCancel={running ? undefined : onClose}
      maskClosable={!running}
      title={t("videoReRender.title")}
      footer={
        <Space>
          <Button onClick={onClose} disabled={running}>
            {t("videoReRender.cancel")}
          </Button>
          <Button
            type="primary"
            onClick={() => void run()}
            loading={running}
            disabled={!entry || !workspaceDir || resolving}
          >
            {isRemake
              ? t("videoBreakdown.localRemake.title")
              : checkedResult
              ? t("videoReRender.again")
              : t("videoReRender.start")}
          </Button>
        </Space>
      }
    >
      <Space direction="vertical" size={12} style={{ width: "100%" }}>
        {!shellAvailable && (
          <Alert
            type="warning"
            showIcon
            message={t("videoReRender.desktopOnly")}
          />
        )}
        {shellAvailable && !entry && !resolving && (
          <>
            <Alert
              type="info"
              showIcon
              message={t("videoReRender.appMissing")}
              description={t("videoReRender.appMissingHint")}
            />
            <ManagedComponentInstall
              componentId="capsule-cinema"
              title={t("videoReRender.studioName")}
              onInstalled={reloadEntry}
            />
            <ExternalAppPresets onConfigured={reloadEntry} />
          </>
        )}
        {checkedResult && (
          <section
            aria-label={t("videoReRender.completed")}
            style={{
              border: "1px solid var(--fn-border-color, #e5e7eb)",
              borderRadius: 8,
              padding: 12,
            }}
          >
            <Typography.Title level={5} style={{ marginTop: 0 }}>
              {isPrevious
                ? t("videoReRender.previousResult")
                : t("videoReRender.completed")}
            </Typography.Title>
            <video
              ref={videoRef}
              controls
              preload="metadata"
              src={checkedResult.playbackUrl}
              style={{
                width: "100%",
                maxHeight: "32vh",
                background: "#111",
                borderRadius: 6,
              }}
            />
            <div style={{ marginTop: 8 }}>{checkedResult.filename}</div>
            <Typography.Text type="secondary">
              {new Date(checkedResult.completedAt).toLocaleString()}
            </Typography.Text>
            <Space style={{ marginTop: 8 }}>
              <Button type="primary" onClick={() => void playInline()}>
                {t("videoReRender.play")}
              </Button>
              <Button onClick={() => void doResultAction("reveal")}>
                {t("videoReRender.showInFolder")}
              </Button>
            </Space>
          </section>
        )}
        <div>
          <div style={{ marginBottom: 6, fontSize: 13 }}>
            {t("videoReRender.workspaceLabel")}
          </div>
          {workspaces.length > 0 ? (
            <Select
              value={workspaceDir || undefined}
              onChange={(value) => selectWorkspace(value)}
              placeholder={t("videoReRender.workspacePlaceholder")}
              disabled={running}
              style={{ width: "100%" }}
              options={workspaceOptions}
              optionFilterProp="label"
              showSearch
              allowClear={false}
              notFoundContent={t("videoReRender.workspaceEmpty")}
            />
          ) : (
            <Input
              value={workspaceDir}
              onChange={(e) => setWorkspaceDir(e.target.value)}
              onBlur={(e) => selectWorkspace(e.target.value)}
              placeholder={t("videoReRender.workspacePlaceholder")}
              disabled={running}
              addonAfter={
                <Tooltip title={t("videoReRender.pickFolder")}>
                  <Button
                    type="text"
                    size="small"
                    aria-label={t("videoReRender.pickFolder")}
                    icon={<FolderOpen size={14} />}
                    onClick={() => void handlePickFolder()}
                    disabled={running}
                  />
                </Tooltip>
              }
            />
          )}
          {workspaces.length > 0 && (
            <div style={{ marginTop: 6 }}>
              <Button
                type="link"
                size="small"
                onClick={() => void handlePickFolder()}
                disabled={running}
                style={{ padding: 0 }}
              >
                {t("videoReRender.workspaceManual")}
              </Button>
            </div>
          )}
        </div>
        {entry && workspaceDir && shell?.externalApps?.capsuleEdit && (
          <>
            <Button
              onClick={() => {
                setAgentDraft(null);
                setCapsuleEditOpen(true);
              }}
              disabled={running || resolving}
            >
              {t("capsuleEdit.open")}
            </Button>
            {shell.externalApps.capsuleAgentPlan && (
              <CapsuleAgentPanel
                appId={entry.id}
                workspaceDir={workspace}
                shots={shots.map(
                  (item): CapsuleAgentShot => ({
                    id: String(item.id),
                    start_ms: 0,
                    end_ms: 0,
                    label: item.label,
                  }),
                )}
                selectedShotId={agentShotId}
                onSelectShot={setAgentShotId}
                onAdopt={(draft) => {
                  setAgentDraft(draft);
                  setCapsuleEditOpen(true);
                }}
                disabled={running || resolving}
              />
            )}
          </>
        )}
        {shots.length > 0 && (
          <div
            style={{
              border: "1px solid var(--fn-border-color, #e5e7eb)",
              borderRadius: 8,
              padding: 12,
            }}
          >
            <Typography.Text strong>
              {t("videoReRender.repairTitle")}
            </Typography.Text>
            <Typography.Paragraph
              type="secondary"
              style={{ margin: "4px 0 10px", fontSize: 12 }}
            >
              {t("videoReRender.repairHint")}
            </Typography.Paragraph>
            <Space direction="vertical" style={{ width: "100%" }}>
              <Select
                value={shotId ?? undefined}
                onChange={(value) => setShotId(value)}
                disabled={running || repairing}
                style={{ width: "100%" }}
                options={shots.map((shot) => ({
                  value: shot.id,
                  label: shot.label
                    ? `${shot.id}. ${shot.label}`
                    : `${t("videoReRender.repairShot")} ${shot.id}`,
                }))}
              />
              <Input
                value={shotImagePrompt}
                onChange={(e) => setShotImagePrompt(e.target.value)}
                placeholder={t("videoReRender.repairImagePrompt")}
                disabled={running || repairing}
              />
              <Input
                value={shotVideoPrompt}
                onChange={(e) => setShotVideoPrompt(e.target.value)}
                placeholder={t("videoReRender.repairVideoPrompt")}
                disabled={running || repairing}
              />
              <Checkbox
                checked={skipImage}
                onChange={(e) => setSkipImage(e.target.checked)}
                disabled={running || repairing}
              >
                {t("videoReRender.repairSkipImage")}
              </Checkbox>
              <Popconfirm
                title={t("videoReRender.repairConfirm")}
                description={t("videoReRender.repairConfirmHint")}
                okText={t("videoReRender.repairConfirmOk")}
                cancelText={t("videoReRender.cancel")}
                onConfirm={() => void repair()}
                disabled={running || repairing}
              >
                <Button
                  loading={repairing}
                  disabled={running || repairing || shotId === null}
                >
                  {t("videoReRender.repairAction")}
                </Button>
              </Popconfirm>
            </Space>
          </div>
        )}
        {entry && (
          <Alert
            type="info"
            showIcon
            message={t("videoReRender.studioFound", {
              name: entry.name,
              path: entry.path,
            })}
          />
        )}
        {running && (
          <Alert
            type="info"
            showIcon
            role="status"
            aria-live="polite"
            message={t("videoReRender.running")}
          />
        )}
        {!checkedResult && savedResult && !resolving && (
          <Alert
            type="warning"
            showIcon
            message={t("videoReRender.previousUnavailable")}
          />
        )}
        {notice && <Alert type="warning" showIcon message={notice} />}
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
          <RefreshCw
            size={12}
            style={{ verticalAlign: "-2px", marginRight: 4 }}
            aria-hidden
          />
          {t(isRemake ? "videoReRender.remakeHint" : "videoReRender.hint")}
        </div>
      </Space>
    </Modal>
  );
}
