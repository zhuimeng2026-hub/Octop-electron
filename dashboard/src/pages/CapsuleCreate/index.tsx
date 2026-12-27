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
import {
  isLocalLibraryAvailable,
  localLibrary,
  type LocalAsset,
  type LocalProduct,
} from "../../api/localLibrary";
import { getAuthToken } from "../../api/request";
import BillingQuoteConfirm from "../../components/BillingQuoteConfirm";
import BillingStatus from "../../components/BillingStatus";
import {
  getCapsuleCreateBridge,
  type BillingCallInfo,
  type CapsuleBillingAck,
  type CapsuleConversationAspectRatio,
  type CapsuleConversationDraft,
  type CapsuleCreateProject,
  type CapsuleCreateRequest,
  type CapsuleCreateSelection,
} from "../../utils/desktopBridge";
import {
  CREATE_MAIN_IMAGE_TYPES,
  MAX_CREATE_ASSETS,
  MAX_CREATE_TEXT_LENGTH,
  MAX_CREATE_SHOTS,
  isCreationSelection,
  isValidCreateCredits,
  isValidCreateText,
  parseExportReply,
  parseListReply,
  parseProjectReply,
  parseQuoteReply,
  parseReadReply,
} from "./validation";

export interface CapsuleCreateWorkbenchProps {
  /** Stable account key; switching account clears this workbench state. */
  accountKey: string;
  /** Wizard project key; changing it clears in-flight work. */
  projectKey: string;
  /** Leave the original-video workbench and return to the original wizard. */
  onExit: () => void;
}

type PendingQuoteSummary = {
  productName: string;
  mainImageName: string;
  assetCount: number;
};

type PendingQuote = {
  projectId: string;
  billing: BillingCallInfo;
  expiresAt: number;
  baseRevision: number;
  kind: "new" | "edit";
  text: string;
  sceneId?: string;
  summary?: PendingQuoteSummary | null;
};

const ERROR_KEYS: Record<string, string> = {
  AUTH_REQUIRED: "capsuleCreate.loginRequired",
  AUTH_FAILED: "capsuleCreate.loginRequired",
  INVALID_INPUT: "capsuleCreate.errorInvalidInput",
  INVALID_SELECTION: "capsuleCreate.errorInvalidSelection",
  ASSET_UNAVAILABLE: "capsuleCreate.errorAssetUnavailable",
  MAIN_IMAGE_UNAVAILABLE: "capsuleCreate.errorMainImageUnavailable",
  REPAIR_CAPABILITY_MISSING: "capsuleCreate.errorRepairUnsupported",
  CONTEXT_TOO_LARGE: "capsuleCreate.errorContextTooLarge",
  QUOTE_UNAVAILABLE: "capsuleCreate.errorQuoteUnavailable",
  APP_ACCESS_DENIED: "capsuleCreate.errorAppAccessDenied",
  APP_ACCESS_EXPIRED: "capsuleCreate.errorAppAccessExpired",
  CLIENT_UPGRADE_REQUIRED: "capsuleCreate.errorClientUpgradeRequired",
  CREDIT_INSUFFICIENT: "capsuleCreate.errorCreditInsufficient",
  APP_QUOTA_EXHAUSTED: "capsuleCreate.errorAppQuotaExhausted",
  BILLING_UNAVAILABLE: "capsuleCreate.errorBillingUnavailable",
  MODEL_CONFIG_UNAVAILABLE: "capsuleCreate.errorModelConfigUnavailable",
  MODEL_CONFIG_INVALID: "capsuleCreate.errorModelConfigUnavailable",
  REQUOTE_REQUIRED: "capsuleCreate.errorRequoteRequired",
  RECONCILE_REQUIRED: "capsuleCreate.errorReconcile",
  INVALID_PLAN: "capsuleCreate.errorInvalidPlan",
  CONFIRM_CURRENT_PLAN: "capsuleCreate.errorConfirmPlan",
  NO_MATCHING_PARENT: "capsuleCreate.errorNoParent",
  TASK_BUDGET_UNAVAILABLE: "capsuleCreate.errorBudgetUnavailable",
  STALE_REVISION: "capsuleCreate.errorStale",
  BUSY: "capsuleCreate.errorBusy",
  PROJECT_NOT_FOUND: "capsuleCreate.errorProjectNotFound",
  NO_VIDEO: "capsuleCreate.errorNoVideo",
  CREATION_UNAVAILABLE: "capsuleCreate.errorUnavailable",
  INTERNAL: "capsuleCreate.errorUnavailable",
};

const JOB_TAG_COLORS: Record<string, string> = {
  running: "processing",
  unknown: "warning",
  completed: "success",
  blocked: "error",
};

function lastProjectStorageKey(accountKey: string): string {
  return `octop.capsule-create.last-project.${accountKey || "anonymous"}`;
}

function mainImageEligible(asset: LocalAsset): boolean {
  return (
    CREATE_MAIN_IMAGE_TYPES.includes(asset.mediaType) && asset.usage === "scene"
  );
}

