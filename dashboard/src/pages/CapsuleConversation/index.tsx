import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  Alert,
  Button,
  Card,
  Checkbox,
  Col,
  Empty,
  Input,
  Radio,
  Row,
  Select,
  Space,
  Spin,
  Tag,
  Typography,
} from "antd";
import { useTranslation } from "react-i18next";
import { isLocalLibraryAvailable, localLibrary } from "../../api/localLibrary";
import { getAuthToken } from "../../api/request";
import BillingQuoteConfirm from "../../components/BillingQuoteConfirm";
import BillingStatus from "../../components/BillingStatus";
import {
  getCapsuleCreateBridge,
  type BillingCallInfo,
  type CapsuleBillingAck,
  type CapsuleConversationAspectRatio,
  type CapsuleConversationDraft,
  type CapsuleCreateJob,
  type CapsuleCreateProject,
  type CapsuleCreateRequest,
  type CapsuleCreateSelection,
} from "../../utils/desktopBridge";
import {
  CREATE_MAIN_IMAGE_TYPES,
  MAX_CREATE_ASSETS,
  MAX_CREATE_TEXT_LENGTH,
  isValidCreateCredits,
  isValidCreateText,
  parseExportReply,
  parseListReply,
  parseProjectReply,
  parseQuoteReply,
  parseReadReply,
} from "../CapsuleCreate/validation";

const ERROR_KEYS: Record<string, string> = {
  AUTH_REQUIRED: "capsuleConversation.errorAuthRequired",
  AUTH_FAILED: "capsuleConversation.errorAuthRequired",
  INVALID_INPUT: "capsuleConversation.errorInvalidInput",
  INVALID_SELECTION: "capsuleConversation.errorInvalidSelection",
  ASSET_UNAVAILABLE: "capsuleConversation.errorAssetUnavailable",
  MAIN_IMAGE_UNAVAILABLE: "capsuleConversation.errorMainImageUnavailable",
  STALE_REVISION: "capsuleConversation.errorStaleRevision",
  SCENE_NOT_FOUND: "capsuleConversation.errorSceneNotFound",
  PRODUCT_NOT_FOUND: "capsuleConversation.errorProductNotFound",
  ASSET_NOT_FOUND: "capsuleConversation.errorAssetNotFound",
  ASSET_NOT_OWNED: "capsuleConversation.errorAssetNotOwned",
  ASSET_LIMIT_EXCEEDED: "capsuleConversation.errorAssetLimitExceeded",
  LIBRARY_UNAVAILABLE: "capsuleConversation.errorLibraryUnavailable",
  LOCAL_LIBRARY_UNAVAILABLE: "capsuleConversation.errorLibraryUnavailable",
  QUOTE_UNAVAILABLE: "capsuleConversation.errorQuoteUnavailable",
  APP_ACCESS_DENIED: "capsuleConversation.errorAppAccessDenied",
  APP_ACCESS_EXPIRED: "capsuleConversation.errorAppAccessExpired",
  CLIENT_UPGRADE_REQUIRED: "capsuleConversation.errorClientUpgradeRequired",
  CREDIT_INSUFFICIENT: "capsuleConversation.errorCreditInsufficient",
  APP_QUOTA_EXHAUSTED: "capsuleConversation.errorAppQuotaExhausted",
  BILLING_UNAVAILABLE: "capsuleConversation.errorBillingUnavailable",
  MODEL_CONFIG_UNAVAILABLE: "capsuleConversation.errorModelConfigUnavailable",
  MODEL_CONFIG_INVALID: "capsuleConversation.errorModelConfigUnavailable",
  REQUOTE_REQUIRED: "capsuleConversation.errorRequoteRequired",
  RECONCILE_REQUIRED: "capsuleConversation.errorReconcile",
  INVALID_PLAN: "capsuleConversation.errorInvalidPlan",
  CONFIRM_CURRENT_PLAN: "capsuleConversation.errorConfirmPlan",
  NO_MATCHING_PARENT: "capsuleConversation.errorNoParent",
  REPAIR_CAPABILITY_MISSING: "capsuleConversation.errorRepairUnsupported",
  TASK_BUDGET_UNAVAILABLE: "capsuleConversation.errorBudgetUnavailable",
  STUDIO_BUDGET_UNAVAILABLE: "capsuleConversation.errorBudgetUnavailable",
  STUDIO_CAPABILITY_MISSING: "capsuleConversation.errorStudioCapability",
  STUDIO_MEDIA_GATEWAY_MISSING: "capsuleConversation.errorMediaGateway",
  OUTPUT_UNAVAILABLE: "capsuleConversation.errorStudioCapability",
  PREFLIGHT_FAILED: "capsuleConversation.errorPreflight",
  BUSY: "capsuleConversation.errorBusy",
  PROJECT_NOT_FOUND: "capsuleConversation.errorProjectNotFound",
  NO_VIDEO: "capsuleConversation.errorNoVideo",
  EXPORT_CANCELLED: "capsuleConversation.exportCancelled",
  CREATION_UNAVAILABLE: "capsuleConversation.errorUnavailable",
  INTERNAL: "capsuleConversation.errorUnavailable",
};

const JOB_TAG_COLORS: Record<string, string> = {
  running: "processing",
  unknown: "warning",
  completed: "success",
  blocked: "error",
};

type TranscriptEntry = {
  id: number;
  role: "assistant" | "user";
  text: string;
  tone?: "error" | "warning" | "success";
};

type PendingQuote = {
  projectId: string;
  billing: BillingCallInfo;
  expiresAt: number;
  baseRevision: number;
  kind: "new" | "edit";
  text: string;
  sceneId?: string;
  mode?: CreationMode;
};

export interface CapsuleConversationProps {
  /** Stable account key; switching account clears this workbench state. */
  accountKey: string;
  /** Identifies the wizard project; changing it clears the session. */
  projectKey: string;
  /** Leave the conversation surface and return to the original wizard. */
  onExit: () => void;
  /** Explicit product picked in the original wizard; empty when none was chosen. */
  productId?: string;
  /** Explicit assets picked in the original wizard; 1..200 unique ids. */
  assetIds?: string[];
}

function lastProjectStorageKey(accountKey: string): string {
  return `octop.capsule-conversation.last-project.${accountKey || "anonymous"}`;
}

