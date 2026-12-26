import { useCallback, useEffect, useState } from "react";
import {
  Alert,
  Button,
  Checkbox,
  Collapse,
  Input,
  Modal,
  Popconfirm,
  Progress,
  Select,
  Space,
  Typography,
} from "antd";
import { FolderOpen, ScanLine } from "lucide-react";
import { useTranslation } from "react-i18next";

import { useCurrentUser } from "../hooks/useCurrentUser";
import {
  cancelReaVideoJob,
  getReaVideoCapabilities,
  getReaVideoJob,
  installReaVideoExtrasWithUpgrade,
  isShellErrorCode,
  listReaVideoJobs,
  loadReaVideoEntryState,
  probeReaVideo,
  REA_VIDEO_EXPECTED_VERSION,
  refreshReaVideoCapabilities,
  startReaVideoBreakdown,
  upgradeReaVideoComponent,
  type ReaVideoCapabilities,
  type ReaVideoEntry,
  type ReaVideoEntryState,
  type ReaVideoExtrasInstallOutcome,
  type ReaVideoJob,
  type ReaVideoJobListEntry,
  type ReaVideoStage,
} from "../api/reaVideo";
import { message } from "../utils/antdMessage";
import {
  getDesktopBridge,
  type CapsuleBillingAck,
  type CapsuleSceneInfo,
  type LocalRemakeEditorAction,
} from "../utils/desktopBridge";
import { handoffBreakdown, pickBreakdownHandoff } from "../api/capHandoff";
import type { StoryboardExportProduct } from "../api/reaVideo";
import { removeExternalApp } from "../api/externalApps";
import {
  breakdownOutputDir,
  getOutputDirectory,
  validateOutputDirectory,
} from "../api/outputDirectory";
import styles from "./VideoBreakdownModal.module.less";
import ExternalAppPresets from "./ExternalAppPresets";
import ManagedComponentInstall from "./ManagedComponentInstall";
import LocalRemakeEditor from "./LocalRemakeEditor";
import OutputDirectorySetting from "./OutputDirectorySetting";
import VideoBreakdownResult from "./VideoBreakdownResult";
import VideoProductPicker from "./VideoProductPicker";
import CapsuleStoryboardPanel from "./CapsuleStoryboardPanel";
import CapsuleSceneTryPanel from "./CapsuleSceneTryPanel";

const POLL_INTERVAL_MS = 5_000;
const POLL_DEADLINE_MS = 30 * 60_000;
const VIDEO_KEY = "octop:rea-video:last-video";
const JOB_KEY = "octop:rea-video:last-job";

/**
 * Where a handed-over workspace is left for the re-render dialog.
 *
 * The two dialogs are siblings, so the workspace is passed through storage
 * rather than through props: whichever entry opened the breakdown, the
 * re-render dialog finds the workspace the same way.
 */
const HANDOFF_WORKSPACE_KEY = "octop:capsule-cinema:handoff-workspace";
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

/** Startup flags exposed in the advanced section, forwarded as `extra_args`. */
type ExtraFlag = "noOcr" | "noPackaging" | "noStems" | "noAsr";

const EXTRA_FLAGS: ReadonlyArray<{ key: ExtraFlag; arg: string }> = [
  { key: "noOcr", arg: "--no-ocr" },
  { key: "noPackaging", arg: "--no-packaging" },
  { key: "noStems", arg: "--no-stems" },
  { key: "noAsr", arg: "--no-asr" },
];

const OCR_LANGS = ["zh", "en", "ja", "ko"] as const;

/** Turn the advanced-section state into `decompose` flags. */
export function buildExtraArgs(options: {
  flags: Record<ExtraFlag, boolean>;
  ocrLang: string;
  vlm: boolean;
}): string[] {
  const args: string[] = [];
  for (const flag of EXTRA_FLAGS) {
    if (options.flags[flag.key]) args.push(flag.arg);
  }
  if (options.ocrLang) args.push("--ocr-lang", options.ocrLang);
  // `--vlm` is also sent as the dedicated payload field; keep the flag only
  // when the option is on, never send `--no-vlm` behind the user's back.
  if (options.vlm) args.push("--vlm");
  return args;
}

