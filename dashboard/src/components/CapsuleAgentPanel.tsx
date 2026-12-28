import { useCallback, useEffect, useMemo, useState } from "react";
import {
  Alert,
  Button,
  Card,
  Empty,
  Input,
  Space,
  Tag,
  Typography,
} from "antd";
import { useTranslation } from "react-i18next";

import {
  getBillingBridge,
  getDesktopBridge,
  type CapsuleAgentPlanResult,
  type CapsuleBillingAck,
  type CapsuleChangeCardsResult,
} from "../utils/desktopBridge";
import { getAuthToken } from "../api/request";
import type { CapsuleEditDraft } from "./CapsuleEditDialog";
import BillingPanel from "./BillingPanel";
import BillingQuoteConfirm from "./BillingQuoteConfirm";
import BillingStatus from "./BillingStatus";
import CapsuleChangeCardList from "./CapsuleChangeCardList";

type Props = {
  appId: string;
  workspaceDir: string;
  /** Adopt a proposal: the host pre-fills CapsuleEditDialog and opens it. */
  onAdopt?: (draft: CapsuleEditDraft) => void;
  disabled?: boolean;
};

type Shot = {
  id: string;
  start_ms: number;
  end_ms: number;
  label?: string;
  image_asset?: string;
};
type Asset = { id: string; kind: string; path: string; playback_url?: string };
type Project = {
  revision: string;
  shots: Shot[];
  dialogue?: { id: string; text: string }[];
  captions?: { id: string; text: string }[];
  assets?: Asset[];
};

const timecode = (ms: number): string => {
  const seconds = Math.floor(ms / 1000);
  return `${String(Math.floor(seconds / 60)).padStart(2, "0")}:${String(
    seconds % 60,
  ).padStart(2, "0")}.${String(ms % 1000).padStart(3, "0")}`;
};

/** Turn an Agent proposal into the exact shape CapsuleEditDialog pre-fills. */
export function proposalToDraft(
  plan: CapsuleAgentPlanResult,
): CapsuleEditDraft | null {
  const proposal = plan.data?.proposal;
  if (!proposal || proposal.scope === "workspace") return null;
  return {
    kind: proposal.kind,
    shot_id: proposal.shot_id,
    prompt: proposal.prompt,
    rect: proposal.rect,
    voice_id: proposal.voice_id,
    language: proposal.language,
    dialogue: proposal.dialogue,
    // A clip the Agent asked to start from a still must not silently become
    // a text-to-video request.
    mode: proposal.mode,
  };
}

/**
 * Natural-language entry point for Capsule Cinema edits.
 *
 * The shot context comes from the read-only `read_editable_project` snapshot,
 * so the ids shown here are the same ids the planner matches against. Planning
 * never writes files, generates a preview, or spends money; adopting a proposal
 * only hands structured fields to the existing dialog, which is the sole path
 * that can trigger a paid call.
 */
