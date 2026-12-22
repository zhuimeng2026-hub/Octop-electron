import { useEffect, useMemo, useState } from "react";
import {
  Alert,
  Button,
  Card,
  Checkbox,
  Col,
  Divider,
  Input,
  Progress,
  Row,
  Space,
  Table,
  Tag,
  Typography,
  message,
} from "antd";
import type { TableColumnsType } from "antd";
import { useTranslation } from "react-i18next";
import {
  isDramaError,
  type DramaChecklistItem,
  type DramaError,
  type DramaProject,
  type DramaReviewDecision,
  type DramaReviewRecord,
  type DramaReviewStage,
  type DramaV1Bridge,
} from "../../utils/desktopBridge";
import type { DramaSpecTemplate } from "./types";
import {
  activeLatestReview,
  applyReviewAction,
  canBatch,
  hasStageApproval,
  nextRound,
  REVIEW_STAGE_ORDER,
  sampleApproved,
} from "./workflow";
import { areFactsVerified, validateContract } from "./validation";
import { logClientError, logClientEvent } from "../../utils/clientLog";

const { Text } = Typography;

interface Props {
  project: DramaProject;
  template: DramaSpecTemplate;
  bridge: DramaV1Bridge;
  mode: "desktop" | "mock";
  onChange: (next: DramaProject) => void;
}

function decisionColor(decision: DramaReviewDecision): string {
  if (decision === "approved") return "green";
  if (decision === "rejected") return "red";
  return "orange";
}