/** Format the probed duration as "15.1 s" (or "1:02"). */
function formatSeconds(seconds: number): string {
  if (!Number.isFinite(seconds) || seconds <= 0) return "—";
  if (seconds < 60) return `${seconds.toFixed(1)} s`;
  return `${Math.floor(seconds / 60)}:${String(
    Math.round(seconds % 60),
  ).padStart(2, "0")}`;
}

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
  const [remakeBusy, setRemakeBusy] = useState(false);
  const [editingRemake, setEditingRemake] = useState(false);
  const [remakeProject, setRemakeProject] = useState<{
    jobId: string;
    directory: string;
  } | null>(null);
  const [now, setNow] = useState(Date.now());
  const [report, setReport] = useState<{
    path: string;
    filename: string;
  } | null>(null);
  const [retry, setRetry] = useState(0);
  const [probeState, setProbeState] = useState<
    | { kind: "idle" }
    | { kind: "checking" }
    | { kind: "ok"; text: string }
    | { kind: "error"; text: string }
  >({ kind: "idle" });
  const [capabilities, setCapabilities] = useState<ReaVideoCapabilities | null>(
    null,
  );
  const [capabilitiesChecked, setCapabilitiesChecked] = useState(false);
  const [rechecking, setRechecking] = useState(false);
  const [installing, setInstalling] = useState(false);
  const [installOutcome, setInstallOutcome] =
    useState<ReaVideoExtrasInstallOutcome | null>(null);
  /**
   * Which copy of rea-video serves the calls, and what to offer about it.
   *
   * This is the state the entry points hang off, instead of the previous
   * "did the last install fail with a stale-component error". That flag only
   * became true *after* a failed install, so a user whose manual entry won
   * never triggered an install and never saw an upgrade button at all.
   */
  const [entryState, setEntryState] = useState<ReaVideoEntryState | null>(null);
  const [removingLegacy, setRemovingLegacy] = useState(false);
  /** True while the managed component is being re-downloaded. */
  const [upgradingComponent, setUpgradingComponent] = useState(false);
  const [cancelling, setCancelling] = useState(false);
  const [handoffRunning, setHandoffRunning] = useState(false);
  const [handoffError, setHandoffError] = useState("");
  /**
   * The product a commerce remake is built around. It travels into the locked
   * storyboard so the studio binds the product to every shot.
   */
  const [product, setProduct] = useState<StoryboardExportProduct | null>(null);
  const [handoffDone, setHandoffDone] = useState("");
  /**
   * Which artifact the handoff left behind: the executable remake project
   * or the studio's shot list. A remake project carries no storyboard, so
   * the studio's shot panel belongs to the other one only.
   */
  const [handoffKind, setHandoffKind] = useState<"remake" | "studio" | "">("");
  /** The external app that served the studio, needed to read it back. */
  const [handoffAppId, setHandoffAppId] = useState("");
  /** The shot the user asked to try on its own. */
  const [tryingScene, setTryingScene] = useState<CapsuleSceneInfo | null>(null);
  const [flags, setFlags] = useState<Record<ExtraFlag, boolean>>({
    noOcr: false,
    noPackaging: false,
    noStems: false,
    noAsr: false,
  });
  const [ocrLang, setOcrLang] = useState("");
  /**
   * Whether the breakdown asks rea-video to judge the shots with a model.
   *
   * The default follows the machine: when a vision-capable model is
   * configured, the breakdown uses it. A per-shot call is what tells the
   * user whether a shot was filmed, generated, or composited, so leaving it
   * off by default meant the breakdown silently answered the question
   * without the model that answers it properly.
   */
  const [useVlm, setUseVlm] = useState(false);
  /** True once the user has chosen for themselves, overriding the default. */
  const [vlmChosen, setVlmChosen] = useState(false);
  const [history, setHistory] = useState<ReaVideoJobListEntry[]>([]);
  const [historyLoading, setHistoryLoading] = useState(false);
  const [historyOpen, setHistoryOpen] = useState(false);
  const [switchingJobId, setSwitchingJobId] = useState("");
  /** The directory the breakdown writes into, as the user configured it. */
  const [outputRoot, setOutputRoot] = useState("");
  /** Why the output directory cannot be used, when it cannot. */
  const [outputRootError, setOutputRootError] = useState("");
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
  // A manual rea-video entry wins over the managed component whenever it
  // validates (the shell's resolveExternalAppEntry says so), so it can
  // silently serve an old copy — and the dialog could not even offer a way
  // out of it. The resolution below answers three questions at once: which
  // copy serves the calls, which copy the shell has ready behind it, and
  // which buttons therefore make sense (A1 / A2 / A3 / A4).
  const applyEntryResolution = useCallback((resolution: ReaVideoEntryState) => {
    setEntry(resolution.entry);
    setEntryState(resolution);
  }, []);
  const reloadEntry = useCallback(async () => {
    const resolution = await loadReaVideoEntryState();
    applyEntryResolution(resolution);
    return resolution.entry;
  }, [applyEntryResolution]);
  /**
   * Refresh the MCP session as well as the probe. The shell injects the
   * server's vision model into rea-video only when it starts the session, so
   * asking a cached session again after configuring new-api would keep
   * reporting "no multimodal model" forever.
   */
  const recheckCapabilities = useCallback(
    async (target: ReaVideoEntry | null = entry) => {
      if (!target) return;
      setRechecking(true);
      try {
        setCapabilities(await refreshReaVideoCapabilities(target));
        setCapabilitiesChecked(true);
      } catch {
        // keep the last report and let the status line show it is stale
      } finally {
        setRechecking(false);
      }
    },
    [entry],
  );
  /**
   * Install the missing extras on the copy that is actually serving.
   *
   * When that copy predates `install_extras`, the helper upgrades the managed
   * component and retries once, so the button does what it says instead of
   * answering "upgrade and retry" forever (B1). After an upgrade the entry
   * itself changed — id and revision both — so the entry is re-resolved before
   * the capability probe; probing the old entry object would read the
   * session that was just closed against the component that was just replaced.
   */
  const installExtras = useCallback(async () => {
    if (!entry || installing) return;
    const missing = [
      ...(!capabilities?.ocr ? ["ocr"] : []),
      ...(!capabilities?.asr ? ["asr"] : []),
    ];
    if (!missing.length) return;
    setInstalling(true);
    setInstallOutcome(null);
    try {
      const result = await installReaVideoExtrasWithUpgrade(
        entry,
        missing.join(","),
      );
      const fresh = result.upgraded ? await reloadEntry() : entry;
      if (!result.ok) {
        setInstallOutcome(result);
        // A failed install can still have moved the component: the upgrade
        // that runs first may have landed. Resolve again so the panel stops
        // describing a component that is no longer on disk, then probe the
        // copy that is there now — a failed install on an upgraded component
        // should report what the *new* component can do.
        const resolved = fresh ?? (await reloadEntry());
        if (resolved) await recheckCapabilities(resolved);
        return;
      }
      message.success(t("videoBreakdown.env.installDone"));
      const next = fresh ?? (await reloadEntry());
      if (next) await recheckCapabilities(next);
    } finally {
      setInstalling(false);
    }
  }, [
    capabilities?.asr,
    capabilities?.ocr,
    entry,
    installing,
    recheckCapabilities,
    reloadEntry,
    t,
  ]);

  /**
   * Re-download the managed component, on its own.
   *
   * Same two steps as the auto-recovery inside {@link installExtras}: fetch the
   * revision the build expects, then drop the live session so the next probe
   * reads the new code rather than the process still running the old one (B3).
   */
  const upgradeComponent = useCallback(async () => {
    if (upgradingComponent) return;
    setUpgradingComponent(true);
    try {
      const state = await upgradeReaVideoComponent();
      if (state.state !== "ready") {
        message.error(state.message || t("videoBreakdown.env.upgradeFailed"));
        return;
      }
      message.success(t("videoBreakdown.env.upgradeDone"));
      setInstallOutcome(null);
      const found = await reloadEntry();
      // The whole point of the upgrade: the next probe must read the new
      // component. Without the session reset it would answer from the old one.
      await recheckCapabilities(found);
    } finally {
      setUpgradingComponent(false);
    }
  }, [recheckCapabilities, reloadEntry, t, upgradingComponent]);

  /**
   * Remove the manual entry so the managed component can serve the calls.
   *
   * Offered whenever a manual entry exists, not only when the managed
   * component is already ready: a user whose component is missing or out of
   * date was otherwise stuck with the manual copy that shadows it and had no
   * button to get rid of it (A4).
   */
  const manualEntry = entryState?.manual ?? null;
  const removeLegacy = useCallback(async () => {
    if (!manualEntry || removingLegacy) return;
    setRemovingLegacy(true);
    try {
      await removeExternalApp(manualEntry.id);
      message.success(t("videoBreakdown.env.legacyRemoved"));
      const found = await reloadEntry();
      setInstallOutcome(null);
      // Probe the newly resolved entry, not the removed one from this closure.
      await recheckCapabilities(found);
    } finally {
      setRemovingLegacy(false);
    }
  }, [manualEntry, recheckCapabilities, reloadEntry, removingLegacy, t]);

  /**
   * Load the breakdowns the tool still remembers.
   *
   * The tool keeps every job it ever ran, but the dialog only restores the
   * one that was started here — a breakdown run from the command line is
   * invisible otherwise, even though its result is on disk and perfectly
   * usable. This is what makes an old job selectable again.
   */
  const loadHistory = useCallback(async (target: ReaVideoEntry) => {
    setHistoryLoading(true);
    try {
      const jobs = await listReaVideoJobs(target);
      // The newest first: the list is read top-down, and the last run is the
      // one most likely to be wanted.
      setHistory(
        [...jobs].sort((a, b) => {
          const left = a.outDir ? 0 : 1;
          const right = b.outDir ? 0 : 1;
          return left - right;
        }),
      );
    } catch {
      setHistory([]);
    } finally {
      setHistoryLoading(false);
    }
  }, []);

  /**
   * Switch to another breakdown.
   *
   * The saved job is replaced wholesale so every part of the dialog — the
   * result panel, the remake button, the handoff — follows the selected
   * breakdown instead of mixing two of them.
   */
  const switchToJob = useCallback(
    async (target: ReaVideoEntry, listed: ReaVideoJobListEntry) => {
      setSwitchingJobId(listed.id);
      setError("");
      try {
        const full = await getReaVideoJob(target, listed.id);
        if (!full) {
          setError(t("videoBreakdown.history.unavailable", { id: listed.id }));
          return;
        }
        persist({
          entry: target,
          job: full,
          videoPath: listed.video ?? "",
          deadlineAt: Date.now() + POLL_DEADLINE_MS,
        });
        setReport(null);
        setEditingRemake(false);
        setRemakeProject(null);
        if (listed.video) storageSet(videoKey, listed.video);
        setVideoPath(listed.video ?? "");
        setHistoryOpen(false);
      } finally {
        setSwitchingJobId("");
      }
    },
    [persist, t],
  );

  useEffect(() => {
    if (!open) return;
    let cancelled = false;
    setResolving(true);
    setError("");
    setReport(null);
    setEditingRemake(false);
    setHistory([]);
    setHistoryOpen(false);
    setVideoPath(storageGet(videoKey));
    const restored = readJob(jobKey);
    persist(restored);
    setProbeState({ kind: "idle" });
    setCapabilities(null);
    setCapabilitiesChecked(false);
    // The output directory is read up front: the pre-flight check before a
    // job needs it, and the settings block shows the current value.
    void getOutputDirectory().then((settings) => {
      if (cancelled) return;
      setOutputRoot(settings.outputRoot);
    });
    void loadReaVideoEntryState()
      .then((resolved) => {
        if (cancelled) return;
        applyEntryResolution(resolved);
        const found = resolved.entry;
        setResolving(false);
        if (!found) return;
        // The history is loaded next to the entry, not on demand: an old
        // breakdown is what the user came for, and it must be visible
        // before they can choose it.
        void loadHistory(found);
        // The machine report explains an "empty" result (no transcript, no
        // VLM judgement) before the user reads it as a bug.
        void getReaVideoCapabilities(found)
          .then((caps) => {
            if (cancelled) return;
            setCapabilities(caps);
            setCapabilitiesChecked(true);
          })
          .catch(() => {
            if (!cancelled) setCapabilitiesChecked(true);
          });
      })
      .catch(() => {
        if (!cancelled) setResolving(false);
      });
    return () => {
      cancelled = true;
    };
  }, [open, jobKey, videoKey, persist, loadHistory, applyEntryResolution]);

  // The breakdown asks the model to judge the shots when one is
  // configured. The capability report says whether that is the case, and it
  // arrives after the first render, so the default is applied then — unless
  // the user already chose for themselves.
  useEffect(() => {
    if (vlmChosen) return;
    if (!capabilities) return;
    setUseVlm(capabilities.vlm);
  }, [capabilities, vlmChosen]);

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

  /**
   * Check a file with `probe_video`.
   *
   * A wrong path used to cost a full 80-second job that could never finish;
   * probing rejects it in a second. The tool resolves relative paths against
   * its own root, so the picker's absolute path is what gets sent.
   */
  const probe = useCallback(
    async (target: ReaVideoEntry, path: string) => {
      setProbeState({ kind: "checking" });
      try {
        const result = await probeReaVideo(target, path);
        if (!result) {
          setProbeState({ kind: "idle" });
          return;
        }
        // Branch on the error code: the message text is localized by the tool.
        //
        // The shell's own codes are upper-case and the tool's are lower-case,
        // and the difference matters: `NOT_FOUND` means the call never
        // reached the tool because the *application directory* is missing
        // ("目录不存在：D:\rea-video"), while the tool's `not_found` means the
        // *video file* is missing. Reporting the first as a broken video sent
        // the user looking for the wrong file.
        if (!result.ok) {
          const message =
            result.code && isShellErrorCode(result.code)
              ? t("videoBreakdown.probe.appUnavailable", {
                  message: result.error ?? "",
                })
              : result.code === "not_found"
              ? t("videoBreakdown.probe.notFound")
              : result.code === "unsupported"
              ? t("videoBreakdown.probe.unsupported")
              : t("videoBreakdown.probe.failed", {
                  message: result.error ?? "",
                });
          setProbeState({ kind: "error", text: message });
          return;
        }
        setProbeState({
          kind: "ok",
          text: t("videoBreakdown.probe.ok", {
            width: result.data?.width ?? "—",
            height: result.data?.height ?? "—",
            duration: formatSeconds(result.data?.duration ?? 0),
            fps: result.data?.fps ?? "—",
          }),
        });
      } catch (err) {
        setProbeState({
          kind: "error",
          text: t("videoBreakdown.probe.failed", {
            message: err instanceof Error ? err.message : "",
          }),
        });
      }
    },
    [t],
  );

  const start = useCallback(async () => {
    if (!entry || starting || !videoPath) return;
    setStarting(true);
    setError("");
    setReport(null);
    try {
      // The output directory is checked before the job starts: writing into a
      // directory that was removed or that cannot be written to fails after
      // the tool has already spawned, and the user is left with a job that
      // dies on its first write.
      const outDir = outputRoot.trim();
      if (outDir) {
        const validation = await validateOutputDirectory(outDir);
        if (!validation.ok) {
          setOutputRootError(validation.message);
          setError(t("videoBreakdown.outputDirInvalid", { path: outDir }));
          return;
        }
        setOutputRootError("");
      }
      const started = await startReaVideoBreakdown(entry, videoPath, {
        outDir: outDir ? breakdownOutputDir(outDir, videoPath) : undefined,
        vlm: useVlm,
        extraArgs: buildExtraArgs({ flags, ocrLang, vlm: useVlm }),
      });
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
  }, [
    entry,
    flags,
    ocrLang,
    outputRoot,
    persist,
    starting,
    t,
    useVlm,
    videoKey,
    videoPath,
  ]);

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
        if (entry) void probe(entry, picked);
        else setProbeState({ kind: "idle" });
      }
    } catch {
      setError(t("videoBreakdown.filePickFailed"));
    }
  }, [entry, probe, shell, t, videoKey]);

  const openResult = async (action: "report" | "folder", path?: string) => {
    if (!saved) return;
    if (!shell?.reaVideoResult) {
      setError(t("videoBreakdown.resultOpenFailed"));
      return;
    }
    try {
      // The shell re-checks that the folder and file belong to this job, so a
      // path from the renderer never becomes an arbitrary file open.
      const result = await shell.reaVideoResult.open(
        saved.entry.id,
        saved.job.id,
        saved.job.outDir,
        action === "report" ? path ?? report?.path : undefined,
        action,
      );
      if (!result) setError(t("videoBreakdown.resultMissing"));
      else if (action === "report" && typeof result === "object")
        setReport(result);
    } catch {
      setError(t("videoBreakdown.resultOpenFailed"));
    }
  };

  /**
   * The remake project of this breakdown, created on first use.
   *
   * It is the executable form of the breakdown: it carries the source
   * video, so the re-render dialog can open the local editor and render it
   * there without asking the studio for a paid clip. The status says why it
   * could not be made.
   */
  const ensureRemakeProject = useCallback(async (): Promise<{
    directory: string;
    status: string;
  }> => {
    const bridge = shell?.reaVideoResult;
    if (!saved || saved.job.status !== "completed" || !bridge?.remakeProject)
      return { directory: "", status: "failed" };
    const result = await bridge.remakeProject(
      saved.entry.id,
      saved.job.id,
      saved.job.outDir,
      "create",
      product,
    );
    if (result.status !== "ready")
      return { directory: "", status: result.status };
    setRemakeProject({ jobId: saved.job.id, directory: result.directory });
    return { directory: result.directory, status: "ready" };
  }, [product, saved, shell]);

  /**
   * Hand this breakdown over to the re-render dialog.
   *
   * The remake project is what that dialog can actually execute: it carries
   * the source video, so the dialog opens the local editor and renders it
   * there. The studio's own shot list is the fallback — it plans a new video
   * from the breakdown, but it carries no clips until they are generated,
   * so it can only be rendered after that.
   */
  const handoffToStudio = useCallback(async () => {
    if (handoffRunning) return;
    setHandoffRunning(true);
    setHandoffError("");
    try {
      const remake = await ensureRemakeProject();
      const studio = remake.directory
        ? null
        : await handoffBreakdown({
            verdict:
              saved?.job.summary?.trim() ||
              t("videoBreakdown.handoff.defaultRequirement"),
            breakdownDir: saved?.job.outDir ?? "",
            product: product ?? undefined,
          });
      if (studio && (!studio.ok || !studio.workspaceDir)) {
        setHandoffError(
          studio.error === "CAPSULE_NOT_CONFIGURED"
            ? t("videoBreakdown.handoff.studioMissing")
            : studio.error === "WORKSPACE_INCOMPLETE"
            ? t("videoBreakdown.handoff.incomplete")
            : studio.error || t("videoBreakdown.handoff.failed"),
        );
        return;
      }
      const handoff = pickBreakdownHandoff(
        remake.directory,
        studio?.workspaceDir ?? "",
      );
      if (!handoff) {
        setHandoffError(t("videoBreakdown.handoff.failed"));
        return;
      }
      // The re-render dialog reads this when it opens.
      storageSet(HANDOFF_WORKSPACE_KEY, handoff.workspaceDir);
      message.success(
        t(
          handoff.kind === "remake"
            ? "videoBreakdown.handoff.remakeOk"
            : "videoBreakdown.handoff.ok",
          { dir: handoff.workspaceDir },
        ),
      );
      setHandoffKind(handoff.kind);
      setHandoffDone(handoff.workspaceDir);
      // The studio's shot panel only fits the studio route: a remake project
      // carries no storyboard to read.
      setHandoffAppId(handoff.kind === "studio" ? studio?.appId ?? "" : "");
    } catch (err) {
      setHandoffError(
        err instanceof Error ? err.message : t("videoBreakdown.handoff.failed"),
      );
    } finally {
      setHandoffRunning(false);
    }
  }, [
    ensureRemakeProject,
    handoffRunning,
    saved?.job.summary,
    saved?.job.outDir,
    t,
  ]);

  const handleRemakeProject = async (action: "create" | "open") => {
    const bridge = shell?.reaVideoResult;
    if (
      !saved ||
      saved.job.status !== "completed" ||
      !bridge?.remakeProject ||
      remakeBusy
    )
      return;
    setRemakeBusy(true);
    setError("");
    try {
      if (action === "create") {
        const made = await ensureRemakeProject();
        if (!made.directory) {
          setError(t(`videoBreakdown.remake.${made.status}`));
          return;
        }
        if (bridge.localRemake) setEditingRemake(true);
        return;
      }
      const result = await bridge.remakeProject(
        saved.entry.id,
        saved.job.id,
        saved.job.outDir,
        action,
      );
      if (result.status === "ready") {
        setRemakeProject({ jobId: saved.job.id, directory: result.directory });
      } else {
        setError(t(`videoBreakdown.remake.${result.status}`));
      }
    } catch {
      setError(t("videoBreakdown.remake.failed"));
    } finally {
      setRemakeBusy(false);
    }
  };

  const requestLocalRemake = useCallback(
    async (request: LocalRemakeEditorAction, billing?: CapsuleBillingAck) => {
      const bridge = shell?.reaVideoResult;
      if (!saved || !bridge?.localRemake)
        return { status: "missingProject" } as const;
      return billing
        ? bridge.localRemake(
            saved.entry.id,
            saved.job.id,
            saved.job.outDir,
            request,
            undefined,
            billing,
          )
        : bridge.localRemake(
            saved.entry.id,
            saved.job.id,
            saved.job.outDir,
            request,
          );
    },
    [saved, shell],
  );

  const cancelJob = useCallback(async () => {
    if (!saved || cancelling) return;
    setCancelling(true);
    try {
      const result = await cancelReaVideoJob(saved.entry, saved.job.id);
      if (!result?.ok) {
        setError(t("videoBreakdown.cancelJob.failed"));
        return;
      }
      // The tool stops the child process; the files it already wrote stay, so
      // the message says so instead of promising a clean rollback.
      message.success(t("videoBreakdown.cancelJob.ok"));
      const next: ReaVideoJob = {
        ...saved.job,
        status: "cancelled",
        stage: "failed",
        progress: saved.job.progress,
      };
      persist({ ...saved, job: next });
    } catch {
      setError(t("videoBreakdown.cancelJob.failed"));
    } finally {
      setCancelling(false);
    }
  }, [cancelling, persist, saved, t]);

  const running = job?.status === "running";
  const completed = job?.status === "completed";
  const cancelled = job?.status === "cancelled";
  // The verdict is read by VideoBreakdownResult; `job.summary` is only the log
  // tail and is kept as the degraded text when the verdict file is missing.
  const finished = completed || cancelled;
  const elapsed =
    job && saved
      ? formatElapsed(
          now - (job.startedAt ?? saved.deadlineAt - POLL_DEADLINE_MS),
        )
      : "";
  const stageText = job ? t(`videoBreakdown.${STAGE_LABEL[job.stage]}`) : "";
  const percent = job?.status === "completed" ? 100 : job?.progress;
  const summary = job?.summary?.trim();
  const currentRemake = remakeProject?.jobId === job?.id ? remakeProject : null;

  return (
    <Modal
      open={open}
      onCancel={onClose}
      maskClosable
      width="100vw"
      rootClassName={styles.fullscreen}
      title={t("videoBreakdown.title")}
      footer={finished ? null : undefined}
      okText={t("videoBreakdown.start")}
      cancelText={t("videoBreakdown.cancel")}
      confirmLoading={starting}
      onOk={() => void start()}
      okButtonProps={{ disabled: !entry || !videoPath || running || resolving }}
    >
      <Space direction="vertical" size={12} style={{ width: "100%" }}>
        {handoffDone && (
          <>
            <Alert
              type="success"
              showIcon
              message={t("videoBreakdown.handoff.done", { dir: handoffDone })}
              description={t(
                handoffKind === "remake"
                  ? "videoBreakdown.handoff.remakeDoneHint"
                  : "videoBreakdown.handoff.doneHint",
              )}
            />
            {handoffKind === "studio" && handoffAppId && (
              <CapsuleStoryboardPanel
                appId={handoffAppId}
                workspaceDir={handoffDone}
                onTryScene={(scene) => setTryingScene(scene)}
              />
            )}
            {handoffKind === "studio" &&
              handoffAppId &&
              handoffDone &&
              tryingScene && (
                <CapsuleSceneTryPanel
                  appId={handoffAppId}
                  workspaceDir={handoffDone}
                  scene={tryingScene}
                  onClose={() => setTryingScene(null)}
                />
              )}
          </>
        )}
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
            <ManagedComponentInstall
              componentId="rea-video"
              title={t("videoBreakdown.toolName")}
              onInstalled={reloadEntry}
            />
            <ExternalAppPresets onConfigured={reloadEntry} />
          </>
        )}

        {entry && historyLoading && (
          <Typography.Text type="secondary" style={{ fontSize: 12 }}>
            {t("videoBreakdown.history.loading")}
          </Typography.Text>
        )}

        {entry && history.length > 0 && (
          <Collapse
            ghost
            size="small"
            activeKey={historyOpen ? ["history"] : []}
            onChange={(keys) => setHistoryOpen(keys.includes("history"))}
            items={[
              {
                key: "history",
                label: t("videoBreakdown.history.title", {
                  count: history.length,
                }),
                children: (
                  <Space
                    direction="vertical"
                    size={4}
                    style={{ width: "100%" }}
                  >
                    {history.map((item) => {
                      const current = item.id === job?.id;
                      return (
                        <Button
                          key={item.id}
                          type="link"
                          block
                          disabled={current || Boolean(switchingJobId)}
                          loading={switchingJobId === item.id}
                          onClick={() => void switchToJob(entry, item)}
                          style={{
                            height: "auto",
                            padding: "4px 8px",
                            textAlign: "left",
                            whiteSpace: "normal",
                          }}
                        >
                          <Typography.Text
                            strong={current}
                            style={{ fontSize: 13 }}
                          >
                            {item.video
                              ? item.video.split(/[\\/]/).pop()
                              : item.outDir.split(/[\\/]/).pop() || item.id}
                          </Typography.Text>
                          {current && (
                            <Typography.Text
                              type="secondary"
                              style={{ fontSize: 12 }}
                            >
                              {t("videoBreakdown.history.current")}
                            </Typography.Text>
                          )}
                        </Button>
                      );
                    })}
                  </Space>
                ),
              },
            ]}
          />
        )}

        {finished && saved ? (
          <>
            <Typography.Title level={4} style={{ margin: 0 }}>
              {cancelled
                ? t("videoBreakdown.cancelJob.statusCancelled")
                : t("videoBreakdown.resultTitle")}
            </Typography.Title>
            <Typography.Text strong>
              {saved.videoPath.split(/[\\/]/).pop()}
            </Typography.Text>
            {cancelled ? (
              <>
                {summary && (
                  <Typography.Paragraph
                    style={{ whiteSpace: "pre-wrap", marginBottom: 0 }}
                  >
                    {summary}
                  </Typography.Paragraph>
                )}
                <Space wrap>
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
                      setProbeState({ kind: "idle" });
                    }}
                  >
                    {t("videoBreakdown.anotherVideo")}
                  </Button>
                </Space>
              </>
            ) : (
              <>
                {saved.job.outDir && shell?.reaVideoResult?.remakeProject && (
                  <VideoProductPicker
                    value={product}
                    onChange={setProduct}
                    disabled={remakeBusy}
                  />
                )}
                {saved.job.outDir &&
                  shell?.reaVideoResult?.remakeProject &&
                  (currentRemake ? (
                    <Alert
                      type="success"
                      showIcon
                      message={t("videoBreakdown.remake.ready")}
                      description={
                        <Typography.Text copyable>
                          {currentRemake.directory}
                        </Typography.Text>
                      }
                      action={
                        <Space wrap>
                          {shell.reaVideoResult.localRemake && (
                            <Button
                              type="primary"
                              onClick={() => setEditingRemake(true)}
                            >
                              {t("videoBreakdown.localRemake.title")}
                            </Button>
                          )}
                          <Button
                            loading={remakeBusy}
                            onClick={() => void handleRemakeProject("open")}
                          >
                            {t("videoBreakdown.remake.open")}
                          </Button>
                        </Space>
                      }
                    />
                  ) : (
                    <Button
                      type="primary"
                      loading={remakeBusy}
                      onClick={() => void handleRemakeProject("create")}
                    >
                      {t("videoBreakdown.remake.create")}
                    </Button>
                  ))}
                {open && editingRemake && (
                  <LocalRemakeEditor
                    key={saved.job.id}
                    request={requestLocalRemake}
                    onClose={() => setEditingRemake(false)}
                    studioWorkspaceDir={currentRemake?.directory ?? ""}
                  />
                )}
                {summary && !job?.outDir && (
                  <Typography.Paragraph
                    style={{ whiteSpace: "pre-wrap", marginBottom: 0 }}
                  >
                    {summary}
                  </Typography.Paragraph>
                )}
                <VideoBreakdownResult
                  entry={saved.entry}
                  outDir={saved.job.outDir}
                  openReport={() => void openResult("report")}
                  openFolder={() => void openResult("folder")}
                  onOpenReportPath={(path) => void openResult("report", path)}
                  onHandoff={() => void handoffToStudio()}
                  handoffRunning={handoffRunning}
                  handoffError={handoffError}
                  onDismissHandoffError={() => setHandoffError("")}
                  onStartAnother={() => {
                    persist(null);
                    setVideoPath("");
                    setError("");
                    setReport(null);
                    setProbeState({ kind: "idle" });
                  }}
                />
              </>
            )}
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
            {probeState.kind === "checking" && (
              <Typography.Text type="secondary" style={{ fontSize: 12 }}>
                {t("videoBreakdown.probe.checking")}
              </Typography.Text>
            )}
            {probeState.kind === "ok" && (
              <Typography.Text type="secondary" style={{ fontSize: 12 }}>
                {probeState.text}
              </Typography.Text>
            )}
            {probeState.kind === "error" && (
              <Alert type="error" showIcon message={probeState.text} />
            )}
            {/* The output directory is refused here, before the job starts.
                The message lives outside the advanced section, so the user
                sees it without having to open anything. */}
            {outputRootError && (
              <Alert type="error" showIcon message={outputRootError} />
            )}
            {entry && (
              <Collapse
                size="small"
                items={[
                  {
                    key: "advanced",
                    label: t("videoBreakdown.advanced.title"),
                    children: (
                      <Space
                        direction="vertical"
                        size={8}
                        style={{ width: "100%" }}
                      >
                        <Typography.Text
                          type="secondary"
                          style={{ fontSize: 12 }}
                        >
                          {t("videoBreakdown.advanced.hint")}
                        </Typography.Text>
                        {/* The output directory is a user setting, so it
                            belongs next to the other options of this run. */}
                        <OutputDirectorySetting
                          onChanged={(root) => {
                            setOutputRoot(root);
                            setOutputRootError("");
                          }}
                        />
                        {EXTRA_FLAGS.map((flag) => (
                          <Checkbox
                            key={flag.key}
                            checked={flags[flag.key]}
                            onChange={(event) =>
                              setFlags((current) => ({
                                ...current,
                                [flag.key]: event.target.checked,
                              }))
                            }
                          >
                            {t(`videoBreakdown.advanced.${flag.key}`)}
                          </Checkbox>
                        ))}
                        <Space size={8} wrap>
                          <Typography.Text style={{ fontSize: 12 }}>
                            {t("videoBreakdown.advanced.ocrLang")}
                          </Typography.Text>
                          <Select
                            size="small"
                            allowClear
                            style={{ width: 120 }}
                            value={ocrLang || undefined}
                            onChange={(value) => setOcrLang(value ?? "")}
                            options={OCR_LANGS.map((lang) => ({
                              value: lang,
                              label: lang,
                            }))}
                          />
                        </Space>
                        <Checkbox
                          checked={useVlm}
                          onChange={(event) => {
                            setVlmChosen(true);
                            setUseVlm(event.target.checked);
                          }}
                        >
                          {t("videoBreakdown.advanced.vlm")}
                        </Checkbox>
                        {useVlm && (
                          <Typography.Text
                            type="warning"
                            style={{ fontSize: 12 }}
                          >
                            {capabilities?.vlmModel
                              ? t("videoBreakdown.advanced.vlmModel", {
                                  model: capabilities.vlmModel,
                                })
                              : t("videoBreakdown.advanced.vlmHint")}
                          </Typography.Text>
                        )}
                      </Space>
                    ),
                  },
                ]}
              />
            )}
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
                {running && (
                  <Popconfirm
                    title={t("videoBreakdown.cancelJob.confirm")}
                    okText={t("videoBreakdown.cancelJob.button")}
                    cancelText={t("videoBreakdown.cancel")}
                    onConfirm={() => void cancelJob()}
                  >
                    <Button size="small" danger loading={cancelling}>
                      {t("videoBreakdown.cancelJob.button")}
                    </Button>
                  </Popconfirm>
                )}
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
        {entry && shellAvailable && manualEntry && (
          <Alert
            type="warning"
            showIcon
            style={{ fontSize: 12 }}
            message={
              entryState?.shadowed
                ? t("videoBreakdown.env.shadowedHint")
                : t("videoBreakdown.env.manualInUseHint")
            }
            description={
              <Space direction="vertical" size={6} style={{ width: "100%" }}>
                <Typography.Text type="secondary" style={{ fontSize: 12 }}>
                  {t("videoBreakdown.env.inUseManual", {
                    path: manualEntry.path || manualEntry.name,
                  })}
                </Typography.Text>
                <Space size={8} wrap>
                  <Popconfirm
                    title={t("videoBreakdown.env.removeLegacyEntry")}
                    onConfirm={() => void removeLegacy()}
                  >
                    <Button size="small" loading={removingLegacy}>
                      {t("videoBreakdown.env.removeLegacyEntry")}
                    </Button>
                  </Popconfirm>
                  {entryState?.managed?.state === "ready" && (
                    <Button
                      size="small"
                      onClick={() => void reloadEntry()}
                      loading={resolving}
                    >
                      {t("videoBreakdown.env.switchToManaged")}
                    </Button>
                  )}
                </Space>
              </Space>
            }
          />
        )}
        {/*
          The managed component is installed but not at the locked revision, or
          there is none at all: its tool set is whatever that build has, which
          is why an install can report "the component is too old". Show the two
          revisions rather than only the verdict, and keep the upgrade here so
          the way out does not depend on a failed install.
        */}
        {entry &&
          shellAvailable &&
          !manualEntry &&
          !entryState?.managed?.developerOverride &&
          entryState?.upgradeAvailable && (
            <Alert
              type="warning"
              showIcon
              style={{ fontSize: 12 }}
              message={t("videoBreakdown.env.staleVersionTitle")}
              description={
                <Space direction="vertical" size={6} style={{ width: "100%" }}>
                  <Typography.Text type="secondary" style={{ fontSize: 12 }}>
                    {t("videoBreakdown.env.staleVersionHint", {
                      installed:
                        entryState.managedVersion ||
                        t("videoBreakdown.env.versionUnknown"),
                      expected:
                        entryState.expectedVersion ||
                        t("videoBreakdown.env.versionUnknown"),
                    })}
                  </Typography.Text>
                  <Space size={8} wrap>
                    <Button
                      size="small"
                      loading={upgradingComponent}
                      onClick={() => void upgradeComponent()}
                    >
                      {t("videoBreakdown.env.upgradeComponent")}
                    </Button>
                  </Space>
                </Space>
              }
            />
          )}
        {entry && shellAvailable && (
          <div style={{ fontSize: 12, color: "var(--fn-text-tertiary)" }}>
            <Typography.Text
              type="secondary"
              style={{ fontSize: 12, marginRight: 8 }}
            >
              {t("videoBreakdown.env.title")}
            </Typography.Text>
            {capabilities ? (
              <>
                <span>
                  {t("videoBreakdown.env.ocr")} {capabilities.ocr ? "✅" : "❌"}
                  {capabilities.ocr
                    ? ""
                    : ` (${t("videoBreakdown.env.notInstalled")})`}
                </span>
                <span style={{ margin: "0 8px" }}>·</span>
                <span>
                  {t("videoBreakdown.env.asr")} {capabilities.asr ? "✅" : "❌"}
                  {capabilities.asr
                    ? ""
                    : ` (${t("videoBreakdown.env.notInstalled")})`}
                </span>
                <span style={{ margin: "0 8px" }}>·</span>
                <span>
                  {t("videoBreakdown.env.vlm")} {capabilities.vlm ? "✅" : "❌"}
                  {capabilities.vlm
                    ? ""
                    : ` (${t("videoBreakdown.env.paused")})`}
                </span>
              </>
            ) : (
              <span>
                {capabilitiesChecked
                  ? t("videoBreakdown.env.unknown")
                  : t("videoBreakdown.probe.checking")}
              </span>
            )}
            <Button
              type="link"
              size="small"
              loading={rechecking}
              onClick={() => void recheckCapabilities()}
              style={{ fontSize: 12, padding: "0 4px", height: "auto" }}
            >
              {t("videoBreakdown.env.reload")}
            </Button>
            {/*
              Which copy is running, next to what it can do. Without this line
              "installed but still ❌" has no explanation: the user cannot tell
              a manual checkout from the shell-managed component, and both look
              the same in the capability row.
            */}
            {entry.source === "manual" ? (
              <div style={{ marginTop: 2 }}>
                {t("videoBreakdown.env.inUseManual", {
                  path: entry.path || entry.name,
                })}
              </div>
            ) : entry.developerOverride ? (
              // A source checkout reports "local checkout" instead of a
              // revision. Comparing it with the lock would only send the user
              // to re-download a component the checkout keeps shadowing.
              <div style={{ marginTop: 2 }}>
                {t("videoBreakdown.env.inUseDevCheckout", {
                  version:
                    entry.version || t("videoBreakdown.env.versionUnknown"),
                })}
              </div>
            ) : (
              <div style={{ marginTop: 2 }}>
                {entry.version
                  ? t("videoBreakdown.env.inUseManagedVersion", {
                      version: entry.version.slice(0, 7),
                    })
                  : t("videoBreakdown.env.inUseManaged")}
                {entryState?.managed &&
                  !entryState.managed.versionMatchesLock && (
                    <>
                      {" "}
                      {t("videoBreakdown.env.lockMismatch", {
                        expected: (
                          entryState?.expectedVersion ||
                          REA_VIDEO_EXPECTED_VERSION
                        ).slice(0, 7),
                      })}
                    </>
                  )}
              </div>
            )}
          </div>
        )}
        {entry && capabilities && (!capabilities.ocr || !capabilities.asr) && (
          <div style={{ fontSize: 12 }}>
            {!capabilities.ocr && (
              <div>
                <Typography.Text type="secondary" style={{ fontSize: 12 }}>
                  {t("videoBreakdown.env.ocrMissing")}
                </Typography.Text>
              </div>
            )}
            {!capabilities.asr && (
              <div>
                <Typography.Text type="secondary" style={{ fontSize: 12 }}>
                  {t("videoBreakdown.env.asrMissing")}
                </Typography.Text>
              </div>
            )}
            <div style={{ marginTop: 4 }}>
              <Space size={8} wrap>
                <Button
                  size="small"
                  loading={installing}
                  disabled={installing || rechecking || upgradingComponent}
                  onClick={() => void installExtras()}
                >
                  {t("videoBreakdown.env.installNow")}
                </Button>
                {entryState?.managed?.developerOverride && (
                  <div style={{ marginTop: 4 }}>
                    <Typography.Text type="secondary" style={{ fontSize: 12 }}>
                      {t("videoBreakdown.env.devCheckoutHint")}
                    </Typography.Text>
                  </div>
                )}
                {/*
                  The upgrade entry point is always here, not only after a
                  failed install. A manual entry that shadows the component, or
                  a component behind the version lock, both need it — and in
                  neither case does `installOutcome` ever become set, which is
                  what the old condition keyed off.
                */}
                {!entryState?.managed?.developerOverride && (
                  <Button
                    size="small"
                    loading={upgradingComponent}
                    disabled={
                      installing ||
                      rechecking ||
                      upgradingComponent ||
                      !shellAvailable
                    }
                    onClick={() => void upgradeComponent()}
                  >
                    {entryState?.upgradeAvailable
                      ? t("videoBreakdown.env.upgradeComponent")
                      : t("videoBreakdown.env.redownloadComponent")}
                  </Button>
                )}
                {manualEntry && (
                  <Popconfirm
                    title={t("videoBreakdown.env.removeLegacyEntry")}
                    onConfirm={() => void removeLegacy()}
                  >
                    <Button size="small" loading={removingLegacy}>
                      {t("videoBreakdown.env.removeLegacyEntry")}
                    </Button>
                  </Popconfirm>
                )}
              </Space>
              {entryState?.upgradeAvailable &&
                entryState.managed?.state === "ready" && (
                  <div style={{ marginTop: 4 }}>
                    <Typography.Text type="secondary" style={{ fontSize: 12 }}>
                      {t("videoBreakdown.env.upgradeHint")}
                    </Typography.Text>
                  </div>
                )}
            </div>
            {(installOutcome?.kind === "stale-component" ||
              installOutcome?.kind === "upgrade-failed") && (
              <div style={{ marginTop: 4 }}>
                <Typography.Text type="danger" style={{ fontSize: 12 }}>
                  {installOutcome.kind === "stale-component"
                    ? t("videoBreakdown.env.staleComponent")
                    : t("videoBreakdown.env.upgradeFailed")}
                </Typography.Text>
                <div>
                  {/*
                    Name the revision that answered. "The component is
                    outdated" without a number is unfalsifiable: the user
                    cannot tell a local install that never took from a version
                    lock that lags behind the component repository.
                  */}
                  <Typography.Text type="secondary" style={{ fontSize: 12 }}>
                    {installOutcome.kind === "stale-component"
                      ? t("videoBreakdown.env.staleComponentVersion", {
                          installed:
                            installOutcome.componentVersion ||
                            entryState?.managedVersion ||
                            t("videoBreakdown.env.versionUnknown"),
                          expected:
                            entryState?.expectedVersion ||
                            t("videoBreakdown.env.versionUnknown"),
                        })
                      : installOutcome.error ||
                        t("videoBreakdown.env.staleComponentHint")}
                  </Typography.Text>
                </div>
                <Space size={8} wrap style={{ marginTop: 4 }}>
                  <Button
                    size="small"
                    loading={upgradingComponent}
                    onClick={() => void upgradeComponent()}
                  >
                    {t("videoBreakdown.env.upgradeComponent")}
                  </Button>
                  {manualEntry && (
                    <Popconfirm
                      title={t("videoBreakdown.env.removeLegacyEntry")}
                      onConfirm={() => void removeLegacy()}
                    >
                      <Button size="small" loading={removingLegacy}>
                        {t("videoBreakdown.env.removeLegacyEntry")}
                      </Button>
                    </Popconfirm>
                  )}
                </Space>
              </div>
            )}
            {installOutcome?.kind === "failed" && (
              <div style={{ marginTop: 4 }}>
                <Typography.Text type="danger" style={{ fontSize: 12 }}>
                  {installOutcome.error ||
                    t("videoBreakdown.env.installFailed")}
                </Typography.Text>
                <div>
                  <Typography.Text type="secondary" style={{ fontSize: 12 }}>
                    {t("videoBreakdown.env.installHint")}
                  </Typography.Text>
                </div>
                <Typography.Paragraph
                  code
                  copyable
                  style={{ fontSize: 12, marginBottom: 0 }}
                >
                  {t("videoBreakdown.env.installCommand")}
                </Typography.Paragraph>
              </div>
            )}
          </div>
        )}
        {entry && capabilities && !capabilities.vlm && (
          <div style={{ fontSize: 12 }}>
            <Typography.Text type="secondary" style={{ fontSize: 12 }}>
              {t("videoBreakdown.env.vlmMissing")}
            </Typography.Text>
            <div>
              <Typography.Text type="secondary" style={{ fontSize: 12 }}>
                {t("videoBreakdown.env.vlmRefreshHint")}
              </Typography.Text>
            </div>
          </div>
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
