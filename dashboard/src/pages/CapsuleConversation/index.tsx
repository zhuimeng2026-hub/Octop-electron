import { useCallback, useEffect, useRef, useState } from "react";
import {
  Alert,
  Button,
  Card,
  Col,
  Empty,
  Input,
  Row,
  Space,
  Spin,
  Tag,
  Typography,
} from "antd";
import { useTranslation } from "react-i18next";
import type {
  CapsuleConversationAspectRatio,
  CapsuleConversationDraft,
  CapsuleConversationRequestV1,
} from "../../utils/desktopBridge";
import {
  LocalLibraryBridgeError,
  isLocalLibraryAvailable,
  localLibrary,
  type CapsuleLibraryContext,
} from "../../api/localLibrary";
import { resolveCapsuleConversationAdapter } from "./adapter";
import {
  MAX_BRIEF_LENGTH,
  MAX_EDIT_LENGTH,
  isCapsuleConversationDraft,
  isCapsuleLibraryContext,
} from "./validation";

const ERROR_CODES: readonly string[] = [
  "INVALID_INPUT",
  "STALE_REVISION",
  "SCENE_NOT_FOUND",
  "PRODUCT_NOT_FOUND",
  "ASSET_NOT_FOUND",
  "ASSET_NOT_OWNED",
  "ASSET_LIMIT_EXCEEDED",
  "LIBRARY_UNAVAILABLE",
  "AUTH_REQUIRED",
  "LOCAL_LIBRARY_UNAVAILABLE",
];

type ConversationReply =
  | {
      ok: true;
      simulation: true;
      draft: CapsuleConversationDraft;
      context?: CapsuleLibraryContext;
    }
  | { ok: false; code: string };

type TranscriptEntry = {
  id: number;
  role: "assistant" | "user";
  text: string;
  tone?: "error";
};

export interface CapsuleConversationProps {
  /** Identifies the wizard project; changing it clears the selection and session. */
  projectKey: string;
  /** Leave the conversation surface and return to the original wizard. */
  onExit: () => void;
  /** Explicit product picked in the original wizard; empty when none was chosen. */
  productId?: string;
  /** Explicit assets picked in the original wizard; 1..200 unique ids enable library context. */
  assetIds?: string[];
}