export default function ReviewPanel({
  project,
  template,
  bridge,
  mode,
  onChange,
}: Props) {
  const { t } = useTranslation();
  const [signers, setSigners] = useState<Record<DramaReviewStage, string>>(
    template.signers,
  );
  const [comments, setComments] = useState<Record<DramaReviewStage, string>>({
    business: "",
    script: "",
    sample: "",
    release: "",
  });
  const [selectedScenes, setSelectedScenes] = useState<string[]>([]);
  const [lastError, setLastError] = useState<DramaError | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    setSigners(template.signers);
  }, [template.signers]);

  useEffect(() => {
    setComments({ business: "", script: "", sample: "", release: "" });
    setSelectedScenes([]);
    setLastError(null);
  }, [project.project_id, project.episode_id]);

  const factsVerified = useMemo(() => areFactsVerified(project), [project]);
  const contractIssue = useMemo(() => validateContract(project), [project]);
  const sampleOk = useMemo(() => sampleApproved(project), [project]);
  const batchOk = useMemo(() => canBatch(project), [project]);
  const jobActive =
    project.render.status === "queued" || project.render.status === "rendering";

  // Poll the mock or desktop bridge while a render job is active.
  useEffect(() => {
    const jobId = project.render.job_id;
    const status = project.render.status;
    if (!jobId || (status !== "queued" && status !== "rendering")) return;
    let disposed = false;
    const timer = window.setTimeout(() => {
      void bridge
        .getJob({ job_id: jobId })
        .then((result) => {
          if (disposed) return;
          if (isDramaError(result)) {
            logClientEvent({
              scope: "micro-drama",
              step: "review.job_poll_failed",
              level: "error",
              detail: `${result.error.code}: ${result.error.message}`,
              data: { job_id: jobId },
            });
            setLastError(result.error);
            message.error(`${result.error.code}: ${result.error.message}`);
            return;
          }
          if (result.status !== status) {
            logClientEvent({
              scope: "micro-drama",
              step: "review.job_status",
              data: {
                job_id: jobId,
                from: status,
                to: result.status,
                progress: result.progress,
              },
            });
          }
          const nextStatus: DramaProject["status"] =
            result.status === "rendered"
              ? "rendered"
              : result.status === "failed"
              ? "failed"
              : result.status === "cancelled"
              ? "cancelled"
              : result.status === "queued"
              ? "queued"
              : "rendering";
          onChange({
            ...project,
            status: nextStatus,
            render: {
              ...project.render,
              status: result.status,
              progress: result.progress,
              output_id: result.output_id,
            },
          });
        })
        .catch((error) => {
          if (disposed) return;
          logClientError("micro-drama", "review.job_poll_threw", error, {
            job_id: jobId,
          });
        });
    }, 700);
    return () => {
      disposed = true;
      window.clearTimeout(timer);
    };
  }, [bridge, onChange, project]);

  const handleReview = (
    stage: DramaReviewStage,
    decision: DramaReviewDecision,
  ) => {
    const result = applyReviewAction(project, {
      stage,
      decision,
      comment: comments[stage] ?? "",
      signed_by: signers[stage] ?? "",
      scene_ids: selectedScenes,
      template,
      labelFor: (key) => t(key),
    });
    if ("error" in result) {
      logClientEvent({
        scope: "micro-drama",
        step: "review.decision_rejected",
        level: "error",
        detail: `${result.error.code}: ${result.error.message}`,
        data: {
          project_id: project.project_id,
          episode_id: project.episode_id,
          stage,
          decision,
        },
      });
      setLastError(result.error);
      message.error(`${result.error.code}: ${result.error.message}`);
      return;
    }
    setLastError(null);
    setComments((prev) => ({ ...prev, [stage]: "" }));
    setSelectedScenes([]);
    onChange(result.project);
    logClientEvent({
      scope: "micro-drama",
      step: "review.recorded",
      data: {
        project_id: project.project_id,
        episode_id: project.episode_id,
        stage,
        decision,
        revision: result.project.revision,
      },
    });
    message.success(t("microDrama.review.recorded"));
  };

  const handleSubmit = async () => {
    if (busy) return;
    setBusy(true);
    try {
      const saved = await bridge.save(project);
      if (isDramaError(saved)) {
        logClientEvent({
          scope: "micro-drama",
          step: "review.submit_save_rejected",
          level: "error",
          detail: `${saved.error.code}: ${saved.error.message}`,
          data: {
            project_id: project.project_id,
            episode_id: project.episode_id,
            revision: project.revision,
          },
        });
        setLastError(saved.error);
        message.error(`${saved.error.code}: ${saved.error.message}`);
        return;
      }
      const result = await bridge.submit(project);
      if (isDramaError(result)) {
        logClientEvent({
          scope: "micro-drama",
          step: "review.submit_rejected",
          level: "error",
          detail: `${result.error.code}: ${result.error.message}`,
          data: {
            project_id: project.project_id,
            episode_id: project.episode_id,
            revision: project.revision,
          },
        });
        setLastError(result.error);
        message.error(`${result.error.code}: ${result.error.message}`);
        return;
      }
      setLastError(null);
      logClientEvent({
        scope: "micro-drama",
        step: "review.submitted",
        data: {
          project_id: project.project_id,
          episode_id: project.episode_id,
          job_id: result.job_id,
          revision: project.revision,
        },
      });
      onChange({
        ...project,
        status: "queued",
        render: {
          ...project.render,
          job_id: result.job_id,
          attempt: project.render.attempt + 1,
          status: result.status,
          progress: result.progress,
          output_id: result.output_id,
        },
      });
    } catch (error) {
      logClientError("micro-drama", "review.submit_threw", error, {
        project_id: project.project_id,
        episode_id: project.episode_id,
      });
      message.error(error instanceof Error ? error.message : String(error));
    } finally {
      setBusy(false);
    }
  };

  const handleCancel = async () => {
    const jobId = project.render.job_id;
    if (!jobId || busy) return;
    setBusy(true);
    try {
      const result = await bridge.cancel({ job_id: jobId });
      if (isDramaError(result)) {
        logClientEvent({
          scope: "micro-drama",
          step: "review.cancel_rejected",
          level: "error",
          detail: `${result.error.code}: ${result.error.message}`,
          data: {
            project_id: project.project_id,
            episode_id: project.episode_id,
            job_id: jobId,
          },
        });
        setLastError(result.error);
        message.error(`${result.error.code}: ${result.error.message}`);
        return;
      }
      setLastError(null);
      logClientEvent({
        scope: "micro-drama",
        step: "review.cancelled",
        data: {
          project_id: project.project_id,
          episode_id: project.episode_id,
          job_id: jobId,
        },
      });
      onChange({
        ...project,
        status: "approved",
        render: {
          ...project.render,
          status: result.status,
          progress: result.progress,
        },
      });
    } catch (error) {
      logClientError("micro-drama", "review.cancel_threw", error, {
        project_id: project.project_id,
        episode_id: project.episode_id,
        job_id: jobId,
      });
      message.error(error instanceof Error ? error.message : String(error));
    } finally {
      setBusy(false);
    }
  };

  const checklistColumns: TableColumnsType<DramaChecklistItem> = [
    {
      title: t("microDrama.review.colChecklistItem"),
      dataIndex: "label",
      key: "label",
    },
    {
      title: t("microDrama.review.colChecklistValue"),
      key: "value",
      render: (_, record) =>
        record.not_applicable
          ? t("microDrama.project.p1NotApplicable")
          : record.value || "-",
    },
    {
      title: t("microDrama.review.colSigner"),
      dataIndex: "confirmed_by",
      key: "confirmed_by",
    },
    {
      title: t("microDrama.review.colSignedAt"),
      dataIndex: "confirmed_at",
      key: "confirmed_at",
    },
  ];

  const reviewColumns: TableColumnsType<DramaReviewRecord> = [
    {
      title: t("microDrama.review.colStage"),
      key: "stage",
      render: (_, record) => t(`microDrama.review.stages.${record.stage}`),
    },
    {
      title: t("microDrama.review.colDecision"),
      key: "decision",
      render: (_, record) => (
        <Tag color={decisionColor(record.decision)}>
          {t(`microDrama.review.decisions.${record.decision}`)}
        </Tag>
      ),
    },
    {
      title: t("microDrama.review.colRevision"),
      key: "revision",
      render: (_, record) => `r${record.revision}`,
    },
    {
      title: t("microDrama.review.colRound"),
      dataIndex: "round",
      key: "round",
    },
    {
      title: t("microDrama.review.colComment"),
      dataIndex: "comment",
      key: "comment",
      render: (value: string) => value || "-",
    },
    {
      title: t("microDrama.review.colSigner"),
      dataIndex: "signed_by",
      key: "signed_by",
    },
    {
      title: t("microDrama.review.colSignedAt"),
      dataIndex: "signed_at",
      key: "signed_at",
    },
    {
      title: t("microDrama.review.colState"),
      key: "state",
      render: (_, record) =>
        record.stale || record.revision !== project.revision ? (
          <Tag color="default">{t("microDrama.review.stale")}</Tag>
        ) : (
          <Tag color="blue">{t("microDrama.review.active")}</Tag>
        ),
    },
  ];

  const quoted =
    project.cost.quoted === null
      ? t("microDrama.project.quoteUnknown")
      : `${project.cost.currency} ${project.cost.quoted}`;
  const actual =
    project.cost.actual === null
      ? t("microDrama.project.quoteUnknown")
      : `${project.cost.currency} ${project.cost.actual}`;

  return (
    <Space direction="vertical" size="middle" style={{ width: "100%" }}>
      {lastError ? (
        <Alert
          type="error"
          showIcon
          message={`${lastError.code}: ${lastError.message}`}
          description={`retryable=${String(lastError.retryable)} · trace_id=${
            lastError.trace_id
          }`}
        />
      ) : null}

      <Card title={t("microDrama.review.statusTitle")}>
        <Row gutter={[16, 12]} align="middle">
          <Col xs={12} md={6}>
            <Text strong>{t("microDrama.review.colStatus")}：</Text>
            <Tag color="blue">{t(`microDrama.status.${project.status}`)}</Tag>
          </Col>
          <Col xs={12} md={6}>
            <Text>
              {t("microDrama.review.revision", { revision: project.revision })}
            </Text>
          </Col>
          <Col xs={12} md={6}>
            <Text>
              {t("microDrama.review.provider")}：{project.render.provider}
            </Text>
          </Col>
          <Col xs={12} md={6}>
            <Text type="secondary">
              {mode === "mock"
                ? t("microDrama.mockModeTag")
                : t("microDrama.desktopModeTag")}
            </Text>
          </Col>
          <Col xs={24} md={8}>
            <Text>
              {t("microDrama.review.costQuoted")}：{quoted}
            </Text>
          </Col>
          <Col xs={24} md={8}>
            <Text>
              {t("microDrama.review.costActual")}：{actual}
            </Text>
          </Col>
          <Col xs={24} md={8}>
            <Text>
              {t("microDrama.review.attempt")}：{project.render.attempt}
            </Text>
          </Col>
        </Row>
        <Divider />
        <Space wrap>
          <Button
            type="primary"
            onClick={() => void handleSubmit()}
            disabled={busy || jobActive}
          >
            {t("microDrama.review.submitRender")}
          </Button>
          {jobActive ? (
            <Button danger onClick={() => void handleCancel()} disabled={busy}>
              {t("microDrama.review.cancelRender")}
            </Button>
          ) : null}
          <Button
            disabled={!batchOk}
            onClick={() => message.info(t("microDrama.review.batchMock"))}
          >
            {t("microDrama.review.batch")}
          </Button>
          {!sampleOk ? (
            <Text type="danger">{t("microDrama.review.batchBlocked")}</Text>
          ) : null}
        </Space>
        {project.render.job_id ? (
          <Space
            direction="vertical"
            size={4}
            style={{ width: "100%", marginTop: 12 }}
          >
            <Text>
              {t("microDrama.review.job")}：{project.render.job_id} ·{" "}
              {project.render.status ?? "-"}
            </Text>
            <Progress
              percent={Math.round((project.render.progress ?? 0) * 100)}
              status={
                project.render.status === "failed"
                  ? "exception"
                  : project.render.status === "rendered"
                  ? "success"
                  : "active"
              }
            />
            {project.render.output_id ? (
              <Text>
                {t("microDrama.review.output")}：{project.render.output_id}
              </Text>
            ) : null}
          </Space>
        ) : (
          <Text type="secondary">{t("microDrama.review.noJob")}</Text>
        )}
        {contractIssue ? (
          <Alert
            type="error"
            showIcon
            style={{ marginTop: 12 }}
            message={t("microDrama.editor.contractInvalid", {
              message: `${contractIssue.code}: ${contractIssue.message}`,
            })}
          />
        ) : null}
        {!factsVerified ? (
          <Alert
            type="warning"
            showIcon
            style={{ marginTop: 12 }}
            message={t("microDrama.review.factsRequired")}
          />
        ) : null}
      </Card>

      {REVIEW_STAGE_ORDER.map((stage, index) => {
        const approved = hasStageApproval(project, stage);
        const latest = activeLatestReview(project, stage);
        const round = nextRound(project, stage);
        return (
          <Card
            key={stage}
            size="small"
            title={`${index + 1}. ${t(`microDrama.review.stages.${stage}`)}`}
            extra={
              <Space>
                {approved ? (
                  <Tag color="green">{t("microDrama.review.approvedTag")}</Tag>
                ) : null}
                {latest ? (
                  <Tag color={decisionColor(latest.decision)}>
                    {t(`microDrama.review.decisions.${latest.decision}`)} · r
                    {latest.revision} · #{latest.round}
                  </Tag>
                ) : (
                  <Tag>{t("microDrama.review.pendingTag")}</Tag>
                )}
              </Space>
            }
          >
            <Space direction="vertical" style={{ width: "100%" }}>
              <Text type="secondary">
                {t(`microDrama.review.stageHints.${stage}`)}
              </Text>
              <Text type="secondary">
                {t("microDrama.review.nextRound", { round })}
              </Text>
              <Row gutter={[12, 8]}>
                <Col xs={24} md={8}>
                  <Text>{t("microDrama.review.signer")}</Text>
                  <Input
                    value={signers[stage] ?? ""}
                    onChange={(event) =>
                      setSigners((prev) => ({
                        ...prev,
                        [stage]: event.target.value,
                      }))
                    }
                  />
                </Col>
                <Col xs={24} md={16}>
                  <Text>{t("microDrama.review.comment")}</Text>
                  <Input.TextArea
                    rows={2}
                    value={comments[stage] ?? ""}
                    onChange={(event) =>
                      setComments((prev) => ({
                        ...prev,
                        [stage]: event.target.value,
                      }))
                    }
                  />
                </Col>
              </Row>
              <Space wrap>
                <Button
                  type="primary"
                  onClick={() => handleReview(stage, "approved")}
                >
                  {t("microDrama.review.approve")}
                </Button>
                <Button danger onClick={() => handleReview(stage, "rejected")}>
                  {t("microDrama.review.reject")}
                </Button>
                <Button
                  onClick={() => handleReview(stage, "changes_requested")}
                >
                  {t("microDrama.review.requestChanges")}
                </Button>
              </Space>
            </Space>
          </Card>
        );
      })}

      <Card size="small" title={t("microDrama.review.reworkTitle")}>
        <Space direction="vertical" style={{ width: "100%" }}>
          <Text type="secondary">{t("microDrama.review.reworkHint")}</Text>
          {project.rework_scene_ids && project.rework_scene_ids.length > 0 ? (
            <Alert
              type="info"
              showIcon
              message={t("microDrama.review.lastRework", {
                scenes: project.rework_scene_ids.join(", "),
              })}
            />
          ) : null}
          <Space wrap>
            {project.scenes.map((scene) => (
              <Checkbox
                key={scene.id}
                checked={selectedScenes.includes(scene.id)}
                onChange={(event) =>
                  setSelectedScenes((prev) =>
                    event.target.checked
                      ? [...prev, scene.id]
                      : prev.filter((id) => id !== scene.id),
                  )
                }
              >
                {scene.id} · {scene.subtitle || scene.dialogue[0]?.text || ""}
              </Checkbox>
            ))}
          </Space>
        </Space>
      </Card>

      {project.confirmed_checklist && project.confirmed_checklist.length > 0 ? (
        <Card size="small" title={t("microDrama.review.checklistTitle")}>
          <Table<DramaChecklistItem>
            rowKey={(record) => record.key}
            columns={checklistColumns}
            dataSource={project.confirmed_checklist}
            pagination={false}
            size="small"
          />
        </Card>
      ) : null}

      <Card size="small" title={t("microDrama.review.recordsTitle")}>
        <Table<DramaReviewRecord>
          rowKey={(record) => record.id}
          columns={reviewColumns}
          dataSource={project.reviews ?? []}
          pagination={false}
          size="small"
          locale={{ emptyText: t("microDrama.review.noRecords") }}
        />
      </Card>
    </Space>
  );
}