export default function CapsuleCreateWorkbench({
  accountKey,
  projectKey,
  onExit,
}: CapsuleCreateWorkbenchProps) {
  const { t } = useTranslation();
  const bridge = getCapsuleCreateBridge();
  const [projects, setProjects] = useState<string[]>([]);
  const [project, setProject] = useState<CapsuleCreateProject | null>(null);
  const [pendingQuote, setPendingQuote] = useState<PendingQuote | null>(null);
  const [busy, setBusy] = useState(false);
  const [errorText, setErrorText] = useState("");
  const [noticeText, setNoticeText] = useState("");
  const [text, setText] = useState("");
  const [aspectRatio, setAspectRatio] =
    useState<CapsuleConversationAspectRatio>("9:16");
  const [selectedShotId, setSelectedShotId] = useState<string | null>(null);
  const [editText, setEditText] = useState("");
  const [maxCredits, setMaxCredits] = useState("");
  const [produceConfirmed, setProduceConfirmed] = useState(false);
  const [exportingJobId, setExportingJobId] = useState<string | null>(null);

  // Product library selection (optional for original videos).
  const [libraryAvailable] = useState(() => isLocalLibraryAvailable());
  const [products, setProducts] = useState<LocalProduct[]>([]);
  const [productKeyword, setProductKeyword] = useState("");
  const [productsLoading, setProductsLoading] = useState(false);
  const [productsError, setProductsError] = useState("");
  const [selectedProductId, setSelectedProductId] = useState("");
  const [assets, setAssets] = useState<LocalAsset[]>([]);
  const [assetsLoading, setAssetsLoading] = useState(false);
  const [assetsError, setAssetsError] = useState("");
  const [selectedAssetIds, setSelectedAssetIds] = useState<string[]>([]);
  const [mainImageId, setMainImageId] = useState("");
  const [previewUrls, setPreviewUrls] = useState<Record<string, string>>({});

  const sessionRef = useRef(0);
  const seqRef = useRef(0);
  const selectionEpochRef = useRef(0);

  const failWith = useCallback((message: string) => {
    setNoticeText("");
    setErrorText(message);
  }, []);

  const errorTextFor = useCallback(
    (code: string | undefined) => {
      const key = code ? ERROR_KEYS[code] : undefined;
      return t(key ?? "capsuleCreate.errorGeneric", {
        code: code ?? "UNKNOWN",
      });
    },
    [t],
  );

  const rememberProject = useCallback(
    (projectId: string) => {
      try {
        localStorage.setItem(lastProjectStorageKey(accountKey), projectId);
      } catch {
        // Restore pointer is best effort.
      }
    },
    [accountKey],
  );

  const applyProject = useCallback(
    (next: CapsuleCreateProject) => {
      setProject(next);
      setProjects((previous) =>
        previous.includes(next.id) ? previous : [next.id, ...previous],
      );
      setSelectedShotId(null);
      setEditText("");
      setProduceConfirmed(false);
      rememberProject(next.id);
    },
    [rememberProject],
  );

  const resetWorkbench = useCallback(() => {
    seqRef.current += 1;
    selectionEpochRef.current += 1;
    setProjects([]);
    setProject(null);
    setPendingQuote(null);
    setBusy(false);
    setErrorText("");
    setNoticeText("");
    setText("");
    setAspectRatio("9:16");
    setSelectedShotId(null);
    setEditText("");
    setMaxCredits("");
    setProduceConfirmed(false);
    setExportingJobId(null);
    setProducts([]);
    setProductKeyword("");
    setProductsLoading(false);
    setProductsError("");
    setSelectedProductId("");
    setAssets([]);
    setAssetsLoading(false);
    setAssetsError("");
    setSelectedAssetIds([]);
    setMainImageId("");
    setPreviewUrls({});
  }, []);

  const openProjectInternal = useCallback(
    async (projectId: string, session: number) => {
      const activeBridge = getCapsuleCreateBridge();
      const token = getAuthToken();
      if (!activeBridge || !token) return;
      const seq = ++seqRef.current;
      setBusy(true);
      setErrorText("");
      setNoticeText("");
      try {
        const raw = await activeBridge.invoke(token, {
          op: "read",
          projectId,
        });
        if (session !== sessionRef.current || seq !== seqRef.current) return;
        const reply = parseReadReply(raw);
        if (!reply) {
          failWith(t("capsuleCreate.errorInvalidReply"));
          return;
        }
        if (!reply.ok) {
          failWith(errorTextFor(reply.code));
          return;
        }
        setPendingQuote(null);
        applyProject(reply.project);
        setNoticeText(t("capsuleCreate.restoredNotice"));
      } catch {
        if (session === sessionRef.current && seq === seqRef.current) {
          failWith(t("capsuleCreate.errorRequestFailed"));
        }
      } finally {
        if (session === sessionRef.current && seq === seqRef.current) {
          setBusy(false);
        }
      }
    },
    [applyProject, errorTextFor, failWith, t],
  );

  const loadProjects = useCallback(async () => {
    const activeBridge = getCapsuleCreateBridge();
    const token = getAuthToken();
    if (!activeBridge) return;
    if (!token) return;
    const session = sessionRef.current;
    const seq = ++seqRef.current;
    try {
      const raw = await activeBridge.invoke(token, { op: "list" });
      if (session !== sessionRef.current || seq !== seqRef.current) return;
      const reply = parseListReply(raw);
      if (!reply || !reply.ok) return;
      setProjects(reply.projects);
      let last: string | null = null;
      try {
        last = localStorage.getItem(lastProjectStorageKey(accountKey));
      } catch {
        last = null;
      }
      if (last && reply.projects.includes(last)) {
        await openProjectInternal(last, session);
      }
    } catch {
      // A missing list does not block starting a new original project.
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [accountKey]);

  useEffect(() => {
    sessionRef.current += 1;
    resetWorkbench();
    if (!getCapsuleCreateBridge()) return;
    void loadProjects();
    return () => {
      // Leaving the entry drops every late response from this session.
      sessionRef.current += 1;
      seqRef.current += 1;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [accountKey, projectKey]);

  const filterProducts = useMemo(() => {
    const keyword = productKeyword.trim().toLowerCase();
    if (!keyword) return products;
    return products.filter((product) => {
      const haystack = `${product.name} ${product.model ?? ""}`.toLowerCase();
      return haystack.includes(keyword);
    });
  }, [productKeyword, products]);

  const loadProducts = async () => {
    if (!libraryAvailable) return;
    setProductsLoading(true);
    setProductsError("");
    try {
      const list = await localLibrary.listProducts();
      setProducts(Array.isArray(list) ? list : []);
    } catch {
      setProductsError(t("capsuleCreate.libraryUnavailable"));
    } finally {
      setProductsLoading(false);
    }
  };

  const clearSelection = () => {
    selectionEpochRef.current += 1;
    setSelectedProductId("");
    setAssets([]);
    setAssetsError("");
    setSelectedAssetIds([]);
    setMainImageId("");
    setPreviewUrls({});
    setPendingQuote(null);
  };

  const chooseProduct = async (product: LocalProduct) => {
    selectionEpochRef.current += 1;
    setSelectedProductId(product.id);
    setSelectedAssetIds([]);
    setMainImageId("");
    setPreviewUrls({});
    setAssets([]);
    setAssetsError("");
    setPendingQuote(null);
    setAssetsLoading(true);
    const epoch = selectionEpochRef.current;
    try {
      const list = await localLibrary.productAssets(product.id);
      if (epoch !== selectionEpochRef.current) return;
      setAssets(Array.isArray(list) ? list : []);
    } catch {
      if (epoch === selectionEpochRef.current) {
        setAssetsError(t("capsuleCreate.assetsLoadFailed"));
      }
    } finally {
      if (epoch === selectionEpochRef.current) setAssetsLoading(false);
    }
  };

  const toggleAsset = (assetId: string) => {
    selectionEpochRef.current += 1;
    setPendingQuote(null);
    if (selectedAssetIds.includes(assetId)) {
      setSelectedAssetIds(selectedAssetIds.filter((id) => id !== assetId));
      if (mainImageId === assetId) setMainImageId("");
    } else if (selectedAssetIds.length < MAX_CREATE_ASSETS) {
      setSelectedAssetIds([...selectedAssetIds, assetId]);
    }
  };

  const chooseMainImage = (assetId: string) => {
    selectionEpochRef.current += 1;
    setPendingQuote(null);
    setMainImageId(assetId);
  };

  const previewAsset = async (assetId: string) => {
    if (previewUrls[assetId]) return;
    const url = await localLibrary.previewUrl(assetId);
    if (url) setPreviewUrls((previous) => ({ ...previous, [assetId]: url }));
  };

  const buildSelection = ():
    | { ok: true; selection?: CapsuleCreateSelection }
    | { ok: false; message: string } => {
    if (!selectedProductId) return { ok: true };
    if (
      selectedAssetIds.length < 1 ||
      selectedAssetIds.length > MAX_CREATE_ASSETS
    ) {
      return { ok: false, message: t("capsuleCreate.selectionAssetsRequired") };
    }
    const mainAsset = assets.find((asset) => asset.id === mainImageId);
    if (!mainAsset || !selectedAssetIds.includes(mainImageId)) {
      return {
        ok: false,
        message: t("capsuleCreate.selectionMainImageRequired"),
      };
    }
    if (!mainImageEligible(mainAsset)) {
      return {
        ok: false,
        message: t("capsuleCreate.errorMainImageUnavailable"),
      };
    }
    const selection: CapsuleCreateSelection = {
      productId: selectedProductId,
      assetIds: [...selectedAssetIds],
      mainImageId,
    };
    return isCreationSelection(selection)
      ? { ok: true, selection }
      : { ok: false, message: t("capsuleCreate.errorInvalidSelection") };
  };

  const quoteNew = async () => {
    const activeBridge = getCapsuleCreateBridge();
    if (!activeBridge || busy) return;
    const token = getAuthToken();
    if (!token) {
      failWith(t("capsuleCreate.loginRequired"));
      return;
    }
    const clean = text.trim();
    if (!isValidCreateText(text)) {
      failWith(
        clean
          ? t("capsuleCreate.briefTooLong", { max: MAX_CREATE_TEXT_LENGTH })
          : t("capsuleCreate.briefRequired"),
      );
      return;
    }
    const built = buildSelection();
    if (!built.ok) {
      failWith(built.message);
      return;
    }
    const session = sessionRef.current;
    const seq = ++seqRef.current;
    const epoch = selectionEpochRef.current;
    setBusy(true);
    setErrorText("");
    setNoticeText("");
    try {
      const request: CapsuleCreateRequest = {
        op: "quote",
        expectedRevision: 0,
        text: clean,
        aspectRatio,
        ...(built.selection ? { selection: built.selection } : {}),
      };
      const raw = await activeBridge.invoke(token, request);
      if (session !== sessionRef.current || seq !== seqRef.current) return;
      if (epoch !== selectionEpochRef.current) {
        setNoticeText(t("capsuleCreate.staleIgnored"));
        return;
      }
      const reply = parseQuoteReply(raw);
      if (!reply) {
        failWith(t("capsuleCreate.errorInvalidReply"));
        return;
      }
      if (!reply.ok) {
        failWith(errorTextFor(reply.code));
        return;
      }
      const product = built.selection
        ? products.find((item) => item.id === built.selection?.productId)
        : undefined;
      const mainImage = built.selection
        ? assets.find((item) => item.id === built.selection?.mainImageId)
        : undefined;
      setPendingQuote({
        projectId: reply.projectId,
        billing: reply.billing,
        expiresAt: reply.expiresAt,
        baseRevision: 0,
        kind: "new",
        text: clean,
        summary: built.selection
          ? {
              productName: product?.name ?? built.selection.productId,
              mainImageName: mainImage?.filename ?? built.selection.mainImageId,
              assetCount: built.selection.assetIds.length,
            }
          : null,
      });
      setNoticeText(t("capsuleCreate.quoteReady"));
    } catch {
      if (session === sessionRef.current && seq === seqRef.current) {
        failWith(t("capsuleCreate.errorRequestFailed"));
      }
    } finally {
      if (session === sessionRef.current && seq === seqRef.current) {
        setBusy(false);
      }
    }
  };

  const lastTurn =
    project && project.turns.length > 0
      ? project.turns[project.turns.length - 1]
      : null;
  const currentRevision = lastTurn ? lastTurn.draft.revision : 0;
  const hasUnknownOutcome = Boolean(
    project &&
      (project.uncertain ||
        project.jobs.some((job) => job.status === "unknown")),
  );
  const hasRunningJob = Boolean(
    project && project.jobs.some((job) => job.status === "running"),
  );

  const quoteEdit = async () => {
    const activeBridge = getCapsuleCreateBridge();
    if (!activeBridge || busy) return;
    if (!project || !lastTurn) return;
    const token = getAuthToken();
    if (!token) {
      failWith(t("capsuleCreate.loginRequired"));
      return;
    }
    if (!selectedShotId) {
      failWith(t("capsuleCreate.editShotRequired"));
      return;
    }
    const clean = editText.trim();
    if (!clean) {
      failWith(t("capsuleCreate.editRequired"));
      return;
    }
    if (clean.length > MAX_CREATE_TEXT_LENGTH) {
      failWith(
        t("capsuleCreate.briefTooLong", { max: MAX_CREATE_TEXT_LENGTH }),
      );
      return;
    }
    const session = sessionRef.current;
    const seq = ++seqRef.current;
    setBusy(true);
    setErrorText("");
    setNoticeText("");
    try {
      const raw = await activeBridge.invoke(token, {
        op: "quote",
        projectId: project.id,
        expectedRevision: currentRevision,
        text: clean,
        aspectRatio: lastTurn.draft.aspectRatio,
        sceneId: selectedShotId,
      });
      if (session !== sessionRef.current || seq !== seqRef.current) return;
      const reply = parseQuoteReply(raw);
      if (!reply) {
        failWith(t("capsuleCreate.errorInvalidReply"));
        return;
      }
      if (!reply.ok) {
        failWith(errorTextFor(reply.code));
        return;
      }
      setPendingQuote({
        projectId: reply.projectId,
        billing: reply.billing,
        expiresAt: reply.expiresAt,
        baseRevision: currentRevision,
        kind: "edit",
        text: clean,
        sceneId: selectedShotId,
      });
      setNoticeText(t("capsuleCreate.quoteReady"));
    } catch {
      if (session === sessionRef.current && seq === seqRef.current) {
        failWith(t("capsuleCreate.errorRequestFailed"));
      }
    } finally {
      if (session === sessionRef.current && seq === seqRef.current) {
        setBusy(false);
      }
    }
  };

  const confirmQuote = async (ack: CapsuleBillingAck) => {
    const activeBridge = getCapsuleCreateBridge();
    if (!activeBridge || busy || !pendingQuote) return;
    const token = getAuthToken();
    if (!token) {
      failWith(t("capsuleCreate.loginRequired"));
      return;
    }
    const pending = pendingQuote;
    const session = sessionRef.current;
    const seq = ++seqRef.current;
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
        failWith(t("capsuleCreate.errorInvalidReply"));
        return;
      }
      setPendingQuote(null);
      if (reply.ok) {
        applyProject(reply.project);
        setText("");
        setProduceConfirmed(false);
        setNoticeText(t("capsuleCreate.planConfirmed"));
        return;
      }
      if (reply.project) applyProject(reply.project);
      if (reply.code === "RECONCILE_REQUIRED") {
        failWith(errorTextFor(reply.code));
        await openProjectInternal(pending.projectId, session);
        return;
      }
      failWith(errorTextFor(reply.code));
    } catch {
      if (session === sessionRef.current && seq === seqRef.current) {
        failWith(t("capsuleCreate.errorRequestFailed"));
      }
    } finally {
      if (session === sessionRef.current && seq === seqRef.current) {
        setBusy(false);
      }
    }
  };

  const produce = async () => {
    const activeBridge = getCapsuleCreateBridge();
    if (!activeBridge || busy || !project || !lastTurn) return;
    const token = getAuthToken();
    if (!token) {
      failWith(t("capsuleCreate.loginRequired"));
      return;
    }
    if (pendingQuote) {
      failWith(t("capsuleCreate.errorConfirmPlan"));
      return;
    }
    const credits = maxCredits.trim();
    if (!isValidCreateCredits(credits)) {
      failWith(t("capsuleCreate.maxCreditsInvalid"));
      return;
    }
    if (!produceConfirmed) {
      failWith(t("capsuleCreate.produceConfirmRequired"));
      return;
    }
    const session = sessionRef.current;
    const seq = ++seqRef.current;
    setBusy(true);
    setErrorText("");
    setNoticeText("");
    try {
      const raw = await activeBridge.invoke(token, {
        op: "produce",
        projectId: project.id,
        expectedRevision: currentRevision,
        confirmed: true,
        maxCredits: credits,
      });
      if (session !== sessionRef.current || seq !== seqRef.current) return;
      const reply = parseProjectReply(raw);
      if (!reply) {
        failWith(t("capsuleCreate.errorInvalidReply"));
        return;
      }
      if (reply.project) applyProject(reply.project);
      setProduceConfirmed(false);
      if (reply.ok) {
        setNoticeText(t("capsuleCreate.producedNotice"));
        return;
      }
      failWith(errorTextFor(reply.code));
      if (reply.code === "RECONCILE_REQUIRED") {
        await openProjectInternal(project.id, session);
      }
    } catch {
      if (session === sessionRef.current && seq === seqRef.current) {
        failWith(t("capsuleCreate.errorRequestFailed"));
      }
    } finally {
      if (session === sessionRef.current && seq === seqRef.current) {
        setBusy(false);
      }
    }
  };

  const exportJob = async (jobId: string) => {
    const activeBridge = getCapsuleCreateBridge();
    if (!activeBridge || busy || !project || exportingJobId) return;
    const token = getAuthToken();
    if (!token) {
      failWith(t("capsuleCreate.loginRequired"));
      return;
    }
    const session = sessionRef.current;
    const seq = ++seqRef.current;
    setBusy(true);
    setExportingJobId(jobId);
    setErrorText("");
    setNoticeText("");
    try {
      const raw = await activeBridge.invoke(token, {
        op: "export",
        projectId: project.id,
        jobId,
      });
      if (session !== sessionRef.current || seq !== seqRef.current) return;
      const reply = parseExportReply(raw);
      if (!reply) {
        failWith(t("capsuleCreate.errorInvalidReply"));
        return;
      }
      if (reply.ok) {
        setNoticeText(t("capsuleCreate.exportedNotice"));
        return;
      }
      if (reply.code === "EXPORT_CANCELLED") {
        setNoticeText(t("capsuleCreate.exportCancelled"));
        return;
      }
      failWith(errorTextFor(reply.code));
    } catch {
      if (session === sessionRef.current && seq === seqRef.current) {
        failWith(t("capsuleCreate.errorRequestFailed"));
      }
    } finally {
      if (session === sessionRef.current && seq === seqRef.current) {
        setBusy(false);
        setExportingJobId(null);
      }
    }
  };

  const openProject = (projectId: string) => {
    if (busy) return;
    setPendingQuote(null);
    setSelectedShotId(null);
    setEditText("");
    setProduceConfirmed(false);
    setErrorText("");
    setNoticeText("");
    void openProjectInternal(projectId, sessionRef.current);
  };

  const startNewProject = () => {
    seqRef.current += 1;
    setProject(null);
    setPendingQuote(null);
    setSelectedShotId(null);
    setEditText("");
    setProduceConfirmed(false);
    setMaxCredits("");
    setErrorText("");
    setNoticeText("");
    try {
      localStorage.removeItem(lastProjectStorageKey(accountKey));
    } catch {
      // Ignore storage failures.
    }
  };

  const selectedShot =
    lastTurn && selectedShotId
      ? lastTurn.draft.shots.find((shot) => shot.id === selectedShotId) ?? null
      : null;
  const lastJob =
    project && project.jobs.length > 0
      ? project.jobs[project.jobs.length - 1]
      : null;

  if (!bridge) {
    return (
      <Card>
        <Alert
          type="warning"
          showIcon
          message={t("capsuleCreate.unavailableTitle")}
          description={t("capsuleCreate.unavailableDesc")}
          action={
            <Button onClick={onExit}>{t("capsuleCreate.backToWizard")}</Button>
          }
        />
      </Card>
    );
  }

  const renderDraftShots = (
    draft: CapsuleConversationDraft,
    interactive: boolean,
  ) => (
    <Space direction="vertical" size="small" style={{ width: "100%" }}>
      {draft.shots.map((shot) => {
        const active = interactive && shot.id === selectedShotId;
        return (
          <button
            key={shot.id}
            type="button"
            aria-pressed={active}
            disabled={!interactive}
            aria-label={t("capsuleCreate.selectShotLabel", { id: shot.id })}
            onClick={() => {
              if (interactive) {
                setSelectedShotId(shot.id);
                setEditText("");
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
              <Typography.Text type="secondary">
                {t("capsuleCreate.shotMeta", { seconds: shot.seconds })}
              </Typography.Text>
              {shot.kind && (
                <Tag color={shot.kind === "video" ? "blue" : "default"}>
                  {t(
                    shot.kind === "video"
                      ? "capsuleCreate.shotKindVideo"
                      : "capsuleCreate.shotKindStill",
                  )}
                </Tag>
              )}
            </Space>
            <div>{shot.description}</div>
          </button>
        );
      })}
    </Space>
  );

  return (
    <Space direction="vertical" size="middle" style={{ width: "100%" }}>
      <Alert
        type="info"
        showIcon
        message={t("capsuleCreate.noticeTitle")}
        description={t("capsuleCreate.noticeDesc")}
      />
      <Space wrap>
        <Button onClick={onExit}>{t("capsuleCreate.backToWizard")}</Button>
        {projects.length > 0 && (
          <Select
            aria-label={t("capsuleCreate.projectSelectLabel")}
            style={{ minWidth: 300 }}
            placeholder={t("capsuleCreate.projectSelectPlaceholder")}
            value={project?.id}
            disabled={busy}
            options={projects.map((id) => ({ value: id, label: id }))}
            onChange={(value) => openProject(String(value))}
          />
        )}
        {project && (
          <Button disabled={busy} onClick={startNewProject}>
            {t("capsuleCreate.newProject")}
          </Button>
        )}
        {project && (
          <Tag>
            {t("capsuleCreate.projectTag", { id: project.id.slice(0, 8) })}
          </Tag>
        )}
        {project && (
          <Tag color="blue">
            {t("capsuleCreate.versionTag", { revision: currentRevision })}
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
      {hasUnknownOutcome && (
        <Alert
          type="warning"
          showIcon
          message={t("capsuleCreate.reconcileTitle")}
          description={t("capsuleCreate.reconcileDesc")}
        />
      )}
      <Row gutter={[16, 16]}>
        <Col xs={24} lg={11}>
          <Card size="small" title={t("capsuleCreate.leftTitle")}>
            <Space direction="vertical" size="small" style={{ width: "100%" }}>
              {pendingQuote ? (
                <Space
                  direction="vertical"
                  size="small"
                  style={{ width: "100%" }}
                >
                  <Card
                    size="small"
                    title={t("capsuleCreate.quoteSummaryTitle")}
                  >
                    <Space
                      direction="vertical"
                      size={2}
                      style={{ width: "100%" }}
                    >
                      <Typography.Text>
                        {pendingQuote.kind === "edit"
                          ? t("capsuleCreate.quoteSummaryEditTarget", {
                              id: pendingQuote.sceneId ?? "—",
                              text: pendingQuote.text,
                            })
                          : t("capsuleCreate.quoteSummaryBrief", {
                              text: pendingQuote.text,
                            })}
                      </Typography.Text>
                      {pendingQuote.kind === "new" &&
                        (pendingQuote.summary ? (
                          <>
                            <Typography.Text>
                              {t("capsuleCreate.quoteSummaryProduct", {
                                product: pendingQuote.summary.productName,
                                count: pendingQuote.summary.assetCount,
                              })}
                            </Typography.Text>
                            <Typography.Text>
                              {t("capsuleCreate.quoteSummaryMainImage", {
                                image: pendingQuote.summary.mainImageName,
                              })}
                            </Typography.Text>
                          </>
                        ) : (
                          <Typography.Text type="secondary">
                            {t("capsuleCreate.quoteSummaryNoProduct")}
                          </Typography.Text>
                        ))}
                    </Space>
                  </Card>
                  <BillingQuoteConfirm
                    billing={pendingQuote.billing}
                    busy={busy}
                    onConfirm={(ack) => void confirmQuote(ack)}
                    onDismiss={() => setPendingQuote(null)}
                  />
                  <Typography.Text type="secondary" style={{ fontSize: 12 }}>
                    {t("capsuleCreate.quoteExpiry", {
                      minutes: Math.max(
                        0,
                        Math.ceil(
                          (pendingQuote.expiresAt - Date.now()) / 60000,
                        ),
                      ),
                    })}
                  </Typography.Text>
                </Space>
              ) : !project ? (
                <Space
                  direction="vertical"
                  size="small"
                  style={{ width: "100%" }}
                >
                  <Typography.Text>
                    {t("capsuleCreate.greeting")}
                  </Typography.Text>
                  <Input.TextArea
                    aria-label={t("capsuleCreate.briefLabel")}
                    value={text}
                    maxLength={MAX_CREATE_TEXT_LENGTH}
                    autoSize={{ minRows: 2, maxRows: 5 }}
                    placeholder={t("capsuleCreate.briefPlaceholder")}
                    onChange={(event) => setText(event.target.value)}
                    disabled={busy}
                  />
                  <Space wrap>
                    <Typography.Text>
                      {t("capsuleCreate.ratioLabel")}
                    </Typography.Text>
                    <Radio.Group
                      value={aspectRatio}
                      disabled={busy}
                      onChange={(event) =>
                        setAspectRatio(
                          event.target.value as CapsuleConversationAspectRatio,
                        )
                      }
                    >
                      <Radio.Button value="9:16">
                        {t("capsuleCreate.ratioPortrait")}
                      </Radio.Button>
                      <Radio.Button value="16:9">
                        {t("capsuleCreate.ratioLandscape")}
                      </Radio.Button>
                    </Radio.Group>
                  </Space>
                  <Card
                    size="small"
                    title={t("capsuleCreate.selectionTitle")}
                    extra={
                      selectedProductId ? (
                        <Button
                          size="small"
                          disabled={busy}
                          onClick={clearSelection}
                        >
                          {t("capsuleCreate.selectionClear")}
                        </Button>
                      ) : undefined
                    }
                  >
                    {!libraryAvailable ? (
                      <Typography.Text type="secondary">
                        {t("capsuleCreate.libraryUnavailableTextOnly")}
                      </Typography.Text>
                    ) : (
                      <Space
                        direction="vertical"
                        size="small"
                        style={{ width: "100%" }}
                      >
                        <Typography.Text type="secondary">
                          {t("capsuleCreate.selectionHint")}
                        </Typography.Text>
                        <Space wrap>
                          <Input
                            allowClear
                            style={{ width: 240 }}
                            value={productKeyword}
                            disabled={busy}
                            placeholder={t(
                              "capsuleCreate.productKeywordPlaceholder",
                            )}
                            aria-label={t("capsuleCreate.productKeywordLabel")}
                            onChange={(event) =>
                              setProductKeyword(event.target.value)
                            }
                          />
                          <Button
                            loading={productsLoading}
                            disabled={busy}
                            onClick={() => void loadProducts()}
                          >
                            {t("capsuleCreate.loadProducts")}
                          </Button>
                        </Space>
                        {productsError && (
                          <Typography.Text type="danger">
                            {productsError}
                          </Typography.Text>
                        )}
                        {products.length > 0 && (
                          <Space wrap size="small">
                            {filterProducts.length === 0 ? (
                              <Typography.Text type="secondary">
                                {t("capsuleCreate.noMatchingProducts")}
                              </Typography.Text>
                            ) : (
                              filterProducts.map((product) => (
                                <Button
                                  key={product.id}
                                  size="small"
                                  type={
                                    product.id === selectedProductId
                                      ? "primary"
                                      : "default"
                                  }
                                  disabled={busy}
                                  onClick={() => void chooseProduct(product)}
                                >
                                  {product.model
                                    ? `${product.name} · ${product.model}`
                                    : product.name}
                                </Button>
                              ))
                            )}
                          </Space>
                        )}
                        {selectedProductId && (
                          <Space
                            direction="vertical"
                            size="small"
                            style={{ width: "100%" }}
                          >
                            {assetsLoading ? (
                              <Spin size="small" />
                            ) : assetsError ? (
                              <Typography.Text type="danger">
                                {assetsError}
                              </Typography.Text>
                            ) : assets.length === 0 ? (
                              <Typography.Text type="secondary">
                                {t("capsuleCreate.productHasNoAssets")}
                              </Typography.Text>
                            ) : (
                              <>
                                <Typography.Text type="secondary">
                                  {t("capsuleCreate.assetsSelectedCount", {
                                    count: selectedAssetIds.length,
                                    total: assets.length,
                                  })}
                                </Typography.Text>
                                {!assets.some(
                                  (asset) =>
                                    mainImageEligible(asset) &&
                                    selectedAssetIds.includes(asset.id),
                                ) && (
                                  <Typography.Text type="warning">
                                    {t("capsuleCreate.mainImageHint")}
                                  </Typography.Text>
                                )}
                                <Space
                                  direction="vertical"
                                  size="small"
                                  style={{ width: "100%" }}
                                >
                                  {assets.map((asset) => {
                                    const checked = selectedAssetIds.includes(
                                      asset.id,
                                    );
                                    const eligible = mainImageEligible(asset);
                                    return (
                                      <div
                                        key={asset.id}
                                        style={{
                                          padding: "6px 8px",
                                          borderRadius: 6,
                                          border: "1px solid #f0f0f0",
                                        }}
                                      >
                                        <Space wrap size="small">
                                          <Checkbox
                                            checked={checked}
                                            disabled={busy}
                                            onChange={() =>
                                              toggleAsset(asset.id)
                                            }
                                          >
                                            {asset.filename}
                                          </Checkbox>
                                          <Typography.Text
                                            type="secondary"
                                            style={{ fontSize: 12 }}
                                          >
                                            {asset.mediaType}
                                            {asset.usage
                                              ? ` · ${asset.usage}`
                                              : ""}
                                          </Typography.Text>
                                          <Radio
                                            checked={mainImageId === asset.id}
                                            disabled={
                                              busy || !eligible || !checked
                                            }
                                            onChange={() =>
                                              chooseMainImage(asset.id)
                                            }
                                          >
                                            {t("capsuleCreate.mainImageLabel")}
                                          </Radio>
                                          <Button
                                            size="small"
                                            type="link"
                                            onClick={() =>
                                              void previewAsset(asset.id)
                                            }
                                          >
                                            {t("capsuleCreate.previewAsset")}
                                          </Button>
                                          {previewUrls[asset.id] && (
                                            <img
                                              src={previewUrls[asset.id]}
                                              alt={asset.filename}
                                              style={{
                                                width: 96,
                                                height: 96,
                                                objectFit: "contain",
                                                borderRadius: 6,
                                                border: "1px solid #f0f0f0",
                                              }}
                                            />
                                          )}
                                        </Space>
                                        {asset.description && (
                                          <div>
                                            <Typography.Text type="secondary">
                                              {asset.description}
                                            </Typography.Text>
                                          </div>
                                        )}
                                      </div>
                                    );
                                  })}
                                </Space>
                              </>
                            )}
                          </Space>
                        )}
                      </Space>
                    )}
                  </Card>
                  <Button
                    type="primary"
                    loading={busy}
                    onClick={() => void quoteNew()}
                  >
                    {t("capsuleCreate.requestQuote")}
                  </Button>
                </Space>
              ) : (
                <Space
                  direction="vertical"
                  size="middle"
                  style={{ width: "100%" }}
                >
                  {project.turns.length === 0 && (
                    <Typography.Text type="secondary">
                      {t("capsuleCreate.noTurns")}
                    </Typography.Text>
                  )}
                  {project.turns.map((turn, index) => (
                    <div
                      key={`${turn.draft.revision}-${index}`}
                      style={{
                        padding: "8px 10px",
                        borderRadius: 8,
                        border: "1px solid #f0f0f0",
                      }}
                    >
                      <Space
                        direction="vertical"
                        size={4}
                        style={{ width: "100%" }}
                      >
                        <Typography.Text strong>
                          {t("capsuleCreate.turnLabel", {
                            revision: turn.draft.revision,
                          })}
                        </Typography.Text>
                        <Typography.Text>
                          {t("capsuleCreate.turnRequest", { text: turn.text })}
                        </Typography.Text>
                        {turn.sceneId && (
                          <Tag>
                            {t("capsuleCreate.turnScene", {
                              id: turn.sceneId,
                            })}
                          </Tag>
                        )}
                        {turn.billing && (
                          <BillingStatus billing={turn.billing} />
                        )}
                      </Space>
                    </div>
                  ))}
                  {lastTurn && (
                    <Space
                      direction="vertical"
                      size="small"
                      style={{ width: "100%" }}
                    >
                      <Typography.Text type="secondary">
                        {selectedShot
                          ? t("capsuleCreate.selectedContext", {
                              id: selectedShot.id,
                            })
                          : t("capsuleCreate.noSelection")}
                      </Typography.Text>
                      <Input.TextArea
                        aria-label={t("capsuleCreate.editPlaceholder")}
                        value={editText}
                        maxLength={MAX_CREATE_TEXT_LENGTH}
                        autoSize={{ minRows: 2, maxRows: 4 }}
                        placeholder={t("capsuleCreate.editPlaceholder")}
                        onChange={(event) => setEditText(event.target.value)}
                        disabled={busy || !selectedShot || hasUnknownOutcome}
                      />
                      <Button
                        type="primary"
                        loading={busy}
                        disabled={
                          !selectedShot ||
                          !editText.trim() ||
                          hasUnknownOutcome ||
                          hasRunningJob
                        }
                        onClick={() => void quoteEdit()}
                      >
                        {t("capsuleCreate.requestEditQuote")}
                      </Button>
                    </Space>
                  )}
                  {lastTurn && (
                    <Card size="small" title={t("capsuleCreate.produceTitle")}>
                      <Space
                        direction="vertical"
                        size="small"
                        style={{ width: "100%" }}
                      >
                        <Typography.Text type="secondary">
                          {t("capsuleCreate.produceHint")}
                        </Typography.Text>
                        <Input
                          value={maxCredits}
                          disabled={busy || hasUnknownOutcome || hasRunningJob}
                          placeholder={t("capsuleCreate.maxCreditsPlaceholder")}
                          aria-label={t("capsuleCreate.maxCreditsLabel")}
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
                          {t("capsuleCreate.produceConfirmLabel", {
                            credits: maxCredits.trim() || "—",
                          })}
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
                          {t("capsuleCreate.produceButton")}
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
          <Card size="small" title={t("capsuleCreate.rightTitle")}>
            {!lastTurn ? (
              <Empty description={t("capsuleCreate.emptyPreview")} />
            ) : (
              <Space
                direction="vertical"
                size="middle"
                style={{ width: "100%" }}
              >
                <Space wrap size="small">
                  <Tag>
                    {t("capsuleCreate.versionTag", {
                      revision: lastTurn.draft.revision,
                    })}
                  </Tag>
                  <Tag>
                    {t("capsuleCreate.aspectTag", {
                      ratio: lastTurn.draft.aspectRatio,
                    })}
                  </Tag>
                  {project?.selection && (
                    <Tag color="blue">
                      {t("capsuleCreate.selectionTag", {
                        count: project.selection.assetIds.length,
                        main: project.selection.mainImageId.slice(0, 8),
                      })}
                    </Tag>
                  )}
                </Space>
                <Typography.Text>
                  {t("capsuleCreate.briefPrefix", {
                    brief: lastTurn.draft.brief,
                  })}
                </Typography.Text>
                {renderDraftShots(lastTurn.draft, true)}
                {lastTurn.draft.shots.length > MAX_CREATE_SHOTS && (
                  <Typography.Text type="danger">
                    {t("capsuleCreate.errorInvalidReply")}
                  </Typography.Text>
                )}
                {project && project.jobs.length > 0 && (
                  <div>
                    <Typography.Text strong>
                      {t("capsuleCreate.jobsTitle")}
                    </Typography.Text>
                    <Space
                      direction="vertical"
                      size="small"
                      style={{ width: "100%", marginTop: 8 }}
                    >
                      {project.jobs.map((job) => (
                        <Space key={job.id} wrap size="small">
                          <Tag color={JOB_TAG_COLORS[job.status] ?? "default"}>
                            {t(`capsuleCreate.jobStatus.${job.status}`)}
                          </Tag>
                          <Typography.Text type="secondary">
                            {t("capsuleCreate.jobMeta", {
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
                              disabled={busy}
                              loading={exportingJobId === job.id}
                              onClick={() => void exportJob(job.id)}
                            >
                              {t("capsuleCreate.exportButton")}
                            </Button>
                          )}
                        </Space>
                      ))}
                    </Space>
                  </div>
                )}
                {lastJob && lastJob.status === "running" && (
                  <Space size="small">
                    <Spin size="small" />
                    <Typography.Text type="secondary">
                      {t("capsuleCreate.producing")}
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