function detectAspectRatio(
  text: string,
): CapsuleConversationAspectRatio | null {
  const portrait = /9\s*[:：]\s*16|竖屏|竖版/i.exec(text);
  const landscape = /16\s*[:：]\s*9|横屏|横版/i.exec(text);
  if (portrait && landscape)
    return portrait.index <= landscape.index ? "9:16" : "16:9";
  if (portrait) return "9:16";
  if (landscape) return "16:9";
  return null;
}

function jobErrorKey(code: string | undefined): string {
  return (code && ERROR_KEYS[code]) || "capsuleConversation.errorGeneric";
}

const VIDEO_INTENT_RE =
  /(视频|短片|影片|动画|成片|分镜|镜头|video|storyboard|short film|\bclip\b|\bmp4\b)|(\d+)\s*(?:秒|seconds?|secs?|\bs\b)/i;
const IMAGE_INTENT_RE =
  /(?:生成|画|绘制|制作|做|出|来)\s*(?:一|几|两|三|四|\d+)?\s*[张幅个份]?[^。！？\n]{0,24}?(?:图片|图像|照片|插画|壁纸|海报|头像|表情包|贴纸|图标|logo)|文生图|生图|图片|图像|插画|壁纸|海报|头像|表情包|text[- ]to[- ]image|(?:generate|create|make|draw|design)\s+(?:an?\s+|some\s+)?(?:\w+\s+){0,3}(?:images?|pictures?|photos?|illustrations?|posters?|wallpapers?|logos?|stickers?)/i;

/** Auto-detect an image-only brief; explicit video keywords win. */
function detectImageIntent(text: string): boolean {
  if (VIDEO_INTENT_RE.test(text)) return false;
  return IMAGE_INTENT_RE.test(text);
}

type ModeChoice = "auto" | "video" | "image";
type CreationMode = "video" | "image";

function draftMode(
  draft: CapsuleConversationDraft | null | undefined,
): CreationMode {
  return draft?.mode === "image" ? "image" : "video";
}