export default function CapsuleConversation({
  projectKey,
  onExit,
  productId = "",
  assetIds,
}: CapsuleConversationProps) {
  const { t } = useTranslation();
  const [adapter] = useState(() =>
    resolveCapsuleConversationAdapter(import.meta.env.DEV),
  );
  const [messages, setMessages] = useState<TranscriptEntry[]>([]);
  const [draft, setDraft] = useState<CapsuleConversationDraft | null>(null);
  const [history, setHistory] = useState<CapsuleConversationDraft[]>([]);
  const [selectedShotId, setSelectedShotId] = useState<string | null>(null);
  const [pendingBrief, setPendingBrief] = useState<string | null>(null);
  const [confirmedRevision, setConfirmedRevision] = useState<number | null>(
    null,
  );
  const [briefInput, setBriefInput] = useState("");
  const [editInput, setEditInput] = useState("");
  const [busy, setBusy] = useState(false);
  const [errorText, setErrorText] = useState("");
  const [staleNotice, setStaleNotice] = useState("");
  const [libraryContext, setLibraryContext] =
    useState<CapsuleLibraryContext | null>(null);

  const sessionRef = useRef(0);
  const seqRef = useRef(0);
  const msgIdRef = useRef(0);
  const busyRef = useRef(false);
  const draftRef = useRef<CapsuleConversationDraft | null>(null);

  const libraryAvailable = isLocalLibraryAvailable();
  const libraryAssetIds = Array.from(new Set(assetIds ?? [])).slice(0, 200);
  const libraryMode =
    libraryAvailable && productId.length > 0 && libraryAssetIds.length > 0;
  const libraryAssetsMissing =
    libraryAvailable && productId.length > 0 && libraryAssetIds.length === 0;

  // Switching project clears the selection and invalidates every in-flight
  // request from the previous session. The default wizard state is untouched.
  useEffect(() => {
    sessionRef.current += 1;
    seqRef.current += 1;
    msgIdRef.current = 0;
    busyRef.current = false;
    draftRef.current = null;
    setMessages([]);
    setDraft(null);
    setHistory([]);
    setSelectedShotId(null);
    setPendingBrief(null);
    setConfirmedRevision(null);
    setBriefInput("");
    setEditInput("");
    setBusy(false);
    setErrorText("");
    setStaleNotice("");
    setLibraryContext(null);
  }, [projectKey]);

  const appendMessage = useCallback((message: Omit<TranscriptEntry, "id">) => {
    msgIdRef.current += 1;
    setMessages((previous) => [
      ...previous,
      { ...message, id: msgIdRef.current },
    ]);
  }, []);

  const errorMessageFor = useCallback(
    (code: string) => {
      switch (code) {
        case "INVALID_INPUT":
          return t("capsuleConversation.errorInvalidInput");
        case "STALE_REVISION":
          return t("capsuleConversation.errorStaleRevision");
        case "SCENE_NOT_FOUND":
          return t("capsuleConversation.errorSceneNotFound");
        case "PRODUCT_NOT_FOUND":
          return t("capsuleConversation.errorProductNotFound");
        case "ASSET_NOT_FOUND":
          return t("capsuleConversation.errorAssetNotFound");
        case "ASSET_NOT_OWNED":
          return t("capsuleConversation.errorAssetNotOwned");
        case "ASSET_LIMIT_EXCEEDED":
          return t("capsuleConversation.errorAssetLimitExceeded");
        case "LIBRARY_UNAVAILABLE":
        case "LOCAL_LIBRARY_UNAVAILABLE":
          return t("capsuleConversation.errorLibraryUnavailable");
        case "AUTH_REQUIRED":
          return t("capsuleConversation.errorAuthRequired");
        default:
          return t("capsuleConversation.errorInvalidReply");
      }
    },
    [t],
  );

  const failWith = useCallback(
    (message: string) => {
      setErrorText(message);
      appendMessage({ role: "assistant", text: message, tone: "error" });
    },
    [appendMessage],
  );

  const handleErrorReply = useCallback(
    (reply: { ok: false; code: string }) => {
      const code = reply.code;
      const message =
        typeof code === "string" && ERROR_CODES.includes(code)
          ? errorMessageFor(code)
          : t("capsuleConversation.errorInvalidReply");
      failWith(message);
    },
    [errorMessageFor, failWith, t],
  );

  const failFromError = useCallback(
    (error: unknown) => {
      if (error instanceof LocalLibraryBridgeError) {
        failWith(
          ERROR_CODES.includes(error.code)
            ? errorMessageFor(error.code)
            : t("capsuleConversation.errorRequestFailed"),
        );
        return;
      }
      failWith(t("capsuleConversation.errorRequestFailed"));
    },
    [errorMessageFor, failWith, t],
  );

  const requestDraft = async (
    brief: string,
    aspectRatio: CapsuleConversationAspectRatio,
  ) => {
    if (!adapter || busyRef.current) return;
    const session = sessionRef.current;
    const seq = ++seqRef.current;
    const baseDraft = draftRef.current;
    busyRef.current = true;
    setBusy(true);
    setErrorText("");
    setStaleNotice("");
    appendMessage({
      role: "user",
      text: t("capsuleConversation.userRatio", {
        ratio:
          aspectRatio === "9:16"
            ? t("capsuleConversation.ratioPortrait")
            : t("capsuleConversation.ratioLandscape"),
      }),
    });
    try {
      const request: CapsuleConversationRequestV1 = {
        op: "draft",
        brief,
        aspectRatio,
      };
      const reply: ConversationReply = libraryMode
        ? await localLibrary.capsuleDraft(request, productId, libraryAssetIds)
        : await adapter.bridge.invoke(request);
      if (session !== sessionRef.current) return;
      if (seq !== seqRef.current || draftRef.current !== baseDraft) {
        setStaleNotice(t("capsuleConversation.staleIgnored"));
        return;
      }
      if (!reply || typeof reply !== "object") {
        failWith(t("capsuleConversation.errorInvalidReply"));
        return;
      }
      if (reply.ok === true) {
        if (
          reply.simulation !== true ||
          !isCapsuleConversationDraft(reply.draft) ||
          (libraryMode && !isCapsuleLibraryContext(reply.context))
        ) {
          failWith(t("capsuleConversation.errorInvalidReply"));
          return;
        }
        draftRef.current = reply.draft;
        setDraft(reply.draft);
        setLibraryContext(reply.context ?? null);
        setHistory([]);
        setPendingBrief(null);
        setSelectedShotId(null);
        setConfirmedRevision(null);
        appendMessage({
          role: "assistant",
          text: t("capsuleConversation.draftReady", {
            revision: reply.draft.revision,
            count: reply.draft.shots.length,
          }),
        });
      } else {
        handleErrorReply(reply);
      }
    } catch (error) {
      if (session !== sessionRef.current) return;
      if (seq !== seqRef.current) {
        setStaleNotice(t("capsuleConversation.staleIgnored"));
        return;
      }
      failFromError(error);
    } finally {
      if (session === sessionRef.current) {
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
    if (clean.length > MAX_BRIEF_LENGTH) {
      setErrorText(t("capsuleConversation.briefTooLong"));
      return;
    }
    setErrorText("");
    setStaleNotice("");
    setBriefInput("");
    setPendingBrief(clean);
    appendMessage({ role: "user", text: clean });
  };

  const chooseRatio = (aspectRatio: CapsuleConversationAspectRatio) => {
    if (!pendingBrief) return;
    void requestDraft(pendingBrief, aspectRatio);
  };

  const submitEdit = async () => {
    if (!adapter || busyRef.current) return;
    const baseDraft = draftRef.current;
    if (!baseDraft || !selectedShotId) return;
    const text = editInput.trim();
    if (!text) {
      setErrorText(t("capsuleConversation.editRequired"));
      return;
    }
    if (text.length > MAX_EDIT_LENGTH) {
      setErrorText(t("capsuleConversation.editTooLong"));
      return;
    }
    const sceneId = selectedShotId;
    const session = sessionRef.current;
    const seq = ++seqRef.current;
    busyRef.current = true;
    setBusy(true);
    setErrorText("");
    setStaleNotice("");
    appendMessage({
      role: "user",
      text: t("capsuleConversation.userEditMessage", { id: sceneId, text }),
    });
    try {
      const request: CapsuleConversationRequestV1 = {
        op: "edit",
        draft: baseDraft,
        expectedRevision: baseDraft.revision,
        sceneId,
        text,
      };
      const reply: ConversationReply = libraryMode
        ? await localLibrary.capsuleDraft(request, productId, libraryAssetIds)
        : await adapter.bridge.invoke(request);
      if (session !== sessionRef.current) return;
      if (seq !== seqRef.current || draftRef.current !== baseDraft) {
        setStaleNotice(t("capsuleConversation.staleIgnored"));
        return;
      }
      if (!reply || typeof reply !== "object") {
        failWith(t("capsuleConversation.errorInvalidReply"));
        return;
      }
      if (reply.ok === true) {
        if (
          reply.simulation !== true ||
          !isCapsuleConversationDraft(reply.draft) ||
          reply.draft.revision <= baseDraft.revision ||
          (libraryMode && !isCapsuleLibraryContext(reply.context))
        ) {
          failWith(t("capsuleConversation.errorInvalidReply"));
          return;
        }
        setHistory((previous) => [...previous, baseDraft]);
        draftRef.current = reply.draft;
        setDraft(reply.draft);
        setLibraryContext(reply.context ?? null);
        setConfirmedRevision(null);
        setEditInput("");
        appendMessage({
          role: "assistant",
          text: t("capsuleConversation.editReady", {
            revision: reply.draft.revision,
            sceneId,
            text,
          }),
        });
      } else {
        handleErrorReply(reply);
      }
    } catch (error) {
      if (session !== sessionRef.current) return;
      if (seq !== seqRef.current) {
        setStaleNotice(t("capsuleConversation.staleIgnored"));
        return;
      }
      failFromError(error);
    } finally {
      if (session === sessionRef.current) {
        busyRef.current = false;
        setBusy(false);
      }
    }
  };

  const renderBubble = (entry: TranscriptEntry) => (
    <div
      key={entry.id}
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
              : "#f5f5f5",
          color: entry.tone === "error" ? "#cf1322" : undefined,
        }}
      >
        {entry.text}
      </div>
    </div>
  );

  if (!adapter) {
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

  const selectedShot =
    draft?.shots.find((shot) => shot.id === selectedShotId) ?? null;
  const previous = history.length > 0 ? history[history.length - 1] : null;
  const confirmed = draft !== null && confirmedRevision === draft.revision;

  return (
    <Space direction="vertical" size="middle" style={{ width: "100%" }}>
      <Alert
        type="info"
        showIcon
        message={t("capsuleConversation.simulationTag")}
        description={t("capsuleConversation.simulationNotice")}
      />
      {adapter.source === "dev-sample" && (
        <Alert
          type="warning"
          showIcon
          message={t("capsuleConversation.devSampleNotice")}
        />
      )}
      {libraryMode && (
        <Alert
          type="info"
          showIcon
          message={t("capsuleConversation.libraryContextTitle")}
          description={
            <Space direction="vertical" size={4}>
              {libraryContext ? (
                <>
                  <span>
                    {t("capsuleConversation.libraryProductName", {
                      name: libraryContext.product.name,
                    })}
                  </span>
                  {libraryContext.product.model && (
                    <span>
                      {t("capsuleConversation.libraryProductModel", {
                        model: libraryContext.product.model,
                      })}
                    </span>
                  )}
                  {libraryContext.product.sellingPoints?.length ? (
                    <span>
                      {t("capsuleConversation.librarySellingPoints", {
                        points: libraryContext.product.sellingPoints.join(
                          t("capsuleConversation.libraryListSeparator"),
                        ),
                      })}
                    </span>
                  ) : null}
                  {libraryContext.assets.map((asset) => {
                    const summary =
                      asset.usage || asset.description || asset.mediaType;
                    const missing = !asset.usage && !asset.description;
                    return (
                      <span key={asset.id}>
                        {missing
                          ? t("capsuleConversation.libraryAssetLineMissing", {
                              id: asset.id,
                              summary,
                            })
                          : t("capsuleConversation.libraryAssetLine", {
                              id: asset.id,
                              summary,
                            })}
                      </span>
                    );
                  })}
                </>
              ) : (
                <span>
                  {t("capsuleConversation.libraryContextPending", {
                    count: libraryAssetIds.length,
                  })}
                </span>
              )}
              <span>{t("capsuleConversation.librarySimulationNote")}</span>
            </Space>
          }
        />
      )}
      {libraryAssetsMissing && (
        <Alert
          type="warning"
          showIcon
          message={t("capsuleConversation.libraryAssetsMissing")}
        />
      )}
      <Space wrap>
        <Button onClick={onExit}>
          {t("capsuleConversation.backToWizard")}
        </Button>
        <Tag color="orange">{t("capsuleConversation.simulationTag")}</Tag>
        {draft && (
          <Tag>
            {t("capsuleConversation.versionTag", {
              revision: draft.revision,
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
      {staleNotice && (
        <Alert
          type="info"
          showIcon
          message={staleNotice}
          closable
          onClose={() => setStaleNotice("")}
        />
      )}
      <Row gutter={[16, 16]}>
        <Col xs={24} lg={11}>
          <Card size="small" title={t("capsuleConversation.leftTitle")}>
            <Space direction="vertical" size="small" style={{ width: "100%" }}>
              {renderBubble({
                id: -1,
                role: "assistant",
                text: t("capsuleConversation.greeting"),
              })}
              {messages.map((entry) => renderBubble(entry))}
              {busy && (
                <Space size="small">
                  <Spin size="small" />
                  <Typography.Text type="secondary">
                    {t("capsuleConversation.processing")}
                  </Typography.Text>
                </Space>
              )}
              {pendingBrief && !draft && (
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
              )}
              {!draft && !pendingBrief && (
                <Space direction="vertical" style={{ width: "100%" }}>
                  <Input.TextArea
                    aria-label={t("capsuleConversation.briefLabel")}
                    value={briefInput}
                    maxLength={MAX_BRIEF_LENGTH}
                    autoSize={{ minRows: 2, maxRows: 5 }}
                    placeholder={t("capsuleConversation.briefPlaceholder")}
                    onChange={(event) => setBriefInput(event.target.value)}
                    disabled={busy}
                  />
                  <Button type="primary" loading={busy} onClick={submitBrief}>
                    {t("capsuleConversation.send")}
                  </Button>
                </Space>
              )}
              {draft && (
                <Space direction="vertical" style={{ width: "100%" }}>
                  <Typography.Text type="secondary">
                    {selectedShot
                      ? t("capsuleConversation.selectedContext", {
                          id: selectedShot.id,
                        })
                      : t("capsuleConversation.noSelection")}
                  </Typography.Text>
                  <Input.TextArea
                    aria-label={t("capsuleConversation.editPlaceholder")}
                    value={editInput}
                    maxLength={MAX_EDIT_LENGTH}
                    autoSize={{ minRows: 2, maxRows: 4 }}
                    placeholder={t("capsuleConversation.editPlaceholder")}
                    onChange={(event) => setEditInput(event.target.value)}
                    disabled={busy || !selectedShot}
                  />
                  <Button
                    type="primary"
                    loading={busy}
                    disabled={!selectedShot}
                    onClick={() => void submitEdit()}
                  >
                    {t("capsuleConversation.sendEdit")}
                  </Button>
                </Space>
              )}
            </Space>
          </Card>
        </Col>
        <Col xs={24} lg={13}>
          <Card size="small" title={t("capsuleConversation.rightTitle")}>
            {!draft ? (
              <Empty description={t("capsuleConversation.emptyPreview")} />
            ) : (
              <Space
                direction="vertical"
                size="middle"
                style={{ width: "100%" }}
              >
                <Space wrap size="small">
                  <Tag color="orange">
                    {t("capsuleConversation.simulationTag")}
                  </Tag>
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
                <Space
                  direction="vertical"
                  size="small"
                  style={{ width: "100%" }}
                >
                  {draft.shots.map((shot) => {
                    const active = shot.id === selectedShotId;
                    return (
                      <button
                        key={shot.id}
                        type="button"
                        aria-pressed={active}
                        aria-label={t("capsuleConversation.selectShotLabel", {
                          id: shot.id,
                        })}
                        onClick={() => setSelectedShotId(shot.id)}
                        style={{
                          display: "block",
                          width: "100%",
                          textAlign: "left",
                          padding: "8px 12px",
                          borderRadius: 8,
                          cursor: "pointer",
                          border: active
                            ? "2px solid #1677ff"
                            : "1px solid #d9d9d9",
                          background: active ? "#e6f4ff" : "transparent",
                        }}
                      >
                        <Space size="small" wrap>
                          <Typography.Text strong>#{shot.id}</Typography.Text>
                          <Typography.Text type="secondary">
                            {t("capsuleConversation.shotMeta", {
                              seconds: shot.seconds,
                            })}
                          </Typography.Text>
                        </Space>
                        <div>{shot.description}</div>
                      </button>
                    );
                  })}
                </Space>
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
                          !before || before.description !== shot.description;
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
              </Space>
            )}
          </Card>
        </Col>
      </Row>
    </Space>
  );
}
