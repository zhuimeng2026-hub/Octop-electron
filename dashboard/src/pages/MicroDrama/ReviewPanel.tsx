import { useEffect, useMemo, useRef, useState } from "react";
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
  type DramaCapabilities,
  type DramaChecklistItem,
  type DramaError,
  type DramaOutputRecord,
  type DramaProject,
  type DramaPurpose,
  type DramaReviewDecision,
  type DramaReviewRecord,
  type DramaReviewStage,
  type DramaV1Bridge,
} from "../../utils/desktopBridge";
import type { DramaSpecTemplate } from "./types";
import { projectKey } from "./types";
import { isStaleDramaResponse } from "./account";
import {
  activeLatestReview,
  applyDelivered,
  applyJobResult,
  applyReviewAction,
  createDeliveryReceipt,
  hasRenderedSample,
  hasStageApproval,
  isJobActive,
  nextRound,
  prepareSubmitProject,
  REVIEW_STAGE_ORDER,
  sampleApproved,
} from "./workflow";
import {
  areFactsVerified,
  makeDramaError,
  validateContract,
  validatePolicyContent,
} from "./validation";
import { logClientError, logClientEvent } from "../../utils/clientLog";

const { Text } = Typography;

interface Props {
  project: DramaProject;
  template: DramaSpecTemplate;
  bridge: DramaV1Bridge;
  mode: "desktop" | "mock";
  capabilities: DramaCapabilities;
  accountKey: string;
  onChange: (next: DramaProject, baseRevision?: number) => void;
}

function decisionColor(decision: DramaReviewDecision): string {
  if (decision === "approved") return "green";
  if (decision === "rejected") return "red";
  return "orange";
}

function outputStatusColor(status: DramaOutputRecord["status"]): string {
  if (status === "rendered") return "green";
  if (status === "failed") return "red";
  if (status === "cancelled") return "orange";
  return "blue";
}