export default function CapsuleConversation({
  accountKey,
  projectKey,
  onExit,
  productId = "",
  assetIds,
}: CapsuleConversationProps) {
  const { t } = useTranslation();
  const bridge = getCapsuleCreateBridge();

  const [projects, setProjects] = useState<string[]>([]);
  const [project, setProject] = useState<CapsuleCreateProject | null>(null);
  const [selection, setSelection] = useState<
    CapsuleCreateSelection | undefined
  >(undefined);
  const [selectionNotice, setSelectionNotice] = useState("");
  const [messages, setMessages] = useState<TranscriptEntry[]>([]);
  const [pendingBrief, setPendingBrief] = useState<string | null>(null);
  const [pendingBriefMode, setPendingBriefMode] =
    useState<CreationMode>("video");
  const [pendingQuote, setPendingQuote] = useState<PendingQuote | null>(null);
  const [briefInput, setBriefInput] = useState("");
  const [modeChoice, setModeChoice] = useState<ModeChoice>("auto");
  const [selectedShotId, setSelectedShotId] = useState<string | null>(null);
  const [editInput, setEditInput] = useState("");
  const [confirmedRevision, setConfirmedRevision] = useState<number | null>(
    null,
  );
  const [maxCredits, setMaxCredits] = useState("");
  const [produceConfirmed, setProduceConfirmed] = useState(false);
  const [exportingJobId, setExportingJobId] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [errorText, setErrorText] = useState("");
  const [noticeText, setNoticeText] = useState("");
  const [staleNotice, setStaleNotice] = useState("");

  const sessionRef = useRef(0);
  const seqRef = useRef(0);
  const msgIdRef = useRef(0);
  const busyRef = useRef(false);
  const projectRef = useRef<CapsuleCreateProject | null>(null);

  const libraryAssetIds = useMemo(
    () => Array.from(new Set(assetIds ?? [])).slice(0, MAX_CREATE_ASSETS),
    [assetIds],
  );

  const appendMessage = useCallback((message: Omit<TranscriptEntry, "id">) => {
    msgIdRef.current += 1;
    setMessages((previous) => [
      ...previous,
      { ...message, id: msgIdRef.current },
    ]);
  }, []);

  const failWith = useCallback(
    (message: string) => {
      setNoticeText("");
      setErrorText(message);
      appendMessage({ role: "assistant", text: message, tone: "error" });
    },
    [appendMessage],
  );

  const errorTextFor = useCallback(
    (code: string | undefined) =>
      t(jobErrorKey(code), { code: code ?? "UNKNOWN" }),
    [t],
  );

  const failFromCode = useCallback(
    (code: string | undefined) => {
      // An unknown-outcome guard is not a failure: show a friendly warning
      // bubble and let the reconcile banner carry the next actions.
      if (code === "RECONCILE_REQUIRED") {
        setNoticeText("");
        setErrorText("");
        appendMessage({
          role: "assistant",
          text: errorTextFor(code),
          tone: "warning",
        });
        return;
      }
      failWith(errorTextFor(code));
    },
    [appendMessage, errorTextFor, failWith],
  );

  const rememberProject = useCallback(
    (projectId: string) => {
      try {
        localStorage.setItem(lastProjectStorageKey(accountKey), projectId);
      } catch {
        // Best effort only.
      }
    },
    [accountKey],
  );

  const applyProject = useCallback(
    (next: CapsuleCreateProject) => {
      projectRef.current = next;
      setProject(next);
      setProjects((previous) =>
        previous.includes(next.id) ? previous : [next.id, ...previous],
      );
      setSelectedShotId(null);
      setEditInput("");
      setProduceConfirmed(false);
      rememberProject(next.id);
    },
    [rememberProject],
  );

  const openProjectInternal = useCallback(
    async (projectId: string, session: number, quiet = false) => {
      const activeBridge = getCapsuleCreateBridge();
      const token = getAuthToken();
      if (!activeBridge || !token) return;
      const seq = ++seqRef.current;
      busyRef.current = true;
      setBusy(true);
      setErrorText("");
      setNoticeText("");
      try {
        const raw = await activeBridge.invoke(token, { op: "read", projectId });
        if (session !== sessionRef.current || seq !== seqRef.current) return;
        const reply = parseReadReply(raw);
        if (!reply) {
          failWith(t("capsuleConversation.errorInvalidReply"));
          return;
        }
        if (!reply.ok) {
          failFromCode(reply.code);
          return;
        }
        setPendingQuote(null);
        setPendingBrief(null);
        setConfirmedRevision(null);
        setMaxCredits("");
        applyProject(reply.project);
        if (!quiet) setNoticeText(t("capsuleConversation.restoredNotice"));
      } catch {
        if (session === sessionRef.current && seq === seqRef.current) {
          failWith(t("capsuleConversation.errorRequestFailed"));
        }
      } finally {
        if (session === sessionRef.current && seq === seqRef.current) {
          busyRef.current = false;
          setBusy(false);
        }
      }
    },
    [applyProject, failFromCode, failWith, t],
  );

  useEffect(() => {
    sessionRef.current += 1;
    seqRef.current += 1;
    msgIdRef.current = 0;
    busyRef.current = false;
    projectRef.current = null;
    setProjects([]);
    setProject(null);
    setSelection(undefined);
    setSelectionNotice("");
    setMessages([]);
    setPendingBrief(null);
    setPendingBriefMode("video");
    setPendingQuote(null);
    setBriefInput("");
    setModeChoice("auto");
    setSelectedShotId(null);
    setEditInput("");
    setConfirmedRevision(null);
    setMaxCredits("");
    setProduceConfirmed(false);
    setExportingJobId(null);
    setBusy(false);
    setErrorText("");
    setNoticeText("");
    setStaleNotice("");

    const session = sessionRef.current;
    let cancelled = false;

    const resolveSelection = async () => {
      if (
        !isLocalLibraryAvailable() ||
        !productId ||
        libraryAssetIds.length === 0
      ) {
        if (productId && libraryAssetIds.length === 0)
          setSelectionNotice(t("capsuleConversation.libraryAssetsMissing"));
        return;
      }
      try {
        const assets = await localLibrary.productAssets(productId);
        const chosen = assets.filter((asset) =>
          libraryAssetIds.includes(asset.id),
        );
        const main = chosen.find(
          (asset) =>
            CREATE_MAIN_IMAGE_TYPES.includes(asset.mediaType) &&
            asset.usage === "scene",
        );
        if (cancelled || session !== sessionRef.current) return;
        if (main) {
          setSelection({
            productId,
            assetIds: chosen.map((asset) => asset.id),
            mainImageId: main.id,
          });
          setSelectionNotice(t("capsuleConversation.selectionReady"));
        } else {
          setSelectionNotice(t("capsuleConversation.selectionFallback"));
        }
      } catch {
        if (!cancelled && session === sessionRef.current)
          setSelectionNotice(t("capsuleConversation.selectionFallback"));
      }
    };

    const loadProjects = async () => {
      const activeBridge = getCapsuleCreateBridge();
      const token = getAuthToken();
      if (!activeBridge || !token) return;
      const seq = ++seqRef.current;
      try {
        const raw = await activeBridge.invoke(token, { op: "list" });
        if (
          cancelled ||
          session !== sessionRef.current ||
          seq !== seqRef.current
        )
          return;
        const reply = parseListReply(raw);
        if (!reply || !reply.ok) return;
        setProjects(reply.projects);
        let last: string | null = null;
        try {
          last = localStorage.getItem(lastProjectStorageKey(accountKey));
        } catch {
          last = null;
        }
        if (last && reply.projects.includes(last))
          await openProjectInternal(last, session, true);
      } catch {
        // A missing list does not block starting a new project.
      }
    };

    void resolveSelection();
    void loadProjects();
    return () => {
      cancelled = true;
      sessionRef.current += 1;
      seqRef.current += 1;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [accountKey, projectKey, productId, libraryAssetIds]);

  const lastTurn =
    project && project.turns.length > 0
      ? project.turns[project.turns.length - 1]
      : null;
  const draft: CapsuleConversationDraft | null = lastTurn?.draft ?? null;
  const history = project
    ? project.turns.slice(0, -1).map((turn) => turn.draft)
    : [];
  const previous = history.length > 0 ? history[history.length - 1] : null;
  const currentRevision = draft?.revision ?? 0;
  const confirmed = draft !== null && confirmedRevision === draft.revision;
  const jobs = project?.jobs ?? [];
  const hasUnknownOutcome = Boolean(
    project?.uncertain || jobs.some((job) => job.status === "unknown"),
  );
  const hasRunningJob = jobs.some((job) => job.status === "running");
  const selectedShot =
    draft?.shots.find((shot) => shot.id === selectedShotId) ?? null;

  const quoteNew = async (
    brief: string,
    ratio: CapsuleConversationAspectRatio,
    mode?: CreationMode,
  ) => {
    const activeBridge = getCapsuleCreateBridge();
    if (!activeBridge || busyRef.current) return;
    const token = getAuthToken();
    if (!token) {
      failWith(t("capsuleConversation.errorAuthRequired"));
      return;
    }
    const session = sessionRef.current;
    const seq = ++seqRef.current;
    busyRef.current = true;
    setBusy(true);
    setErrorText("");
    setNoticeText("");
    setStaleNotice("");
    appendMessage({
      role: "user",
      text: t("capsuleConversation.userRatio", {
        ratio:
          ratio === "9:16"
            ? t("capsuleConversation.ratioPortrait")
            : t("capsuleConversation.ratioLandscape"),
      }),
    });
    try {
      const request: CapsuleCreateRequest = {
        op: "quote",
        expectedRevision: 0,
        text: brief,
        aspectRatio: ratio,
        ...(selection ? { selection } : {}),
        ...(mode === "image" ? { mode } : {}),
      };
      const raw = await activeBridge.invoke(token, request);
      if (session !== sessionRef.current || seq !== seqRef.current) return;
      const reply = parseQuoteReply(raw);
      if (!reply) {
        failWith(t("capsuleConversation.errorInvalidReply"));
        return;
      }
      if (!reply.ok) {
        failFromCode(reply.code);
        return;
      }
      setPendingQuote({
        projectId: reply.projectId,
        billing: reply.billing,
        expiresAt: reply.expiresAt,
        baseRevision: 0,
        kind: "new",
        text: brief,
        ...(mode ? { mode } : {}),
      });
      setNoticeText(t("capsuleConversation.quoteReady"));
    } catch {
      if (session === sessionRef.current && seq === seqRef.current)
        failWith(t("capsuleConversation.errorRequestFailed"));
    } finally {
      if (session === sessionRef.current && seq === seqRef.current) {
        busyRef.current = false;
        setBusy(false);
      }
    }
  };

  const submitBrief = () => {
    const clean = briefInput.trim();
    if (!clean) {
      setErrorText(t("capsuleConversation.briefRequired"));
      return;
    }
    if (!isValidCreateText(clean)) {
      setErrorText(
        t("capsuleConversation.briefTooLong", { max: MAX_CREATE_TEXT_LENGTH }),
      );
      return;
    }
    setErrorText("");
    setStaleNotice("");
    setBriefInput("");
    appendMessage({ role: "user", text: clean });
    const mode: CreationMode =
      modeChoice === "auto"
        ? detectImageIntent(clean)
          ? "image"
          : "video"
        : modeChoice;
    const detected = detectAspectRatio(clean);
    if (detected) {
      void quoteNew(clean, detected, mode);
    } else {
      setPendingBrief(clean);
      setPendingBriefMode(mode);
    }
  };

  const chooseRatio = (ratio: CapsuleConversationAspectRatio) => {
    if (!pendingBrief) return;
    void quoteNew(pendingBrief, ratio, pendingBriefMode);
  };

  const quoteEdit = async () => {
    const activeBridge = getCapsuleCreateBridge();
    if (!activeBridge || busyRef.current) return;
    const current = projectRef.current;
    const last = current?.turns.at(-1);
    if (!current || !last || !selectedShotId) return;
    const token = getAuthToken();
    if (!token) {
      failWith(t("capsuleConversation.errorAuthRequired"));
      return;
    }
    const clean = editInput.trim();
    if (!clean) {
      setErrorText(t("capsuleConversation.editRequired"));
      return;
    }
    if (!isValidCreateText(clean)) {
      setErrorText(
        t("capsuleConversation.briefTooLong", { max: MAX_CREATE_TEXT_LENGTH }),
      );
      return;
    }
    const session = sessionRef.current;
    const seq = ++seqRef.current;
    busyRef.current = true;
    setBusy(true);
    setErrorText("");
    setNoticeText("");
    setStaleNotice("");
    appendMessage({
      role: "user",
      text: t("capsuleConversation.userEditMessage", {
        id: selectedShotId,
        text: clean,
      }),
    });
    try {
      const raw = await activeBridge.invoke(token, {
        op: "quote",
        projectId: current.id,
        expectedRevision: last.draft.revision,
        text: clean,
        aspectRatio: last.draft.aspectRatio,
        sceneId: selectedShotId,
      });
      if (session !== sessionRef.current || seq !== seqRef.current) return;
      const reply = parseQuoteReply(raw);
      if (!reply) {
        failWith(t("capsuleConversation.errorInvalidReply"));
        return;
      }
      if (!reply.ok) {
        failFromCode(reply.code);
        if (reply.code === "RECONCILE_REQUIRED")
          await openProjectInternal(current.id, session, true);
        return;
      }
      setPendingQuote({
        projectId: reply.projectId,
        billing: reply.billing,
        expiresAt: reply.expiresAt,
        baseRevision: last.draft.revision,
        kind: "edit",
        text: clean,
        sceneId: selectedShotId,
      });
      setNoticeText(t("capsuleConversation.quoteReady"));
    } catch {
      if (session === sessionRef.current && seq === seqRef.current)
        failWith(t("capsuleConversation.errorRequestFailed"));
    } finally {
      if (session === sessionRef.current && seq === seqRef.current) {
        busyRef.current = false;
        setBusy(false);
      }
    }
  };

  const confirmQuote = async (ack: CapsuleBillingAck) => {
    const activeBridge = getCapsuleCreateBridge();
    if (!activeBridge || busyRef.current || !pendingQuote) return;
    const token = getAuthToken();
    if (!token) {
      failWith(t("capsuleConversation.errorAuthRequired"));
      return;
    }
    const pending = pendingQuote;
    const session = sessionRef.current;
    const seq = ++seqRef.current;
    busyRef.current = true;
    setBusy(true);
    setErrorText("");
    setNoticeText("");
    try {
      const raw = await activeBridge.invoke(token, {
        op: "confirm",
        projectId: pending.projectId,
        expectedRevision: pending.baseRevision,
        quoteId: ack.quoteId,
        confirmed: true,
      });
      if (session !== sessionRef.current || seq !== seqRef.current) return;
      const reply = parseProjectReply(raw);
      if (!reply) {
        failWith(t("capsuleConversation.errorInvalidReply"));
        return;
      }
      setPendingQuote(null);
      if (reply.ok) {
        applyProject(reply.project);
        const next = reply.project.turns.at(-1);
        setPendingBrief(null);
        setPendingBriefMode("video");
        setBriefInput("");
        setEditInput("");
        setConfirmedRevision(null);
        setProduceConfirmed(false);
        appendMessage({
          role: "assistant",
          text: t("capsuleConversation.draftReady", {
            revision: next?.draft.revision ?? 1,
            count: next?.draft.shots.length ?? 0,
          }),
          tone: "success",
        });
        return;
      }
      if (reply.project) applyProject(reply.project);
      failFromCode(reply.code);
      if (reply.code === "RECONCILE_REQUIRED")
        await openProjectInternal(pending.projectId, session, true);
    } catch {
      if (session === sessionRef.current && seq === seqRef.current)
        failWith(t("capsuleConversation.errorRequestFailed"));
    } finally {
      if (session === sessionRef.current && seq === seqRef.current) {
        busyRef.current = false;
        setBusy(false);
      }
    }
  };

  const produce = async () => {
    const activeBridge = getCapsuleCreateBridge();
    const current = projectRef.current;
    if (!activeBridge || busyRef.current || !current || !draft || !confirmed)
      return;
    const token = getAuthToken();
    if (!token) {
      failWith(t("capsuleConversation.errorAuthRequired"));
      return;
    }
    const credits = maxCredits.trim();
    if (!isValidCreateCredits(credits)) {
      setErrorText(t("capsuleConversation.maxCreditsInvalid"));
      return;
    }
    if (!produceConfirmed) {
      setErrorText(t("capsuleConversation.produceConfirmRequired"));
      return;
    }
    const session = sessionRef.current;
    const seq = ++seqRef.current;
    busyRef.current = true;
    setBusy(true);
    setErrorText("");
    setNoticeText("");
    appendMessage({
      role: "assistant",
      text: t(
        draftMode(draft) === "image"
          ? "capsuleConversation.produceStartedImage"
          : "capsuleConversation.produceStarted",
      ),
    });
    try {
      const raw = await activeBridge.invoke(token, {
        op: "produce",
        projectId: current.id,
        expectedRevision: currentRevision,
        confirmed: true,
        maxCredits: credits,
      });
      if (session !== sessionRef.current || seq !== seqRef.current) return;
      const reply = parseProjectReply(raw);
      if (!reply) {
        failWith(t("capsuleConversation.errorInvalidReply"));
        return;
      }
      if (reply.project) applyProject(reply.project);
      setProduceConfirmed(false);
      if (reply.ok) {
        const produced = t(
          draftMode(draft) === "image"
            ? "capsuleConversation.producedNoticeImage"
            : "capsuleConversation.producedNotice",
        );
        appendMessage({
          role: "assistant",
          text: produced,
          tone: "success",
        });
        setNoticeText(produced);
        return;
      }
      failFromCode(reply.code);
      if (reply.code === "RECONCILE_REQUIRED")
        await openProjectInternal(current.id, session, true);
    } catch {
      if (session === sessionRef.current && seq === seqRef.current)
        failWith(t("capsuleConversation.errorRequestFailed"));
    } finally {
      if (session === sessionRef.current && seq === seqRef.current) {
        busyRef.current = false;
        setBusy(false);
      }
    }
  };

  const exportJob = async (jobId: string) => {
    const activeBridge = getCapsuleCreateBridge();
    const current = projectRef.current;
    if (!activeBridge || busyRef.current || !current || exportingJobId) return;
    const token = getAuthToken();
    if (!token) {
      failWith(t("capsuleConversation.errorAuthRequired"));
      return;
    }
    const session = sessionRef.current;
    const seq = ++seqRef.current;
    busyRef.current = true;
    setBusy(true);
    setExportingJobId(jobId);
    setErrorText("");
    setNoticeText("");
    try {
      const raw = await activeBridge.invoke(token, {
        op: "export",
        projectId: current.id,
        jobId,
      });
      if (session !== sessionRef.current || seq !== seqRef.current) return;
      const reply = parseExportReply(raw);
      if (!reply) {
        failWith(t("capsuleConversation.errorInvalidReply"));
        return;
      }
      if (reply.ok) {
        const exported = t(
          draftMode(draft) === "image"
            ? "capsuleConversation.exportedImageNotice"
            : "capsuleConversation.exportedNotice",
        );
        setNoticeText(exported);
        appendMessage({
          role: "assistant",
          text: exported,
          tone: "success",
        });
        return;
      }
      if (reply.code === "EXPORT_CANCELLED") {
        setNoticeText(t("capsuleConversation.exportCancelled"));
        return;
      }
      failFromCode(reply.code);
    } catch {
      if (session === sessionRef.current && seq === seqRef.current)
        failWith(t("capsuleConversation.errorRequestFailed"));
    } finally {
      if (session === sessionRef.current && seq === seqRef.current) {
        busyRef.current = false;
        setBusy(false);
        setExportingJobId(null);
      }
    }
  };

  const reconcile = async (action: "check" | "abandon") => {
    const activeBridge = getCapsuleCreateBridge();
    const current = projectRef.current;
    if (!activeBridge || busyRef.current || !current) return;
    const token = getAuthToken();
    if (!token) {
      failWith(t("capsuleConversation.errorAuthRequired"));
      return;
    }
    const session = sessionRef.current;
    const seq = ++seqRef.current;
    busyRef.current = true;
    setBusy(true);
    setErrorText("");
    setNoticeText("");
    try {
      const raw = await activeBridge.invoke(token, {
        op: "reconcile",
        projectId: current.id,
        action,
      });
      if (session !== sessionRef.current || seq !== seqRef.current) return;
      const reply = parseProjectReply(raw);
      if (!reply) {
        failWith(t("capsuleConversation.errorInvalidReply"));
        return;
      }
      if (reply.project) applyProject(reply.project);
      if (reply.ok) {
        const message = t(
          action === "check"
            ? "capsuleConversation.reconcileChecked"
            : "capsuleConversation.reconcileAbandoned",
        );
        setNoticeText(message);
        appendMessage({ role: "assistant", text: message });
        return;
      }
      failFromCode(reply.code);
    } catch {
      if (session === sessionRef.current && seq === seqRef.current)
        failWith(t("capsuleConversation.errorRequestFailed"));
    } finally {
      if (session === sessionRef.current && seq === seqRef.current) {
        busyRef.current = false;
        setBusy(false);
      }
    }
  };

  const startNewProject = () => {
    seqRef.current += 1;
    projectRef.current = null;
    setProject(null);
    setPendingQuote(null);
    setPendingBrief(null);
    setPendingBriefMode("video");
    setModeChoice("auto");
    setConfirmedRevision(null);
    setSelectedShotId(null);
    setEditInput("");
    setMaxCredits("");
    setProduceConfirmed(false);
    setErrorText("");
    setNoticeText("");
    try {
      localStorage.removeItem(lastProjectStorageKey(accountKey));
    } catch {
      // Ignore storage failures.
    }
  };

  const renderBubble = (entry: TranscriptEntry, nodeKey?: string) => (
    <div
      key={nodeKey ?? `msg-${entry.id}`}
      style={{
        display: "flex",
        justifyContent: entry.role === "user" ? "flex-end" : "flex-start",
      }}
    >
      <div
        style={{
          maxWidth: "88%",
          padding: "8px 12px",
          borderRadius: 8,
          whiteSpace: "pre-wrap",
          wordBreak: "break-word",
          background:
            entry.role === "user"
              ? "#e6f4ff"
              : entry.tone === "error"
              ? "#fff2f0"
              : entry.tone === "warning"
              ? "#fffbe6"
              : "#f5f5f5",
          color:
            entry.tone === "error"
              ? "#cf1322"
              : entry.tone === "warning"
              ? "#ad6800"
              : undefined,
        }}
      >
        {entry.text}
      </div>
    </div>
  );

  const renderDraftShots = (
    value: CapsuleConversationDraft,
    interactive: boolean,
  ) => {
    const imageMode = draftMode(value) === "image";
    return (
      <Space direction="vertical" size="small" style={{ width: "100%" }}>
        {value.shots.map((shot) => {
          const active = interactive && shot.id === selectedShotId;
          return (
            <button
              key={shot.id}
              type="button"
              aria-pressed={active}
              disabled={!interactive}
              aria-label={t("capsuleConversation.selectShotLabel", {
                id: shot.id,
              })}
              onClick={() => {
                if (interactive) {
                  setSelectedShotId(shot.id);
                  setEditInput("");
                }
              }}
              style={{
                display: "block",
                width: "100%",
                textAlign: "left",
                padding: "8px 12px",
                borderRadius: 8,
                cursor: interactive ? "pointer" : "default",
                border: active ? "2px solid #1677ff" : "1px solid #d9d9d9",
                background: active ? "#e6f4ff" : "transparent",
              }}
            >
              <Space size="small" wrap>
                <Typography.Text strong>#{shot.id}</Typography.Text>
                {imageMode ? (
                  <Tag color="purple">
                    {t("capsuleConversation.shotKindImage")}
                  </Tag>
                ) : (
                  <>
                    <Typography.Text type="secondary">
                      {t("capsuleConversation.shotMeta", {
                        seconds: shot.seconds,
                      })}
                    </Typography.Text>
                    {shot.kind && (
                      <Tag color={shot.kind === "video" ? "blue" : "default"}>
                        {t(
                          shot.kind === "video"
                            ? "capsuleConversation.shotKindVideo"
                            : "capsuleConversation.shotKindStill",
                        )}
                      </Tag>
                    )}
                  </>
                )}
              </Space>
              <div>{shot.description}</div>
            </button>
          );
        })}
      </Space>
    );
  };

  if (!bridge) {
    return (
      <Card>
        <Alert
          type="warning"
          showIcon
          message={t("capsuleConversation.unavailableTitle")}
          description={t("capsuleConversation.unavailableDesc")}
          action={
            <Button onClick={onExit}>
              {t("capsuleConversation.backToWizard")}
            </Button>
          }
        />
      </Card>
    );
  }

  return (
    <Space direction="vertical" size="middle" style={{ width: "100%" }}>
      <Alert
        type="info"
        showIcon
        message={t("capsuleConversation.realTag")}
        description={t("capsuleConversation.realNotice")}
      />
      {selectionNotice && (
        <Alert type="warning" showIcon message={selectionNotice} />
      )}
      <Space wrap>
        <Button onClick={onExit}>
          {t("capsuleConversation.backToWizard")}
        </Button>
        {projects.length > 0 && (
          <Select
            aria-label={t("capsuleConversation.projectSelectLabel")}
            style={{ minWidth: 280 }}
            placeholder={t("capsuleConversation.projectSelectPlaceholder")}
            value={project?.id}
            disabled={busy}
            options={projects.map((id) => ({ value: id, label: id }))}
            onChange={(value) => {
              setPendingQuote(null);
              void openProjectInternal(String(value), sessionRef.current);
            }}
          />
        )}
        {project && (
          <Button disabled={busy} onClick={startNewProject}>
            {t("capsuleConversation.newProject")}
          </Button>
        )}
        <Tag color="blue">{t("capsuleConversation.realTag")}</Tag>
        {project && (
          <Tag>
            {t("capsuleConversation.projectTag", {
              id: project.id.slice(0, 8),
            })}
          </Tag>
        )}
        {draft && (
          <Tag>
            {t("capsuleConversation.versionTag", { revision: draft.revision })}
          </Tag>
        )}
        {selection && (
          <Tag color="cyan">
            {t("capsuleConversation.selectionTag", {
              count: selection.assetIds.length,
            })}
          </Tag>
        )}
      </Space>
      {errorText && (
        <Alert
          type="error"
          showIcon
          role="alert"
          message={errorText}
          closable
          onClose={() => setErrorText("")}
        />
      )}
      {noticeText && (
        <Alert
          type="info"
          showIcon
          message={noticeText}
          closable
          onClose={() => setNoticeText("")}
        />
      )}
      {staleNotice && (
        <Alert
          type="info"
          showIcon
          message={staleNotice}
          closable
          onClose={() => setStaleNotice("")}
        />
      )}
      {hasUnknownOutcome && (
        <Alert
          type="warning"
          showIcon
          message={t("capsuleConversation.reconcileTitle")}
          description={t("capsuleConversation.reconcileDesc")}
          action={
            <Space wrap>
              <Button
                size="small"
                disabled={busy}
                onClick={() => void reconcile("check")}
              >
                {t("capsuleConversation.reconcileCheck")}
              </Button>
              <Button
                size="small"
                danger
                disabled={busy}
                onClick={() => void reconcile("abandon")}
              >
                {t("capsuleConversation.reconcileAbandon")}
              </Button>
            </Space>
          }
        />
      )}
      <Row gutter={[16, 16]}>
        <Col xs={24} lg={11}>
          <Card size="small" title={t("capsuleConversation.leftTitle")}>
            <Space direction="vertical" size="small" style={{ width: "100%" }}>
              {renderBubble(
                {
                  id: -1,
                  role: "assistant",
                  text: t(
                    (draft
                      ? draftMode(draft)
                      : pendingBrief
                      ? pendingBriefMode
                      : modeChoice === "image"
                      ? "image"
                      : "video") === "image"
                      ? "capsuleConversation.greetingImage"
                      : "capsuleConversation.greeting",
                  ),
                },
                "greeting",
              )}
              {messages.map((entry) => renderBubble(entry))}
              {busy && (
                <Space size="small">
                  <Spin size="small" />
                  <Typography.Text type="secondary">
                    {t("capsuleConversation.processing")}
                  </Typography.Text>
                </Space>
              )}
              {pendingQuote ? (
                <Space
                  direction="vertical"
                  size="small"
                  style={{ width: "100%" }}
                >
                  <Card
                    size="small"
                    title={t("capsuleConversation.quoteSummaryTitle")}
                  >
                    <Typography.Text>
                      {pendingQuote.kind === "edit"
                        ? t("capsuleConversation.quoteSummaryEdit", {
                            id: pendingQuote.sceneId ?? "—",
                            text: pendingQuote.text,
                          })
                        : t("capsuleConversation.quoteSummaryNew", {
                            text: pendingQuote.text,
                          })}
                    </Typography.Text>
                  </Card>
                  <BillingQuoteConfirm
                    billing={pendingQuote.billing}
                    busy={busy}
                    onConfirm={(ack) => void confirmQuote(ack)}
                    onDismiss={() => setPendingQuote(null)}
                  />
                  <Typography.Text type="secondary" style={{ fontSize: 12 }}>
                    {t("capsuleConversation.quoteExpiry", {
                      minutes: Math.max(
                        0,
                        Math.ceil(
                          (pendingQuote.expiresAt - Date.now()) / 60000,
                        ),
                      ),
                    })}
                  </Typography.Text>
                </Space>
              ) : !draft ? (
                pendingBrief ? (
                  <div>
                    <Typography.Text strong>
                      {t("capsuleConversation.clarifyPrefix")}
                      {pendingBrief}
                    </Typography.Text>
                    <div style={{ marginTop: 8 }}>
                      <Typography.Text>
                        {t("capsuleConversation.clarifyQuestion")}
                      </Typography.Text>
                      <Space style={{ marginTop: 8 }}>
                        <Button
                          type="primary"
                          disabled={busy}
                          onClick={() => chooseRatio("9:16")}
                        >
                          {t("capsuleConversation.ratioPortrait")}
                        </Button>
                        <Button
                          disabled={busy}
                          onClick={() => chooseRatio("16:9")}
                        >
                          {t("capsuleConversation.ratioLandscape")}
                        </Button>
                      </Space>
                    </div>
                  </div>
                ) : (
                  <Space direction="vertical" style={{ width: "100%" }}>
                    <Radio.Group
                      aria-label={t("capsuleConversation.modeLabel")}
                      value={modeChoice}
                      disabled={busy}
                      onChange={(event) =>
                        setModeChoice(event.target.value as ModeChoice)
                      }
                    >
                      <Radio value="auto">
                        {t("capsuleConversation.modeAuto")}
                      </Radio>
                      <Radio value="video">
                        {t("capsuleConversation.modeVideo")}
                      </Radio>
                      <Radio value="image">
                        {t("capsuleConversation.modeImage")}
                      </Radio>
                    </Radio.Group>
                    <Input.TextArea
                      aria-label={t("capsuleConversation.briefLabel")}
                      value={briefInput}
                      maxLength={MAX_CREATE_TEXT_LENGTH}
                      autoSize={{ minRows: 2, maxRows: 5 }}
                      placeholder={t(
                        modeChoice === "image"
                          ? "capsuleConversation.briefPlaceholderImage"
                          : "capsuleConversation.briefPlaceholder",
                      )}
                      onChange={(event) => setBriefInput(event.target.value)}
                      disabled={busy}
                    />
                    <Button type="primary" loading={busy} onClick={submitBrief}>
                      {t("capsuleConversation.send")}
                    </Button>
                  </Space>
                )
              ) : (
                <Space direction="vertical" style={{ width: "100%" }}>
                  <Typography.Text
                    type={hasUnknownOutcome ? "warning" : "secondary"}
                  >
                    {hasUnknownOutcome
                      ? t("capsuleConversation.reconcileBlockedHint")
                      : selectedShot
                      ? t("capsuleConversation.selectedContext", {
                          id: selectedShot.id,
                        })
                      : t("capsuleConversation.noSelection")}
                  </Typography.Text>
                  <Input.TextArea
                    aria-label={t("capsuleConversation.editPlaceholder")}
                    value={editInput}
                    maxLength={MAX_CREATE_TEXT_LENGTH}
                    autoSize={{ minRows: 2, maxRows: 4 }}
                    placeholder={t("capsuleConversation.editPlaceholder")}
                    onChange={(event) => setEditInput(event.target.value)}
                    disabled={busy || !selectedShot || hasUnknownOutcome}
                  />
                  <Button
                    type="primary"
                    loading={busy}
                    disabled={
                      !selectedShot ||
                      !editInput.trim() ||
                      hasUnknownOutcome ||
                      hasRunningJob
                    }
                    onClick={() => void quoteEdit()}
                  >
                    {t("capsuleConversation.sendEdit")}
                  </Button>
                  {confirmed && (
                    <Card
                      size="small"
                      title={t(
                        draftMode(draft) === "image"
                          ? "capsuleConversation.produceTitleImage"
                          : "capsuleConversation.produceTitle",
                      )}
                    >
                      <Space
                        direction="vertical"
                        size="small"
                        style={{ width: "100%" }}
                      >
                        <Typography.Text type="secondary">
                          {t(
                            draftMode(draft) === "image"
                              ? "capsuleConversation.produceHintImage"
                              : "capsuleConversation.produceHint",
                          )}
                        </Typography.Text>
                        <Input
                          value={maxCredits}
                          disabled={busy || hasUnknownOutcome || hasRunningJob}
                          placeholder={t(
                            "capsuleConversation.maxCreditsPlaceholder",
                          )}
                          aria-label={t("capsuleConversation.maxCreditsLabel")}
                          onChange={(event) =>
                            setMaxCredits(event.target.value)
                          }
                        />
                        <Checkbox
                          checked={produceConfirmed}
                          disabled={busy || hasUnknownOutcome || hasRunningJob}
                          onChange={(event) =>
                            setProduceConfirmed(event.target.checked)
                          }
                        >
                          {t(
                            draftMode(draft) === "image"
                              ? "capsuleConversation.produceConfirmLabelImage"
                              : "capsuleConversation.produceConfirmLabel",
                            {
                              credits: maxCredits.trim() || "—",
                            },
                          )}
                        </Checkbox>
                        <Button
                          danger
                          loading={busy}
                          disabled={
                            !produceConfirmed ||
                            !isValidCreateCredits(maxCredits.trim()) ||
                            hasUnknownOutcome ||
                            hasRunningJob
                          }
                          onClick={() => void produce()}
                        >
                          {t(
                            draftMode(draft) === "image"
                              ? "capsuleConversation.produceButtonImage"
                              : "capsuleConversation.produceButton",
                          )}
                        </Button>
                      </Space>
                    </Card>
                  )}
                </Space>
              )}
            </Space>
          </Card>
        </Col>
        <Col xs={24} lg={13}>
          <Card
            size="small"
            title={t(
              draftMode(draft) === "image"
                ? "capsuleConversation.rightTitleImage"
                : "capsuleConversation.rightTitle",
            )}
          >
            {!draft ? (
              <Empty description={t("capsuleConversation.emptyPreview")} />
            ) : (
              <Space
                direction="vertical"
                size="middle"
                style={{ width: "100%" }}
              >
                <Space wrap size="small">
                  <Tag color="blue">{t("capsuleConversation.realTag")}</Tag>
                  <Tag>
                    {t("capsuleConversation.versionTag", {
                      revision: draft.revision,
                    })}
                  </Tag>
                  {confirmed && (
                    <Tag color="green">
                      {t("capsuleConversation.confirmedTag")}
                    </Tag>
                  )}
                </Space>
                <Typography.Text>
                  {t("capsuleConversation.briefPrefix", {
                    brief: draft.brief,
                  })}
                </Typography.Text>
                <Typography.Text type="secondary">
                  {t("capsuleConversation.aspectLabel", {
                    ratio: draft.aspectRatio,
                  })}
                </Typography.Text>
                {renderDraftShots(draft, !busy)}
                <Space wrap>
                  <Button
                    size="small"
                    disabled={confirmed}
                    onClick={() => setConfirmedRevision(draft.revision)}
                  >
                    {t("capsuleConversation.confirm")}
                  </Button>
                  <Typography.Text type="secondary" style={{ fontSize: 12 }}>
                    {t("capsuleConversation.confirmHint")}
                  </Typography.Text>
                </Space>
                {previous && (
                  <div>
                    <Typography.Text strong>
                      {t("capsuleConversation.compareTitle", {
                        from: previous.revision,
                        to: draft.revision,
                      })}
                    </Typography.Text>
                    <Space
                      direction="vertical"
                      size="small"
                      style={{ width: "100%", marginTop: 8 }}
                    >
                      {draft.shots.map((shot) => {
                        const before = previous.shots.find(
                          (item) => item.id === shot.id,
                        );
                        const changed =
                          !before ||
                          before.description !== shot.description ||
                          before.seconds !== shot.seconds;
                        return (
                          <div
                            key={shot.id}
                            style={{
                              padding: "6px 8px",
                              borderRadius: 6,
                              border: "1px solid #f0f0f0",
                            }}
                          >
                            <Space size="small" wrap>
                              <Typography.Text strong>
                                #{shot.id}
                              </Typography.Text>
                              {changed ? (
                                <Tag color="gold">
                                  {t("capsuleConversation.changedTag")}
                                </Tag>
                              ) : (
                                <Tag>
                                  {t("capsuleConversation.unchangedTag")}
                                </Tag>
                              )}
                            </Space>
                            <div>
                              {t("capsuleConversation.compareBefore", {
                                revision: previous.revision,
                                description: before?.description ?? "—",
                              })}
                            </div>
                            <div>
                              {t("capsuleConversation.compareAfter", {
                                revision: draft.revision,
                                description: shot.description,
                              })}
                            </div>
                          </div>
                        );
                      })}
                    </Space>
                  </div>
                )}
                {history.length > 0 && (
                  <div>
                    <Typography.Text strong>
                      {t("capsuleConversation.historyTitle")}
                    </Typography.Text>
                    <Space
                      direction="vertical"
                      size="small"
                      style={{ width: "100%", marginTop: 8 }}
                    >
                      {[...history].reverse().map((version) => (
                        <div
                          key={version.revision}
                          style={{
                            padding: "6px 8px",
                            borderRadius: 6,
                            border: "1px solid #f0f0f0",
                          }}
                        >
                          <Typography.Text type="secondary">
                            {t("capsuleConversation.versionTag", {
                              revision: version.revision,
                            })}
                          </Typography.Text>
                          {version.shots.map((shot) => (
                            <div key={shot.id}>
                              {t("capsuleConversation.historyShot", {
                                id: shot.id,
                                seconds: shot.seconds,
                                description: shot.description,
                              })}
                            </div>
                          ))}
                        </div>
                      ))}
                    </Space>
                  </div>
                )}
                {lastTurn?.billing && (
                  <BillingStatus billing={lastTurn.billing} />
                )}
                {draftMode(draft) === "image" &&
                  jobs.some(
                    (job) => job.imageUrls && job.imageUrls.length > 0,
                  ) && (
                    <div>
                      <Typography.Text strong>
                        {t("capsuleConversation.imagePreviewTitle")}
                      </Typography.Text>
                      <Space
                        direction="vertical"
                        size="small"
                        style={{ width: "100%", marginTop: 8 }}
                      >
                        {jobs
                          .filter(
                            (job) => job.imageUrls && job.imageUrls.length > 0,
                          )
                          .map((job) => (
                            <Space key={job.id} wrap size="small">
                              {job.imageUrls!.map((url, index) => (
                                <img
                                  key={url}
                                  src={url}
                                  alt={t(
                                    "capsuleConversation.imagePreviewAlt",
                                    {
                                      index: index + 1,
                                    },
                                  )}
                                  style={{
                                    width: 160,
                                    height: 160,
                                    objectFit: "cover",
                                    borderRadius: 6,
                                    border: "1px solid #d9d9d9",
                                  }}
                                />
                              ))}
                            </Space>
                          ))}
                      </Space>
                    </div>
                  )}
                {jobs.length > 0 && (
                  <div>
                    <Typography.Text strong>
                      {t("capsuleConversation.jobsTitle")}
                    </Typography.Text>
                    <Space
                      direction="vertical"
                      size="small"
                      style={{ width: "100%", marginTop: 8 }}
                    >
                      {jobs.map((job: CapsuleCreateJob) => (
                        <Space key={job.id} wrap size="small">
                          <Tag color={JOB_TAG_COLORS[job.status] ?? "default"}>
                            {t(`capsuleConversation.jobStatus.${job.status}`)}
                          </Tag>
                          <Typography.Text type="secondary">
                            {t("capsuleConversation.jobMeta", {
                              revision: job.revision,
                              id: job.id.slice(0, 8),
                            })}
                          </Typography.Text>
                          {job.code && (
                            <Typography.Text type="danger">
                              {errorTextFor(job.code)}
                            </Typography.Text>
                          )}
                          {job.status === "completed" && (
                            <Button
                              size="small"
                              type="primary"
                              disabled={busy}
                              loading={exportingJobId === job.id}
                              onClick={() => void exportJob(job.id)}
                            >
                              {job.imageUrls && job.imageUrls.length > 0
                                ? t("capsuleConversation.exportImageButton")
                                : t("capsuleConversation.exportButton")}
                            </Button>
                          )}
                        </Space>
                      ))}
                    </Space>
                  </div>
                )}
                {hasRunningJob && (
                  <Space size="small">
                    <Spin size="small" />
                    <Typography.Text type="secondary">
                      {t("capsuleConversation.producing")}
                    </Typography.Text>
                  </Space>
                )}
              </Space>
            )}
          </Card>
        </Col>
      </Row>
    </Space>
  );
}
