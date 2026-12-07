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
  getDesktopBridge,
  type CapsuleAgentPlanResult,
} from "../utils/desktopBridge";
import type { CapsuleEditDraft } from "./CapsuleEditDialog";

export type CapsuleAgentShot = {
  id: string;
  start_ms: number;
  end_ms: number;
  label?: string;
  image_asset?: string;
  dialogue?: string;
  caption?: string;
  thumbnail?: string;
};

type Props = {
  appId: string;
  workspaceDir: string;
  /** Shots of the current workspace, used for the context strip and timecodes. */
  shots?: CapsuleAgentShot[];
  selectedShotId?: string;
  onSelectShot?: (shotId: string) => void;
  /** Adopt a proposal: the host pre-fills CapsuleEditDialog and opens it. */
  onAdopt?: (draft: CapsuleEditDraft) => void;
  disabled?: boolean;
};

const timecode = (ms: number): string => {
  const seconds = Math.floor(ms / 1000);
  return `${String(Math.floor(seconds / 60)).padStart(2, "0")}:${String(seconds % 60).padStart(2, "0")}.${String(ms % 1000).padStart(3, "0")}`;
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
  };
}

/**
 * Natural-language entry point for Capsule Cinema edits.
 *
 * Planning is strictly read-only: the shell's `capsuleAgentPlan` channel may
 * only call `read_editable_project`. Adopting a proposal hands structured
 * fields to the existing dialog, which is the only path that can trigger
 * preview / render — and therefore the only place a paid call can happen.
 */
export default function CapsuleAgentPanel({
  appId,
  workspaceDir,
  shots = [],
  selectedShotId,
  onSelectShot,
  onAdopt,
  disabled,
}: Props) {
  const { t } = useTranslation();
  const [intent, setIntent] = useState("");
  const [plan, setPlan] = useState<CapsuleAgentPlanResult | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  const planCall = getDesktopBridge()?.externalApps?.capsuleAgentPlan;
  const activeShotId = selectedShotId ?? shots[0]?.id ?? "";

  const runPlan = useCallback(
    async (shotId?: string) => {
      if (!planCall || !intent.trim()) return;
      setBusy(true);
      setError("");
      try {
        const answer = await planCall(
          appId,
          workspaceDir,
          intent.trim(),
          shotId || undefined,
        );
        setPlan(answer);
      } catch (err) {
        setPlan(null);
        setError(err instanceof Error ? err.message : String(err));
      } finally {
        setBusy(false);
      }
    },
    [appId, intent, planCall, workspaceDir],
  );

  useEffect(() => {
    // Switching the context shot recomputes the plan, but never on its own
    // generates a preview or spends money.
    if (plan) void runPlan(activeShotId);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeShotId]);

  const candidates = plan?.data?.candidates ?? [];
  const proposal = plan?.data?.proposal;
  const contextShot = useMemo(
    () => shots.find((shot) => shot.id === activeShotId),
    [activeShotId, shots],
  );

  if (!appId || !workspaceDir || !planCall) return null;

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
            style={{ display: "flex", gap: 6, overflowX: "auto", paddingBottom: 4 }}
          >
            {shots.map((shot) => (
              <Button
                key={shot.id}
                size="small"
                type={shot.id === activeShotId ? "primary" : "default"}
                onClick={() => onSelectShot?.(shot.id)}
              >
                {shot.label || shot.id} · {timecode(shot.start_ms)}
              </Button>
            ))}
          </div>
        )}
        {contextShot && (
          <Typography.Text type="secondary">
            {timecode(contextShot.start_ms)}–{timecode(contextShot.end_ms)}
            {contextShot.dialogue ? ` · ${contextShot.dialogue}` : ""}
            {contextShot.caption ? ` · ${contextShot.caption}` : ""}
          </Typography.Text>
        )}
        <Input.TextArea
          value={intent}
          onChange={(event) => setIntent(event.target.value)}
          placeholder={t("capsuleAgent.placeholder", "例如：把第三个镜头的角色变形修一下")}
          autoSize={{ minRows: 2, maxRows: 4 }}
          disabled={disabled || busy}
        />
        <Button
          type="primary"
          onClick={() => void runPlan(activeShotId)}
          disabled={disabled || busy || !intent.trim()}
          loading={busy}
        >
          {t("capsuleAgent.plan", "生成提案（只读）")}
        </Button>
        {error && <Alert type="error" showIcon message={error} />}
        {plan && plan.issues.length > 0 && (
          <Alert
            type={plan.status === "needs_disambiguation" ? "warning" : "error"}
            showIcon
            message={plan.issues.join("；")}
          />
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
                    onSelectShot?.(shot.shot_id);
                    void runPlan(shot.shot_id);
                  }}
                >
                  {shot.label} · {timecode(shot.start_ms)}–{timecode(shot.end_ms)}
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
                {proposal.scope === "workspace" ? (
                  <Tag color="gold">{t("capsuleAgent.workspaceScope", "整体级")}</Tag>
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
      </Space>
    </Card>
  );
}
