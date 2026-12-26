import { useCallback, useEffect, useState } from "react";
import {
  Alert,
  Button,
  Card,
  Input,
  InputNumber,
  Modal,
  Select,
  Space,
  Spin,
  Typography,
} from "antd";
import { useTranslation } from "react-i18next";
import {
  getBillingBridge,
  type BillingCallInfo,
  type CapsuleBillingAck,
  type LocalRemakeDraft,
  type LocalRemakeEditorAction,
  type LocalRemakeEditorResult,
  type LocalRemakeEditorState,
  type LocalRemakeEditPlan,
} from "../utils/desktopBridge";
import { getAuthToken } from "../api/request";
import BillingPanel from "./BillingPanel";
import BillingQuoteConfirm from "./BillingQuoteConfirm";
import BillingStatus from "./BillingStatus";
import VideoEditChatPanel from "./VideoEditChatPanel";
import CapsuleEditDialog from "./CapsuleEditDialog";
import VideoPreviewOverlay from "./VideoPreviewOverlay";
import {
  loadCapsuleCinemaEntry,
  type CapsuleCinemaEntry,
} from "../api/capsuleCinema";

const key = "videoBreakdown.localRemake";
type Shot = LocalRemakeDraft["shots"][number];

export default function LocalRemakeEditor({
  onClose,
  request,
  studioWorkspaceDir,
}: {
  onClose: () => void;
  request: (
    action: LocalRemakeEditorAction,
    billing?: CapsuleBillingAck,
  ) => Promise<LocalRemakeEditorResult>;
  /**
   * The project the studio can edit, when there is one.
   *
   * This editor changes wording only. The studio's own agent edits pictures
   * and motion too, so the page offers a way into it — the studio reads a
   * remake project (its reference sheet comes first), and the project lives
   * under the studio's output tree, so the studio can edit this very one.
   */
  studioWorkspaceDir?: string;
}) {
  const { t } = useTranslation();
  const [state, setState] = useState<LocalRemakeEditorState | null>(null);
  const [busy, setBusy] = useState<LocalRemakeEditorAction["action"] | null>(
    "load",
  );
  const [error, setError] = useState("");
  const [errorDetail, setErrorDetail] = useState("");
  const [notice, setNotice] = useState("");
  const [plan, setPlan] = useState<LocalRemakeEditPlan | null>(null);
  /** Billing outcome of the planner call; separate from the edit plan. */
  const [planBilling, setPlanBilling] = useState<BillingCallInfo | null>(null);
  const [planIntent, setPlanIntent] = useState("");
  const [billingOpen, setBillingOpen] = useState(false);
  const [activePlanCall, setActivePlanCall] = useState<{
    taskId: string;
    callId: string;
  } | null>(null);
  const [cancellingPlan, setCancellingPlan] = useState(false);
  const [appliedVersion, setAppliedVersion] = useState<number | undefined>(
    undefined,
  );
  const [previewOpen, setPreviewOpen] = useState(false);
  const [studioEntry, setStudioEntry] = useState<CapsuleCinemaEntry | null>(
    null,
  );
  const [studioOpen, setStudioOpen] = useState(false);
  const [studioError, setStudioError] = useState("");

  /**
   * Open the studio's agent page for this project.
   *
   * The studio may not be configured on this machine; that is reported, not
   * swallowed, because the button is the only way into the full capability.
   */
  const openStudioAgent = useCallback(async () => {
    if (!studioWorkspaceDir) return;
    setStudioError("");
    try {
      const entry = studioEntry ?? (await loadCapsuleCinemaEntry());
      if (!entry) {
        setStudioError(t("videoReRender.appMissing"));
        return;
      }
      setStudioEntry(entry);
      setStudioOpen(true);
    } catch (err) {
      setStudioError(
        err instanceof Error ? err.message : t("videoReRender.appMissing"),
      );
    }
  }, [studioEntry, studioWorkspaceDir, t]);

  useEffect(() => {
    let active = true;
    void request({ action: "load" })
      .then((result) => {
        if (!active) return;
        if (result.status === "ready") setState(result.state);
        else setError(result.status);
      })
      .catch(() => {
        if (active) setError("failed");
      })
      .finally(() => {
        if (active) setBusy(null);
      });
    return () => {
      active = false;
    };
  }, [request]);

  const draft = state?.draft;
  const update = (patch: Partial<LocalRemakeDraft>) => {
    setNotice("");
    setState(
      (current) =>
        current && { ...current, draft: { ...current.draft, ...patch } },
    );
  };
  const patchShot = (id: number, patch: Partial<Shot>) => {
    if (draft)
      update({
        shots: draft.shots.map((shot) =>
          shot.id === id ? { ...shot, ...patch } : shot,
        ),
      });
  };
  const move = (index: number, step: number) => {
    if (!draft) return;
    const shots = [...draft.shots];
    const [shot] = shots.splice(index, 1);
    if (!shot) return;
    shots.splice(index + step, 0, shot);
    update({ shots });
  };
  const complete = (shot: Shot) =>
    Boolean(
      state &&
        (shot.video === "source"
          ? state.sourceAvailable
          : shot.video === "local" && state.videoIds.includes(shot.id)) &&
        (shot.dialogueSource !== "local" || state.voiceIds.includes(shot.id)) &&
        (shot.dialogueSource !== "reference" || state.hasReferenceDialogue),
    );
  /**
   * The product photo a shot can be replaced with.
   *
   * The first photo of the product is the one the editor offers; the shots
   * that already use one are marked in the state.
   */
  const productImage = state?.product?.images?.[0] ?? "";
  const productShots = state?.product?.shots ?? [];
  /**
   * The shots the breakdown says show a product.
   *
   * These are the shots a product photo could replace; the ones already
   * using a product photo are counted apart, so a shot the editor has
   * already handled is not offered again.
   */
  const suggestedProductShots = (state?.product?.suggestedShots ?? []).filter(
    (id) => !productShots.includes(id),
  );
  const missing = draft?.shots.filter((shot) => !complete(shot)).length ?? 0;
  const dialogueSources = new Set(
    draft?.shots.map((shot) => shot.dialogueSource),
  );
  const sharedDialogueSource =
    dialogueSources.size === 1 ? [...dialogueSources][0] : "mixed";
  const musicOptions = state
    ? [
        { value: "none" as const, label: t(`${key}.noTrack`) },
        ...(state.sourceAvailable
          ? [
              {
                value: "original" as const,
                label: t(`${key}.originalAmbience`),
              },
            ]
          : []),
        ...(state.hasReferenceMusic
          ? [
              {
                value: "reference" as const,
                label: t(`${key}.referenceMusic`),
              },
            ]
          : []),
        ...(state.hasMusic
          ? [{ value: "local" as const, label: t(`${key}.importedMusic`) }]
          : []),
      ]
    : [];

  /**
   * Put the planned wording into the draft and render it as a new version.
   *
   * The changes are applied to the draft the user confirmed, so what gets
   * rendered is exactly what the card showed.
   */
  const applyPlan = async () => {
    if (!draft || !plan) return;
    const shots = draft.shots.map((shot) => {
      const change = plan.changes.find((item) => item.shotId === shot.id);
      if (!change) return shot;
      return {
        ...shot,
        caption: change.captionAfter,
        dialogue: change.dialogueAfter,
      };
    });
    await submit({ action: "applyAndRender", draft: { ...draft, shots } });
  };

  const submit = async (
    action: LocalRemakeEditorAction,
    billing?: CapsuleBillingAck,
  ) => {
    if (busy) return;
    setBusy(action.action);
    setNotice("");
    setError("");
    setErrorDetail("");
    if (action.action === "plan") {
      setPlanIntent(action.intent);
      if (!billing) setPlanBilling(null);
      if (billing)
        setActivePlanCall({ taskId: billing.taskId, callId: billing.callId });
    }
    try {
      const result = billing ? await request(action, billing) : await request(action);
      if (result.status !== "ready") {
        setError(result.status);
        // The shell names the tool and the place it looked; showing it turns
        // "FFmpeg 不可用" into something the user can act on.
        setErrorDetail(result.detail ?? "");
        return;
      }
      if (action.action === "plan") {
        // A plan changes nothing on its own; it only offers the wording to
        // confirm. The billing row stays independent from the plan.
        setPlanBilling(result.planBilling ?? null);
        setPlan(result.plan ?? null);
        setAppliedVersion(undefined);
        return;
      }
      if (action.action === "applyAndRender") {
        setPlan(null);
        setAppliedVersion(result.state.preview?.version);
      }
      if (action.action === "pick" || action.action === "open") {
        setState((current) => {
          if (!current) return result.state;
          const shots = current.draft.shots.map((shot) => {
            if (
              action.action !== "pick" ||
              action.kind === "music" ||
              !result.picked ||
              action.shotId !== shot.id
            )
              return shot;
            return action.kind === "video"
              ? { ...shot, video: "local" as const }
              : { ...shot, dialogueSource: "local" as const };
          });
          const musicSource =
            action.action === "pick" && action.kind === "music" && result.picked
              ? "local"
              : current.draft.musicSource;
          return {
            ...result.state,
            draft: { ...current.draft, shots, musicSource },
          };
        });
      } else if (action.action === "applyProduct") {
        // The shell put the photo in place; the shot now points at it.
        setState((current) => {
          if (!current) return result.state;
          const shots = current.draft.shots.map((shot) =>
            shot.id === action.shotId
              ? { ...shot, video: "local" as const }
              : shot,
          );
          return { ...result.state, draft: { ...current.draft, shots } };
        });
      } else if (action.action === "applyProductAll") {
        // The shell put the photo in every product shot; each of those shots
        // now points at it.
        setState((current) => {
          if (!current) return result.state;
          const done = new Set(result.state.product?.shots ?? []);
          const shots = current.draft.shots.map((shot) =>
            done.has(shot.id) ? { ...shot, video: "local" as const } : shot,
          );
          return { ...result.state, draft: { ...current.draft, shots } };
        });
      } else {
        setState(result.state);
      }
      if (action.action === "save") setNotice("saved");
      if (action.action === "render") setNotice("rendered");
    } catch {
      setError("failed");
    } finally {
      setBusy(null);
      if (action.action === "plan") setActivePlanCall(null);
    }
  };

  // Cancel a confirmed planner call; the original call id is kept so the
  // main process can reconcile it read-only instead of retrying.
  const cancelActivePlan = useCallback(async () => {
    if (!activePlanCall) return;
    const billingBridge = getBillingBridge();
    const token = getAuthToken();
    if (!billingBridge || !token) return;
    setCancellingPlan(true);
    try {
      await billingBridge.complete(token, {
        taskId: activePlanCall.taskId,
        callId: activePlanCall.callId,
        messages: [],
        cancel: true,
      });
    } finally {
      setCancellingPlan(false);
    }
  }, [activePlanCall]);

  return (
    <Modal
      open
      // Editing needs room for every control, so the dialog fills the app
      // window instead of hiding half the settings behind a small scrollbox.
      width="100vw"
      style={{ top: 0, height: "100vh", margin: 0, paddingBottom: 0 }}
      styles={{
        header: { padding: "14px 24px" },
        body: {
          height: "calc(100vh - 116px)",
          overflowY: "auto",
          padding: "16px 24px",
        },
        footer: { padding: "12px 24px", margin: 0 },
      }}
      title={t(`${key}.title`)}
      onCancel={busy ? undefined : onClose}
      closable={!busy}
      maskClosable={!busy}
      keyboard={!busy}
      footer={
        <Space wrap>
          <Button disabled={Boolean(busy)} onClick={onClose}>
            {t("common.close")}
          </Button>
          <Button
            loading={busy === "save"}
            disabled={!draft || Boolean(busy)}
            onClick={() => draft && void submit({ action: "save", draft })}
          >
            {t(`${key}.save`)}
          </Button>
          <Button
            type="primary"
            loading={busy === "render"}
            disabled={!draft || missing > 0 || Boolean(busy)}
            onClick={() => draft && void submit({ action: "render", draft })}
          >
            {t(`${key}.render`)}
          </Button>
          <Button disabled={Boolean(busy)} onClick={() => setBillingOpen(true)}>
            {t("billing.open")}
          </Button>
        </Space>
      }
    >
      <Space direction="vertical" size={14} style={{ width: "100%" }}>
        {error && (
          <Alert
            type="error"
            showIcon
            message={t(`${key}.${error}`)}
            description={errorDetail || undefined}
          />
        )}
        {notice && (
          <Alert type="success" showIcon message={t(`${key}.${notice}`)} />
        )}
        <VideoPreviewOverlay
          open={previewOpen}
          title={
            state?.preview?.filename ??
            t(`${key}.versionedVideo`, {
              version: state?.preview?.version ?? "",
            })
          }
          kind="video"
          url={state?.preview?.playbackUrl ?? ""}
          meta={
            state?.preview
              ? t(`${key}.versionRow`, {
                  version: state.preview.version ?? "",
                  state: t(`${key}.versionRendered`),
                  size: 0,
                })
              : undefined
          }
          actions={
            <Space wrap>
              <Button onClick={() => setPreviewOpen(false)}>
                {t("common.close")}
              </Button>
              <Button
                disabled={Boolean(busy) || !draft}
                onClick={() => {
                  setPreviewOpen(false);
                  if (draft) void submit({ action: "render", draft });
                }}
              >
                {t(`${key}.renderAgain`)}
              </Button>
              <Button
                disabled={Boolean(busy)}
                onClick={() => void submit({ action: "open" })}
              >
                {t(`${key}.openVideo`)}
              </Button>
            </Space>
          }
          onClose={() => setPreviewOpen(false)}
        />
        {studioOpen && studioEntry && studioWorkspaceDir && (
          <CapsuleEditDialog
            appId={studioEntry.id}
            workspaceDir={studioWorkspaceDir}
            onClose={() => setStudioOpen(false)}
          />
        )}
        {busy === "load" && <Spin />}
        {busy === "render" && (
          <Alert type="info" showIcon message={t(`${key}.rendering`)} />
        )}
        {draft && (
          <VideoEditChatPanel
            busy={Boolean(busy)}
            plan={plan}
            appliedVersion={appliedVersion}
            onPlan={(intent) =>
              void submit({
                action: "plan",
                intent,
                token: getAuthToken() || undefined,
              })
            }
            onApply={() => void applyPlan()}
          />
        )}
        {planBilling && planBilling.status === "payment_required" && (
          <BillingQuoteConfirm
            billing={planBilling}
            busy={Boolean(busy)}
            cancelling={cancellingPlan}
            onConfirm={(ack) =>
              void submit(
                {
                  action: "plan",
                  intent: planIntent,
                  token: getAuthToken() || undefined,
                },
                ack,
              )
            }
            onDismiss={() => setPlanBilling(null)}
            onCancelCall={() => void cancelActivePlan()}
          />
        )}
        {planBilling && planBilling.status !== "payment_required" && (
          <BillingStatus
            billing={planBilling}
            onOpenPanel={() => setBillingOpen(true)}
          />
        )}
        <BillingPanel
          open={billingOpen}
          onClose={() => setBillingOpen(false)}
        />
        {studioWorkspaceDir && (
          <Space direction="vertical" size={4} style={{ width: "100%" }}>
            <Button
              onClick={() => void openStudioAgent()}
              disabled={Boolean(busy)}
            >
              {t(`${key}.openStudioAgent`)}
            </Button>
            <Typography.Text type="secondary" style={{ fontSize: 12 }}>
              {t(`${key}.openStudioAgentHint`)}
            </Typography.Text>
            {studioError && (
              <Alert type="warning" showIcon message={studioError} />
            )}
          </Space>
        )}
        {state?.preview && (
          <Space direction="vertical" size={8} style={{ width: "100%" }}>
            <Typography.Text strong>
              {state.preview.version === undefined
                ? t(`${key}.lastVideo`)
                : t(`${key}.versionedVideo`, {
                    version: state.preview.version,
                  })}
            </Typography.Text>
            <video
              controls
              preload="metadata"
              src={state.preview.playbackUrl}
              style={{ width: "100%", maxHeight: "36vh", background: "#111" }}
            />
            <Space wrap>
              <Button
                disabled={Boolean(busy)}
                onClick={() => setPreviewOpen(true)}
              >
                {t(`${key}.fullScreenPreview`)}
              </Button>
              <Button
                disabled={Boolean(busy) || !draft}
                onClick={() =>
                  draft && void submit({ action: "render", draft })
                }
              >
                {t(`${key}.renderAgain`)}
              </Button>
              <Button
                disabled={Boolean(busy)}
                onClick={() => void submit({ action: "open" })}
              >
                {t(`${key}.openVideo`)}
              </Button>
            </Space>
            {state.versions && state.versions.length > 0 && (
              <Space direction="vertical" size={2} style={{ width: "100%" }}>
                {state.versions.map((version) => (
                  <Typography.Text
                    key={version.version}
                    type="secondary"
                    style={{ fontSize: 12 }}
                  >
                    {t(`${key}.versionRow`, {
                      version: version.version,
                      state: version.rendered
                        ? t(`${key}.versionRendered`)
                        : t(`${key}.versionMissing`),
                      size: Math.round(version.size / 1024),
                    })}
                  </Typography.Text>
                ))}
              </Space>
            )}
          </Space>
        )}
        {state && draft && (
          <>
            <Card size="small" title={t(`${key}.outputGroup`)}>
              <Space wrap align="start">
                <label>
                  {t(`${key}.aspect`)}{" "}
                  <Select
                    aria-label={t(`${key}.aspect`)}
                    disabled={Boolean(busy)}
                    value={draft.aspect}
                    options={["9:16", "16:9", "1:1"].map((value) => ({
                      value,
                      label: value,
                    }))}
                    onChange={(aspect) => update({ aspect })}
                  />
                </label>
                <label>
                  {t(`${key}.resolution`)}{" "}
                  <Select
                    aria-label={t(`${key}.resolution`)}
                    disabled={Boolean(busy)}
                    value={draft.resolution}
                    options={[720, 1080].map((value) => ({
                      value,
                      label: `${value}p`,
                    }))}
                    onChange={(resolution) => update({ resolution })}
                  />
                </label>
                <label>
                  {t(`${key}.fit`)}{" "}
                  <Select
                    aria-label={t(`${key}.fit`)}
                    disabled={Boolean(busy)}
                    value={draft.fit}
                    options={(["pad", "crop"] as const).map((value) => ({
                      value,
                      label: t(`${key}.${value}`),
                    }))}
                    onChange={(fit) => update({ fit })}
                  />
                </label>
              </Space>
            </Card>
            <Card size="small" title={t(`${key}.dialogueGroup`)}>
              <Space wrap>
                <label>
                  {t(`${key}.dialogueSourceAll`)}{" "}
                  <Select
                    aria-label={t(`${key}.dialogueSourceAll`)}
                    disabled={Boolean(busy)}
                    value={sharedDialogueSource}
                    options={[
                      ...(sharedDialogueSource === "mixed"
                        ? [
                            {
                              value: "mixed",
                              label: t(`${key}.mixedSources`),
                              disabled: true,
                            },
                          ]
                        : []),
                      { value: "none", label: t(`${key}.noTrack`) },
                      { value: "original", label: t(`${key}.originalAudio`) },
                      ...(state.hasReferenceDialogue
                        ? [
                            {
                              value: "reference",
                              label: t(`${key}.referenceDialogue`),
                            },
                          ]
                        : []),
                      ...(state.voiceIds.length
                        ? [
                            {
                              value: "local",
                              label: t(`${key}.importedDialogue`),
                            },
                          ]
                        : []),
                    ]}
                    onChange={(value) => {
                      if (value === "mixed") return;
                      const dialogueSource = value as Shot["dialogueSource"];
                      update({
                        shots: draft.shots.map((shot) => ({
                          ...shot,
                          dialogueSource,
                        })),
                      });
                    }}
                  />
                </label>
                <label>
                  {t(`${key}.dialogueVolume`)}{" "}
                  <InputNumber
                    aria-label={t(`${key}.dialogueVolume`)}
                    disabled={Boolean(busy)}
                    min={0}
                    max={100}
                    value={Math.round(draft.dialogueVolume * 100)}
                    onChange={(value) =>
                      value !== null && update({ dialogueVolume: value / 100 })
                    }
                  />
                </label>
              </Space>
            </Card>
            <Card size="small" title={t(`${key}.backgroundGroup`)}>
              <Space wrap>
                <Button
                  disabled={Boolean(busy)}
                  onClick={() => void submit({ action: "pick", kind: "music" })}
                >
                  {t(`${key}.${state.hasMusic ? "replaceMusic" : "pickMusic"}`)}
                </Button>
                <label>
                  {t(`${key}.backgroundSource`)}{" "}
                  <Select
                    aria-label={t(`${key}.backgroundSource`)}
                    disabled={Boolean(busy)}
                    value={draft.musicSource}
                    options={musicOptions}
                    onChange={(musicSource) => update({ musicSource })}
                  />
                </label>
                {draft.musicSource !== "none" && (
                  <label>
                    {t(`${key}.musicVolume`)}{" "}
                    <InputNumber
                      aria-label={t(`${key}.musicVolume`)}
                      disabled={Boolean(busy)}
                      min={0}
                      max={100}
                      value={Math.round(draft.musicVolume * 100)}
                      onChange={(value) =>
                        value !== null && update({ musicVolume: value / 100 })
                      }
                    />
                  </label>
                )}
              </Space>
            </Card>
            {missing > 0 && (
              <Alert
                type="info"
                showIcon
                message={t(`${key}.missingCount`, { count: missing })}
              />
            )}
            {productImage && suggestedProductShots.length > 0 && (
              <Card size="small" title={t(`${key}.productGroup`)}>
                <Space wrap align="start">
                  <Button
                    disabled={Boolean(busy)}
                    onClick={() =>
                      void submit({
                        action: "applyProductAll",
                        image: productImage,
                      })
                    }
                  >
                    {t(`${key}.applyProductAll`, {
                      count: suggestedProductShots.length,
                    })}
                  </Button>
                  <Typography.Text type="secondary" style={{ fontSize: 12 }}>
                    {t(`${key}.applyProductAllHint`, {
                      count: suggestedProductShots.length,
                    })}
                  </Typography.Text>
                </Space>
              </Card>
            )}
            <Typography.Title level={5} style={{ margin: "4px 0 0" }}>
              {t(`${key}.shotList`)}
            </Typography.Title>
            {draft.shots.map((shot, index) => (
              <Card
                key={shot.id}
                size="small"
                title={t(`${key}.shot`, { id: shot.id })}
                extra={
                  <Space>
                    <Button
                      size="small"
                      disabled={Boolean(busy) || index === 0}
                      onClick={() => move(index, -1)}
                    >
                      {t(`${key}.up`)}
                    </Button>
                    <Button
                      size="small"
                      disabled={
                        Boolean(busy) || index === draft.shots.length - 1
                      }
                      onClick={() => move(index, 1)}
                    >
                      {t(`${key}.down`)}
                    </Button>
                  </Space>
                }
              >
                <Space wrap>
                  <label>
                    {t(`${key}.duration`)}{" "}
                    <InputNumber
                      aria-label={t(`${key}.duration`)}
                      disabled={Boolean(busy)}
                      min={0.1}
                      max={120}
                      step={0.1}
                      value={shot.duration}
                      onChange={(value) =>
                        value !== null &&
                        patchShot(shot.id, { duration: value })
                      }
                    />
                  </label>
                  <Select
                    aria-label={t(`${key}.picture`)}
                    disabled={Boolean(busy)}
                    value={shot.video}
                    onChange={(video) => patchShot(shot.id, { video })}
                    options={[
                      { value: "none", label: t(`${key}.noPicture`) },
                      ...(state.sourceAvailable
                        ? [
                            {
                              value: "source",
                              label: t(`${key}.sourcePicture`),
                            },
                          ]
                        : []),
                      ...(state.videoIds.includes(shot.id)
                        ? [
                            {
                              value: "local",
                              // A shot whose picture is the product photo says
                              // so, so the user can tell it apart from a clip
                              // they imported themselves.
                              label: productShots.includes(shot.id)
                                ? t(`${key}.productPicture`)
                                : t(`${key}.localPicture`),
                            },
                          ]
                        : []),
                    ]}
                  />
                  <Button
                    disabled={Boolean(busy)}
                    onClick={() =>
                      void submit({
                        action: "pick",
                        kind: "video",
                        shotId: shot.id,
                      })
                    }
                  >
                    {t(`${key}.pickVideo`)}
                  </Button>
                  {productImage && (
                    <Button
                      disabled={Boolean(busy)}
                      onClick={() =>
                        void submit({
                          action: "applyProduct",
                          shotId: shot.id,
                          image: productImage,
                        })
                      }
                    >
                      {t(`${key}.applyProduct`)}
                    </Button>
                  )}
                  {!complete(shot) && (
                    <Typography.Text type="danger">
                      {t(`${key}.missingMedia`)}
                    </Typography.Text>
                  )}
                </Space>
                <div style={{ marginTop: 10 }}>
                  <Space wrap>
                    <Typography.Text strong>
                      {t(`${key}.dialogueTrack`)}
                    </Typography.Text>
                    <Select
                      aria-label={t(`${key}.dialogueTrack`)}
                      disabled={Boolean(busy)}
                      value={shot.dialogueSource}
                      options={[
                        { value: "none", label: t(`${key}.noTrack`) },
                        { value: "original", label: t(`${key}.originalAudio`) },
                        ...(state.hasReferenceDialogue
                          ? [
                              {
                                value: "reference",
                                label: t(`${key}.referenceDialogue`),
                              },
                            ]
                          : []),
                        ...(state.voiceIds.includes(shot.id)
                          ? [
                              {
                                value: "local",
                                label: t(`${key}.importedDialogue`),
                              },
                            ]
                          : []),
                      ]}
                      onChange={(dialogueSource) =>
                        patchShot(shot.id, { dialogueSource })
                      }
                    />
                    <Button
                      disabled={Boolean(busy)}
                      onClick={() =>
                        void submit({
                          action: "pick",
                          kind: "voice",
                          shotId: shot.id,
                        })
                      }
                    >
                      {t(`${key}.pickVoice`)}
                    </Button>
                  </Space>
                  <Input.TextArea
                    disabled={Boolean(busy)}
                    style={{ marginTop: 8 }}
                    aria-label={t(`${key}.dialogueText`)}
                    placeholder={t(`${key}.dialogueText`)}
                    value={shot.dialogue}
                    maxLength={1000}
                    autoSize={{ minRows: 1, maxRows: 3 }}
                    onChange={(event) =>
                      patchShot(shot.id, { dialogue: event.target.value })
                    }
                  />
                </div>
                <Typography.Text
                  strong
                  style={{ display: "block", marginTop: 10 }}
                >
                  {t(`${key}.shotAudioGroup`)}
                </Typography.Text>
                <Space wrap style={{ marginTop: 6 }}>
                  <label>
                    {t(`${key}.shotDialogueVolume`)}{" "}
                    <InputNumber
                      aria-label={t(`${key}.shotDialogueVolume`)}
                      disabled={Boolean(busy)}
                      min={0}
                      max={100}
                      value={Math.round(
                        (shot.dialogueVolume ?? draft.dialogueVolume) * 100,
                      )}
                      onChange={(value) =>
                        value !== null &&
                        patchShot(shot.id, { dialogueVolume: value / 100 })
                      }
                    />
                  </label>
                  <label>
                    {t(`${key}.shotMusicSource`)}{" "}
                    <Select
                      aria-label={t(`${key}.shotMusicSource`)}
                      disabled={Boolean(busy)}
                      value={shot.musicSource ?? draft.musicSource}
                      options={musicOptions}
                      onChange={(musicSource) =>
                        patchShot(shot.id, { musicSource })
                      }
                    />
                  </label>
                  <label>
                    {t(`${key}.shotMusicVolume`)}{" "}
                    <InputNumber
                      aria-label={t(`${key}.shotMusicVolume`)}
                      disabled={Boolean(busy)}
                      min={0}
                      max={100}
                      value={Math.round(
                        (shot.musicVolume ?? draft.musicVolume) * 100,
                      )}
                      onChange={(value) =>
                        value !== null &&
                        patchShot(shot.id, { musicVolume: value / 100 })
                      }
                    />
                  </label>
                </Space>
                <Typography.Text
                  strong
                  style={{ display: "block", marginTop: 10 }}
                >
                  {t(`${key}.caption`)}
                </Typography.Text>
                <Input.TextArea
                  disabled={Boolean(busy)}
                  style={{ marginTop: 10 }}
                  aria-label={t(`${key}.caption`)}
                  placeholder={t(`${key}.caption`)}
                  value={shot.caption}
                  maxLength={300}
                  autoSize={{ minRows: 1, maxRows: 3 }}
                  onChange={(event) =>
                    patchShot(shot.id, { caption: event.target.value })
                  }
                />
              </Card>
            ))}
          </>
        )}
      </Space>
    </Modal>
  );
}