export default function ReviewPanel({
  project,
  template,
  bridge,
  mode,
  capabilities,
  accountKey,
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
  const [pollTick, setPollTick] = useState(0);
  const [previewUrl, setPreviewUrl] = useState<string | null>(null);
  const [previewError, setPreviewError] = useState<DramaError | null>(null);
  const [previewLoading, setPreviewLoading] = useState(false);
  const projectRef = useRef(project);
  const mountedRef = useRef(true);

  useEffect(() => {
    projectRef.current = project;
  }, [project]);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  useEffect(() => {
    setSigners(template.signers);
  }, [template.signers]);

  useEffect(() => {
    setComments({ business: "", script: "", sample: "", release: "" });
    setSelectedScenes([]);
    setLastError(null);
  }, [project.project_id, project.episode_id, project.revision]);

  const factsVerified = useMemo(() => areFactsVerified(project), [project]);
  const policyIssue = useMemo(() => validatePolicyContent(project), [project]);
  const contractIssue = useMemo(() => validateContract(project), [project]);
  const sampleRendered = useMemo(() => hasRenderedSample(project), [project]);
  const sampleOk = useMemo(() => sampleApproved(project), [project]);
  const scriptOk = hasStageApproval(project, "script");
  const businessOk = hasStageApproval(project, "business");
  const releaseOk = hasStageApproval(project, "release");
  const jobActive =
    isJobActive(project.render.status) ||
    project.status === "queued" ||
    project.status === "rendering";
  const productionReady =
    sampleOk &&
    project.purpose === "production" &&
    project.render.status === "rendered" &&
    Boolean(project.render.job_id && project.render.output_id) &&
    project.render.job_id !== project.last_sample?.job_id;

  const projectIdentity = projectKey(project);
  const stillCurrent = (expected: {
    projectKey: string;
    revision: number;
    jobId?: string | null;
  }): boolean => {
    if (!mountedRef.current) return false;
    const current = projectRef.current;
    return !isStaleDramaResponse(
      { accountKey, ...expected },
      {
        accountKey,
        projectKey: projectKey(current),
        revision: current.revision,
        jobId: current.render.job_id,
      },
    );
  };

  // Poll the bridge while a render job is active; stale responses are dropped.
  useEffect(() => {
    const jobId = project.render.job_id;
    const status = project.render.status;
    if (!jobId || !isJobActive(status)) return;
    const expected = {
      accountKey,
      projectKey: projectIdentity,
      revision: project.revision,
      jobId,
    };
    let disposed = false;
    const timer = window.setTimeout(() => {
      void bridge
        .getJob({ job_id: jobId })
        .then((result) => {
          if (disposed || !mountedRef.current) return;
          const current = projectRef.current;
          if (
            isStaleDramaResponse(expected, {
              accountKey,
              projectKey: projectKey(current),
              revision: current.revision,
              jobId: current.render.job_id,
            })
          ) {
            return;
          }
          if (isDramaError(result)) {
            logClientEvent({
              scope: "micro-drama",
              step: "review.job_poll_failed",
              level: "error",
              detail: `${result.error.code}: ${result.error.message}`,
              data: { job_id: jobId },
            });
            setLastError(result.error);
            if (result.error.retryable && !disposed) {
              window.setTimeout(() => {
                if (!disposed) setPollTick((value) => value + 1);
              }, 1500);
            }
            return;
          }
          if (result.job_id !== jobId || result.revision !== current.revision) {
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
          const updated = applyJobResult(current, result);
          if (updated !== current) onChange(updated, current.revision);
        })
        .catch((error) => {
          logClientError("micro-drama", "review.job_poll_threw", error, {
            job_id: jobId,
          });
          throw error;
        });
    }, 700);
    return () => {
      disposed = true;
      window.clearTimeout(timer);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [
    accountKey,
    bridge,
    pollTick,
    project.episode_id,
    project.project_id,
    project.render.job_id,
    project.render.progress,
    project.render.status,
    project.revision,
    project.status,
    projectIdentity,
  ]);

  // Fetch a real preview for the current rendered output only.
  useEffect(() => {
    setPreviewUrl(null);
    setPreviewError(null);
    const jobId = project.render.job_id;
    const outputId = project.render.output_id;
    const rendered =
      project.render.status === "rendered" && Boolean(jobId && outputId);
    if (!rendered || !jobId) {
      setPreviewLoading(false);
      return;
    }
    if (!bridge.preview) {
      setPreviewError({
        code: "ADAPTER_UNAVAILABLE",
        message: "Preview API is unavailable on this bridge",
        retryable: false,
        trace_id: `drama-preview-${Date.now().toString(36)}`,
      });
      return;
    }
    const expected = {
      accountKey,
      projectKey: projectIdentity,
      revision: project.revision,
      jobId,
    };
    let disposed = false;
    setPreviewLoading(true);
    void bridge
      .preview({ job_id: jobId, revision: project.revision })
      .then((result) => {
        if (disposed || !mountedRef.current) return;
        const current = projectRef.current;
        if (
          isStaleDramaResponse(expected, {
            accountKey,
            projectKey: projectKey(current),
            revision: current.revision,
            jobId: current.render.job_id,
          })
        ) {
          return;
        }
        if (isDramaError(result)) {
          setPreviewError(result.error);
          return;
        }
        if (
          result.output_id !== current.render.output_id ||
          !result.playback_url.trim()
        ) {
          setPreviewError({
            code: "RENDER_FAILED",
            message: "Preview output does not match the current output_id",
            retryable: false,
            trace_id: `drama-preview-${Date.now().toString(36)}`,
          });
          return;
        }
        setPreviewUrl(result.playback_url);
      })
      .finally(() => {
        if (!disposed && mountedRef.current) setPreviewLoading(false);
      });
    return () => {
      disposed = true;
    };
  }, [
    accountKey,
    bridge,
    project.episode_id,
    project.project_id,
    project.render.job_id,
    project.render.output_id,
    project.render.status,
    project.revision,
    projectIdentity,
  ]);

  const handleReview = (
    stage: DramaReviewStage,
    decision: DramaReviewDecision,
  ) => {
    if (busy) return;
    const current = projectRef.current;
    const result = applyReviewAction(current, {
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
    onChange(result.project, current.revision);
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

  const handleSubmit = async (purpose: DramaPurpose) => {
    if (busy) return;
    const base = projectRef.current;
    const prepared = prepareSubmitProject(base, purpose);
    if ("error" in prepared) {
      setLastError(prepared.error);
      message.error(`${prepared.error.code}: ${prepared.error.message}`);
      return;
    }
    const expected = {
      projectKey: projectKey(base),
      revision: base.revision,
    };
    setBusy(true);
    try {
      const saved = await bridge.save(prepared.project);
      if (!stillCurrent(expected)) return;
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
      const result = await bridge.submit(prepared.project);
      if (!stillCurrent(expected)) return;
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
      const current = projectRef.current;
      if (current.revision !== base.revision) return;
      setLastError(null);
      logClientEvent({
        scope: "micro-drama",
        step: "review.submitted",
        data: {
          project_id: prepared.project.project_id,
          episode_id: prepared.project.episode_id,
          job_id: result.job_id,
          revision: prepared.project.revision,
        },
      });
      onChange(
        {
          ...prepared.project,
          status: "queued",
          render: {
            ...prepared.project.render,
            job_id: result.job_id,
            attempt: prepared.project.render.attempt + 1,
            status: result.status,
            progress: result.progress,
            output_id: result.output_id,
            failed_scene_ids: result.failed_scene_ids,
            mode: result.mode,
          },
        },
        base.revision,
      );
    } catch (error) {
      logClientError("micro-drama", "review.submit_threw", error, {
        project_id: project.project_id,
        episode_id: project.episode_id,
      });
      throw error;
    } finally {
      if (mountedRef.current) setBusy(false);
    }
  };

  const handleJobAction = async (action: "cancel" | "pause" | "resume") => {
    const base = projectRef.current;
    const jobId = base.render.job_id;
    if (!jobId || busy) return;
    const expected = {
      projectKey: projectKey(base),
      revision: base.revision,
      jobId,
    };
    setBusy(true);
    try {
      let result;
      if (action === "cancel") {
        result = await bridge.cancel({ job_id: jobId });
      } else if (action === "pause") {
        if (!bridge.pause) {
          setLastError(
            makeDramaError(
              "ADAPTER_UNAVAILABLE",
              "Pause is unavailable on this bridge",
              false,
            ).error,
          );
          return;
        }
        result = await bridge.pause({ job_id: jobId });
      } else {
        if (!bridge.resume) {
          setLastError(
            makeDramaError(
              "ADAPTER_UNAVAILABLE",
              "Resume is unavailable on this bridge",
              false,
            ).error,
          );
          return;
        }
        result = await bridge.resume({ job_id: jobId });
      }
      if (!stillCurrent(expected)) return;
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
      if (result.revision !== base.revision) {
        const stale = makeDramaError(
          "RENDER_FAILED",
          "Job revision does not match the current project",
          true,
        ).error;
        setLastError(stale);
        return;
      }
      const current = projectRef.current;
      const updated = applyJobResult(current, result);
      setLastError(null);
      if (action === "cancel") {
        logClientEvent({
          scope: "micro-drama",
          step: "review.cancelled",
          data: {
            project_id: project.project_id,
            episode_id: project.episode_id,
            job_id: jobId,
          },
        });
      }
      if (updated !== current) onChange(updated, current.revision);
    } catch (error) {
      logClientError("micro-drama", "review.cancel_threw", error, {
        project_id: project.project_id,
        episode_id: project.episode_id,
        job_id: jobId,
      });
      throw error;
    } finally {
      if (mountedRef.current) setBusy(false);
    }
  };

  const handleDeliver = async () => {
    const base = projectRef.current;
    const jobId = base.render.job_id;
    if (!jobId || busy) return;
    const expected = {
      projectKey: projectKey(base),
      revision: base.revision,
      jobId,
    };
    setBusy(true);
    try {
      const saved = await bridge.save(base);
      if (!stillCurrent(expected)) return;
      if (isDramaError(saved)) {
        setLastError(saved.error);
        message.error(`${saved.error.code}: ${saved.error.message}`);
        return;
      }
      if (!bridge.deliver) {
        const error = makeDramaError(
          "ADAPTER_UNAVAILABLE",
          "Deliver API is unavailable on this bridge",
          false,
        ).error;
        setLastError(error);
        message.error(`${error.code}: ${error.message}`);
        return;
      }
      const result = await bridge.deliver({
        job_id: jobId,
        revision: base.revision,
      });
      if (!stillCurrent(expected)) return;
      if (isDramaError(result)) {
        setLastError(result.error);
        message.error(`${result.error.code}: ${result.error.message}`);
        return;
      }
      const current = projectRef.current;
      const receipt = createDeliveryReceipt(
        current,
        result,
        jobId,
        base.revision,
      );
      if ("error" in receipt) {
        setLastError(receipt.error);
        message.error(`${receipt.error.code}: ${receipt.error.message}`);
        return;
      }
      setLastError(null);
      onChange(applyDelivered(current, receipt.receipt), current.revision);
      message.success(t("microDrama.review.delivered"));
    } finally {
      if (mountedRef.current) setBusy(false);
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
      title: t("microDrama.review.colBinding"),
      key: "binding",
      render: (_, record) => {
        const parts: string[] = [];
        if (record.sample_version !== undefined) {
          parts.push(`v${record.sample_version}`);
        }
        if (record.sample_output_id) parts.push(record.sample_output_id);
        if (record.output_id) parts.push(record.output_id);
        return parts.length > 0 ? parts.join(" · ") : "-";
      },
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

  const outputColumns: TableColumnsType<DramaOutputRecord> = [
    {
      title: t("microDrama.review.job"),
      dataIndex: "job_id",
      key: "job_id",
    },
    {
      title: t("microDrama.review.output"),
      key: "output_id",
      render: (_, record) => record.output_id ?? "-",
    },
    {
      title: t("microDrama.review.purposeLabel"),
      key: "purpose",
      render: (_, record) => t(`microDrama.batch.purposes.${record.purpose}`),
    },
    {
      title: t("microDrama.review.colRevision"),
      key: "revision",
      render: (_, record) => `r${record.revision}`,
    },
    {
      title: t("microDrama.review.sampleVersionLabel"),
      key: "sample",
      render: (_, record) =>
        record.sample_version ? `v${record.sample_version}` : "-",
    },
    {
      title: t("microDrama.review.colStatus"),
      key: "status",
      render: (_, record) => (
        <Space direction="vertical" size={0}>
          <Tag color={outputStatusColor(record.status)}>
            {t(`microDrama.jobStatus.${record.status}`)}
          </Tag>
          {record.revision !== project.revision ? (
            <Tag color="default">{t("microDrama.review.expiredOutput")}</Tag>
          ) : null}
        </Space>
      ),
    },
    {
      title: t("microDrama.review.colFailure"),
      key: "failure",
      render: (_, record) =>
        record.error
          ? record.error
          : record.failed_scene_ids && record.failed_scene_ids.length > 0
          ? record.failed_scene_ids.join(", ")
          : "-",
    },
    {
      title: t("microDrama.review.colUpdatedAt"),
      key: "updated_at",
      render: (_, record) => record.updated_at ?? record.created_at,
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
  const currentJobRendered =
    project.render.status === "rendered" &&
    Boolean(project.render.job_id && project.render.output_id);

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
          <Col xs={24} md={12}>
            <Text>
              {t("microDrama.review.sampleVersionLabel")}：
              {project.sample_version ? `v${project.sample_version}` : "-"}
            </Text>
          </Col>
          <Col xs={24} md={12}>
            <Text>
              {t("microDrama.review.capabilityLabel")}：{capabilities.mode} (
              {capabilities.video ? "video" : "no-video"},{" "}
              {capabilities.tts ? "tts" : "no-tts"})
            </Text>
          </Col>
          {project.last_sample ? (
            <Col span={24}>
              <Text>
                {t("microDrama.review.sampleBinding", {
                  job: project.last_sample.job_id,
                  revision: project.last_sample.revision,
                  sampleVersion: project.last_sample.sample_version,
                  output: project.last_sample.output_id,
                })}
              </Text>
            </Col>
          ) : null}
          {project.purpose === "production" && project.sample_job_id ? (
            <Col span={24}>
              <Text>
                {t("microDrama.review.productionBinding", {
                  job: project.sample_job_id,
                  sampleVersion: project.sample_version ?? "-",
                  revision: project.sample_revision ?? "-",
                  output: project.sample_output_id ?? "-",
                })}
              </Text>
            </Col>
          ) : null}
        </Row>
        <Divider />
        <Space wrap>
          <Button
            type="primary"
            onClick={() => void handleSubmit("sample")}
            disabled={busy || jobActive || !scriptOk || Boolean(policyIssue)}
          >
            {t("microDrama.review.submitSample")}
          </Button>
          <Button
            type="primary"
            onClick={() => void handleSubmit("production")}
            disabled={busy || jobActive || !sampleOk}
          >
            {t("microDrama.review.submitProduction")}
          </Button>
          {project.render.status === "paused" ? (
            <Button
              onClick={() => void handleJobAction("resume")}
              disabled={busy}
            >
              {t("microDrama.review.resumeRender")}
            </Button>
          ) : jobActive &&
            (project.render.status === "queued" ||
              project.render.status === "rendering") ? (
            <Button
              onClick={() => void handleJobAction("pause")}
              disabled={busy}
            >
              {t("microDrama.review.pauseRender")}
            </Button>
          ) : null}
          {jobActive || project.render.status === "paused" ? (
            <Button
              danger
              onClick={() => void handleJobAction("cancel")}
              disabled={busy}
            >
              {t("microDrama.review.cancelRender")}
            </Button>
          ) : null}
          {releaseOk && currentJobRendered && !project.delivery_receipt ? (
            <Button
              type="primary"
              onClick={() => void handleDeliver()}
              disabled={busy}
            >
              {t("microDrama.review.deliver")}
            </Button>
          ) : null}
          <Text type="secondary">
            {t(`microDrama.review.submitHints.${project.purpose ?? "none"}`, {
              script: scriptOk ? "✓" : "✗",
              sample: sampleOk ? "✓" : "✗",
            })}
          </Text>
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
              {project.render.mode ? ` · ${project.render.mode}` : ""}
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
            {project.render.failed_scene_ids &&
            project.render.failed_scene_ids.length > 0 ? (
              <Alert
                type="error"
                showIcon
                message={t("microDrama.review.failedScenes", {
                  scenes: project.render.failed_scene_ids.join(", "),
                })}
              />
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
        {!factsVerified || policyIssue ? (
          <Alert
            type="warning"
            showIcon
            style={{ marginTop: 12 }}
            message={t("microDrama.review.policyBlocked", {
              message: policyIssue
                ? `${policyIssue.code}: ${policyIssue.message}`
                : t("microDrama.review.factsRequired"),
            })}
          />
        ) : null}
      </Card>

      {project.delivery_receipt ? (
        <Card size="small" title={t("microDrama.review.deliveryReceiptTitle")}>
          <Space direction="vertical" size={2} style={{ width: "100%" }}>
            <Text>
              {t("microDrama.review.receiptManifest")}：
              {project.delivery_receipt.manifest_id}
            </Text>
            <Text>
              {t("microDrama.review.receiptFiles")}：
              {project.delivery_receipt.files.join(", ")}
            </Text>
            <Text>
              {t("microDrama.review.receiptJob")}：
              {project.delivery_receipt.job_id} ·{" "}
              {project.delivery_receipt.output_id}
            </Text>
            <Text>
              {t("microDrama.review.receiptVersion")}：r
              {project.delivery_receipt.revision} ·{" "}
              {t("microDrama.review.sampleVersionLabel")} v
              {project.delivery_receipt.sample_version}
            </Text>
            <Text>
              {t("microDrama.review.receiptSample")}：
              {project.delivery_receipt.sample_job_id} ·{" "}
              {project.delivery_receipt.sample_output_id}
            </Text>
            <Text>
              {t("microDrama.review.receiptReviews")}：
              {project.delivery_receipt.review_record_ids.join(", ")}
            </Text>
            <Text>
              {t("microDrama.review.receiptDeliveredAt")}：
              {project.delivery_receipt.delivered_at}
            </Text>
            <Text>
              {t("microDrama.review.receiptHash")}：
              {project.delivery_receipt.receipt_hash}
            </Text>
          </Space>
        </Card>
      ) : null}

      <Card
        size="small"
        title={t("microDrama.review.previewTitle")}
        extra={
          <Space wrap>
            <Tag>
              {t("microDrama.review.revision", { revision: project.revision })}
            </Tag>
            <Tag>{project.duration_sec}s</Tag>
            <Tag>{project.aspect_ratio}</Tag>
            <Tag>{project.render.status ?? "-"}</Tag>
          </Space>
        }
      >
        {currentJobRendered ? (
          <Space direction="vertical" size={8} style={{ width: "100%" }}>
            {previewLoading ? (
              <Text type="secondary">
                {t("microDrama.review.previewLoading")}
              </Text>
            ) : previewError ? (
              <Alert
                type="error"
                showIcon
                message={`${previewError.code}: ${previewError.message}`}
                description={`retryable=${String(
                  previewError.retryable,
                )} · trace_id=${previewError.trace_id}`}
              />
            ) : previewUrl ? (
              <>
                <video
                  controls
                  preload="metadata"
                  src={previewUrl}
                  style={{
                    width: "100%",
                    maxWidth: 240,
                    borderRadius: 6,
                    background: "#000",
                  }}
                  data-testid="drama-preview-video"
                />
                <Text type="secondary">
                  {t("microDrama.review.previewMeta", {
                    output: project.render.output_id ?? "-",
                    revision: project.revision,
                    duration: project.duration_sec,
                    aspect: project.aspect_ratio,
                    status: project.render.status ?? "-",
                    mode: capabilities.mode,
                  })}
                </Text>
              </>
            ) : (
              <Text type="secondary">
                {t("microDrama.review.previewLoading")}
              </Text>
            )}
          </Space>
        ) : project.render.status === "failed" ? (
          <Alert
            type="error"
            showIcon
            message={t("microDrama.review.renderFailed")}
            description={t("microDrama.review.renderFailedDetail", {
              scenes: project.render.failed_scene_ids?.join(", ") ?? "-",
              job: project.render.job_id ?? "-",
            })}
          />
        ) : project.render.status === "cancelled" ? (
          <Alert
            type="warning"
            showIcon
            message={t("microDrama.review.renderCancelled")}
            description={project.render.job_id ?? "-"}
          />
        ) : project.render.status === "paused" ? (
          <Alert
            type="info"
            showIcon
            message={t("microDrama.review.renderPaused")}
            description={project.render.job_id ?? "-"}
          />
        ) : project.render.status === "reconciling" ? (
          <Alert
            type="warning"
            showIcon
            message={t("microDrama.review.renderReconciling")}
            description={project.render.job_id ?? "-"}
          />
        ) : (
          <Text type="secondary">
            {t("microDrama.review.previewUnavailable")}
          </Text>
        )}
      </Card>

      <Card size="small" title={t("microDrama.review.auditTitle")}>
        <Table<DramaOutputRecord>
          rowKey={(record) => `${record.job_id}-${record.output_id ?? "none"}`}
          columns={outputColumns}
          dataSource={project.outputs ?? []}
          pagination={false}
          size="small"
          locale={{ emptyText: t("microDrama.review.noOutputs") }}
        />
      </Card>

      {REVIEW_STAGE_ORDER.map((stage, index) => {
        const approved = hasStageApproval(project, stage);
        const latest = activeLatestReview(project, stage);
        const round = nextRound(project, stage);
        const approveDisabled =
          stage === "business"
            ? Boolean(policyIssue) ||
              ["fact_pending", "draft"].includes(project.status)
            : stage === "script"
            ? !businessOk
            : stage === "sample"
            ? !scriptOk || !sampleRendered || approved
            : !sampleOk || !productionReady || approved;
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
              {stage === "sample" && !sampleRendered ? (
                <Alert
                  type="warning"
                  showIcon
                  message={t("microDrama.review.sampleRequired")}
                />
              ) : null}
              {stage === "release" && !productionReady ? (
                <Alert
                  type="warning"
                  showIcon
                  message={t("microDrama.review.releaseRequiresProduction")}
                />
              ) : null}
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
                  disabled={busy || approveDisabled}
                  onClick={() => handleReview(stage, "approved")}
                >
                  {t("microDrama.review.approve")}
                </Button>
                <Button
                  danger
                  disabled={busy}
                  onClick={() => handleReview(stage, "rejected")}
                >
                  {t("microDrama.review.reject")}
                </Button>
                <Button
                  disabled={busy}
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