export default function CapsuleAgentPanel({
  appId,
  workspaceDir,
  onAdopt,
  disabled,
}: Props) {
  const { t } = useTranslation();
  const [intent, setIntent] = useState("");
  const [project, setProject] = useState<Project | null>(null);
  const [selectedShotId, setSelectedShotId] = useState("");
  const [plan, setPlan] = useState<CapsuleAgentPlanResult | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [cards, setCards] = useState<CapsuleChangeCardsResult | null>(null);
  const [cardsBusy, setCardsBusy] = useState(false);
  const [cardsError, setCardsError] = useState("");
  const [billingOpen, setBillingOpen] = useState(false);
  const [activeCall, setActiveCall] = useState<{
    kind: "plan" | "cards";
    taskId: string;
    callId: string;
  } | null>(null);
  const [cancelling, setCancelling] = useState(false);

  const planCall = getDesktopBridge()?.externalApps?.capsuleAgentPlan;
  const cardsCall = getDesktopBridge()?.externalApps?.capsuleAgentChangeCards;
  const editCall = getDesktopBridge()?.externalApps?.capsuleEdit;

  const loadProject = useCallback(async () => {
    if (!editCall) return;
    try {
      const answer = await editCall(appId, workspaceDir, { action: "read" });
      if (!answer.ok)
        throw new Error(answer.issues?.join("; ") || answer.status);
      const data = (answer.data ?? {}) as unknown as Project;
      setProject(data);
      setSelectedShotId((current) =>
        data.shots?.some((shot) => shot.id === current)
          ? current
          : data.shots?.[0]?.id ?? "",
      );
    } catch (err) {
      setProject(null);
      setError(err instanceof Error ? err.message : String(err));
    }
  }, [appId, editCall, workspaceDir]);

  useEffect(() => {
    if (!appId || !workspaceDir) return;
    void loadProject();
  }, [appId, workspaceDir, loadProject]);

  const runPlan = useCallback(
    async (shotId?: string, billingAck?: CapsuleBillingAck) => {
      if (!planCall || !intent.trim()) return;
      setBusy(true);
      setError("");
      if (billingAck)
        setActiveCall({
          kind: "plan",
          taskId: billingAck.taskId,
          callId: billingAck.callId,
        });
      try {
        const intentText = intent.trim();
        const token = getAuthToken() || undefined;
        // Without a fresh acknowledgement the main process only quotes; the
        // confirmed call passes the exact task/call/quote ids back. Passing
        // only five arguments when unconfirmed keeps older shells compatible.
        const answer = billingAck
          ? await planCall(
              appId,
              workspaceDir,
              intentText,
              shotId || undefined,
              token,
              billingAck,
            )
          : await planCall(
              appId,
              workspaceDir,
              intentText,
              shotId || undefined,
              token,
            );
        setPlan(answer);
      } catch (err) {
        setPlan(null);
        setError(err instanceof Error ? err.message : String(err));
      } finally {
        setBusy(false);
        setActiveCall((current) =>
          billingAck && current?.callId === billingAck.callId ? null : current,
        );
      }
    },
    [appId, intent, planCall, workspaceDir],
  );

  // The change cards answer a different question from the proposal above:
  // what does each shot say now, and what would it say after. Planning them
  // never touches the project either — the cards are read-only until the
  // user adopts one.
  const runCards = useCallback(
    async (billingAck?: CapsuleBillingAck) => {
      if (!cardsCall || !intent.trim()) return;
      setCardsBusy(true);
      setCardsError("");
      if (!billingAck) setCards(null);
      if (billingAck)
        setActiveCall({
          kind: "cards",
          taskId: billingAck.taskId,
          callId: billingAck.callId,
        });
      try {
        const intentText = intent.trim();
        const token = getAuthToken() || undefined;
        const answer = billingAck
          ? await cardsCall(appId, workspaceDir, intentText, token, billingAck)
          : await cardsCall(appId, workspaceDir, intentText, token);
        setCards(answer);
      } catch (err) {
        setCardsError(err instanceof Error ? err.message : String(err));
      } finally {
        setCardsBusy(false);
        setActiveCall((current) =>
          billingAck && current?.callId === billingAck.callId ? null : current,
        );
      }
    },
    [appId, cardsCall, intent, workspaceDir],
  );

  // Cancel an already confirmed planner call through the same billing
  // channel. The main process aborts the in-flight request; the call keeps
  // its original id so billing stays reconcilable.
  const cancelActiveCall = useCallback(async () => {
    if (!activeCall) return;
    const billingBridge = getBillingBridge();
    const token = getAuthToken();
    if (!billingBridge || !token) return;
    setCancelling(true);
    try {
      await billingBridge.complete(token, {
        taskId: activeCall.taskId,
        callId: activeCall.callId,
        messages: [],
        cancel: true,
      });
    } finally {
      setCancelling(false);
    }
  }, [activeCall]);

  // Switching the context shot recomputes the plan, but never on its own
  // generates a preview or spends money.
  useEffect(() => {
    if (plan && selectedShotId) void runPlan(selectedShotId);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selectedShotId]);

  const shots = project?.shots ?? [];
  const candidates = plan?.data?.candidates ?? [];
  const proposal = plan?.data?.proposal;
  const contextShot = useMemo(
    () => shots.find((shot) => shot.id === selectedShotId),
    [selectedShotId, shots],
  );
  const contextDialogue = contextShot
    ? project?.dialogue?.find((line) => line.id === contextShot.id)?.text
    : undefined;
  const contextCaption = contextShot
    ? project?.captions?.find((line) => line.id === contextShot.id)?.text
    : undefined;
  const thumbnail = contextShot?.image_asset
    ? project?.assets?.find((asset) => asset.id === contextShot.image_asset)
        ?.playback_url
    : undefined;

  if (!appId || !workspaceDir || !planCall || !editCall) return null;

  return (
    <Card
      size="small"
      title={t("capsuleAgent.title", "Agent 编辑助手")}
      styles={{ body: { maxHeight: "46vh", overflow: "auto" } }}
    >
      <Space direction="vertical" style={{ width: "100%" }}>
        {shots.length > 0 && (
          <div
            aria-label={t("capsuleAgent.context", "片段上下文")}
            style={{
              display: "flex",
              gap: 6,
              overflowX: "auto",
              paddingBottom: 4,
            }}
          >
            {shots.map((shot) => (
              <Button
                key={shot.id}
                size="small"
                type={shot.id === selectedShotId ? "primary" : "default"}
                onClick={() => setSelectedShotId(shot.id)}
              >
                {shot.label || shot.id} · {timecode(shot.start_ms)}
              </Button>
            ))}
          </div>
        )}
        {contextShot && (
          <Space direction="vertical" size={2}>
            {thumbnail && (
              <img
                alt={t("capsuleAgent.sourceFrame", "镜头原始画面")}
                src={thumbnail}
                style={{
                  width: "100%",
                  maxHeight: 140,
                  objectFit: "contain",
                  background: "#111",
                }}
              />
            )}
            <Typography.Text type="secondary">
              {timecode(contextShot.start_ms)}–{timecode(contextShot.end_ms)}
            </Typography.Text>
            {contextDialogue && (
              <Typography.Text type="secondary">
                {t("capsuleAgent.dialogue", "对白")}：{contextDialogue}
              </Typography.Text>
            )}
            {contextCaption && (
              <Typography.Text type="secondary">
                {t("capsuleAgent.caption", "字幕")}：{contextCaption}
              </Typography.Text>
            )}
          </Space>
        )}
        <Input.TextArea
          value={intent}
          onChange={(event) => setIntent(event.target.value)}
          placeholder={t(
            "capsuleAgent.placeholder",
            "例如：把第三个镜头的角色变形修一下",
          )}
          autoSize={{ minRows: 2, maxRows: 4 }}
          disabled={disabled || busy}
        />
        <Typography.Text type="secondary" style={{ fontSize: 12 }}>
          {t(
            "capsuleAgent.intentHint",
            "提案：先点选上面的镜头，再说这个镜头要改成什么；改动卡：说「第 N 个镜头」或「每个字幕」，可一次覆盖多个镜头。",
          )}
        </Typography.Text>
        <Button
          type="primary"
          onClick={() => void runPlan(selectedShotId)}
          disabled={disabled || busy || !intent.trim()}
          loading={busy}
        >
          {t("capsuleAgent.plan", "生成提案（只读）")}
        </Button>
        {cardsCall && (
          <Button
            onClick={() => void runCards()}
            disabled={disabled || busy || cardsBusy || !intent.trim()}
            loading={cardsBusy}
          >
            {t("capsuleAgent.planCards", "生成改动卡（只读）")}
          </Button>
        )}
        <Button size="small" type="link" onClick={() => setBillingOpen(true)}>
          {t("billing.open", "余额与用量")}
        </Button>
        {error && <Alert type="error" showIcon message={error} />}
        {cardsError && <Alert type="error" showIcon message={cardsError} />}
        {cards &&
          (cards.status === "payment_required" && cards.billing ? (
            <BillingQuoteConfirm
              billing={cards.billing}
              busy={cardsBusy}
              cancelling={cancelling}
              onConfirm={(ack) => void runCards(ack)}
              onDismiss={() => setCards(null)}
              onCancelCall={() => void cancelActiveCall()}
            />
          ) : (
            <>
              {cards.issues.length > 0 && (
                <Alert
                  type={
                    cards.status === "needs_disambiguation" ? "warning" : "error"
                  }
                  showIcon
                  message={cards.issues.join("；")}
                />
              )}
              {cards.billing && (
                <BillingStatus
                  billing={cards.billing}
                  onOpenPanel={() => setBillingOpen(true)}
                />
              )}
              <CapsuleChangeCardList
                cards={cards.cards ?? []}
                source={cards.source}
                disabled={disabled}
                onAdopt={(draft) => onAdopt?.(draft)}
              />
            </>
          ))}
        {plan && plan.status === "payment_required" && plan.billing ? (
          <BillingQuoteConfirm
            billing={plan.billing}
            busy={busy}
            cancelling={cancelling}
            onConfirm={(ack) => void runPlan(selectedShotId, ack)}
            onDismiss={() => setPlan(null)}
            onCancelCall={() => void cancelActiveCall()}
          />
        ) : (
          <>
            {plan && plan.issues.length > 0 && (
              <Alert
                type={
                  plan.status === "needs_disambiguation" ? "warning" : "error"
                }
                showIcon
                message={plan.issues.join("；")}
              />
            )}
            {plan?.billing && (
              <BillingStatus
                billing={plan.billing}
                onOpenPanel={() => setBillingOpen(true)}
              />
            )}
          </>
        )}
        {plan?.status === "needs_disambiguation" && (
          <div aria-label={t("capsuleAgent.disambiguation", "消歧候选")}>
            <Typography.Text strong>
              {t("capsuleAgent.pickShot", "请选择要修改的镜头")}
            </Typography.Text>
            <Space direction="vertical" style={{ width: "100%" }}>
              {candidates.map((shot) => (
                <Button
                  key={shot.shot_id}
                  block
                  onClick={() => {
                    if (shot.shot_id === selectedShotId)
                      void runPlan(shot.shot_id);
                    else setSelectedShotId(shot.shot_id);
                  }}
                >
                  {shot.label} · {timecode(shot.start_ms)}–
                  {timecode(shot.end_ms)}
                </Button>
              ))}
            </Space>
          </div>
        )}
        {proposal && (
          <Card size="small" title={t("capsuleAgent.proposal", "编辑提案")}>
            <Space direction="vertical" size={4}>
              <Space wrap>
                <Tag color="blue">{proposal.kind}</Tag>
                {proposal.shot_label && <Tag>{proposal.shot_label}</Tag>}
                {plan?.data?.source === "model" ? (
                  <Tag color="purple">
                    {t("capsuleAgent.sourceModel", "Agent 模型规划")}
                  </Tag>
                ) : (
                  <Tag color="default">
                    {t("capsuleAgent.sourceRules", "规则匹配")}
                  </Tag>
                )}
                {proposal.scope === "workspace" ? (
                  <Tag color="gold">
                    {t("capsuleAgent.workspaceScope", "整体级")}
                  </Tag>
                ) : proposal.paid ? (
                  <Tag color="red">
                    {t("capsuleAgent.paid", "付费：{{provider}}", {
                      provider: proposal.provider ?? "provider",
                    })}
                  </Tag>
                ) : (
                  <Tag color="green">{t("capsuleAgent.free", "免费")}</Tag>
                )}
              </Space>
              <Typography.Text>{proposal.rationale}</Typography.Text>
              {proposal.prompt && (
                <Typography.Paragraph ellipsis={{ rows: 3 }}>
                  {proposal.prompt}
                </Typography.Paragraph>
              )}
              {proposal.scope === "workspace" ? (
                <Alert
                  type="info"
                  showIcon
                  message={t(
                    "capsuleAgent.workspaceHint",
                    "整体级修改请走现有的规划 / 生产入口。",
                  )}
                />
              ) : (
                <Button
                  type="primary"
                  disabled={!onAdopt}
                  onClick={() => {
                    const draft = proposalToDraft(plan);
                    if (draft) onAdopt?.(draft);
                  }}
                >
                  {t("capsuleAgent.adopt", "采纳并填写编辑表单")}
                </Button>
              )}
            </Space>
          </Card>
        )}
        {!plan && !busy && shots.length === 0 && (
          <Empty
            description={t("capsuleAgent.noShots", "工作区暂无可编辑镜头")}
            image={Empty.PRESENTED_IMAGE_SIMPLE}
          />
        )}
        <BillingPanel
          open={billingOpen}
          onClose={() => setBillingOpen(false)}
        />
      </Space>
    </Card>
  );
}
